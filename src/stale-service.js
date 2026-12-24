// stale-service.js — Browser wiring for stale-tab review and opt-in automatic
// cleanup (R4, R5, R7). Rules live in stale-core.js; this module owns events,
// storage, the alarm and tab removal.
//
// Durable state:
//   storage.local   — the rule (threshold, opt-in, protections), a revision
//                     token and the next planned run. Never tab metadata.
//   storage.session — per-privacy-context age records, previews, editor leases
//                     and one-shot open intents. Cleared when the browser or
//                     extension restarts, so tab IDs never cross sessions.
// In-memory state (queues, a cache of the session age store, an epoch counter)
// only coordinates work inside one worker lifetime.
import {
  DEFAULT_THRESHOLD_MS, INTENT_TTL_MS, LEASE_TTL_MS, MAX_PREVIEW_TABS, MAX_TRACKED_TABS,
  PREVIEW_LIST_LIMIT, PREVIEW_TTL_MS, autoCloseMessage, classifyTab, isLiveIntent, isPlausibleRun,
  isValidThreshold, manualCloseMessage, nextLocalHour, normalizeRule, observeTabs, planStale, pruneLeases, prunePreviews,
  readAgeStore, recordActivation, urlHash, validateRulePatch,
} from './stale-core.js';
import {
  ANCHOR_DRIFT_MS, MAX_JOURNAL_ENTRIES, buildCorrector, emptyJournal,
  readJournal, recordSupersededAnchor,
} from './stale-age.js';
import { errorText, serial } from './utils.js';

export const STALE_ALARM = 'atv-stale-sweep';
export const PREVIEW_EXPIRED = 'This list of stale tabs is out of date. Review the tabs again before closing them.';
export const OPEN_FAILED = "Could not open Stale Tabs. Click the Aaron's Tab Vacuum toolbar button, then choose Stale Tabs.";
export const RULE_CHANGED = 'The stale-tab rule changed, so the remaining tabs were kept. Review the tabs again.';
const ENABLE_NORMAL_ONLY = 'Turn on automatic cleanup from the Stale Tabs controls in a normal (not private) window.';
const AUTO_THRESHOLD = 'Automatic cleanup needs a positive whole number of hours or days. Change the duration first.';

const RULE_DEFAULTS = {
  staleThresholdMs: DEFAULT_THRESHOLD_MS, autoCloseStaleEnabled: false,
  skipPinned: true, skipAudible: true, staleRuleRevision: '',
};
const RULE_KEYS = ['staleThresholdMs', 'autoCloseStaleEnabled', 'skipPinned', 'skipAudible'];
const STALE_RULE_KEYS = ['staleThresholdMs', 'autoCloseStaleEnabled'];
// Scheduler bookkeeping never accepted from a settings message.
const INTERNAL_KEYS = ['staleRuleRevision', 'staleNextRunAt'];
const SCHEDULE_DEFAULTS = { autoCloseStaleEnabled: false, staleNextRunAt: null };
// How far an alarm's scheduledTime may differ from the recorded plan.
const ALARM_MATCH_MS = 60 * 1000;
const NAMESPACES = ['normal', 'private'];
const SESSION_KEY = 'stale.session';
const NOTICE_KEY = 'stale.notice'; // last failure notified, so it is not repeated every hour
// Chromium rollback-safety journal (storage.local, normal context only).
// Timestamp-only; see stale-age.js. Never written for Firefox or private tabs.
const JOURNAL_KEY = 'staleAgeJournal';
// Session marker (normal context only, timestamp-only) recording that a durable
// journal write failed, so a restarted worker fails closed instead of reading a
// stale journal as proof of age. Never holds tab data or private activity.
const JOURNAL_DIRTY_KEY = 'stale.journalDirty';

const ns = incognito => (incognito === true ? 'private' : 'normal');
const keyOf = (kind, space) => `stale.${kind}.${space}`;
const isId = id => Number.isSafeInteger(id) && id >= 0;
const isTime = t => Number.isFinite(t) && t > 0;
const pick = (object, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(object, key)).map(key => [key, object[key]]));

export function createStaleService(api, {
  now = () => Date.now(),
  newId = () => crypto.randomUUID(),
  notify = async () => {},
  // Remembers tabs so a close can be undone (R16). See undo-service.js.
  beforeClose = async () => async () => null,
  nativeTrusted = String(api.runtime.getURL('')).startsWith('moz-extension:'),
} = {}) {
  const local = api.storage.local;
  const session = api.storage.session;
  // Chromium "split" incognito runs a second worker. It serves private
  // windows only and never schedules or runs automatic cleanup.
  const incognitoContext = api.extension?.inIncognitoContext === true;
  // The age namespaces this worker can see, and so may write. Firefox runs one
  // background for both. Chromium split workers each see one profile but share
  // storage.session, so a worker must never prune the other's records.
  const split = api.runtime.getManifest?.()?.incognito === 'split';
  const owned = incognitoContext ? ['private'] : split ? ['normal'] : NAMESPACES;
  const owns = space => owned.includes(space);
  // The Chromium rollback-safety journal is durable, so it is written only by a
  // worker that owns the normal (non-private) scope and only when native age is
  // not already trustworthy (i.e. not Firefox).
  const persistJournal = !nativeTrusted && owned.includes('normal');

  const sessionWrite = serial(); // every read-modify-write of storage.session
  const scheduling = serial();   // alarm reconciliation
  const settingsWrite = serial();
  const closing = serial();      // tab removal: one batch at a time, manual or automatic
  const journalWrite = serial(); // durable journal updates
  // Bumped synchronously by any rule change (ruleEpoch) or editor open/renewal
  // (editorEpoch) this worker sees, so a running batch stops before its next
  // removal without waiting for storage.
  let ruleEpoch = 0;
  let editorEpoch = 0;
  // Bumped synchronously by any tab activation/replacement/removal this worker
  // sees, so a removal batch can detect that a candidate was just activated (or
  // its window changed) during the awaited re-checks and skip it.
  let activityEpoch = 0;
  let sweeping = false;
  // The in-memory Chromium rollback journal and a memoized load of it.
  let journalCache;
  let journalLoaded;
  // Bumped whenever the journal changes, so the O(1) corrector is rebuilt only
  // when needed and reused across every tab of a plan or close batch.
  let journalVersion = 0;
  let corrector = null;
  let correctorVersion = -1;
  // True when the in-memory journal holds younger floors a durable write has not
  // yet persisted. Blocks automatic closure until the write lands, and a
  // restart fails closed from the session marker.
  let journalDirty = false;
  // A run whose one-shot alarm the browser had already removed when reconcile
  // replaced the plan. Its alarm callback, still on the way, may claim it once.
  let unclaimedDue = null;
  let pendingIntent = Promise.resolve();
  let sessionStarted;

  // ---- Session storage ----

  async function readSession(key) {
    return (await session.get(key))[key];
  }

  // Age store cache: loaded once per worker from storage.session (the source
  // of truth across suspension) and written through on every change.
  const ages = new Map();
  async function loadAges(space) {
    if (!ages.has(space)) {
      let raw;
      try { raw = await readSession(keyOf('age', space)); } catch { raw = undefined; }
      // Unreadable data starts a fresh, younger baseline: never older ages.
      if (!ages.has(space)) ages.set(space, readAgeStore(raw));
    }
    return ages.get(space);
  }

  // Call only inside sessionWrite.
  async function applyAges(space, change) {
    const store = await loadAges(space);
    if (owns(space) && change(store)) await session.set({ [keyOf('age', space)]: store });
    return store;
  }

  const updateAges = (space, change) => sessionWrite(() => applyAges(space, change));

  // Waits for queued event updates, then returns the current records.
  const currentAges = space => sessionWrite(() => loadAges(space));

  const fresh = t => ({ s: t, v: 0, g: 0 });
  // A replaced/discarded document: start a fresh baseline and distrust its
  // native age until the tab is genuinely activated again.
  const freshReplaced = t => ({ s: t, v: 0, g: 0, u: 1 });
  const roomFor = store => Object.keys(store.tabs).length < MAX_TRACKED_TABS;

  // ---- Rollback-safety journal (Chromium, normal context, durable) ----

  // Loaded once per worker from storage.local and written through on change.
  function bumpJournal() { journalVersion++; }

  // The younger-only corrector over the current journal, rebuilt only when the
  // journal changes so a plan or close batch pays O(journal) once, not per tab.
  function getCorrector() {
    if (!corrector || correctorVersion !== journalVersion) {
      corrector = buildCorrector(journalCache ?? emptyJournal());
      correctorVersion = journalVersion;
    }
    return corrector;
  }

  // Persists the in-memory journal. On success the dirty flag and its session
  // marker clear; on failure they are set, so a later close is blocked and a
  // restarted worker fails closed. Written only for the durable (normal,
  // non-Firefox) scope; timestamp-only, never private activity. Returns true
  // when the journal is durable.
  async function writeJournal() {
    if (!persistJournal) return true;
    try {
      await local.set({ [JOURNAL_KEY]: journalCache });
      if (journalDirty) {
        journalDirty = false;
        await session.remove(JOURNAL_DIRTY_KEY).catch(() => {});
      }
      return true;
    } catch {
      journalDirty = true;
      await session.set({ [JOURNAL_DIRTY_KEY]: { at: now() } }).catch(() => {});
      return false;
    }
  }

  function loadJournal() {
    journalLoaded ??= (async () => {
      if (!persistJournal) { journalCache = emptyJournal(); bumpJournal(); return journalCache; }
      let raw;
      let failed = false;
      try { raw = (await local.get(JOURNAL_KEY))[JOURNAL_KEY]; } catch { failed = true; }
      const { journal, rejected } = readJournal(raw);
      journalCache = journal;
      let marker;
      try { marker = await readSession(JOURNAL_DIRTY_KEY); } catch { marker = undefined; }
      const markerAt = isTime(marker?.at) ? marker.at : undefined;
      if (failed || rejected || markerAt !== undefined) {
        // Fail closed: a lost or corrupt journal, or a previous worker's
        // unflushed write, must not let an old native value read as proof of
        // age. Raise a younger global floor so every older anchor is clamped up
        // until genuine new activity ages past it. The marker time is the
        // highwater we last trusted; a clean restart (no marker, valid journal)
        // leaves old native ages untouched, so normal restarts never reset them.
        journalCache.floor = Math.max(journalCache.floor, markerAt ?? now());
        journalDirty = true;
        await journalWrite(() => writeJournal()); // clears the marker once the write finally lands
      }
      bumpJournal();
      return journalCache;
    })();
    return journalLoaded;
  }

  // Applies supersession events (anchor advanced -> younger floor) and persists.
  // Serialized through journalWrite; the work per event is O(journal) with no
  // full age-table rewrite. Returns true only when the journal — including
  // these events and any earlier unflushed floor — is durable, so a caller can
  // tell whether it is safe to commit the matching advanced anchor to
  // storage.session. A write is attempted when something changed or an earlier
  // write is still outstanding (journalDirty); an already-durable journal with
  // nothing to add returns true without writing.
  async function applyJournalEvents(events) {
    if (!persistJournal) return true;
    await loadJournal();
    return journalWrite(async () => {
      let changed = false;
      for (const [oldAnchor, floorTime] of events ?? []) {
        if (recordSupersededAnchor(journalCache, oldAnchor, floorTime, { driftMs: ANCHOR_DRIFT_MS, max: MAX_JOURNAL_ENTRIES })) {
          changed = true;
        }
      }
      if (changed) bumpJournal();
      if (changed || journalDirty) return writeJournal();
      return true;
    });
  }

  // Snapshots each tab's native anchor so a failed durable journal write can
  // roll the in-memory store back to its pre-change anchors — the un-advanced
  // values a restarted worker must re-observe to re-emit the lost correction.
  const snapshotAnchors = store => new Map(Object.entries(store.tabs).map(([id, record]) => [id, record.a]));
  function restoreAnchors(store, anchors) {
    for (const [id, record] of Object.entries(store.tabs)) {
      const a = anchors.get(id);
      if (a === undefined) delete record.a; else record.a = a;
    }
  }

  // Applies an age-store change for `space`, keeping the durable rollback
  // journal AHEAD of the session anchor it protects (Chromium normal scope
  // only). `change(store, events)` mutates the store and pushes [old,new]
  // anchor supersessions to `events`; those are journaled before the advanced
  // anchor is written to storage.session. If the journal cannot be made durable
  // the anchor advance is rolled back and nothing is written to session, so a
  // worker killed mid-write — or restarted after a failed write — re-observes
  // the old anchor and re-emits the same event (idempotent), while the dirty
  // marker still fails closed. Firefox and private keep the plain write-through.
  // A scope this worker does not own is never mutated or persisted. MUST run
  // inside sessionWrite.
  async function persistAges(space, change) {
    const store = await loadAges(space);
    if (!owns(space)) return store;
    const journaled = space === 'normal' && persistJournal;
    const events = [];
    const anchors = journaled ? snapshotAnchors(store) : null;
    const changed = change(store, events);
    if (journaled && events.length && !(await applyJournalEvents(events))) {
      restoreAnchors(store, anchors);
      return store;
    }
    if (changed) await session.set({ [keyOf('age', space)]: store });
    return store;
  }

  /** When this browser session started, from storage.session (set once). */
  function sessionStart() {
    sessionStarted ??= sessionWrite(async () => {
      const t = now();
      const stored = await readSession(SESSION_KEY);
      if (Number.isFinite(stored?.startedAt) && stored.startedAt <= t) return stored.startedAt;
      await session.set({ [SESSION_KEY]: { startedAt: t } });
      return t;
    }).catch(() => now()); // Unknown: treat every earlier alarm as a backlog.
    return sessionStarted;
  }

  // ---- Settings ----

  const readRule = async () => normalizeRule(await local.get(RULE_DEFAULTS));

  async function callerWindow(windowId) {
    if (!isId(windowId)) throw new Error('The current window is unavailable.');
    const window = await api.windows.get(windowId);
    if (!window || window.id !== windowId) throw new Error('The current window is unavailable.');
    if (!owns(ns(window.incognito))) throw new Error('The current window is unavailable.');
    return window;
  }

  async function assertCanEnable(windowId) {
    if (incognitoContext || !isId(windowId)) throw new Error(ENABLE_NORMAL_ONLY);
    const window = await callerWindow(windowId);
    if (window.incognito === true) throw new Error(ENABLE_NORMAL_ONLY);
  }

  /**
   * The one gate for every settings write. Stale fields are validated and
   * reconciled with the schedule; generalKeys lists other accepted keys.
   * staleOnly (setStaleRule) accepts the threshold and opt-in only.
   * Scheduler bookkeeping is never accepted.
   */
  function saveSettings(patch, { windowId, generalKeys = [], staleOnly = false } = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return Promise.reject(new Error('No settings to save.'));
    }
    const allowed = staleOnly ? STALE_RULE_KEYS : [...RULE_KEYS, ...generalKeys.filter(k => !INTERNAL_KEYS.includes(k))];
    const extra = Object.keys(patch).filter(key => !allowed.includes(key));
    if (staleOnly && extra.length) return Promise.reject(new Error('Only the stale-tab rule can be saved here.'));
    const { fields, error } = validateRulePatch(pick(patch, staleOnly ? STALE_RULE_KEYS : RULE_KEYS));
    if (error) return Promise.reject(new Error(error));
    const general = staleOnly ? {} : pick(patch, allowed.filter(key => !RULE_KEYS.includes(key)));
    // Any rule change except enabling interrupts a running batch immediately.
    if (Object.entries(fields).some(([key, value]) => !(key === 'autoCloseStaleEnabled' && value === true))) ruleEpoch++;

    return settingsWrite(async () => {
      const before = normalizeRule(await local.get(RULE_DEFAULTS));
      const changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => before[key] !== value));
      const enabling = changed.autoCloseStaleEnabled === true;
      if (enabling) {
        await assertCanEnable(windowId);
        if (!isValidThreshold(fields.staleThresholdMs ?? before.staleThresholdMs)) throw new Error(AUTO_THRESHOLD);
      }
      const write = { ...general, ...changed };
      if (Object.keys(changed).length) {
        ruleEpoch++;
        write.staleRuleRevision = newId(); // invalidates every earlier preview
      }
      if (Object.keys(write).length) await local.set(write);
      if ('autoCloseStaleEnabled' in changed) {
        try {
          // Enabling always plans a new future run, never an earlier leftover.
          await reconcile({ fresh: enabling });
        } catch (err) {
          // Disabled is saved and every alarm and removal re-checks it, so a
          // scheduling failure never blocks turning automation off.
          if (!enabling) return { message: 'Settings saved' };
          // Fail closed: automation stays off when it cannot be scheduled.
          await local.set({ autoCloseStaleEnabled: false, staleRuleRevision: newId() }).catch(() => {});
          await reconcile().catch(() => {});
          throw new Error(`Automatic cleanup could not be scheduled: ${errorText(err)}`);
        }
      }
      return { message: 'Settings saved' };
    });
  }

  // ---- Scheduling ----

  const matches = (at, planned) => Number.isFinite(at) && Number.isFinite(planned) && Math.abs(at - planned) <= ALARM_MATCH_MS;

  async function plan(at) {
    // Metadata first: an alarm that does not match it is ignored as stray.
    await local.set({ staleNextRunAt: at });
    await api.alarms.create(STALE_ALARM, { when: at });
    return at;
  }

  // Disabled: no alarm and no plan. Call only inside scheduling.
  async function clearSchedule(stored) {
    unclaimedDue = null;
    await api.alarms?.clear?.(STALE_ALARM);
    if (stored.staleNextRunAt != null) await local.set({ staleNextRunAt: null });
    return null;
  }

  /**
   * Makes the alarm match the saved preference: none while disabled, exactly
   * one future-or-overdue run while enabled. Keeps a valid existing run.
   * Returns the planned time, or null when disabled.
   */
  function reconcile({ fresh: replace = false } = {}) {
    if (incognitoContext) return Promise.resolve(null);
    return scheduling(async () => {
      const stored = await local.get(SCHEDULE_DEFAULTS);
      if (stored.autoCloseStaleEnabled !== true) return clearSchedule(stored);
      if (typeof api.alarms?.create !== 'function' || typeof api.alarms.get !== 'function') {
        throw new Error('Scheduling is unavailable in this browser.');
      }
      const t = now();
      const recorded = stored.staleNextRunAt;
      if (!replace) {
        const alarm = await api.alarms.get(STALE_ALARM);
        const at = alarm?.scheduledTime;
        if (isPlausibleRun(at, t) && matches(at, recorded)) return at;
        if (!alarm && isPlausibleRun(recorded, t)) {
          // Alarm lost (e.g. worker or browser restart): keep a still-future plan.
          if (recorded > t) return plan(recorded);
          // Overdue with no alarm: the browser removes a one-shot alarm as it
          // fires, so its callback may still be on the way (it is what woke
          // this worker). Let that callback claim the run.
          unclaimedDue = recorded;
        }
      }
      return plan(nextLocalHour(t));
    });
  }

  // One failure notice per distinct failure, not one per hourly alarm; a
  // completed run clears it so a later recurrence is reported again.
  async function reportFailure(message) {
    const repeated = await sessionWrite(async () => {
      if (await readSession(NOTICE_KEY) === message) return true;
      await session.set({ [NOTICE_KEY]: message });
      return false;
    }).catch(() => false);
    if (!repeated) await notify(message).catch(() => {});
  }

  const clearFailure = () => sessionWrite(() => session.remove(NOTICE_KEY)).catch(() => {});

  async function handleAlarm(alarm) {
    if (alarm?.name !== STALE_ALARM || incognitoContext) return;
    let genuine;
    try {
      // Reading the preference, claiming the run and planning the next one
      // is one scheduling step, so a disable or reconcile cannot interleave.
      genuine = await scheduling(async () => {
        const stored = await local.get(SCHEDULE_DEFAULTS);
        if (stored.autoCloseStaleEnabled !== true) {
          await clearSchedule(stored).catch(() => {}); // Disabled: never sweeps, whatever the alarm API does.
          return undefined;
        }
        const startedAt = await sessionStart();
        const t = now();
        const due = alarm.scheduledTime;
        const claimed = matches(due, stored.staleNextRunAt) || matches(due, unclaimedDue);
        unclaimedDue = null;
        // The next run is planned before sweeping, so a failed sweep cannot
        // stop the schedule, and a delayed (slept) alarm runs once, never per
        // missed hour. An alarm that fires a little early still counts as its
        // own hour, so the next run is the hour after it.
        await plan(nextLocalHour(isPlausibleRun(due, t) ? Math.max(t, due) : t));
        // Only the recorded plan from this browser session runs. An alarm due
        // before startup is a pre-restart backlog: no startup bulk-close.
        return claimed && due >= startedAt;
      });
    } catch (err) {
      // Unknown scheduler state: no sweep, and say automation has stopped.
      await reportFailure(`Automatic stale-tab cleanup is not scheduled: ${errorText(err)}`);
      return;
    }
    if (genuine && await sweep()) await clearFailure();
  }

  // ---- Leases and intents ----

  // The rule is shared by normal and private windows, so an editor open in
  // either defers automation. Read-only: leases stay in storage.session.
  async function hasEditor() {
    const t = now();
    const stored = await session.get(NAMESPACES.map(space => keyOf('lease', space)));
    return Object.values(stored).some(leases => Object.keys(pruneLeases(leases, t)).length > 0);
  }

  async function editor(windowId, editorId, open) {
    if (open === true) editorEpoch++; // stops a running automatic batch at once
    const space = ns((await callerWindow(windowId)).incognito);
    return sessionWrite(async () => {
      const key = keyOf('lease', space);
      const t = now();
      const leases = pruneLeases(await readSession(key), t);
      const own = typeof editorId === 'string' && Object.hasOwn(leases, editorId) && leases[editorId].w === windowId
        ? editorId : undefined;
      if (open !== true) {
        if (own) delete leases[own];
        await session.set({ [key]: leases });
        return { editorId: null };
      }
      const id = own ?? newId();
      leases[id] = { w: windowId, exp: t + LEASE_TTL_MS };
      await session.set({ [key]: pruneLeases(leases, t) });
      return { editorId: id };
    });
  }

  /**
   * Keyboard/context-menu entry: opens the toolbar popup first, while the
   * user gesture is still valid, then records a short-lived intent for that
   * window. Never closes tabs and never opens another window.
   */
  function openControls(tab) {
    const windowId = isId(tab?.windowId) ? tab.windowId : undefined;
    let opening;
    try {
      opening = Promise.resolve(windowId === undefined ? api.action.openPopup() : api.action.openPopup({ windowId }));
    } catch (err) {
      opening = Promise.reject(err);
    }
    const t = now();
    const target = windowId === undefined
      ? Promise.resolve().then(() => api.windows.getLastFocused())
      : Promise.resolve({ id: windowId, incognito: tab.incognito === true });
    const recorded = target.then(window => {
      if (!isId(window?.id)) return undefined;
      const space = ns(window.incognito);
      return sessionWrite(() => session.set({ [keyOf('intent', space)]: { w: window.id, exp: t + INTENT_TTL_MS } }))
        .then(() => space);
    }).catch(() => undefined);
    pendingIntent = recorded;
    return opening.then(() => ({ opened: true }), async () => {
      const space = await recorded;
      if (space) await sessionWrite(() => session.remove(keyOf('intent', space))).catch(() => {});
      return { error: OPEN_FAILED };
    });
  }

  async function consumeIntent(windowId) {
    const space = ns((await callerWindow(windowId)).incognito);
    await pendingIntent;
    return sessionWrite(async () => {
      const key = keyOf('intent', space);
      const intent = await readSession(key);
      if (intent === undefined) return { open: false };
      const live = isLiveIntent(intent, now());
      if (live && intent.w !== windowId) return { open: false }; // another window's; it expires
      await session.remove(key);
      return { open: live };
    });
  }

  // ---- Planning ----

  const context = (rule, policy, at, t, space) => ({
    policy, at, now: t, thresholdMs: rule.staleThresholdMs,
    skipPinned: rule.skipPinned, skipAudible: rule.skipAudible, nativeTrusted,
    // Firefox native age is the real last-viewed time, so no correction. On
    // Chromium the normal scope corrects native last-activation with the
    // durable journal (younger-only, O(1) per tab); private has no durable
    // journal.
    correctAnchor: nativeTrusted
      ? undefined
      : space === 'normal'
        ? getCorrector()
        : (native => native),
  });

  /** All tabs of one privacy scope, with their records brought up to date. */
  async function loadScope(space) {
    await loadJournal();
    const tabs = (await api.tabs.query({})).filter(tab => ns(tab.incognito) === space);
    const t = now();
    const store = await sessionWrite(() => persistAges(space, (s, events) => observeTabs(s, tabs, t, events)));
    return { tabs, records: store.tabs, now: t };
  }

  // Automatic scope: tabs of ordinary, non-private browser windows only.
  async function normalWindowTabs(tabs) {
    const windows = await api.windows.getAll({ windowTypes: ['normal'] });
    const ids = new Set(windows.filter(w => w.type === 'normal' && w.incognito === false).map(w => w.id));
    return tabs.filter(tab => ids.has(tab.windowId));
  }

  async function autoState(rule, tabs, records, t) {
    const enabled = rule.autoCloseStaleEnabled;
    let nextRunAt;
    try {
      nextRunAt = (enabled ? await reconcile() : null) ?? nextLocalHour(t);
    } catch (err) {
      return { enabled, available: true, nextRunAt: null, count: null, error: `Automatic cleanup is not scheduled: ${errorText(err)}` };
    }
    const scoped = await normalWindowTabs(tabs);
    // Counts tabs that will have crossed the threshold by the run.
    const { candidates } = planStale(scoped, records, context(rule, 'auto', Math.max(nextRunAt, t), t, 'normal'));
    return { enabled, available: true, nextRunAt, count: candidates.length, error: null };
  }

  async function savePreview(space, windowId, revision, candidates, t) {
    const id = newId();
    const entries = candidates.slice(0, MAX_PREVIEW_TABS).map(c => [c.id, c.windowId, c.gen, urlHash(c.url)]);
    await sessionWrite(async () => {
      const key = keyOf('preview', space);
      const previews = prunePreviews(await readSession(key), t);
      previews[id] = { w: windowId, r: revision, exp: t + PREVIEW_TTL_MS, c: entries };
      await session.set({ [key]: prunePreviews(previews, t) });
    });
    return id;
  }

  /** Removes the preview whatever happens next, so it can never be used twice. */
  function takePreview(space, windowId, previewId) {
    return sessionWrite(async () => {
      const key = keyOf('preview', space);
      const previews = prunePreviews(await readSession(key), now());
      const preview = Object.hasOwn(previews, previewId) ? previews[previewId] : undefined;
      delete previews[previewId];
      await session.set({ [key]: previews });
      return preview?.w === windowId ? preview : undefined;
    });
  }

  async function getState(windowId) {
    const window = await callerWindow(windowId);
    const space = ns(window.incognito);
    const rule = await readRule();
    const { tabs, records, now: t } = await loadScope(space);
    const manual = planStale(tabs, records, context(rule, 'manual', t, t, space));
    const authorized = manual.candidates.slice(0, MAX_PREVIEW_TABS);
    const id = await savePreview(space, windowId, rule.revision, authorized, t);
    const auto = space === 'normal' && !incognitoContext
      ? await autoState(rule, tabs, records, t)
      : { enabled: rule.autoCloseStaleEnabled, available: false, nextRunAt: null, count: null, error: null };
    return {
      // How age is measured, so the UI can label it: 'viewed' on Firefox (last
      // deselection), 'activated' on Chromium (last selection).
      ageBasis: nativeTrusted ? 'viewed' : 'activated',
      settings: {
        staleThresholdMs: rule.staleThresholdMs, autoCloseStaleEnabled: rule.autoCloseStaleEnabled,
        skipPinned: rule.skipPinned, skipAudible: rule.skipAudible,
      },
      auto,
      preview: {
        id,
        // lastViewedAt is the effective age time; its label follows ageBasis
        // (deselection on Firefox, activation on Chromium), not literally "viewed".
        tabs: authorized.slice(0, PREVIEW_LIST_LIMIT).map(({ id: tabId, title, url, lastViewedAt }) => ({ id: tabId, title, url, lastViewedAt })),
        count: authorized.length,
        windowCount: new Set(authorized.map(c => c.windowId)).size,
        unknownCount: manual.unknownCount,
      },
    };
  }

  // ---- Removal ----

  /** Re-reads the tab, its window and its record; true only if it may close now. */
  async function stillEligible(candidate, space, rule, policy) {
    try {
      const tab = await api.tabs.get(candidate.id);
      if (tab?.id !== candidate.id || tab.windowId !== candidate.windowId || ns(tab.incognito) !== space) return false;
      if (urlHash(tab.url) !== candidate.hash) return false;
      const window = await api.windows.get(tab.windowId, { populate: true });
      if (window?.id !== tab.windowId || ns(window.incognito) !== space) return false;
      if (policy === 'auto' && window.type !== 'normal') return false;
      // Another tab is active in this window, so this is not its last tab.
      if (!(window.tabs ?? []).some(other => other.id !== tab.id && other.active === true)) return false;
      const record = (await currentAges(space)).tabs[tab.id];
      if ((record?.g ?? 0) !== candidate.gen) return false; // navigated or reloaded
      const t = now();
      return classifyTab(tab, record, context(rule, policy, t, t, space)).status === 'stale';
    } catch {
      return false; // Unknown state keeps the tab.
    }
  }

  /**
   * One tab at a time, each freshly checked. current() is a synchronous check
   * of this worker's rule/editor counters; guard() also re-reads storage. Both
   * run after the fresh checks. The activity epoch, bumped synchronously by tab
   * activation/replacement/removal, is snapshotted before the awaited checks and
   * re-read with no await immediately before removal, so a tab that became
   * active (even if the user switched away and back) during readRule/hasEditor
   * is skipped rather than closed. There is no conditional remove API, so this
   * narrows — not eliminates — the window between the check and the dispatch.
   */
  async function removeCandidates(candidates, space, rule, policy, { guard, current }) {
    const result = { closed: 0, skipped: 0, failed: 0 };
    const commit = await beforeClose(candidates.map(candidate => candidate.id), space === 'private');
    const closedIds = [];
    const stop = index => {
      result.skipped += candidates.length - index;
      result.stopped = true;
    };
    for (const [index, candidate] of candidates.entries()) {
      if (!current()) { stop(index); break; }
      const activityAt = activityEpoch;
      if (!await stillEligible(candidate, space, rule, policy)) {
        result.skipped++;
        continue;
      }
      // stillEligible awaited the browser: check the rule again, then remove.
      if (!await guard() || !current()) { stop(index); break; }
      // Final synchronous check: an activation/replacement during the awaits
      // above cancels this candidate without stopping the rest of the batch.
      if (activityEpoch !== activityAt) { result.skipped++; continue; }
      try {
        await api.tabs.remove(candidate.id);
        result.closed++;
        closedIds.push(candidate.id);
      } catch {
        result.failed++; // Never retried: the outcome may be uncertain.
      }
    }
    if (closedIds.length) result.undoable = await commit(closedIds);
    return result;
  }

  async function closePreview(windowId, previewId) {
    const epoch = ruleEpoch;
    if (typeof previewId !== 'string' || !previewId || previewId.length > 200) throw new Error(PREVIEW_EXPIRED);
    const space = ns((await callerWindow(windowId)).incognito);
    const preview = await takePreview(space, windowId, previewId);
    if (!preview) throw new Error(PREVIEW_EXPIRED);
    const candidates = preview.c
      .filter(entry => Array.isArray(entry) && entry.length === 4 && entry.every(Number.isSafeInteger))
      .map(([id, w, gen, hash]) => ({ id, windowId: w, gen, hash }));
    // An accepted close continues if the popup is dismissed.
    return closing(async () => {
      const current = () => ruleEpoch === epoch;
      const guard = async () => {
        if (!current()) return false;
        try { return (await readRule()).revision === preview.r; } catch { return false; }
      };
      if (!await guard()) throw new Error(PREVIEW_EXPIRED);
      const rule = await readRule();
      const { closed, skipped, failed, stopped, undoable } = await removeCandidates(candidates, space, rule, 'manual', { guard, current });
      const result = { message: manualCloseMessage({ closed, skipped, failed }), closed, skipped, failed };
      if (undoable) result.undoable = undoable;
      // Actual counts stay in the reply even when the batch was cut short.
      if (stopped) result.error = RULE_CHANGED;
      return result;
    });
  }

  /**
   * One automatic run. Returns true when it ran to completion (whether or not
   * anything closed), false when deferred, stopped or failed.
   */
  async function sweep() {
    if (sweeping) return false;
    sweeping = true;
    // Any rule change or editor seen from here on stops the run.
    const epoch = ruleEpoch;
    const editors = editorEpoch;
    const current = () => ruleEpoch === epoch && editorEpoch === editors;
    try {
      return await closing(async () => {
        const rule = await readRule();
        const guard = async () => {
          if (!current()) return false;
          try {
            const latest = await readRule();
            return latest.autoCloseStaleEnabled && latest.revision === rule.revision && !await hasEditor();
          } catch {
            return false;
          }
        };
        // Someone is looking at the rule: defer to the next run.
        if (!rule.autoCloseStaleEnabled || !await guard()) return false;
        const { tabs, records, now: t } = await loadScope('normal');
        // Fail closed: if younger journal floors are not yet durable, a close
        // now could act on corrections a restarted worker would lose. Retry the
        // write through the same serialization; defer this run if it still
        // cannot be persisted.
        if (journalDirty && !(await journalWrite(() => writeJournal()))) return false;
        const scoped = await normalWindowTabs(tabs);
        const { candidates } = planStale(scoped, records, context(rule, 'auto', t, t, 'normal'));
        const result = await removeCandidates(
          candidates.map(c => ({ id: c.id, windowId: c.windowId, gen: c.gen, hash: urlHash(c.url) })),
          'normal', rule, 'auto', { guard, current });
        const message = autoCloseMessage(result);
        if (message) await notify(message, result.undoable).catch(() => {});
        return !result.stopped;
      });
    } catch (err) {
      await reportFailure(`Automatic stale-tab cleanup did not run: ${errorText(err)}`);
      return false;
    } finally {
      sweeping = false;
    }
  }

  // ---- Events ----

  function install() {
    const on = (event, listener) => event?.addListener?.(listener);
    const quiet = promise => { Promise.resolve(promise).catch(() => {}); };

    on(api.tabs.onCreated, tab => {
      if (!isId(tab?.id)) return;
      const t = now();
      quiet(updateAges(ns(tab.incognito), store => {
        if (store.tabs[tab.id] || !roomFor(store)) return false;
        store.tabs[tab.id] = fresh(t);
        return true;
      }));
    });

    // Window focus changes are not tracked separately: an active tab never
    // closes, and its leave is recorded when it stops being active, which is
    // never earlier than its last focus.
    on(api.tabs.onActivated, info => {
      activityEpoch++; // synchronous activity guard, bumped before any await
      const t = now();
      // Queued at once, so switches apply in event order (Chromium has no
      // previousTabId and relies on the order); the window is looked up inside.
      quiet(sessionWrite(async () => {
        const window = await api.windows.get(info?.windowId);
        if (!window) return;
        const space = ns(window.incognito);
        // Read the tab's native last-activation time fresh, so a journal anchor
        // is the browser clock, never the event clock (the two can drift).
        let nativeAnchor;
        try {
          const tab = isId(info?.tabId) ? await api.tabs.get(info.tabId) : undefined;
          if (isTime(tab?.lastAccessed)) nativeAnchor = tab.lastAccessed;
        } catch { /* tab already gone: record the switch without an anchor */ }
        await persistAges(space, (store, events) => recordActivation(store, info ?? {}, t, events, nativeAnchor));
      }));
    });

    // A navigation or reload is a new document: it invalidates previews but
    // does not count as a view.
    on(api.tabs.onUpdated, (tabId, change, tab) => {
      if (!isId(tabId) || !change || (!('url' in change) && change.status !== 'loading')) return;
      const t = now();
      quiet(updateAges(ns(tab?.incognito), store => {
        if (!store.tabs[tabId]) {
          if (!roomFor(store)) return false;
          store.tabs[tabId] = fresh(t);
        }
        store.tabs[tabId].g++;
        return true;
      }));
    });

    on(api.tabs.onRemoved, tabId => {
      activityEpoch++;
      for (const space of owned) {
        quiet(updateAges(space, store => {
          if (!Object.hasOwn(store.tabs, tabId)) return false;
          delete store.tabs[tabId];
          return true;
        }));
      }
    });

    // A replacing tab (discard, prerender) starts its own baseline and distrusts
    // its carried-over native age until genuinely activated; it never inherits
    // the replaced tab's observed age or document.
    on(api.tabs.onReplaced, (addedTabId, removedTabId) => {
      activityEpoch++;
      const t = now();
      for (const space of owned) {
        quiet(updateAges(space, store => {
          if (!Object.hasOwn(store.tabs, removedTabId)) return false;
          delete store.tabs[removedTabId];
          if (isId(addedTabId)) store.tabs[addedTabId] = freshReplaced(t);
          // Keep the window's active-tab map on the live ID.
          for (const [windowId, tabId] of Object.entries(store.active)) {
            if (tabId === removedTabId) store.active[windowId] = addedTabId;
          }
          return true;
        }));
      }
    });

    on(api.alarms?.onAlarm, alarm => quiet(handleAlarm(alarm)));
    on(api.runtime.onStartup, () => quiet(reconcile()));
    on(api.runtime.onInstalled, () => quiet(reconcile()));
    on(api.storage.onChanged, (changes, area) => {
      if (area !== 'local' || !changes) return;
      if (RULE_KEYS.some(key => key in changes) || 'staleRuleRevision' in changes) ruleEpoch++;
      if ('autoCloseStaleEnabled' in changes) quiet(reconcile());
    });

    // Worker start: record the session start, start age baselines for tabs
    // already open, then restore one schedule.
    quiet(sessionStart().then(() => reconcile()));
    for (const space of owned) quiet(loadScope(space));
  }

  return {
    install, getState, saveSettings, closePreview, editor, consumeIntent, openControls,
    reconcile, handleAlarm, sweep,
  };
}

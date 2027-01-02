// background.js — Wiring layer for TabVacuum
import './polyfill.js';
import {
  findDuplicates, planMerge, planSort, findBlankTabs, computeFrecency, validateGeneralSettings,
  planSiteGroups, siteGroupsMessage,
} from './core.js';
import {
  DAY_MS, GROUP_ACCESS_HINT, TAB_GROUP_PERMISSION, errorText, isWebUrl, lacksGroupAccess, mapLimit, supportsTabGroups, withTimeout,
} from './utils.js';

import { createSearchService } from './search-service.js';
import { normalizeDefaultSources } from './search-sources-core.js';
import { createSearchLauncher } from './search-launcher.js';
import { createStaleService, OPEN_FAILED } from './stale-service.js';
import { createDuplicateService } from './duplicate-service.js';
import { createUndoService } from './undo-service.js';

// Bounded history-enrichment limits for visit-count and frecency sorting (R3.1d):
// concurrency, per-URL timeout and total wall-time budget guarantee sorting
// never hangs.
const HISTORY_SORT_CONCURRENCY = 8;
const HISTORY_SORT_ITEM_TIMEOUT_MS = 500;
const HISTORY_SORT_BUDGET_MS = 2500;

// Listeners register synchronously at top level, so a sleeping worker still
// hears the tab event that wakes it (R14).
const dupes = createDuplicateService(browser, { notify: message => notify(message) });
dupes.install();

const undo = createUndoService(browser, { beforeOpen: (url, incognito) => dupes.allow(url, incognito) });
undo.install();

const search = createSearchService(browser, {
  beforeOpen: (url, incognito) => dupes.allow(url, incognito),
  beforeClose: (tabIds, isPrivate) => undo.begin(tabIds, isPrivate, { source: 'search' }),
});
search.installFocusTracking();
const launcher = createSearchLauncher(browser, search);
launcher.installCleanup();

function openSearch(tab, options) {
  return launcher.launch(tab, options).catch(() => {
    const message = "Could not open Search tabs. Try again from the Aaron's Tab Vacuum menu. For private windows, check that ATV is allowed to run there.";
    notify(message).catch(() => {});
    return { error: message };
  });
}

const DEFAULTS = {
  searchScope: 'all',
  // R15: the sources a new search starts with. Contents is never a default.
  searchSources: { tabs: true, bookmarks: false, history: false },
  staleThresholdMs: 7 * DAY_MS,
  autoCloseStaleEnabled: false,
  ignoreFragments: false,
  ignoreQueryParams: false,
  skipPinned: true,
  skipAudible: true,
  lastSortCriteria: 'frecency',
  lastSortDirection: 'desc',
  sortShortcutMode: 'sort',
  blankNewTab: true,
  blankWelcome: true,
  blankSearchEngines: true,
  blankCustomUrls: [],
  // R14: off by default, including on upgrade.
  preventDuplicates: false,
  preventDuplicatesMode: 'switch',
  preventDuplicatesNever: [],
};

async function getSettings() {
  const stored = await browser.storage.local.get(DEFAULTS);
  return { ...DEFAULTS, ...stored };
}

let cachedSortShortcutMode = DEFAULTS.sortShortcutMode;
getSettings().then(settings => {
  cachedSortShortcutMode = settings.sortShortcutMode === 'menu' ? 'menu' : 'sort';
}).catch(() => {});
browser.storage?.onChanged?.addListener?.((changes, area) => {
  if (area === 'local' && changes.sortShortcutMode) {
    cachedSortShortcutMode = changes.sortShortcutMode.newValue === 'menu' ? 'menu' : 'sort';
  }
});

// Every settings write, Settings page included, goes through the stale
// service's gate, which validates stale-rule fields and reconciles the schedule.
function saveSettings(settings, windowId) {
  const error = validateGeneralSettings(settings);
  if (error) return Promise.reject(new Error(error));
  if (settings && typeof settings === 'object' && 'sortShortcutMode' in settings) {
    cachedSortShortcutMode = settings.sortShortcutMode === 'menu' ? 'menu' : 'sort';
  }
  const patch = settings && typeof settings === 'object' && 'searchSources' in settings
    ? { ...settings, searchSources: normalizeDefaultSources(settings.searchSources) } : settings;
  return stale.saveSettings(patch, { windowId, generalKeys: Object.keys(DEFAULTS) });
}

const UNDO_NOTIFICATION = /^undo:(normal|private):(.+)$/;
const isFirefox = browser.runtime.getURL('').startsWith('moz-extension:');

// `undoable` ({ id, isPrivate }) adds one-click undo for that close (R16.2).
// Firefox rejects notification buttons, so there the notification is the button.
async function notify(message, undoable) {
  const options = {
    type: 'basic',
    title: "Aaron's Tab Vacuum",
    message,
    iconUrl: 'icons/icon-96.png',
  };
  if (!undoable) return void await browser.notifications.create(options);
  if (isFirefox) options.message = `${message.replace(/\.$/, '')}. Click here to undo.`;
  else options.buttons = [{ title: 'Undo' }];
  await browser.notifications.create(`undo:${undoable.isPrivate ? 'private' : 'normal'}:${undoable.id}`, options);
}

async function undoFromNotification(notificationId) {
  const [, space, batchId] = UNDO_NOTIFICATION.exec(notificationId) ?? [];
  if (!batchId) return;
  browser.notifications.clear?.(notificationId)?.catch?.(() => {});
  await runAction(() => undo.undo({ isPrivate: space === 'private', batchId }));
}
if (isFirefox) browser.notifications.onClicked?.addListener?.(undoFromNotification);
else browser.notifications.onButtonClicked?.addListener?.(undoFromNotification);

const stale = createStaleService(browser, {
  notify,
  beforeClose: (tabIds, isPrivate) => undo.begin(tabIds, isPrivate, { source: 'stale' }),
});
stale.install();

const SORT_INTENT_KEY = 'sort.openPopupIntent';
const SORT_INTENT_TTL_MS = 15_000;
const SORT_OPEN_FAILED = 'Could not open the toolbar menu. Click the Tab Vacuum icon to choose a sort order.';

// Keyboard entry when sortShortcutMode === 'menu': invoke action.openPopup()
// synchronously inside the command handler so Firefox preserves the user gesture.
function openSortControls(tab) {
  const openPopup = browser.action?.openPopup;
  if (typeof openPopup !== 'function') return notify(SORT_OPEN_FAILED).catch(() => {});
  const windowId = Number.isSafeInteger(tab?.windowId) ? tab.windowId : null;
  const intent = { windowId, at: Date.now() };
  const record = browser.storage?.session?.set?.({ [SORT_INTENT_KEY]: intent })?.catch?.(() => {});
  let opened;
  try {
    opened = Promise.resolve(openPopup.call(browser.action, windowId != null ? { windowId } : undefined));
  } catch {
    opened = Promise.reject(new Error('openPopup failed'));
  }
  return Promise.all([record, opened]).catch(() => {
    browser.storage?.session?.remove?.(SORT_INTENT_KEY)?.catch?.(() => {});
    return notify(SORT_OPEN_FAILED).catch(() => {});
  });
}

async function consumeSortIntent(windowId) {
  const session = browser.storage?.session;
  if (!session?.get) return { open: false };
  const stored = await session.get(SORT_INTENT_KEY).catch(() => ({}));
  const intent = stored?.[SORT_INTENT_KEY];
  if (!intent || typeof intent !== 'object') return { open: false };
  if (intent.windowId != null && Number.isSafeInteger(windowId) && intent.windowId !== windowId) {
    return { open: false };
  }
  await session.remove?.(SORT_INTENT_KEY)?.catch?.(() => {});
  const fresh = typeof intent.at === 'number' && Date.now() - intent.at <= SORT_INTENT_TTL_MS;
  return { open: fresh };
}

// Keyboard and context-menu entry: open the toolbar menu with Stale Tabs
// expanded. Called synchronously from the listener so the user gesture is
// still valid. Never closes tabs or opens another window.
function openStaleControls(tab) {
  return stale.openControls(tab).then(result => {
    if (result.error) return notify(OPEN_FAILED).catch(() => {});
  });
}

// Runs a tab action and reports its outcome in exactly one system
// notification, whichever surface started it (R6.4). Never rejects: an action
// failure stays `error`; a notification failure after completed work is
// reported separately so the completed tab change is not presented as failed.
async function runAction(action) {
  let result;
  let undoable;
  try {
    ({ undoable, ...result } = await action());
  } catch (err) {
    const error = errorText(err);
    result = { error, message: `Error: ${error}` };
  }
  try {
    await notify(result.message, undoable);
  } catch (err) {
    return { ...result, notificationError: errorText(err) };
  }
  return result;
}

async function currentIncognito(tab) {
  if (typeof tab?.incognito === 'boolean') return tab.incognito;
  try {
    return Boolean((await browser.windows.getCurrent())?.incognito);
  } catch {
    return false;
  }
}

async function closeMatchingTabs(findFn, tab, source) {
  const [settings, incognito, allTabs] = await Promise.all([
    getSettings(),
    currentIncognito(tab),
    browser.tabs.query({}),
  ]);
  // Keep normal and private windows separate (matters on Firefox's shared worker).
  const tabs = allTabs.filter(t => Boolean(t.incognito) === incognito);
  const { toClose, message } = findFn(tabs, settings);
  if (!toClose.length) return { message };
  const commit = await undo.begin(toClose, incognito, { source });
  try {
    await browser.tabs.remove(toClose);
  } catch (err) {
    // Some may have closed before the failure; those can still be undone.
    const open = new Set((await browser.tabs.query({}).catch(() => tabs)).map(t => t.id));
    await commit(toClose.filter(id => !open.has(id)));
    throw err;
  }
  return { message, undoable: await commit(toClose) };
}

const closeDuplicates = tab => closeMatchingTabs(findDuplicates, tab, 'duplicates');

async function mergeWindows() {
  const [windows, focused] = await Promise.all([
    browser.windows.getAll({ populate: true, windowTypes: ['normal'] }),
    browser.windows.getCurrent(),
  ]);
  // Merge only ordinary windows sharing the focused window's privacy mode, so
  // private tabs never try to move into normal windows and popups stay put.
  const sameContext = windows.filter(
    w => (w.type === undefined || w.type === 'normal') && Boolean(w.incognito) === Boolean(focused.incognito)
  );
  const { moves, emptyWindowIds, pinnedTabIds, sourceGroups, message } = planMerge(sameContext, focused.id);

  // Snapshot source group metadata (when the browser exposes tabGroups) before
  // moving tabs out of the source windows.
  const groupMeta = new Map();
  if (sourceGroups.length && typeof browser.tabGroups?.get === 'function') {
    for (const g of sourceGroups) {
      try {
        const meta = await browser.tabGroups.get(g.groupId);
        if (meta) groupMeta.set(g.groupId, { title: meta.title, color: meta.color, collapsed: meta.collapsed });
      } catch { /* metadata is optional */ }
    }
  }

  for (const move of moves) {
    await browser.tabs.move(move.tabIds, {
      windowId: move.windowId,
      index: move.index,
    });
  }

  // Restore pinned state for tabs that were pinned in their source window
  for (const tabId of pinnedTabIds) {
    await browser.tabs.update(tabId, { pinned: true });
  }

  // Recreate tab groups from source windows in the target window.
  if (sourceGroups.length && typeof browser.tabs?.group === 'function') {
    for (const g of sourceGroups) {
      try {
        const newGroupId = await browser.tabs.group({ tabIds: g.tabIds, createProperties: { windowId: focused.id } });
        const meta = groupMeta.get(g.groupId);
        if (meta && Number.isInteger(newGroupId) && typeof browser.tabGroups?.update === 'function') {
          await browser.tabGroups.update(newGroupId, meta);
        }
      } catch { /* grouping unavailable or tab closed; keep merged tabs */ }
    }
  }

  for (const windowId of emptyWindowIds) {
    // Windows may already be closed if they had no tabs
    try {
      await browser.windows.remove(windowId);
    } catch {
      // Ignore errors from already-closed windows
    }
  }

  return { message: sourceGroups.length && lacksGroupAccess(browser) ? `${message}. ${GROUP_ACCESS_HINT}` : message };
}

async function enrichTabsWithHistory(tabs, criteria, now) {
  // Pinned tabs are never sorted, and non-web URLs have no web history.
  const eligible = tabs.filter(tab => !tab.pinned && isWebUrl(tab.url));
  const uniqueUrls = [...new Set(eligible.map(tab => tab.url))];
  const stats = new Map();
  if (uniqueUrls.length) {
    const deadline = now + HISTORY_SORT_BUDGET_MS;
    const controller = new AbortController();
    const budgetTimer = setTimeout(() => controller.abort(), HISTORY_SORT_BUDGET_MS);
    try {
      await mapLimit(uniqueUrls, HISTORY_SORT_CONCURRENCY, async url => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) { controller.abort(); return; }
        try {
          // Fast path: history.search returns scalar visitCount/lastVisitTime without
          // materializing thousands of VisitItems for heavily visited URLs. When
          // newer pages under the same address (or URL encoding) push out the exact
          // URL, fall back to history.getVisits for an exact lookup.
          let visitCount = 0;
          let lastVisitTime = 0;
          let exact = null;
          try {
            const found = await withTimeout(
              browser.history.search({ text: url, startTime: 0, maxResults: 5 }),
              Math.min(HISTORY_SORT_ITEM_TIMEOUT_MS, remaining),
            );
            if (Array.isArray(found)) exact = found.find(item => item?.url === url) ?? null;
          } catch { /* fall back to getVisits */ }

          if (exact && Number.isFinite(exact.visitCount) && exact.visitCount > 0) {
            visitCount = exact.visitCount;
            lastVisitTime = Number.isFinite(exact.lastVisitTime) && exact.lastVisitTime > 0 ? exact.lastVisitTime : 0;
          } else {
            const left = deadline - Date.now();
            if (left <= 0) { controller.abort(); return; }
            const visits = await withTimeout(
              browser.history.getVisits({ url }),
              Math.min(HISTORY_SORT_ITEM_TIMEOUT_MS, left),
            );
            // visitCount above leaves reloads out, but Chrome lists them as visits.
            const list = Array.isArray(visits) ? visits : [];
            visitCount = list.filter(visit => visit?.transition !== 'reload').length;
            lastVisitTime = list.reduce((latest, visit) => Math.max(latest, visit?.visitTime || 0), 0);
          }
          const frecency = criteria === 'frecency' ? computeFrecency(visitCount, lastVisitTime, now) : 0;
          stats.set(url, { visitCount, frecency });
        } catch {
          stats.set(url, { visitCount: 0, frecency: 0 });
        }
      }, controller.signal);
    } finally {
      clearTimeout(budgetTimer);
    }
  }

  for (const tab of tabs) {
    const entry = stats.get(tab.url);
    tab.visitCount = entry?.visitCount || 0;
    if (criteria === 'frecency') tab.frecency = entry?.frecency || 0;
  }
}

async function sortTabs(criteria, direction) {
  const settings = await getSettings();
  criteria = criteria || settings.lastSortCriteria;
  direction = direction || settings.lastSortDirection;

  const tabs = await browser.tabs.query({ currentWindow: true });

  if (criteria === 'visitCount' || criteria === 'frecency') {
    await enrichTabsWithHistory(tabs, criteria, Date.now());
  }

  const { moves, groups, message } = planSort(tabs, criteria, direction);

  if (groups.length && typeof browser.tabGroups?.move === 'function') {
    await moveWithGroups(moves, groups);
    return { message };
  }

  for (const move of moves) {
    await browser.tabs.move(move.tabId, { index: move.index });
  }

  // Chrome without tab group access: re-assert membership so moves never split a group.
  if (groups.length && typeof browser.tabs?.group === 'function') {
    for (const g of groups) {
      try {
        await browser.tabs.group({ groupId: g.groupId, tabIds: g.tabIds });
      } catch { /* group gone or unsupported */ }
    }
  }

  return { message };
}

// Moves each group as a whole before ordering the tabs inside it. Moved one by one,
// a tab leaves its group or joins another one: Firefox adds a tab to any group it
// lands next to, and a group that empties is gone for good (R3.2).
async function moveWithGroups(moves, groups) {
  const groupByFirstTab = new Map(groups.map(g => [g.tabIds[0], g.groupId]));
  const grouped = new Set(groups.flatMap(g => g.tabIds));
  for (const { tabId, index } of moves) {
    if (groupByFirstTab.has(tabId)) await browser.tabGroups.move(groupByFirstTab.get(tabId), { index });
    const [moved] = [await browser.tabs.move(tabId, { index })].flat();
    if (!grouped.has(tabId) && moved?.groupId >= 0) await browser.tabs.ungroup(tabId);
  }
}

// Puts loose tabs into the browser's own groups, one per site (R17). Chrome asks
// for tab group access the first time. That request must stay ahead of every
// await: it needs the user's click, which the popup's message carries here.
async function groupTabsBySite(windowId) {
  if (!supportsTabGroups(browser)) throw new Error('This browser version does not support tab groups.');
  if (lacksGroupAccess(browser) && !await browser.permissions.request({ permissions: [...TAB_GROUP_PERMISSION.permissions] })) {
    throw new Error('Tab group access was not allowed. It is needed to name each group.');
  }
  const scope = Number.isSafeInteger(windowId) ? { windowId } : { currentWindow: true };
  const tabs = await browser.tabs.query(scope);
  if (!tabs.length) return { message: siteGroupsMessage([]) };
  const target = tabs[0].windowId;
  const planned = planSiteGroups(tabs, await browser.tabGroups.query({ windowId: target }));

  const done = [];
  let failure;
  for (const { site, tabIds, groupId } of planned) {
    try {
      if (groupId !== undefined) {
        await browser.tabs.group({ groupId, tabIds });
      } else {
        const created = await browser.tabs.group({ tabIds, createProperties: { windowId: target } });
        await browser.tabGroups.update(created, { title: site });
      }
      done.push({ site, tabIds });
    } catch (err) {
      // A tab can close, or a group vanish, while this runs. Group the rest.
      failure ??= err;
    }
  }
  if (failure && !done.length) throw failure;
  const missed = planned.length - done.length;
  return { message: `${siteGroupsMessage(done)}${missed ? `. ${missed} could not be grouped` : ''}` };
}

const closeBlankTabs = tab => closeMatchingTabs(findBlankTabs, tab, 'blanks');

async function windowIncognito(windowId) {
  if (!Number.isSafeInteger(windowId)) return currentIncognito();
  try { return Boolean((await browser.windows.get(windowId))?.incognito); } catch { return currentIncognito(); }
}

// The popup names the close it showed, so a newer one is never undone instead.
async function undoClose({ tab, windowId = tab?.windowId, batchId } = {}) {
  const isPrivate = tab ? await currentIncognito(tab) : await windowIncognito(windowId);
  return undo.undo({ isPrivate, windowId, batchId });
}

async function getCleanupCounts(windowId) {
  const incognito = await windowIncognito(windowId);
  const [settings, allTabs, undoable] = await Promise.all([
    getSettings(), browser.tabs.query({}), undo.peek(incognito).catch(() => null),
  ]);
  const tabs = allTabs.filter(t => Boolean(t.incognito) === incognito);
  return {
    duplicates: findDuplicates(tabs, settings).toClose.length,
    blanks: findBlankTabs(tabs, settings).toClose.length,
    undo: undoable,
  };
}

// Toggle Firefox's native vertical tabs between the horizontal tab strip and
// the vertical sidebar. Firefox-only: the `browser.browserSettings.verticalTabs`
// setting exists on Firefox 142+ and is absent on Chrome and older Firefox, so
// the command is declared only in the Firefox manifest and the handler still
// guards the API before use.
//
// The flip-the-boolean mechanism is adapted from the "Vertical Tab Keyboard
// Toggle" add-on by Andrei-Lucian Miculita, MIT License (Copyright (c) 2025):
// https://github.com/AndreiMiculita/vertical-tab-keyboard-toggle
async function toggleVerticalTabs() {
  const setting = browser.browserSettings?.verticalTabs;
  if (!setting) {
    return { message: 'Vertical tabs are available in Firefox 142 or newer.' };
  }
  const { value } = await setting.get({});
  await setting.set({ value: !value });
  return { message: value ? 'Vertical tabs off' : 'Vertical tabs on' };
}

// Safely delivers an async reply through sendResponse without throwing when the
// caller (popup, overlay iframe, or prompt tab) has already closed.
function replyAsync(promise, sendResponse, formatError = err => ({ error: errorText(err), message: `Error: ${errorText(err)}` })) {
  Promise.resolve(promise)
    .catch(formatError)
    .then(result => {
      try { sendResponse(result); } catch { /* caller is gone */ }
    });
  return true;
}

// Message handler for popup and options pages
// Uses sendResponse callback pattern for Chrome compatibility.
// Returning a Promise from onMessage only works in Chrome 144+ natively;
// older Chrome versions require sendResponse + return true for async responses.
//
// Search commands authorize themselves by launch token. Everything else is
// accepted only from the extension's own menu and settings pages, never from
// content scripts or the search page embedded in websites.
const trustedPages = new Set(['popup.html', 'options.html'].map(page => browser.runtime.getURL(page)));
const isTrustedPage = sender => sender.id === browser.runtime.id &&
  trustedPages.has(String(sender.url ?? '').split(/[?#]/, 1)[0]);

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const searching = launcher.handleMessage(message, sender);
  if (searching) return replyAsync(searching, sendResponse);

  // The Ask first prompt page authorizes itself by its own tab (R14.11).
  const asking = dupes.handleAskMessage(message, sender);
  if (asking) return replyAsync(asking, sendResponse, err => ({ error: errorText(err) }));

  if (!isTrustedPage(sender)) return;

  const handlers = {
    launchSearch: () => openSearch(),
    closeDuplicates: () => runAction(() => closeDuplicates()),
    mergeWindows: () => runAction(mergeWindows),
    groupTabs: () => runAction(() => groupTabsBySite(message.windowId)),
    closeBlankTabs: () => runAction(() => closeBlankTabs()),
    undoClose: () => runAction(() => undoClose({ windowId: message.windowId, batchId: message.batchId })),
    getSettings,
    getCleanupCounts: () => getCleanupCounts(message.windowId),
    sortTabs: () => runAction(() => sortTabs(message.criteria, message.direction)),
    saveSettings: () => saveSettings(message.settings, message.windowId),
    getStaleState: () => stale.getState(message.windowId),
    setStaleRule: () => stale.saveSettings(message.settings, { windowId: message.windowId, staleOnly: true }),
    closeStalePreview: () => runAction(() => stale.closePreview(message.windowId, message.previewId)),
    staleEditor: () => stale.editor(message.windowId, message.editorId, message.open),
    consumeStaleIntent: () => stale.consumeIntent(message.windowId),
    consumeSortIntent: () => consumeSortIntent(message.windowId),
  };

  if (!Object.hasOwn(handlers, message?.command)) return;
  const handler = handlers[message.command];

  // The reply is sent only after the action and its notification settle. The
  // work itself does not depend on delivery: a dismissed popup just drops it.
  return replyAsync(handler(), sendResponse);
});

function createContextMenus(menus) {
  const tabContext = isFirefox ? ['tab'] : ['action'];
  menus.create({ id: 'tv-dupes', title: 'Close Duplicate Tabs', contexts: tabContext });
  menus.create({ id: 'tv-merge', title: 'Merge All Windows', contexts: tabContext });
  if (supportsTabGroups(browser)) menus.create({ id: 'tv-group', title: 'Group Tabs by Site', contexts: tabContext });
  menus.create({ id: 'tv-sort', title: 'Sort Tabs', contexts: tabContext });
  menus.create({ id: 'tv-sort-site', parentId: 'tv-sort', title: 'by Site, Then Title', contexts: tabContext });
  menus.create({ id: 'tv-sort-url', parentId: 'tv-sort', title: 'by URL', contexts: tabContext });
  menus.create({ id: 'tv-sort-title', parentId: 'tv-sort', title: 'by Title', contexts: tabContext });
  menus.create({ id: 'tv-sort-last', parentId: 'tv-sort', title: 'by Last Accessed', contexts: tabContext });
  menus.create({ id: 'tv-sort-visit', parentId: 'tv-sort', title: 'by Visit Count', contexts: tabContext });
  menus.create({ id: 'tv-sort-frecency', parentId: 'tv-sort', title: 'by Frecency', contexts: tabContext });
  // Chrome shows at most six top-level items on the toolbar icon and silently drops the rest.
  const cleanup = isFirefox ? {} : { parentId: 'tv-cleanup' };
  if (!isFirefox) menus.create({ id: 'tv-cleanup', title: 'Clean Up Tabs', contexts: tabContext });
  menus.create({ id: 'tv-stale', ...cleanup, title: 'Review Stale Tabs…', contexts: tabContext });
  menus.create({ id: 'tv-blank', ...cleanup, title: 'Close Blank Tabs', contexts: tabContext });
  menus.create({ id: 'tv-undo', title: 'Undo Last Close', contexts: tabContext });
}

// Register context menus on install/update (clearing old items first to avoid duplicate-ID errors).
browser.runtime.onInstalled.addListener(details => {
  // 0.10.0 stored a counter for a "New" mark on Search's Bookmarks button; the mark is gone.
  if (details?.reason === 'update') browser.storage.local.remove('searchBookmarksNew').catch(() => {});
  const menus = browser.contextMenus;
  if (typeof menus.removeAll === 'function') {
    Promise.resolve(menus.removeAll()).catch(() => {}).then(() => createContextMenus(menus));
  } else {
    createContextMenus(menus);
  }
});

// Handle context menu clicks
browser.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'tv-stale') {
    await openStaleControls(tab);
    return;
  }
  const menuActions = {
    'tv-dupes': () => closeDuplicates(tab),
    'tv-merge': mergeWindows,
    'tv-group': () => groupTabsBySite(tab?.windowId),
    'tv-sort-site': () => sortTabs('site', 'asc'),
    'tv-sort-url': () => sortTabs('url', 'asc'),
    'tv-sort-title': () => sortTabs('title', 'asc'),
    'tv-sort-last': () => sortTabs('lastAccessed', 'desc'),
    'tv-sort-visit': () => sortTabs('visitCount', 'desc'),
    'tv-sort-frecency': () => sortTabs('frecency', 'desc'),
    'tv-blank': () => closeBlankTabs(tab),
    'tv-undo': () => undoClose({ tab }),
  };

  const action = menuActions[info.menuItemId];
  if (action) await runAction(action);
});

// Handle keyboard shortcuts
browser.commands.onCommand.addListener(async (command, tab) => {
  if (command === 'close-stale') {
    await openStaleControls(tab);
    return;
  }
  if (command === 'sort-tabs' && cachedSortShortcutMode === 'menu') {
    await openSortControls(tab);
    return;
  }
  if (command === 'search-tabs') {
    // The command grants activeTab for the tab that was active when pressed.
    // Only here is focus where the user pressed keys; the menu holds it itself.
    await openSearch(tab, { requireFocus: true });
    return;
  }
  const commandActions = {
    'close-duplicates': () => closeDuplicates(tab),
    'merge-windows': mergeWindows,
    'sort-tabs': () => sortTabs(),
    'close-blank': () => closeBlankTabs(tab),
    'undo-close': () => undoClose({ tab }),
    'toggle-vertical-tabs': toggleVerticalTabs,
  };

  const action = commandActions[command];
  if (action) await runAction(action);
});

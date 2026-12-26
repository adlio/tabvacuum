// undo-service.js — Browser wiring for undoing a close (R16). Rules live in
// undo-core.js. Closed tabs are remembered in memory-backed browser storage, so
// they survive a stopped worker but never reach disk.
import { addBatch, buildBatch, createProperties, planReopen, reopenMessage } from './undo-core.js';
import { createSessionStore, isWebUrl, lacksGroupAccess, serial } from './utils.js';

export const NOTHING_TO_UNDO = 'Nothing to undo';
const NO_WINDOW = 'Open a browser window first, then undo again.';

const isPrivateTab = tab => Boolean(tab?.incognito);

export function createUndoService(api, {
  newId = () => crypto.randomUUID(),
  beforeOpen = async () => {},
  firefox = String(api.runtime.getURL('')).startsWith('moz-extension:'),
  caches = globalThis.caches,
} = {}) {
  const store = createSessionStore(api, {
    namespace: 'undo',
    normalKey: 'undo.normal',
    privateKey: 'undo.private',
    caches,
  });
  const queue = serial(); // every read-modify-write of the saved batches

  async function windowsOf(isPrivate) {
    const windows = await api.windows.getAll();
    return windows.filter(window => Boolean(window.incognito) === isPrivate);
  }

  async function load(isPrivate) {
    const batches = await store.read(isPrivate);
    return Array.isArray(batches) ? batches : [];
  }

  const save = (isPrivate, batches) => store.write(isPrivate, batches.length ? batches : undefined);

  async function readGroups(tabs) {
    const groups = {};
    if (typeof api.tabGroups?.get !== 'function') return groups;
    for (const groupId of new Set(tabs.map(tab => tab.groupId))) {
      if (!Number.isInteger(groupId) || groupId < 0) continue;
      try {
        const { title, color, collapsed } = await api.tabGroups.get(groupId);
        groups[groupId] = { title, color, collapsed };
      } catch { /* the tabs come back without the group's name */ }
    }
    return groups;
  }

  /**
   * Call before closing tabs, with every tab that might close. Returns
   * commit(closedIds), to call once they have closed; it resolves to
   * { id, count } when they can be undone. Neither step can fail a close.
   */
  async function begin(tabIds, isPrivate, { source } = {}) {
    let before = [];
    let groups = {};
    try {
      const wanted = new Set(tabIds);
      before = (await api.tabs.query({})).filter(tab => wanted.has(tab.id) && isPrivateTab(tab) === isPrivate);
      groups = await readGroups(before);
    } catch { /* keep what was read */ }
    return async closedIds => {
      try {
        const ids = new Set(closedIds);
        const closed = before.filter(tab => ids.has(tab.id));
        const batch = closed.length ? buildBatch({ id: newId(), closed, groups, source, firefox }) : null;
        if (!batch) return null;
        return await queue(async () => {
          const batches = addBatch(await load(isPrivate), batch);
          await save(isPrivate, batches);
          return batches.includes(batch) ? { id: batch.id, count: batch.tabs.length, isPrivate } : null;
        });
      } catch {
        return null;
      }
    };
  }

  /** What undo would bring back now: { id, count, source? }, or null. */
  async function peek(isPrivate) {
    const batch = (await load(isPrivate)).at(-1);
    if (!batch) return null;
    return { id: batch.id, count: batch.tabs.length, ...(batch.source ? { source: batch.source } : {}) };
  }

  async function regroup(batch, created) {
    if (typeof api.tabs.group !== 'function') return false;
    const byGroup = new Map();
    for (const { tab, id } of created) {
      if (tab.groupId === undefined) continue;
      const key = `${tab.windowId}|${tab.groupId}`;
      if (!byGroup.has(key)) byGroup.set(key, { groupId: tab.groupId, windowId: tab.windowId, tabIds: [] });
      byGroup.get(key).tabIds.push(id);
    }
    if (!byGroup.size) return false;
    const live = await api.tabs.query({});
    let rebuiltWithoutMeta = false;
    for (const { groupId, windowId, tabIds } of byGroup.values()) {
      try {
        if (live.some(tab => tab.groupId === groupId && tab.windowId === windowId)) {
          await api.tabs.group({ groupId, tabIds });
          continue;
        }
        const newId = await api.tabs.group({ tabIds, createProperties: { windowId } });
        const meta = batch.groups?.[groupId];
        if (meta && typeof api.tabGroups?.update === 'function') await api.tabGroups.update(newId, meta);
        else rebuiltWithoutMeta = true;
      } catch { /* the reopened tabs stay, ungrouped */ }
    }
    return rebuiltWithoutMeta;
  }

  /**
   * Reopens one close: the newest, or the one named by batchId. The batch is
   * removed before anything opens, so a repeated click cannot open it twice.
   */
  function undo({ isPrivate, batchId, windowId }) {
    return queue(async () => {
      const batches = await load(isPrivate);
      const batch = batchId === undefined ? batches.at(-1) : batches.find(entry => entry.id === batchId);
      if (!batch) return { message: NOTHING_TO_UNDO };

      const windows = (await windowsOf(isPrivate)).filter(window => window.type === undefined || window.type === 'normal');
      const target = windows.find(window => window.id === windowId) ?? windows.find(window => window.focused) ?? windows[0];
      if (!target) throw new Error(NO_WINDOW);
      const plan = planReopen(batch, {
        openTabIds: (await api.tabs.query({})).map(tab => tab.id),
        windowIds: windows.map(window => window.id),
        fallbackWindowId: target.id,
      });
      await save(isPrivate, batches.filter(entry => entry !== batch));

      const created = [];
      let failed = batch.lost ?? 0;
      for (const tab of plan) {
        try {
          // Duplicate prevention must not close the copy the user asked for.
          if (isWebUrl(tab.url)) await Promise.resolve(beforeOpen(tab.url, isPrivate)).catch(() => {});
          created.push({ tab, id: (await api.tabs.create(createProperties(tab, { firefox }))).id });
        } catch {
          failed++;
        }
      }
      const rebuiltWithoutMeta = await regroup(batch, created).catch(() => false);
      return { message: reopenMessage(created.length, failed, { groupAccessHint: rebuiltWithoutMeta && lacksGroupAccess(api) }) };
    });
  }

  /** Firefox: forgets closed private tabs when the last private window closes. */
  function install() {
    store.onPrivateSessionEnd(() => queue(async () => {
      if ((await load(true)).length) await save(true, []);
    }));
  }

  return { install, begin, peek, undo };
}

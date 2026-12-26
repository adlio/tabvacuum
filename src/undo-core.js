// undo-core.js — Pure rules for undoing a close (R16). No browser calls.
import { GROUP_ACCESS_HINT, isWebUrl } from './utils.js';

export const MAX_BATCHES = 25;
// Bounds on what is kept, in characters. storage.session holds 10 MB in Chrome.
export const MAX_URL_CHARS = 64 * 1024;
export const MAX_STORE_CHARS = 2 * 1024 * 1024;
export const UNDO_SOURCES = new Set(['duplicates', 'blanks', 'stale', 'search']);

const UNDO_LABELS = {
  duplicates: 'Undo closing duplicates',
  blanks: 'Undo closing blank tabs',
  stale: 'Undo closing stale tabs',
  search: 'Undo closing from Search',
};

export function undoLabel(source) {
  return UNDO_LABELS[source] ?? 'Undo last close';
}

// Firefox pages that tabs.create opens only by leaving the URL out.
const FIREFOX_NEW_TAB = /^about:(newtab|home|privatebrowsing)\b/i;
// Firefox refuses every other URL of these kinds to extensions.
const FIREFOX_REFUSED = /^(about|chrome|data|file|javascript|resource|view-source):/i;

const inContainer = tab => Boolean(tab.cookieStoreId) && !['firefox-default', 'firefox-private'].includes(tab.cookieStoreId);
const tabs = count => `${count} tab${count === 1 ? '' : 's'}`;

/** Can an extension open this tab again, in the same place, without more permissions? */
export function canReopen(tab, { firefox = false } = {}) {
  const url = tab?.url;
  if (typeof url !== 'string' || !url || url.length > MAX_URL_CHARS) return false;
  // Opening in a container needs the `cookies` permission. Opening the page
  // outside its container would use the wrong sign-in, so it is left alone.
  if (inContainer(tab)) return false;
  if (!firefox) return !/^javascript:/i.test(url);
  return url === 'about:blank' || FIREFOX_NEW_TAB.test(url) || !FIREFOX_REFUSED.test(url);
}

/**
 * The record of one close, or null when nothing in it can be reopened.
 * `closed` holds the tabs as they were before the first of them closed, so
 * every index is an original position.
 */
export function buildBatch({ id, closed, groups = {}, source, firefox = false }) {
  const kept = closed.filter(tab => canReopen(tab, { firefox }));
  if (!kept.length) return null;
  const groupIds = new Set(kept.map(tab => tab.groupId).filter(groupId => Number.isInteger(groupId) && groupId >= 0));
  return {
    id,
    ...(UNDO_SOURCES.has(source) ? { source } : {}),
    lost: closed.length - kept.length,
    groups: Object.fromEntries([...groupIds].filter(groupId => groups[groupId]).map(groupId => [groupId, groups[groupId]])),
    tabs: kept.map(tab => ({
      id: tab.id, url: tab.url, title: String(tab.title ?? '').slice(0, 300),
      windowId: tab.windowId, index: tab.index, pinned: tab.pinned === true,
      ...(groupIds.has(tab.groupId) ? { groupId: tab.groupId } : {}),
    })),
  };
}

/** Adds the newest batch last and drops the oldest past the limits. */
export function addBatch(batches, batch) {
  const next = [...batches, batch].slice(-MAX_BATCHES);
  while (next.length && JSON.stringify(next).length > MAX_STORE_CHARS) next.shift();
  return next;
}

/**
 * The tabs to open, in order. Opening them by ascending original index puts
 * each one back where it was. A tab whose window is gone goes to the end of
 * `fallbackWindowId`. A tab that never really closed is left out.
 */
export function planReopen(batch, { openTabIds = [], windowIds = [], fallbackWindowId }) {
  const open = new Set(openTabIds);
  const windows = new Set(windowIds);
  return batch.tabs
    .filter(tab => !open.has(tab.id))
    .sort((a, b) => a.windowId - b.windowId || a.index - b.index)
    .map(tab => (windows.has(tab.windowId) ? tab : { ...tab, windowId: fallbackWindowId, index: undefined }));
}

/** tabs.create arguments for one planned tab. */
export function createProperties(tab, { firefox = false } = {}) {
  const properties = { windowId: tab.windowId, active: false };
  if (!(firefox && FIREFOX_NEW_TAB.test(tab.url))) properties.url = tab.url;
  if (Number.isInteger(tab.index)) properties.index = tab.index;
  if (tab.pinned) properties.pinned = true;
  // Firefox can bring a page back asleep, so a large undo does not load every
  // page at once. It refuses that for pinned tabs, and Chrome has no such option.
  else if (firefox && isWebUrl(tab.url)) Object.assign(properties, { discarded: true, title: tab.title });
  return properties;
}

export function reopenMessage(reopened, failed, { groupAccessHint = false } = {}) {
  if (!reopened && !failed) return 'Those tabs are already open';
  const rest = "Try your browser's Reopen Closed Tab command.";
  let message;
  if (!reopened) message = `Could not reopen ${tabs(failed)}. ${rest}`;
  else message = failed ? `Reopened ${tabs(reopened)}. ${tabs(failed)} could not be reopened. ${rest}` : `Reopened ${tabs(reopened)}`;
  if (!groupAccessHint || !reopened) return message;
  return `${message.replace(/\.$/, '')}. ${GROUP_ACCESS_HINT}`;
}

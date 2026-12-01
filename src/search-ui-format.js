// search-ui-format.js — Pure formatting, sanitization, and structural comparison
// helpers for the search command palette (R11, R12, R15). No DOM or browser APIs.

const MAX_LISTED_SKIPS = 3;

export const isContext = value => Boolean(value) && typeof value === 'object' && !value.error && Array.isArray(value.tabs);
export const plural = (count, word) => `${count} ${count === 1 ? word : `${word}s`}`;
export const andList = list => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] ?? '');
export const idList = value => Array.isArray(value) ? value.filter(Number.isInteger) : [];
export const tabLabel = tab => tab.title || tab.url || 'Untitled tab';
export const isTab = result => Boolean(result) && (result.kind ?? 'tab') === 'tab';
export const whole = value => Number.isInteger(value) && value >= 0 ? value : 0;
export const noExtras = () => ({ query: '', bookmarks: [], history: [], content: [], coverage: {}, counts: { bookmarks: null, history: null } });

export function initial(tab) {
  let host = '';
  try { host = new URL(tab.url).hostname.replace(/^www\./, ''); } catch { /* Not a URL. */ }
  const [char] = [...(host || tab.title || '')];
  return char && /\p{L}/u.test(char) ? char.toUpperCase() : '';
}

// Only picks help wording, so a coarse, non-sensitive guess is enough.
export function guessMac(navigator) {
  const platform = navigator?.userAgentData?.platform || navigator?.platform || '';
  return /mac|iphone|ipad/i.test(platform);
}

// Backend replies are untrusted in shape: keep only well-formed entries for
// the sources that were asked for. A failed request reads as unavailable.
export function acceptSources(response, wanted, query) {
  const ok = Boolean(response) && typeof response === 'object' && !response.error;
  const coverage = ok && response.coverage && typeof response.coverage === 'object' ? response.coverage : {};
  const state = name => !wanted[name] ? { state: 'off' } : ok && coverage[name] && typeof coverage[name] === 'object' ? coverage[name] : { state: 'error' };
  const bookmarks = wanted.bookmarks && ok && state('bookmarks').state === 'ready' && Array.isArray(response.bookmarks) ? response.bookmarks
    .filter(item => typeof item?.url === 'string' && item.url && (typeof item.id === 'string' || Number.isInteger(item.id)))
    .map(item => ({ id: String(item.id), url: item.url, title: typeof item.title === 'string' ? item.title : '',
      path: typeof item.path === 'string' ? item.path : '', folders: Number.isInteger(item.folders) ? item.folders : 0 })) : [];
  const raw = ok && response.counts && typeof response.counts === 'object' ? response.counts : {};
  const count = value => (value && Number.isInteger(value.count) && value.count >= 0 ? value : null);
  const marks = count(raw.bookmarks);
  const visits = count(raw.history);
  const counts = {
    bookmarks: marks && { count: marks.count, limited: marks.limited === true },
    history: visits && { count: visits.count, limited: visits.limited === true,
      withBookmarks: Number.isInteger(visits.withBookmarks) && visits.withBookmarks >= 0 ? visits.withBookmarks : visits.count },
  };
  const history = wanted.history && ok && Array.isArray(response.history) ? response.history
    .filter(item => typeof item?.url === 'string' && item.url)
    .map(item => ({ url: item.url, title: typeof item.title === 'string' ? item.title : '', lastVisitTime: item.lastVisitTime })) : [];
  // Without website access no snippet survives, whatever else the reply holds.
  const content = wanted.content && ok && state('content').state !== 'permission' && Array.isArray(response.content) ? response.content
    .filter(item => Number.isInteger(item?.tabId) && typeof item.snippet === 'string')
    .map(item => ({ tabId: item.tabId, url: typeof item.url === 'string' ? item.url : '', snippet: item.snippet })) : [];
  return { query, bookmarks, history, content, counts,
    coverage: { bookmarks: state('bookmarks'), history: state('history'), content: state('content') } };
}

export function bookmarkPhrase(coverage = {}) {
  if (coverage.state === 'permission') return 'Bookmarks: access needed';
  if (coverage.state === 'error') return 'Bookmarks: unavailable';
  if (coverage.state === 'ready' && coverage.limited) return 'Bookmarks: best 50 matches';
  return '';
}

export function historyPhrase(coverage = {}) {
  if (coverage.state === 'private') return 'History: not searched in private windows';
  if (coverage.state === 'error') return 'History: unavailable';
  if (coverage.state === 'ready' && coverage.limited) return 'History: latest 100 matches';
  return '';
}

export function contentPhrase(coverage = {}) {
  if (coverage.state === 'permission') return 'Contents: website access needed';
  if (coverage.state === 'error') return 'Contents: unavailable';
  if (coverage.state !== 'ready') return '';
  const parts = [`Contents: ${whole(coverage.searched)} of ${plural(whole(coverage.total), 'tab')} searched`, 'Main pages only'];
  const skipped = whole(coverage.skipped);
  const truncated = whole(coverage.truncated);
  if (skipped) parts.push(`${skipped} skipped`);
  if (truncated) parts.push(`${plural(truncated, 'long page')} partly searched`);
  return parts.join(' · ');
}

export function describeClose(tabIds, response, titles) {
  const closed = idList(response.closedIds).length;
  const skipped = Array.isArray(response.skipped) ? response.skipped.filter(s => Number.isInteger(s?.tabId)) : [];
  const failed = idList(response.failedIds).length;
  if (!skipped.length && !failed) return `Closed ${plural(closed, 'tab')}.`;
  const parts = [`Closed ${closed} of ${plural(tabIds.length, 'tab')}.`];
  if (skipped.length) {
    const reasons = { pinned: 'pinned tab', audible: 'playing audio', 'last-tab': 'last tab in its window',
      unavailable: 'no longer in this search', changed: 'changed while closing' };
    const named = skipped.slice(0, MAX_LISTED_SKIPS).map(({ tabId, reason }) =>
      `${titles.get(tabId) ?? 'A tab'} (${reasons[reason] || 'could not be closed'})`);
    const more = skipped.length - named.length;
    parts.push(`Skipped ${skipped.length}: ${named.join(', ')}${more ? `, and ${more} more` : ''}.`);
  }
  if (failed) parts.push(`${plural(failed, 'tab')} could not be closed.`);
  return parts.join(' ');
}

function samePrimitiveArray(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** True when open tabs have the same content-searchable fields (ignoring focus times). */
export function sameContentTabs(a, b) {
  if (!a || !b || a.tabs.length !== b.tabs.length) return false;
  for (let i = 0; i < a.tabs.length; i++) {
    const left = a.tabs[i];
    const right = b.tabs[i];
    if (left.id !== right.id || left.url !== right.url || left.title !== right.title ||
        left.status !== right.status || left.discarded !== right.discarded) {
      return false;
    }
  }
  return true;
}

/** Structural equality for normalized search contexts (avoids JSON.stringify per poll). */
export function sameContext(a, b) {
  if (!a || !b) return false;
  if (a.windowId !== b.windowId || a.currentTabId !== b.currentTabId ||
      a.incognito !== b.incognito || a.contentPermission !== b.contentPermission ||
      a.bookmarkPermission !== b.bookmarkPermission) {
    return false;
  }
  if (Boolean(a.defaultSources?.tabs) !== Boolean(b.defaultSources?.tabs) ||
      Boolean(a.defaultSources?.bookmarks) !== Boolean(b.defaultSources?.bookmarks) ||
      Boolean(a.defaultSources?.history) !== Boolean(b.defaultSources?.history)) {
    return false;
  }
  if (!samePrimitiveArray(a.bookmarked, b.bookmarked) || !samePrimitiveArray(a.hints.tipsShown, b.hints.tipsShown)) {
    return false;
  }
  const pa = a.pinnedFilter ?? null;
  const pb = b.pinnedFilter ?? null;
  if (Boolean(pa) !== Boolean(pb)) return false;
  if (pa && (pa.query !== pb.query ||
      Boolean(pa.sources?.tabs) !== Boolean(pb.sources?.tabs) ||
      Boolean(pa.sources?.bookmarks) !== Boolean(pb.sources?.bookmarks) ||
      Boolean(pa.sources?.history) !== Boolean(pb.sources?.history) ||
      Boolean(pa.sources?.content) !== Boolean(pb.sources?.content))) {
    return false;
  }
  if (a.tabs.length !== b.tabs.length) return false;
  for (let i = 0; i < a.tabs.length; i++) {
    const left = a.tabs[i];
    const right = b.tabs[i];
    if (left.id !== right.id || left.windowId !== right.windowId || left.title !== right.title ||
        left.url !== right.url || left.lastAccessed !== right.lastAccessed ||
        left.status !== right.status || left.discarded !== right.discarded ||
        left.groupId !== right.groupId || left.groupTitle !== right.groupTitle || left.groupColor !== right.groupColor) {
      return false;
    }
  }
  return true;
}

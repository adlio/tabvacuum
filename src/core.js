// core.js — Pure functions for TabVacuum bulk actions (R1-R3, R5, R7).
// Duplicate-tab prevention (R14) lives in duplicate-core.js.
import { dupeContextKey, normalizeUrl, parseCustomMatchers, validateDuplicateSettings } from './duplicate-core.js';

export const BLANK_NEW_TAB_URLS = [
  'about:blank',
  'about:newtab',
  'about:home',
  'chrome://newtab/',
  'chrome://new-tab-page/',
  'edge://newtab/',
];

export const BLANK_WELCOME_URLS = [
  'about:welcome',
  'about:privatebrowsing',
  'chrome://welcome/',
];

export const SORT_CRITERIA = Object.freeze(['site', 'url', 'title', 'lastAccessed', 'visitCount', 'frecency']);
export const SORT_DIRECTIONS = Object.freeze(['asc', 'desc']);
export const SORT_SHORTCUT_MODES = Object.freeze(['sort', 'menu']);
export const SEARCH_SCOPES = Object.freeze(['all', 'current']);
const BLANK_CUSTOM_MAX = 200;
const BLANK_CUSTOM_LINE_MAX = 2000;

const GENERAL_BOOLEAN_KEYS = [
  'ignoreFragments',
  'ignoreQueryParams',
  'blankNewTab',
  'blankWelcome',
  'blankSearchEngines',
];

// Matches search engine homepages but not search results or subpages.
// After the domain, allows only optional "/" then optional query/fragment params.
// Negative lookahead excludes URLs with search query params (q=, p=, wd=, etc.)
// so google.com/?gws_rd=ssl matches but google.com/?q=test does not.
export const SEARCH_ENGINE_HOMEPAGE_RE = new RegExp(
  '^https?://(' +
    'www\\.google\\.[a-z]{2,3}(?:\\.[a-z]{2})?' +
    '|www\\.bing\\.com' +
    '|duckduckgo\\.com' +
    '|search\\.yahoo\\.com' +
    '|www\\.baidu\\.com' +
    '|yandex\\.[a-z]{2,3}' +
    '|www\\.naver\\.com' +
    '|www\\.startpage\\.com' +
    '|www\\.ecosia\\.org' +
    '|search\\.brave\\.com' +
    '|www\\.qwant\\.com' +
  ')/?(?:[?#](?!(?:q|p|wd|text|query|search_query)=)(?!.*&(?:q|p|wd|text|query|search_query)=).*)?$'
);

/** Validates general and duplicate-prevention settings from a settings message. */
export function validateGeneralSettings(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null;
  const dupeError = validateDuplicateSettings(patch);
  if (dupeError) return dupeError;
  if ('searchScope' in patch && !SEARCH_SCOPES.includes(patch.searchScope)) {
    return 'Unknown search scope.';
  }
  if ('lastSortCriteria' in patch && !SORT_CRITERIA.includes(patch.lastSortCriteria)) {
    return 'Unknown sort criteria.';
  }
  if ('lastSortDirection' in patch && !SORT_DIRECTIONS.includes(patch.lastSortDirection)) {
    return 'Unknown sort direction.';
  }
  if ('sortShortcutMode' in patch && !SORT_SHORTCUT_MODES.includes(patch.sortShortcutMode)) {
    return 'Unknown sort shortcut mode.';
  }
  for (const key of GENERAL_BOOLEAN_KEYS) {
    if (key in patch && typeof patch[key] !== 'boolean') {
      return `${key} must be true or false.`;
    }
  }
  if ('blankCustomUrls' in patch) {
    const list = patch.blankCustomUrls;
    if (!Array.isArray(list) || list.length > BLANK_CUSTOM_MAX ||
        !list.every(l => typeof l === 'string' && l.length <= BLANK_CUSTOM_LINE_MAX)) {
      return `Additional URLs take up to ${BLANK_CUSTOM_MAX} lines.`;
    }
  }
  return null;
}

export function isBlankTab(url, settings, customMatchers) {
  if (settings.blankNewTab && BLANK_NEW_TAB_URLS.includes(url)) return true;
  if (settings.blankWelcome && BLANK_WELCOME_URLS.includes(url)) return true;
  if (settings.blankSearchEngines && SEARCH_ENGINE_HOMEPAGE_RE.test(url)) return true;

  if (customMatchers) {
    for (const matcher of customMatchers) {
      if (typeof matcher === 'string') {
        if (url === matcher) return true;
      } else if (matcher.test(url)) {
        return true;
      }
    }
  }

  return false;
}

export function findBlankTabs(tabs, settings) {
  const customMatchers = parseCustomMatchers(settings.blankCustomUrls);
  const toClose = filterClosableTabs(tabs, settings, tab =>
    isBlankTab(tab.url, settings, customMatchers)
  );

  const count = toClose.length;
  const message = count > 0
    ? `Closed ${count} blank tab${count === 1 ? '' : 's'}`
    : 'No blank tabs found';

  return { toClose, message };
}

export function isProtected(tab, settings) {
  return (
    tab.active ||
    (tab.pinned && settings.skipPinned) ||
    (tab.audible && settings.skipAudible)
  );
}

// Track remaining tabs per window in O(N) to never close the last tab in any window (R7.1).
function filterClosableTabs(tabs, settings, shouldClose) {
  const remainingByWindow = new Map();
  for (const tab of tabs) {
    remainingByWindow.set(tab.windowId, (remainingByWindow.get(tab.windowId) || 0) + 1);
  }

  const toClose = [];
  for (const tab of tabs) {
    if (isProtected(tab, settings)) continue;
    if (!shouldClose(tab)) continue;

    const remaining = remainingByWindow.get(tab.windowId) || 0;
    if (remaining <= 1) continue;

    remainingByWindow.set(tab.windowId, remaining - 1);
    toClose.push(tab.id);
  }

  return toClose;
}

export function findDuplicates(tabs, settings) {
  const groupedByUrl = new Map();

  for (const tab of tabs) {
    // Partition by privacy context and Firefox container so normal/private or
    // separate container tabs are never treated as duplicates of one another.
    const key = `${dupeContextKey(tab)}|${normalizeUrl(tab.url, settings)}`;
    const group = groupedByUrl.get(key) || [];
    group.push(tab);
    groupedByUrl.set(key, group);
  }

  // Build candidate set: tabs that are duplicates and should be closed
  const duplicateIds = new Set();

  for (const group of groupedByUrl.values()) {
    if (group.length < 2) continue;

    const protectedTabs = group.filter(tab => isProtected(tab, settings));
    const unprotectedTabs = group.filter(tab => !isProtected(tab, settings));

    if (unprotectedTabs.length === 0) continue;

    if (protectedTabs.length > 0) {
      // Close all unprotected duplicates when protected tabs exist
      for (const tab of unprotectedTabs) duplicateIds.add(tab.id);
    } else {
      // Keep first unprotected tab, close the rest
      for (const tab of unprotectedTabs.slice(1)) duplicateIds.add(tab.id);
    }
  }

  // Apply last-tab-in-window safety via filterClosableTabs (R7.1)
  const toClose = filterClosableTabs(tabs, settings, tab => duplicateIds.has(tab.id));

  const count = toClose.length;
  const message = count > 0
    ? `Closed ${count} duplicate tab${count === 1 ? '' : 's'}`
    : 'No duplicate tabs found';

  return { toClose, message };
}

const hasGroup = tab => Number.isInteger(tab?.groupId) && tab.groupId >= 0;

/**
 * Domain-normalized key for URL sorting: strips http(s):// and a leading www.
 * on the host (lowercased) so http://, https://, and www. tabs from the same
 * site sort together while preserving path, query and fragment.
 */
export function sortUrlKey(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      const port = parsed.port ? `:${parsed.port}` : '';
      return `${host}${port}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch { /* fall through to lowercase string */ }
  return url.toLowerCase();
}

/**
 * The site a web page belongs to: its full hostname, lowercased, with www. and
 * the naked domain treated as one. Empty for anything that isn't http(s).
 */
export function siteHost(url) {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol === 'http:' || protocol === 'https:') return hostname.toLowerCase().replace(/^www\./, '');
  } catch { /* not a URL */ }
  return '';
}

// Second-level names that country domains sell addresses under, as in bbc.co.uk.
// An approximation of the public suffix list: a miss only changes which sites
// are neighbors in a sort, never which tabs count as the same site.
const COUNTRY_SECOND_LEVELS = new Set([
  'ac', 'co', 'com', 'edu', 'go', 'gob', 'gouv', 'gov', 'ltd', 'mil', 'ne', 'net', 'nom', 'or', 'org', 'plc', 'sch',
]);

/**
 * Splits a site into its main domain and its subdomain, so subdomains of one
 * domain sort next to each other. The subdomain reads right to left, keeping
 * a.docs.example.com beside docs.example.com.
 */
function siteSortKey(url) {
  const host = siteHost(url);
  const labels = host.split('.');
  // IP addresses have no subdomains.
  if (host.startsWith('[') || /^[\d.]+$/.test(host)) return { domain: host, subdomain: '' };
  const country = labels.length > 2 && labels.at(-1).length === 2 && COUNTRY_SECOND_LEVELS.has(labels.at(-2));
  const size = country ? 3 : 2;
  return { domain: labels.slice(-size).join('.'), subdomain: labels.slice(0, -size).reverse().join('.') };
}

/**
 * Plans tab groups by site for one window (R17). Only loose tabs move: pinned
 * tabs and existing groups stay as they are, except that a loose tab joins a
 * group already named exactly after its site. `existing` is that window's
 * groups as [{ id, title }]. Each planned group has `groupId` (join) or not (create).
 */
export function planSiteGroups(tabs, existing = []) {
  const tabIdsBySite = new Map();
  for (const tab of tabs) {
    const site = !tab.pinned && !hasGroup(tab) && siteHost(tab.url);
    if (!site) continue;
    if (!tabIdsBySite.has(site)) tabIdsBySite.set(site, []);
    tabIdsBySite.get(site).push(tab.id);
  }
  const groups = [];
  for (const [site, tabIds] of tabIdsBySite) {
    const groupId = existing.find(group => group.title === site)?.id;
    if (groupId !== undefined) groups.push({ site, tabIds, groupId });
    else if (tabIds.length > 1) groups.push({ site, tabIds });
  }
  return groups;
}

export function siteGroupsMessage(groups) {
  const tabs = groups.reduce((sum, group) => sum + group.tabIds.length, 0);
  if (!tabs) return 'No tabs to group by site';
  return `Grouped ${tabs} tab${tabs === 1 ? '' : 's'} by site (${groups.length} group${groups.length === 1 ? '' : 's'})`;
}

export function planMerge(windows, targetWindowId) {
  const targetWindow = windows.find(w => w.id === targetWindowId);
  if (!targetWindow) {
    return { moves: [], emptyWindowIds: [], pinnedTabIds: [], sourceGroups: [], message: 'Target window not found' };
  }

  const sourceWindows = windows.filter(w => w.id !== targetWindowId);
  if (sourceWindows.length === 0) {
    return { moves: [], emptyWindowIds: [], pinnedTabIds: [], sourceGroups: [], message: 'Only one window open' };
  }

  const moves = [];
  const emptyWindowIds = [];
  const pinnedTabIds = [];
  const sourceGroups = [];
  let totalMoved = 0;

  // Collect pinned and unpinned tabs separately from source windows
  for (const sourceWindow of sourceWindows) {
    const pinned = sourceWindow.tabs.filter(tab => tab.pinned);
    const unpinned = sourceWindow.tabs.filter(tab => !tab.pinned);

    if (pinned.length > 0) {
      const ids = pinned.map(tab => tab.id);
      moves.push({ tabIds: ids, windowId: targetWindowId, index: 0 });
      pinnedTabIds.push(...ids);
      totalMoved += ids.length;
    }

    if (unpinned.length > 0) {
      const ids = unpinned.map(tab => tab.id);
      moves.push({ tabIds: ids, windowId: targetWindowId, index: -1 });
      totalMoved += ids.length;

      // Record tab groups from the source window so they can be recreated after moving.
      const groupsById = new Map();
      for (const tab of unpinned) {
        if (!hasGroup(tab)) continue;
        let tabIds = groupsById.get(tab.groupId);
        if (!tabIds) { tabIds = []; groupsById.set(tab.groupId, tabIds); }
        tabIds.push(tab.id);
      }
      for (const [groupId, tabIds] of groupsById) {
        sourceGroups.push({ sourceWindowId: sourceWindow.id, groupId, tabIds });
      }
    }

    emptyWindowIds.push(sourceWindow.id);
  }

  const totalWindows = sourceWindows.length + 1;
  const totalTabs = targetWindow.tabs.length + totalMoved;
  const message = `Merged ${totalWindows} windows (${totalTabs} tabs)`;

  return { moves, emptyWindowIds, pinnedTabIds, sourceGroups, message };
}

export function computeFrecency(visitCount, lastVisitTime, now) {
  if (!visitCount || !lastVisitTime) return 0;
  const ageMs = now - lastVisitTime;
  const ageHours = ageMs / (1000 * 60 * 60);

  let recency;
  if (ageHours < 24) recency = 1.0;
  else if (ageHours < 24 * 7) recency = 0.7;
  else if (ageHours < 24 * 30) recency = 0.4;
  else recency = 0.1;

  return visitCount * recency;
}

export function planSort(tabs, criteria, direction) {
  const pinned = tabs.filter(tab => tab.pinned);
  const unpinned = tabs.filter(tab => !tab.pinned);

  const compareTabs = (a, b) => {
    let comparison = 0;

    if (criteria === 'site') {
      const [siteA, siteB] = [siteSortKey(a.url), siteSortKey(b.url)];
      // Tabs that aren't web pages have no site and go last in either direction.
      if (!siteA.domain !== !siteB.domain) return siteA.domain ? -1 : 1;
      comparison = siteA.domain.localeCompare(siteB.domain) ||
        siteA.subdomain.localeCompare(siteB.subdomain) ||
        (a.title || '').localeCompare(b.title || '') ||
        sortUrlKey(a.url).localeCompare(sortUrlKey(b.url));
    } else if (criteria === 'url') {
      comparison = sortUrlKey(a.url).localeCompare(sortUrlKey(b.url)) ||
        (a.url || '').localeCompare(b.url || '');
    } else if (criteria === 'title') {
      comparison = (a.title || '').localeCompare(b.title || '');
    } else if (criteria === 'lastAccessed') {
      comparison = (a.lastAccessed || 0) - (b.lastAccessed || 0);
    } else if (criteria === 'visitCount') {
      comparison = (a.visitCount || 0) - (b.visitCount || 0);
    } else if (criteria === 'frecency') {
      comparison = (a.frecency || 0) - (b.frecency || 0);
    }

    return direction === 'desc' ? -comparison : comparison;
  };

  // Keep grouped tabs contiguous: sort each tab group internally, then sort
  // groups and ungrouped tabs together using each group's first sorted tab.
  const units = [];
  const groupUnits = new Map();
  for (const tab of unpinned) {
    if (hasGroup(tab)) {
      let unit = groupUnits.get(tab.groupId);
      if (!unit) {
        unit = { groupId: tab.groupId, tabs: [] };
        groupUnits.set(tab.groupId, unit);
        units.push(unit);
      }
      unit.tabs.push(tab);
    } else {
      units.push({ groupId: null, tabs: [tab] });
    }
  }
  for (const unit of units) {
    if (unit.tabs.length > 1) unit.tabs.sort(compareTabs);
  }
  units.sort((a, b) => compareTabs(a.tabs[0], b.tabs[0]));

  const sorted = units.flatMap(unit => unit.tabs);
  const startIndex = pinned.length;
  const moves = sorted.map((tab, index) => ({
    tabId: tab.id,
    index: startIndex + index,
  }));
  const groups = units
    .filter(unit => unit.groupId !== null)
    .map(unit => ({ groupId: unit.groupId, tabIds: unit.tabs.map(t => t.id) }));

  const criteriaLabels = {
    site: 'site, then title',
    url: 'URL',
    title: 'title',
    lastAccessed: 'last accessed',
    visitCount: 'visit count',
    frecency: 'frecency',
  };

  const count = unpinned.length;
  const label = criteriaLabels[criteria] || criteria;
  const message = `Sorted ${count} tab${count === 1 ? '' : 's'} by ${label}`;

  return { moves, groups, message };
}

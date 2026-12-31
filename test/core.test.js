import { describe, it, expect } from 'vitest';
import {
  isProtected,
  findDuplicates,
  planMerge,
  planSort,
  sortUrlKey,
  siteHost,
  planSiteGroups,
  siteGroupsMessage,
  validateGeneralSettings,
  findBlankTabs,
  isBlankTab,
  computeFrecency,
  BLANK_NEW_TAB_URLS,
  BLANK_WELCOME_URLS,
} from '../src/core.js';
import { normalizeUrl, parseCustomMatchers } from '../src/duplicate-core.js';

// ---------------------------------------------------------------------------
// normalizeUrl
// ---------------------------------------------------------------------------
describe('normalizeUrl', () => {
  const defaultSettings = { ignoreFragments: false, ignoreQueryParams: false };

  it('passes through a basic URL unchanged', () => {
    const result = normalizeUrl('https://example.com/page', defaultSettings);
    expect(result).toBe('https://example.com/page');
  });

  it('strips trailing slash', () => {
    const result = normalizeUrl('https://example.com/page/', defaultSettings);
    expect(result).toBe('https://example.com/page');
  });

  it('strips fragment when ignoreFragments is true', () => {
    const result = normalizeUrl('https://example.com/page#section', {
      ...defaultSettings,
      ignoreFragments: true,
    });
    expect(result).toBe('https://example.com/page');
  });

  it('keeps fragment when ignoreFragments is false', () => {
    const result = normalizeUrl('https://example.com/page#section', {
      ...defaultSettings,
      ignoreFragments: false,
    });
    expect(result).toBe('https://example.com/page#section');
  });

  it('strips query params when ignoreQueryParams is true', () => {
    const result = normalizeUrl('https://example.com/page?foo=bar', {
      ...defaultSettings,
      ignoreQueryParams: true,
    });
    expect(result).toBe('https://example.com/page');
  });

  it('keeps query params when ignoreQueryParams is false', () => {
    const result = normalizeUrl('https://example.com/page?foo=bar', {
      ...defaultSettings,
      ignoreQueryParams: false,
    });
    expect(result).toBe('https://example.com/page?foo=bar');
  });

  it('handles invalid URLs gracefully', () => {
    const result = normalizeUrl('not-a-url', defaultSettings);
    expect(result).toBe('not-a-url');
  });

  it('normalizes root path trailing slash to /', () => {
    const result = normalizeUrl('https://example.com/', defaultSettings);
    expect(result).toBe('https://example.com/');
  });
});

// ---------------------------------------------------------------------------
// isProtected
// ---------------------------------------------------------------------------
describe('isProtected', () => {
  const defaultSettings = { skipPinned: true, skipAudible: true };

  it('active tab is protected', () => {
    const tab = { active: true, pinned: false, audible: false };
    expect(isProtected(tab, defaultSettings)).toBe(true);
  });

  it('pinned tab is protected when skipPinned is true', () => {
    const tab = { active: false, pinned: true, audible: false };
    expect(isProtected(tab, { ...defaultSettings, skipPinned: true })).toBe(true);
  });

  it('pinned tab is not protected when skipPinned is false', () => {
    const tab = { active: false, pinned: true, audible: false };
    expect(isProtected(tab, { ...defaultSettings, skipPinned: false })).toBe(false);
  });

  it('audible tab is protected when skipAudible is true', () => {
    const tab = { active: false, pinned: false, audible: true };
    expect(isProtected(tab, { ...defaultSettings, skipAudible: true })).toBe(true);
  });

  it('audible tab is not protected when skipAudible is false', () => {
    const tab = { active: false, pinned: false, audible: true };
    expect(isProtected(tab, { ...defaultSettings, skipAudible: false })).toBe(false);
  });

  it('normal tab is not protected', () => {
    const tab = { active: false, pinned: false, audible: false };
    expect(isProtected(tab, defaultSettings)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// findDuplicates
// ---------------------------------------------------------------------------
describe('findDuplicates', () => {
  const defaultSettings = {
    ignoreFragments: false,
    ignoreQueryParams: false,
    skipPinned: true,
    skipAudible: true,
  };

  it('closes newer duplicate', () => {
    const tabs = [
      { id: 1, url: 'https://example.com/page', active: false, pinned: false, audible: false },
      { id: 2, url: 'https://example.com/page', active: false, pinned: false, audible: false },
    ];
    const result = findDuplicates(tabs, defaultSettings);
    expect(result.toClose).toEqual([2]);
    expect(result.message).toBe('Closed 1 duplicate tab');
  });

  it('keeps active tab and closes other duplicate', () => {
    const tabs = [
      { id: 1, url: 'https://example.com/page', active: false, pinned: false, audible: false },
      { id: 2, url: 'https://example.com/page', active: true, pinned: false, audible: false },
    ];
    const result = findDuplicates(tabs, defaultSettings);
    // Active tab (id 2) is protected; close all unprotected (id 1)
    expect(result.toClose).toEqual([1]);
  });

  it('keeps pinned tab and closes unpinned duplicate', () => {
    const tabs = [
      { id: 1, url: 'https://example.com/page', active: false, pinned: true, audible: false },
      { id: 2, url: 'https://example.com/page', active: false, pinned: false, audible: false },
    ];
    const result = findDuplicates(tabs, defaultSettings);
    // Pinned tab (id 1) is protected; close all unprotected (id 2)
    expect(result.toClose).toEqual([2]);
  });

  it('returns empty when no duplicates found', () => {
    const tabs = [
      { id: 1, url: 'https://example.com/page1', active: false, pinned: false, audible: false },
      { id: 2, url: 'https://example.com/page2', active: false, pinned: false, audible: false },
    ];
    const result = findDuplicates(tabs, defaultSettings);
    expect(result.toClose).toEqual([]);
    expect(result.message).toBe('No duplicate tabs found');
  });

  it('handles multiple groups of duplicates', () => {
    const tabs = [
      { id: 1, url: 'https://example.com/a', active: false, pinned: false, audible: false },
      { id: 2, url: 'https://example.com/a', active: false, pinned: false, audible: false },
      { id: 3, url: 'https://example.com/b', active: false, pinned: false, audible: false },
      { id: 4, url: 'https://example.com/b', active: false, pinned: false, audible: false },
      { id: 5, url: 'https://example.com/b', active: false, pinned: false, audible: false },
    ];
    const result = findDuplicates(tabs, defaultSettings);
    expect(result.toClose).toEqual([2, 4, 5]);
    expect(result.message).toBe('Closed 3 duplicate tabs');
  });

  it('respects URL normalization settings', () => {
    const tabs = [
      { id: 1, url: 'https://example.com/page/', active: false, pinned: false, audible: false },
      { id: 2, url: 'https://example.com/page', active: false, pinned: false, audible: false },
    ];
    // Trailing slash normalization always happens
    const result = findDuplicates(tabs, defaultSettings);
    expect(result.toClose).toEqual([2]);
  });

  it('with ignoreFragments, treats URLs with different fragments as duplicates', () => {
    const tabs = [
      { id: 1, url: 'https://example.com/page#section1', active: false, pinned: false, audible: false },
      { id: 2, url: 'https://example.com/page#section2', active: false, pinned: false, audible: false },
    ];
    const result = findDuplicates(tabs, { ...defaultSettings, ignoreFragments: true });
    expect(result.toClose).toEqual([2]);
  });

  it('never deduplicates across normal vs private tabs or Firefox containers', () => {
    const tabs = [
      { id: 1, windowId: 1, url: 'https://example.com/page', active: false, pinned: false, audible: false, incognito: false, cookieStoreId: 'firefox-default' },
      { id: 2, windowId: 1, url: 'https://example.com/page', active: false, pinned: false, audible: false, incognito: false, cookieStoreId: 'firefox-container-1' },
      { id: 3, windowId: 2, url: 'https://example.com/page', active: false, pinned: false, audible: false, incognito: true },
      { id: 4, windowId: 2, url: 'https://example.com/page', active: false, pinned: false, audible: false, incognito: true },
    ];
    const result = findDuplicates(tabs, defaultSettings);
    expect(result.toClose).toEqual([4]);
  });
});

// ---------------------------------------------------------------------------
// planMerge
// ---------------------------------------------------------------------------
describe('planMerge', () => {
  it('merges tabs from multiple windows', () => {
    const windows = [
      { id: 1, tabs: [{ id: 10, pinned: false }, { id: 11, pinned: false }] },
      { id: 2, tabs: [{ id: 20, pinned: false }, { id: 21, pinned: false }] },
      { id: 3, tabs: [{ id: 30, pinned: false }] },
    ];
    const result = planMerge(windows, 1);
    expect(result.moves).toHaveLength(2);
    expect(result.moves[0]).toEqual({ tabIds: [20, 21], windowId: 1, index: -1 });
    expect(result.moves[1]).toEqual({ tabIds: [30], windowId: 1, index: -1 });
    expect(result.emptyWindowIds).toEqual([2, 3]);
    expect(result.pinnedTabIds).toEqual([]);
    expect(result.message).toContain('Merged 3 windows');
    expect(result.message).toContain('5 tabs');
  });

  it('single window returns no-op', () => {
    const windows = [{ id: 1, tabs: [{ id: 10, pinned: false }] }];
    const result = planMerge(windows, 1);
    expect(result.moves).toEqual([]);
    expect(result.emptyWindowIds).toEqual([]);
    expect(result.pinnedTabIds).toEqual([]);
    expect(result.message).toBe('Only one window open');
  });

  it('preserves tab order from source windows', () => {
    const windows = [
      { id: 1, tabs: [{ id: 10, pinned: false }] },
      { id: 2, tabs: [{ id: 20, pinned: false }, { id: 21, pinned: false }, { id: 22, pinned: false }] },
    ];
    const result = planMerge(windows, 1);
    expect(result.moves[0].tabIds).toEqual([20, 21, 22]);
  });

  it('returns correct emptyWindowIds', () => {
    const windows = [
      { id: 1, tabs: [{ id: 10, pinned: false }] },
      { id: 2, tabs: [{ id: 20, pinned: false }] },
      { id: 3, tabs: [{ id: 30, pinned: false }] },
    ];
    const result = planMerge(windows, 1);
    expect(result.emptyWindowIds).toEqual([2, 3]);
  });

  it('handles target window not found', () => {
    const windows = [{ id: 1, tabs: [{ id: 10, pinned: false }] }];
    const result = planMerge(windows, 999);
    expect(result.moves).toEqual([]);
    expect(result.pinnedTabIds).toEqual([]);
    expect(result.message).toBe('Target window not found');
  });

  it('separates pinned tabs from unpinned tabs in source windows', () => {
    const windows = [
      { id: 1, tabs: [{ id: 10, pinned: false }] },
      { id: 2, tabs: [
        { id: 20, pinned: true },
        { id: 21, pinned: true },
        { id: 22, pinned: false },
      ]},
    ];
    const result = planMerge(windows, 1);
    // Pinned tabs moved to index 0, unpinned appended at -1
    expect(result.moves).toHaveLength(2);
    expect(result.moves[0]).toEqual({ tabIds: [20, 21], windowId: 1, index: 0 });
    expect(result.moves[1]).toEqual({ tabIds: [22], windowId: 1, index: -1 });
  });

  it('returns pinned tab IDs in pinnedTabIds', () => {
    const windows = [
      { id: 1, tabs: [{ id: 10, pinned: false }] },
      { id: 2, tabs: [{ id: 20, pinned: true }, { id: 21, pinned: false }] },
      { id: 3, tabs: [{ id: 30, pinned: true }, { id: 31, pinned: true }] },
    ];
    const result = planMerge(windows, 1);
    expect(result.pinnedTabIds).toEqual([20, 30, 31]);
  });

  it('handles source window with only pinned tabs', () => {
    const windows = [
      { id: 1, tabs: [{ id: 10, pinned: false }] },
      { id: 2, tabs: [{ id: 20, pinned: true }, { id: 21, pinned: true }] },
    ];
    const result = planMerge(windows, 1);
    expect(result.moves).toHaveLength(1);
    expect(result.moves[0]).toEqual({ tabIds: [20, 21], windowId: 1, index: 0 });
    expect(result.pinnedTabIds).toEqual([20, 21]);
    expect(result.emptyWindowIds).toEqual([2]);
  });

  it('handles source window with only unpinned tabs', () => {
    const windows = [
      { id: 1, tabs: [{ id: 10, pinned: false }] },
      { id: 2, tabs: [{ id: 20, pinned: false }, { id: 21, pinned: false }] },
    ];
    const result = planMerge(windows, 1);
    expect(result.moves).toHaveLength(1);
    expect(result.moves[0]).toEqual({ tabIds: [20, 21], windowId: 1, index: -1 });
    expect(result.pinnedTabIds).toEqual([]);
  });

  it('moves pinned tabs to index 0 in target window', () => {
    const windows = [
      { id: 1, tabs: [{ id: 10, pinned: true }, { id: 11, pinned: false }, { id: 12, pinned: false }] },
      { id: 2, tabs: [{ id: 20, pinned: true }, { id: 21, pinned: false }] },
    ];
    const result = planMerge(windows, 1);
    const pinnedMove = result.moves.find(m => m.tabIds.includes(20));
    expect(pinnedMove.index).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// planSort
// ---------------------------------------------------------------------------
describe('planSort', () => {
  it('sorts by URL ascending', () => {
    const tabs = [
      { id: 1, url: 'https://c.com', title: 'C', pinned: false },
      { id: 2, url: 'https://a.com', title: 'A', pinned: false },
      { id: 3, url: 'https://b.com', title: 'B', pinned: false },
    ];
    const result = planSort(tabs, 'url', 'asc');
    expect(result.moves.map((m) => m.tabId)).toEqual([2, 3, 1]);
  });

  it('sorts by URL descending', () => {
    const tabs = [
      { id: 1, url: 'https://a.com', title: 'A', pinned: false },
      { id: 2, url: 'https://c.com', title: 'C', pinned: false },
      { id: 3, url: 'https://b.com', title: 'B', pinned: false },
    ];
    const result = planSort(tabs, 'url', 'desc');
    expect(result.moves.map((m) => m.tabId)).toEqual([2, 3, 1]);
  });

  it('sorts by title', () => {
    const tabs = [
      { id: 1, url: 'https://x.com', title: 'Zebra', pinned: false },
      { id: 2, url: 'https://y.com', title: 'Apple', pinned: false },
      { id: 3, url: 'https://z.com', title: 'Mango', pinned: false },
    ];
    const result = planSort(tabs, 'title', 'asc');
    expect(result.moves.map((m) => m.tabId)).toEqual([2, 3, 1]);
  });

  it('sorts by lastAccessed ascending (oldest first)', () => {
    const tabs = [
      { id: 1, lastAccessed: 100, pinned: false },
      { id: 2, lastAccessed: 300, pinned: false },
      { id: 3, lastAccessed: 200, pinned: false },
    ];
    const result = planSort(tabs, 'lastAccessed', 'asc');
    // Ascending: 100, 200, 300
    expect(result.moves.map((m) => m.tabId)).toEqual([1, 3, 2]);
  });

  it('sorts by lastAccessed descending (most recent first)', () => {
    const tabs = [
      { id: 1, lastAccessed: 100, pinned: false },
      { id: 2, lastAccessed: 300, pinned: false },
      { id: 3, lastAccessed: 200, pinned: false },
    ];
    const result = planSort(tabs, 'lastAccessed', 'desc');
    // Descending: 300, 200, 100
    expect(result.moves.map((m) => m.tabId)).toEqual([2, 3, 1]);
  });

  it('sorts by visitCount ascending (least visited first)', () => {
    const tabs = [
      { id: 1, visitCount: 5, pinned: false },
      { id: 2, visitCount: 50, pinned: false },
      { id: 3, visitCount: 20, pinned: false },
    ];
    const result = planSort(tabs, 'visitCount', 'asc');
    // Ascending: 5, 20, 50
    expect(result.moves.map((m) => m.tabId)).toEqual([1, 3, 2]);
  });

  it('sorts by visitCount descending (most visited first)', () => {
    const tabs = [
      { id: 1, visitCount: 5, pinned: false },
      { id: 2, visitCount: 50, pinned: false },
      { id: 3, visitCount: 20, pinned: false },
    ];
    const result = planSort(tabs, 'visitCount', 'desc');
    // Descending: 50, 20, 5
    expect(result.moves.map((m) => m.tabId)).toEqual([2, 3, 1]);
  });

  it('pinned tabs are excluded from sort moves', () => {
    const tabs = [
      { id: 1, url: 'https://c.com', title: 'C', pinned: true },
      { id: 2, url: 'https://a.com', title: 'A', pinned: false },
      { id: 3, url: 'https://b.com', title: 'B', pinned: false },
    ];
    const result = planSort(tabs, 'url', 'asc');
    // Only unpinned tabs are sorted; pinned tab id 1 not in moves
    const movedIds = result.moves.map((m) => m.tabId);
    expect(movedIds).not.toContain(1);
    expect(movedIds).toEqual([2, 3]);
    // Indexes start after pinned tabs
    expect(result.moves[0].index).toBe(1);
    expect(result.moves[1].index).toBe(2);
  });

  it('returns correct message', () => {
    const tabs = [
      { id: 1, url: 'https://a.com', pinned: false },
      { id: 2, url: 'https://b.com', pinned: false },
    ];
    const result = planSort(tabs, 'url', 'asc');
    expect(result.message).toBe('Sorted 2 tabs by URL');
  });

  it('returns correct message for single tab', () => {
    const tabs = [{ id: 1, url: 'https://a.com', pinned: false }];
    const result = planSort(tabs, 'title', 'asc');
    expect(result.message).toBe('Sorted 1 tab by title');
  });

  it('sorts by frecency ascending (lowest first)', () => {
    const tabs = [
      { id: 1, frecency: 5, pinned: false },
      { id: 2, frecency: 70, pinned: false },
      { id: 3, frecency: 28, pinned: false },
    ];
    const result = planSort(tabs, 'frecency', 'asc');
    // Ascending: 5, 28, 70
    expect(result.moves.map((m) => m.tabId)).toEqual([1, 3, 2]);
    expect(result.message).toBe('Sorted 3 tabs by frecency');
  });

  it('sorts by frecency descending (highest first)', () => {
    const tabs = [
      { id: 1, frecency: 5, pinned: false },
      { id: 2, frecency: 70, pinned: false },
      { id: 3, frecency: 28, pinned: false },
    ];
    const result = planSort(tabs, 'frecency', 'desc');
    // Descending: 70, 28, 5
    expect(result.moves.map((m) => m.tabId)).toEqual([2, 3, 1]);
    expect(result.message).toBe('Sorted 3 tabs by frecency');
  });

  it('normalizes http/https, www., and host case when sorting by URL', () => {
    expect(sortUrlKey('https://www.Example.COM/b?x=1')).toBe('example.com/b?x=1');
    expect(sortUrlKey('http://example.com/a')).toBe('example.com/a');
    expect(sortUrlKey('about:blank')).toBe('about:blank');

    const tabs = [
      { id: 1, url: 'https://www.beta.com/page', pinned: false },
      { id: 2, url: 'http://alpha.com/b', pinned: false },
      { id: 3, url: 'https://www.Alpha.com/a', pinned: false },
      { id: 4, url: 'https://alpha.com/c', pinned: false },
    ];
    const result = planSort(tabs, 'url', 'asc');
    expect(result.moves.map(m => m.tabId)).toEqual([3, 2, 4, 1]);
  });

  it('keeps tab groups contiguous and sorts tabs within each group', () => {
    const tabs = [
      { id: 1, url: 'https://delta.com/', pinned: false, groupId: -1 },
      { id: 2, url: 'https://zeta.com/', pinned: false, groupId: 10 },
      { id: 3, url: 'https://beta.com/', pinned: false, groupId: 10 },
      { id: 4, url: 'https://alpha.com/', pinned: false, groupId: -1 },
      { id: 5, url: 'https://gamma.com/', pinned: false, groupId: -1 },
    ];
    const result = planSort(tabs, 'url', 'asc');
    // alpha (4), then group 10 [beta (3), zeta (2)] placed at beta, then delta (1), gamma (5).
    expect(result.moves.map(m => m.tabId)).toEqual([4, 3, 2, 1, 5]);
    expect(result.groups).toEqual([{ groupId: 10, tabIds: [3, 2] }]);
  });
});

describe('site, then title sort', () => {
  const order = (tabs, direction = 'asc') => planSort(
    tabs.map(([url, title, extra], id) => ({ id, url, title, pinned: false, groupId: -1, ...extra })), 'site', direction,
  ).moves.map(move => move.tabId);

  it('treats www and the naked domain as one site, whatever the scheme, case or port', () => {
    for (const url of ['https://github.com/a', 'http://www.GitHub.com/', 'https://github.com:8443/']) {
      expect(siteHost(url)).toBe('github.com');
    }
    expect(siteHost('https://docs.github.com/')).toBe('docs.github.com');
    for (const url of ['about:blank', 'file:///tmp/a', 'chrome://settings', '', undefined]) expect(siteHost(url)).toBe('');
  });

  it('orders tabs by title within a site, not by address', () => {
    expect(order([
      ['https://github.com/a', 'Zebra'],
      ['https://www.github.com/z', 'Apple'],
      ['http://github.com/m', 'Mango'],
    ])).toEqual([1, 2, 0]);
  });

  it('keeps subdomains of one domain together, naked domain first', () => {
    expect(order([
      ['https://mail.google.com/', 'A'],
      ['https://github.com/', 'B'],
      ['https://a.docs.google.com/', 'C'],
      ['https://google.com/', 'D'],
      ['https://docs.google.com/', 'E'],
      ['https://hotmail.com/', 'F'],
    ])).toEqual([1, 3, 4, 2, 0, 5]);
  });

  it('knows bbc.co.uk is a domain, and that IP addresses have no subdomains', () => {
    expect(order([
      ['https://news.bbc.co.uk/', 'A'],
      ['https://amazon.co.uk/', 'B'],
      ['https://bbc.co.uk/', 'C'],
      ['https://azure.com/', 'D'],
    ])).toEqual([1, 3, 2, 0]);
    // Read as names, these would sort by their last two numbers.
    expect(order([['http://192.168.9.1/', 'A'], ['http://10.0.9.2/', 'B']])).toEqual([1, 0]);
  });

  it('reverses sites and titles for Z to A, with non-web tabs last both ways', () => {
    const tabs = [
      ['about:config', 'Advanced'],
      ['https://a.com/1', 'One'],
      ['https://b.com/', 'Bee'],
      ['https://a.com/2', 'Two'],
      ['file:///tmp/x', 'Zed'],
    ];
    expect(order(tabs)).toEqual([1, 3, 2, 0, 4]);
    expect(order(tabs, 'desc')).toEqual([2, 3, 1, 4, 0]);
  });

  it('leaves pinned tabs alone and keeps tab groups together', () => {
    expect(order([
      ['https://z.com/', 'Pinned', { pinned: true }],
      ['https://d.com/', 'D'],
      ['https://e.com/', 'E', { groupId: 7 }],
      ['https://b.com/', 'B', { groupId: 7 }],
      ['https://a.com/', 'A'],
    ])).toEqual([4, 3, 2, 1]);
  });

  it('names the order in its result and can be saved as the default', () => {
    expect(planSort([{ id: 1, url: 'https://a.com', pinned: false }], 'site', 'asc').message)
      .toBe('Sorted 1 tab by site, then title');
    expect(validateGeneralSettings({ lastSortCriteria: 'site' })).toBeNull();
  });
});

describe('planMerge with tab groups', () => {
  it('records sourceGroups for grouped unpinned tabs in source windows', () => {
    const windows = [
      { id: 1, tabs: [{ id: 10, pinned: false, groupId: -1 }] },
      { id: 2, tabs: [
        { id: 20, pinned: true, groupId: -1 },
        { id: 21, pinned: false, groupId: 5 },
        { id: 22, pinned: false, groupId: 5 },
        { id: 23, pinned: false, groupId: -1 },
      ] },
    ];
    const result = planMerge(windows, 1);
    expect(result.sourceGroups).toEqual([{ sourceWindowId: 2, groupId: 5, tabIds: [21, 22] }]);
  });
});

describe('validateGeneralSettings', () => {
  it('accepts valid patches and rejects invalid fields', () => {
    expect(validateGeneralSettings(null)).toBeNull();
    expect(validateGeneralSettings({
      searchScope: 'current', lastSortCriteria: 'frecency', lastSortDirection: 'desc',
      ignoreFragments: true, blankCustomUrls: ['https://a.example/'],
    })).toBeNull();
    expect(validateGeneralSettings({ searchScope: 'other' })).toMatch(/scope/i);
    expect(validateGeneralSettings({ lastSortCriteria: 'bogus' })).toMatch(/criteria/i);
    expect(validateGeneralSettings({ lastSortDirection: 'sideways' })).toMatch(/direction/i);
    expect(validateGeneralSettings({ ignoreFragments: 'yes' })).toMatch(/true or false/);
    expect(validateGeneralSettings({ blankCustomUrls: Array.from({ length: 201 }, () => 'a') })).toMatch(/200 lines/);
  });
});

// ---------------------------------------------------------------------------
// computeFrecency
// ---------------------------------------------------------------------------
describe('computeFrecency', () => {
  const ONE_HOUR = 1000 * 60 * 60;

  it('returns 0 when visitCount is 0', () => {
    const now = Date.now();
    expect(computeFrecency(0, now, now)).toBe(0);
  });

  it('returns 0 when lastVisitTime is 0', () => {
    expect(computeFrecency(10, 0, Date.now())).toBe(0);
  });

  it('uses 1.0 multiplier for visits within 24 hours', () => {
    const now = Date.now();
    const lastVisit = now - 12 * ONE_HOUR;
    expect(computeFrecency(10, lastVisit, now)).toBe(10);
  });

  it('uses 0.7 multiplier for visits within past week', () => {
    const now = Date.now();
    const lastVisit = now - 3 * 24 * ONE_HOUR;
    expect(computeFrecency(10, lastVisit, now)).toBeCloseTo(7);
  });

  it('uses 0.4 multiplier for visits within past month', () => {
    const now = Date.now();
    const lastVisit = now - 14 * 24 * ONE_HOUR;
    expect(computeFrecency(10, lastVisit, now)).toBeCloseTo(4);
  });

  it('uses 0.1 multiplier for visits older than a month', () => {
    const now = Date.now();
    const lastVisit = now - 60 * 24 * ONE_HOUR;
    expect(computeFrecency(10, lastVisit, now)).toBeCloseTo(1);
  });
});

// Stale-tab planning moved to stale-core.js (see stale-core.test.js), which
// never treats a missing last-access time as old age.
it('no longer exports the zero-fallback stale planner', async () => {
  expect(await import('../src/core.js')).not.toHaveProperty('findStaleTabs');
});

// ---------------------------------------------------------------------------
// isBlankTab
// ---------------------------------------------------------------------------
describe('isBlankTab', () => {
  const allEnabled = {
    blankNewTab: true,
    blankWelcome: true,
    blankSearchEngines: true,
    blankCustomUrls: [],
  };

  // New tab URLs
  it.each(BLANK_NEW_TAB_URLS)('matches new tab URL: %s', (url) => {
    expect(isBlankTab(url, allEnabled)).toBe(true);
  });

  it('does not match new tab URLs when blankNewTab is false', () => {
    const settings = { ...allEnabled, blankNewTab: false };
    expect(isBlankTab('about:blank', settings)).toBe(false);
    expect(isBlankTab('about:newtab', settings)).toBe(false);
  });

  // Welcome URLs
  it.each(BLANK_WELCOME_URLS)('matches welcome URL: %s', (url) => {
    expect(isBlankTab(url, allEnabled)).toBe(true);
  });

  it('does not match welcome URLs when blankWelcome is false', () => {
    const settings = { ...allEnabled, blankWelcome: false };
    expect(isBlankTab('about:welcome', settings)).toBe(false);
    expect(isBlankTab('about:privatebrowsing', settings)).toBe(false);
  });

  // Search engine homepages — positive matches
  it.each([
    'https://www.google.com/',
    'https://www.google.com',
    'https://www.google.co.uk/',
    'https://www.google.com.br/',
    'https://www.google.de/',
    'https://www.google.com/?gws_rd=ssl',
    'https://www.bing.com/',
    'https://duckduckgo.com/',
    'https://search.yahoo.com/',
    'https://www.baidu.com/',
    'https://yandex.ru/',
    'https://yandex.com/',
    'https://www.naver.com/',
    'https://www.startpage.com/',
    'https://www.ecosia.org/',
    'https://search.brave.com/',
    'https://www.qwant.com/',
  ])('matches search engine homepage: %s', (url) => {
    expect(isBlankTab(url, allEnabled)).toBe(true);
  });

  // Search engine — negative matches (search results)
  it.each([
    'https://www.google.com/search?q=test',
    'https://duckduckgo.com/?q=test',
    'https://www.bing.com/?q=test',
    'https://search.yahoo.com/?p=test',
    'https://www.baidu.com/?wd=test',
    'https://yandex.ru/?text=test',
    'https://www.qwant.com/?q=test',
  ])('does not match search results page: %s', (url) => {
    expect(isBlankTab(url, allEnabled)).toBe(false);
  });

  // Search engine — negative matches (subpages)
  it.each([
    'https://www.google.com/maps',
    'https://www.google.com/mail',
    'https://duckduckgo.com/about',
    'https://www.bing.com/images',
  ])('does not match search engine subpage: %s', (url) => {
    expect(isBlankTab(url, allEnabled)).toBe(false);
  });

  it('does not match search engines when blankSearchEngines is false', () => {
    const settings = { ...allEnabled, blankSearchEngines: false };
    expect(isBlankTab('https://www.google.com/', settings)).toBe(false);
    expect(isBlankTab('https://duckduckgo.com/', settings)).toBe(false);
  });

  // Custom URLs
  it('matches custom exact URL', () => {
    const matchers = parseCustomMatchers(['https://example.com/start']);
    expect(isBlankTab('https://example.com/start', allEnabled, matchers)).toBe(true);
  });

  it('does not match non-matching custom URL', () => {
    const matchers = parseCustomMatchers(['https://example.com/start']);
    expect(isBlankTab('https://example.com/other', allEnabled, matchers)).toBe(false);
  });

  it('matches custom regex pattern', () => {
    const matchers = parseCustomMatchers(['/^https:\\/\\/intranet\\.corp\\.com\\/?$/']);
    expect(isBlankTab('https://intranet.corp.com/', allEnabled, matchers)).toBe(true);
    expect(isBlankTab('https://intranet.corp.com', allEnabled, matchers)).toBe(true);
  });

  it('skips invalid regex gracefully', () => {
    const matchers = parseCustomMatchers(['/[invalid/']);
    expect(isBlankTab('https://example.com', allEnabled, matchers)).toBe(false);
  });

  it('skips empty lines in custom URLs', () => {
    const matchers = parseCustomMatchers(['', '  ', 'https://example.com']);
    expect(isBlankTab('https://example.com', allEnabled, matchers)).toBe(true);
  });

  it('returns false when all categories disabled', () => {
    const settings = {
      blankNewTab: false,
      blankWelcome: false,
      blankSearchEngines: false,
    };
    expect(isBlankTab('about:blank', settings)).toBe(false);
    expect(isBlankTab('https://www.google.com/', settings)).toBe(false);
  });

  it('does not match a regular website', () => {
    expect(isBlankTab('https://example.com/page', allEnabled)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// findBlankTabs
// ---------------------------------------------------------------------------
describe('findBlankTabs', () => {
  const defaultSettings = {
    blankNewTab: true,
    blankWelcome: true,
    blankSearchEngines: true,
    blankCustomUrls: [],
    skipPinned: true,
    skipAudible: true,
  };

  const tab = (overrides) => ({
    active: false, pinned: false, audible: false, windowId: 1,
    ...overrides,
  });

  it('closes blank tabs and keeps non-blank', () => {
    const tabs = [
      tab({ id: 1, url: 'about:blank' }),
      tab({ id: 2, url: 'https://example.com/page' }),
    ];
    const result = findBlankTabs(tabs, defaultSettings);
    expect(result.toClose).toEqual([1]);
  });

  it('closes ALL matching blank tabs (not keeping one)', () => {
    const tabs = [
      tab({ id: 1, url: 'about:blank' }),
      tab({ id: 2, url: 'about:newtab' }),
      tab({ id: 3, url: 'https://example.com/page' }),
    ];
    const result = findBlankTabs(tabs, defaultSettings);
    expect(result.toClose).toEqual([1, 2]);
  });

  it('skips active tab', () => {
    const tabs = [
      tab({ id: 1, url: 'about:blank', active: true }),
      tab({ id: 2, url: 'https://example.com/page' }),
    ];
    const result = findBlankTabs(tabs, defaultSettings);
    expect(result.toClose).toEqual([]);
  });

  it('skips pinned tab', () => {
    const tabs = [
      tab({ id: 1, url: 'about:blank', pinned: true }),
      tab({ id: 2, url: 'https://example.com/page' }),
    ];
    const result = findBlankTabs(tabs, defaultSettings);
    expect(result.toClose).toEqual([]);
  });

  it('skips audible tab', () => {
    const tabs = [
      tab({ id: 1, url: 'about:blank', audible: true }),
      tab({ id: 2, url: 'https://example.com/page' }),
    ];
    const result = findBlankTabs(tabs, defaultSettings);
    expect(result.toClose).toEqual([]);
  });

  it('never closes last tab in window', () => {
    const tabs = [
      tab({ id: 1, url: 'about:blank', windowId: 1 }),
    ];
    const result = findBlankTabs(tabs, defaultSettings);
    expect(result.toClose).toEqual([]);
  });

  it('message for 0 tabs', () => {
    const tabs = [
      tab({ id: 1, url: 'https://example.com/page' }),
    ];
    const result = findBlankTabs(tabs, defaultSettings);
    expect(result.message).toBe('No blank tabs found');
  });

  it('message for 1 tab', () => {
    const tabs = [
      tab({ id: 1, url: 'about:blank' }),
      tab({ id: 2, url: 'https://example.com/page' }),
    ];
    const result = findBlankTabs(tabs, defaultSettings);
    expect(result.message).toBe('Closed 1 blank tab');
  });

  it('message for multiple tabs', () => {
    const tabs = [
      tab({ id: 1, url: 'about:blank' }),
      tab({ id: 2, url: 'about:newtab' }),
      tab({ id: 3, url: 'https://example.com/page' }),
    ];
    const result = findBlankTabs(tabs, defaultSettings);
    expect(result.message).toBe('Closed 2 blank tabs');
  });

  it('respects last-tab-in-window across multiple windows', () => {
    const tabs = [
      tab({ id: 1, url: 'about:blank', windowId: 1 }),
      tab({ id: 2, url: 'about:blank', windowId: 2 }),
      tab({ id: 3, url: 'https://example.com', windowId: 2 }),
    ];
    const result = findBlankTabs(tabs, defaultSettings);
    // Window 1 has only one tab (blank) — must keep it
    // Window 2 has two tabs — can close the blank one
    expect(result.toClose).toEqual([2]);
  });
});

describe('group tabs by site (R17)', () => {
  const tab = (id, url, extra) => ({ id, url, pinned: false, groupId: -1, ...extra });

  it('groups each hostname, treating www as the naked domain, and leaves single tabs loose', () => {
    expect(planSiteGroups([
      tab(1, 'https://docs.google.com/a'), tab(2, 'https://mail.google.com/a'), tab(3, 'https://www.example.com/'),
      tab(4, 'https://docs.google.com/b'), tab(5, 'http://example.com/x'), tab(6, 'about:blank'), tab(7, 'about:blank'),
    ])).toEqual([
      { site: 'docs.google.com', tabIds: [1, 4] },
      { site: 'example.com', tabIds: [3, 5] },
    ]);
  });

  it('ignores pinned and already grouped tabs, also when counting to two', () => {
    expect(planSiteGroups([
      tab(1, 'https://a.example/1', { pinned: true }), tab(2, 'https://a.example/2', { groupId: 9 }), tab(3, 'https://a.example/3'),
    ], [{ id: 9, title: 'Reading' }])).toEqual([]);
  });

  it('adds even one loose tab to a group named exactly after its site', () => {
    const tabs = [tab(1, 'https://a.example/1', { groupId: 9 }), tab(2, 'https://www.a.example/2')];
    expect(planSiteGroups(tabs, [{ id: 9, title: 'a.example' }])).toEqual([{ site: 'a.example', tabIds: [2], groupId: 9 }]);
    expect(planSiteGroups(tabs, [{ id: 9, title: 'A.example docs' }])).toEqual([]);
  });

  it('reports what it grouped', () => {
    expect(siteGroupsMessage([])).toBe('No tabs to group by site');
    expect(siteGroupsMessage([{ tabIds: [1] }])).toBe('Grouped 1 tab by site (1 group)');
    expect(siteGroupsMessage([{ tabIds: [1, 2] }, { tabIds: [3, 4, 5] }])).toBe('Grouped 5 tabs by site (2 groups)');
  });
});

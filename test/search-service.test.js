import { describe, it, expect, vi } from 'vitest';
import { createSearchService, validateTabIds, MAX_CLOSE_TABS } from '../src/search-service.js';

const BASE = 'moz-extension://uuid/';
const event = () => ({ addListener: vi.fn() });
function fixture() {
  const tabs = [
    { id: 1, windowId: 10, active: true, title: 'Current', url: 'https://example.org', lastAccessed: 1 },
    { id: 2, windowId: 20, active: true, title: 'Other', lastAccessed: 2 },
    { id: 3, windowId: 30, active: true, title: 'Private', incognito: true },
  ];
  const api = {
    runtime: { getURL: path => BASE + path },
    tabs: { query: vi.fn(async query => tabs.filter(tab => (!query.windowId || tab.windowId === query.windowId) &&
      (query.active === undefined || Boolean(tab.active) === query.active))),
      get: vi.fn(async id => tabs.find(tab => tab.id === id)), update: vi.fn(async () => {}),
      remove: vi.fn(async id => {
        const index = tabs.findIndex(tab => tab.id === id);
        if (index < 0) throw new Error('No tab');
        tabs.splice(index, 1);
      }),
      onActivated: event(), onRemoved: event() },
    windows: { get: vi.fn(async id => ({ id, focused: id === 10, incognito: id === 30 })),
      update: vi.fn(async () => {}), onFocusChanged: event() },
    storage: { local: { get: vi.fn(async () => ({ searchScope: 'all' })) },
      session: { get: vi.fn(async () => ({ 'search.focus.2': 100 })), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) } },
  };
  return { api, tabs, service: createSearchService(api) };
}

describe('search browser service', () => {
  it('searches all normal windows by default, excluding private tabs', async () => {
    const { service } = fixture();
    const context = await service.getContext(10);
    expect(context.currentTabId).toBe(1);
    expect(context.tabs.map(t => t.id)).toEqual([1, 2]);
    expect(context.tabs[1].lastAccessed).toBe(100);
  });
  it('does not mix normal results into private-window search', async () => {
    const { service } = fixture();
    expect((await service.getContext(30)).tabs.map(t => t.id)).toEqual([3]);
  });
  it('honors current-window scope from settings', async () => {
    const { api, service } = fixture();
    api.storage.local.get.mockResolvedValue({ searchScope: 'current' });
    expect((await service.getContext(10)).tabs.map(t => t.id)).toEqual([1]);
  });
  it('uses an explicit current tab (the page search opened over), not the active tab', async () => {
    const { service, tabs } = fixture();
    tabs.push({ id: 4, windowId: 10, active: false, title: 'Origin' });
    expect((await service.getContext(10, { currentTabId: 4 })).currentTabId).toBe(4);
    // A current tab outside the scope is not reported.
    expect((await service.getContext(10, { currentTabId: 3 })).currentTabId).toBeUndefined();
  });
  it('excludes its own search pages from results, but not other extension pages', async () => {
    const { service, tabs } = fixture();
    tabs.push({ id: 5, windowId: 40, url: `${BASE}search.html?token=x` },
      { id: 6, windowId: 10, url: `${BASE}search.html` },
      { id: 7, windowId: 10, url: `${BASE}options.html` },
      { id: 8, windowId: 10, url: `${BASE}search.html.evil` });
    expect((await service.getContext(10)).tabs.map(t => t.id)).toEqual([1, 2, 7, 8]);
    expect(service.isSearchPage(`${BASE}search.html#x`)).toBe(true);
    expect(service.isSearchPage('https://example.org/search.html')).toBe(false);
    expect(service.isSearchPage(undefined)).toBe(false);
  });
  it('activates the target then focuses its window without moving it', async () => {
    const { api, service } = fixture();
    expect(await service.activate(2, 10)).toEqual({ ok: true });
    expect(api.tabs.update).toHaveBeenCalledWith(2, { active: true });
    expect(api.windows.update).toHaveBeenCalledWith(20, { focused: true });
    expect(api.tabs.update.mock.invocationCallOrder[0]).toBeLessThan(api.windows.update.mock.invocationCallOrder[0]);
  });
  it('allows selecting the current tab', async () => {
    expect(await fixture().service.activate(1, 10)).toEqual({ ok: true });
  });
  it.each([3, 999, '2', null, 1.5, NaN])('refuses unavailable or out-of-scope target %s', async id => {
    const { api, service } = fixture();
    await expect(service.activate(id, 10)).rejects.toThrow();
    expect(api.tabs.update).not.toHaveBeenCalled();
  });
  it.each([undefined, '10', null, {}])('refuses a missing or malformed window %s', async windowId => {
    const { api, service } = fixture();
    await expect(service.activate(2, windowId)).rejects.toThrow();
    await expect(service.getContext(windowId)).rejects.toThrow();
    expect(api.tabs.update).not.toHaveBeenCalled();
  });
  it('propagates closed-tab and focus errors', async () => {
    const { api, service } = fixture();
    api.tabs.get.mockRejectedValue(new Error('closed'));
    await expect(service.activate(2, 10)).rejects.toThrow('closed');
  });
  it('uses the target tab’s live window if it moved', async () => {
    const { api, service } = fixture();
    api.tabs.get.mockResolvedValue({ id: 2, windowId: 21 });
    await service.activate(2, 10);
    expect(api.windows.update).toHaveBeenCalledWith(21, { focused: true });
  });
  it('re-checks the live tab: refuses one that became private, a search page, or left current scope', async () => {
    for (const [live, scope] of [
      [{ id: 2, windowId: 20, incognito: true }, 'all'],
      [{ id: 2, windowId: 20, url: `${BASE}search.html` }, 'all'],
      [{ id: 1, windowId: 20 }, 'current'],
    ]) {
      const { api, service } = fixture();
      api.storage.local.get.mockResolvedValue({ searchScope: scope });
      api.tabs.get.mockResolvedValue(live);
      await expect(service.activate(live.id, 10)).rejects.toThrow('no longer available');
      expect(api.tabs.update).not.toHaveBeenCalled();
    }
  });
  it('tracks activation only in the focused window and removes closed-tab metadata', async () => {
    const { api, service } = fixture();
    service.installFocusTracking();
    const onActivated = api.tabs.onActivated.addListener.mock.calls[0][0];
    onActivated({ tabId: 1, windowId: 10 });
    await vi.waitFor(() => expect(api.storage.session.set).toHaveBeenCalledWith({ 'search.focus.1': expect.any(Number) }));
    api.storage.session.set.mockClear();
    onActivated({ tabId: 2, windowId: 20 });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(api.storage.session.set).not.toHaveBeenCalled();
    api.tabs.onRemoved.addListener.mock.calls[0][0](2);
    expect(api.storage.session.remove).toHaveBeenCalledWith('search.focus.2');
  });
  it('never records focus for its own search window', async () => {
    const { api, service, tabs } = fixture();
    tabs.push({ id: 9, windowId: 10, active: true, url: '', pendingUrl: `${BASE}search.html?token=x` });
    service.installFocusTracking();
    api.tabs.onActivated.addListener.mock.calls[0][0]({ tabId: 9, windowId: 10 });
    tabs[0].active = false;
    api.windows.onFocusChanged.addListener.mock.calls[0][0](10);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(api.storage.session.set).not.toHaveBeenCalled();
  });
  it('tracks whole-window focus changes, not just active-tab changes', async () => {
    const { api, service } = fixture();
    service.installFocusTracking();
    api.windows.onFocusChanged.addListener.mock.calls[0][0](10);
    await vi.waitFor(() => expect(api.storage.session.set).toHaveBeenCalled());
    expect(api.tabs.query).toHaveBeenCalledWith({ active: true, windowId: 10 });
    api.storage.session.set.mockClear();
    api.windows.onFocusChanged.addListener.mock.calls[0][0](-1);
    expect(api.storage.session.set).not.toHaveBeenCalled();
  });
});

describe('closing selected search results', () => {
  // Window 10: 1 (origin, active), 4, 5. Window 20: 2, 6. Window 30 (private): 3.
  function closing({ scope = 'all', skipPinned, skipAudible } = {}) {
    const env = fixture();
    env.tabs.push({ id: 4, windowId: 10 }, { id: 5, windowId: 10 }, { id: 6, windowId: 20 });
    env.api.storage.local.get.mockImplementation(async keys =>
      ('searchScope' in keys ? { searchScope: scope } : { skipPinned, skipAudible }));
    return env;
  }
  const removed = api => api.tabs.remove.mock.calls.map(([id]) => id);

  it('closes exactly the listed tabs, one by one, including the active origin (last)', async () => {
    const { api, service } = closing();
    expect(await service.closeSelected([1, 4, 2], 10, { originTabId: 1 })).toEqual(
      { ok: true, closedIds: [4, 2, 1], skipped: [], failedIds: [] });
    expect(removed(api)).toEqual([4, 2, 1]);
    // Only the scope snapshot and per-window survivor checks: no re-run search.
    expect(api.tabs.query.mock.calls.every(([query]) => Object.keys(query).every(key => key === 'windowId'))).toBe(true);
  });

  it.each([
    ['not an array', 1], ['a string', '1'], ['null', null], ['an object', { 0: 1, length: 1 }], ['empty', []],
    ['too many', Array.from({ length: 10_001 }, (_, i) => i)], ['duplicates', [4, 5, 4]],
    ['negative', [4, -1]], ['fractional', [4, 1.5]], ['a numeric string', [4, '5']], ['NaN', [NaN]],
    // eslint-disable-next-line no-sparse-arrays
    ['unsafe', [2 ** 53]], ['Infinity', [Infinity]], ['sparse', [4, , 5]], ['nested', [[4]]], ['null item', [null]],
  ])('rejects %s before touching any tab', async (_label, ids) => {
    const { api, service } = closing();
    await expect(service.closeSelected(ids, 10, { originTabId: 1 })).rejects.toThrow();
    expect(api.tabs.remove).not.toHaveBeenCalled();
    expect(api.tabs.query).not.toHaveBeenCalled();
  });

  it('accepts the 10,000-tab boundary and freezes a copy', () => {
    const ids = Array.from({ length: 10_000 }, (_, i) => i);
    const frozen = validateTabIds(ids);
    expect(frozen).toHaveLength(MAX_CLOSE_TABS);
    expect(frozen).not.toBe(ids);
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(validateTabIds([0])).toEqual([0]);
  });

  it('works from the frozen request set even if the caller’s array changes', async () => {
    const { api, service } = closing();
    const ids = [4];
    const pending = service.closeSelected(ids, 10, { originTabId: 1 });
    ids.push(5, 2);
    expect((await pending).closedIds).toEqual([4]);
    expect(removed(api)).toEqual([4]);
  });

  it('skips private, missing, and search-page tabs alike, without revealing which', async () => {
    const { api, service, tabs } = closing();
    tabs.push({ id: 7, windowId: 10, url: `${BASE}search.html?token=x` },
      { id: 8, windowId: 10, url: '', pendingUrl: `${BASE}search.html` });
    const result = await service.closeSelected([3, 999, 7, 8, 4], 10, { originTabId: 1 });
    expect(result.closedIds).toEqual([4]);
    expect(result.skipped).toEqual([3, 999, 7, 8].map(tabId => ({ tabId, reason: 'unavailable' })));
    expect(removed(api)).toEqual([4]);
  });

  it('keeps a private search to private tabs', async () => {
    const { api, service, tabs } = closing();
    tabs.push({ id: 9, windowId: 30, incognito: true });
    const result = await service.closeSelected([2, 9], 30, { originTabId: 3 });
    expect(result).toEqual({ ok: true, closedIds: [9], skipped: [{ tabId: 2, reason: 'unavailable' }], failedIds: [] });
    expect(removed(api)).toEqual([9]);
  });

  it('honors current-window scope', async () => {
    const { service } = closing({ scope: 'current' });
    const result = await service.closeSelected([2, 4], 10, { originTabId: 1 });
    expect(result.closedIds).toEqual([4]);
    expect(result.skipped).toEqual([{ tabId: 2, reason: 'unavailable' }]);
  });

  it('keeps pinned and audible tabs by default, and closes them when the settings allow', async () => {
    const first = closing();
    Object.assign(first.tabs.find(t => t.id === 4), { pinned: true });
    Object.assign(first.tabs.find(t => t.id === 5), { audible: true });
    expect(await first.service.closeSelected([4, 5], 10, { originTabId: 1 })).toEqual({
      ok: true, closedIds: [], failedIds: [],
      skipped: [{ tabId: 4, reason: 'pinned' }, { tabId: 5, reason: 'audible' }],
    });
    expect(first.api.tabs.remove).not.toHaveBeenCalled();

    const second = closing({ skipPinned: false, skipAudible: false });
    Object.assign(second.tabs.find(t => t.id === 4), { pinned: true });
    Object.assign(second.tabs.find(t => t.id === 5), { audible: true });
    expect((await second.service.closeSelected([4, 5], 10, { originTabId: 1 })).closedIds).toEqual([4, 5]);
  });

  it('never closes the last tab in a window, even when every tab there is selected', async () => {
    const { api, service } = closing();
    const result = await service.closeSelected([2, 6, 1, 4, 5], 10, { originTabId: 1 });
    expect(result.closedIds).toEqual([2, 4, 5]);
    expect(result.skipped).toEqual([{ tabId: 6, reason: 'last-tab' }, { tabId: 1, reason: 'last-tab' }]);
    expect(api.tabs.query).toHaveBeenCalledWith({ windowId: 20 });
  });

  it('re-checks each tab live before removal', async () => {
    const { api, service, tabs } = closing();
    const scope = await service.getContext(10);
    expect(scope.tabs.map(t => t.id)).toContain(4);
    api.tabs.get.mockImplementation(async id => {
      const tab = tabs.find(t => t.id === id);
      if (id === 4) return { ...tab, pinned: true };      // Pinned after selection.
      if (id === 5) return { ...tab, incognito: true };   // Swapped for a private tab.
      if (id === 6) throw new Error('closed');            // Closed meanwhile.
      return tab;
    });
    const result = await service.closeSelected([4, 5, 6, 2], 10, { originTabId: 1 });
    expect(result.closedIds).toEqual([2]);
    expect(result.skipped).toEqual([
      { tabId: 4, reason: 'pinned' }, { tabId: 5, reason: 'unavailable' }, { tabId: 6, reason: 'unavailable' }]);
  });

  it('reports failed removals and keeps going', async () => {
    const { api, service } = closing();
    api.tabs.remove.mockImplementationOnce(async () => { throw new Error('busy'); });
    const result = await service.closeSelected([4, 5, 2], 10, { originTabId: 1 });
    expect(result).toEqual({ ok: true, closedIds: [5, 2], skipped: [], failedIds: [4] });
  });

  it('treats an unreadable window as last-tab rather than risking it', async () => {
    const { api, service, tabs } = closing();
    api.tabs.query.mockImplementation(async query => {
      if (query.windowId !== undefined) throw new Error('gone');
      return [...tabs];
    });
    const result = await service.closeSelected([4], 10, { originTabId: 1 });
    expect(result.skipped).toEqual([{ tabId: 4, reason: 'last-tab' }]);
    expect(api.tabs.remove).not.toHaveBeenCalled();
  });

  it.each([undefined, '10', null])('refuses a malformed window %s', async windowId => {
    const { api, service } = closing();
    await expect(service.closeSelected([4], windowId)).rejects.toThrow();
    expect(api.tabs.remove).not.toHaveBeenCalled();
  });
});

describe('expanded search sources', () => {
  function sources({ permission = true } = {}) {
    const env = fixture();
    const { api, tabs } = env;
    tabs[1].url = 'https://other.test/';
    tabs.push({ id: 4, windowId: 10, url: 'https://discarded.test/', discarded: true },
      { id: 5, windowId: 10, url: 'https://loading.test/', status: 'loading' },
      { id: 6, windowId: 10, url: 'about:blank' },
      { id: 7, windowId: 30, url: 'https://private2.test/', incognito: true });
    api.permissions = { contains: vi.fn(async () => permission) };
    api.history = { search: vi.fn(async () => [
      { url: 'https://h.test/?a=1#x', title: 'Hist', lastVisitTime: 2 },
      { url: 'https://h.test/?a=1#x', title: 'Hist', lastVisitTime: 9 },
      { url: 'javascript:alert(1)', title: 'evil', lastVisitTime: 10 },
    ]), getVisits: vi.fn(async ({ url }) => (url === 'https://h.test/?a=1#x' ? [{ visitTime: 9 }] : [])) };
    api.tabs.create = vi.fn(async () => ({ id: 99 }));
    api.scripting = { executeScript: vi.fn(async ({ target }) => {
      const tab = tabs.find(t => t.id === target.tabId);
      return [{ result: { url: tab.url, match: tab.id === 1, snippet: tab.id === 1 ? 'a match' : '', truncated: tab.id === 2 } }];
    }) };
    return env;
  }

  it('reports privacy and the optional host permission in context', async () => {
    const { api, service } = sources();
    expect(await service.getContext(10)).toMatchObject({ incognito: false, contentPermission: true });
    expect(api.permissions.contains).toHaveBeenCalledWith({ origins: ['http://*/*', 'https://*/*'] });
    expect(await service.getContext(30)).toMatchObject({ incognito: true });
    api.permissions.contains.mockRejectedValue(new Error('x'));
    expect((await service.getContext(10)).contentPermission).toBe(false);
    delete api.permissions;
    expect((await service.getContext(10)).contentPermission).toBe(false);
  });

  it('searches full history with native matching, deduped and safe only', async () => {
    const { api, service } = sources();
    expect(await service.searchHistory('hist', 10)).toEqual({
      results: [{ url: 'https://h.test/?a=1#x', title: 'Hist', lastVisitTime: 9 }],
      coverage: { state: 'ready', limited: false },
    });
    expect(api.history.search).toHaveBeenCalledWith({ text: 'hist', startTime: 0, maxResults: 101 });
  });

  it('never reads history for a private search, or for an empty query', async () => {
    const { api, service } = sources();
    expect((await service.searchHistory('hist', 30)).coverage.state).toBe('private');
    expect((await service.searchHistory('', 10)).results).toEqual([]);
    expect(api.history.search).not.toHaveBeenCalled();
  });

  it('reports a history failure as an error state', async () => {
    const { api, service } = sources();
    api.history.search.mockRejectedValue(new Error('boom'));
    expect(await service.searchHistory('x', 10)).toEqual({ results: [], coverage: { state: 'error', limited: false } });
  });

  it('opens a history result only if that exact URL is still in history', async () => {
    const { api, service } = sources();
    expect(await service.activateHistory('https://h.test/?a=1#x', 10)).toEqual({ ok: true });
    // A text search can miss a page that is in history, so it must not decide.
    expect(api.history.getVisits).toHaveBeenCalledWith({ url: 'https://h.test/?a=1#x' });
    expect(api.history.search).not.toHaveBeenCalled();
    expect(api.tabs.create).toHaveBeenCalledWith({ url: 'https://h.test/?a=1#x', windowId: 10, active: true });
    // A near-miss (normalized form) is not accepted.
    await expect(service.activateHistory('https://h.test/?a=1', 10)).rejects.toThrow();
    expect(api.tabs.create).toHaveBeenCalledTimes(1);
  });

  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'https://u:p@h.test/', 'data:text/html,x', 42, undefined])(
    'refuses unsafe history URL %s before reading history', async url => {
      const { api, service } = sources();
      await expect(service.activateHistory(url, 10)).rejects.toThrow();
      expect(api.history.getVisits).not.toHaveBeenCalled();
      expect(api.tabs.create).not.toHaveBeenCalled();
    });

  it('refuses private history activation before reading history', async () => {
    const { api, service } = sources();
    await expect(service.activateHistory('https://h.test/?a=1#x', 30)).rejects.toThrow();
    expect(api.history.getVisits).not.toHaveBeenCalled();
    expect(api.tabs.create).not.toHaveBeenCalled();
  });

  it('announces a history result it opens before creating the tab, and a failing hook never blocks it (R14.7)', async () => {
    const { api } = sources();
    const order = [];
    api.tabs.create.mockImplementation(async () => { order.push('create'); });
    const beforeOpen = vi.fn(async url => { order.push(`allow ${url}`); });
    await createSearchService(api, { beforeOpen }).activateHistory('https://h.test/?a=1#x', 10);
    expect(order).toEqual(['allow https://h.test/?a=1#x', 'create']);
    const failing = createSearchService(api, { beforeOpen: async () => { throw new Error('x'); } });
    expect(await failing.activateHistory('https://h.test/?a=1#x', 10)).toEqual({ ok: true });
  });

  it('focuses an already-open tab with the exact URL instead of duplicating it', async () => {
    const { api, service } = sources();
    api.history.getVisits.mockResolvedValue([{ visitTime: 1 }]);
    expect(await service.activateHistory('https://other.test/', 10)).toEqual({ ok: true });
    expect(api.tabs.update).toHaveBeenCalledWith(2, { active: true });
    expect(api.tabs.create).not.toHaveBeenCalled();
  });

  it('does not read page content without the host permission', async () => {
    const { api, service } = sources({ permission: false });
    expect(await service.searchContent('match', 10)).toEqual({
      results: [], coverage: { state: 'permission', searched: 0, total: 0, skipped: 0, truncated: 0 },
    });
    expect(api.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('searches loaded same-privacy pages top-frame only, with honest coverage', async () => {
    const { api, service } = sources();
    const { results, coverage } = await service.searchContent('match', 10);
    expect(results).toEqual([{ tabId: 1, url: 'https://example.org', snippet: 'a match' }]);
    // Tabs 1,2,4,5,6 in scope; discarded/loading/about:blank skipped; private 7 never touched.
    expect(coverage).toEqual({ state: 'ready', searched: 2, total: 5, skipped: 3, truncated: 1 });
    const targets = api.scripting.executeScript.mock.calls.map(([call]) => call.target);
    expect(targets).toEqual([{ tabId: 1, frameIds: [0] }, { tabId: 2, frameIds: [0] }]);
    expect(api.scripting.executeScript.mock.calls[0][0].args).toEqual(['match', expect.objectContaining({ maxChars: 100_000 })]);
    expect(api.tabs.update).not.toHaveBeenCalled();
  });

  it('keeps private content searches private', async () => {
    const { api, service } = sources();
    const { results } = await service.searchContent('x', 30);
    // Tab 3 has no web URL; normal tabs are never injected from a private search.
    expect(api.scripting.executeScript.mock.calls.map(([c]) => c.target.tabId)).toEqual([7]);
    expect(results).toEqual([]);
  });

  it('does not inject for an empty query', async () => {
    const { api, service } = sources();
    expect((await service.searchContent('', 10)).results).toEqual([]);
    expect(api.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('discards a result from a page that navigated during the scan', async () => {
    const { api, tabs, service } = sources();
    api.scripting.executeScript.mockImplementation(async ({ target }) => {
      const tab = tabs.find(t => t.id === target.tabId);
      const url = tab.url;
      if (tab.id === 1) tab.url = 'https://elsewhere.test/';
      return [{ result: { url, match: true, snippet: 'secret', truncated: false } }];
    });
    const { results, coverage } = await service.searchContent('x', 10);
    expect(results.map(r => r.tabId)).toEqual([2]);
    expect(coverage.searched).toBe(1);
  });

  it('discards a result whose reported URL differs from the tab', async () => {
    const { api, service } = sources();
    api.scripting.executeScript.mockResolvedValue([{ result: { url: 'https://spoof.test/', match: true, snippet: 's' } }]);
    expect((await service.searchContent('x', 10)).results).toEqual([]);
  });

  it('bounds each injection by a timeout and counts it as not searched', async () => {
    const { api } = sources();
    const service = createSearchService(api, { contentTimeoutMs: 5 });
    api.scripting.executeScript.mockImplementation(() => new Promise(() => {}));
    const { coverage } = await service.searchContent('x', 10);
    expect(coverage).toMatchObject({ searched: 0, total: 5, skipped: 5 });
  });

  function manyTabs(env) {
    for (let id = 20; id < 30; id++) env.tabs.push({ id, windowId: 10, url: `https://t${id}.test/` });
    return env;
  }
  const hit = (tabs, target) => [{ result: { url: tabs.find(t => t.id === target.tabId).url, match: true, snippet: 'secret' } }];

  it('checks the abort signal after the live re-read, immediately before each injection', async () => {
    const { api, service } = sources();
    const controller = new AbortController();
    const waiting = [];
    api.permissions.contains.mockImplementation(async () => {
      if (api.permissions.contains.mock.calls.length > 1) await new Promise(resolve => waiting.push(resolve));
      return true;
    });
    const pending = service.searchContent('x', 10, { signal: controller.signal });
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    controller.abort();
    waiting.forEach(resolve => resolve());
    expect((await pending).results).toEqual([]);
    expect(api.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('discards a result from a script already running at abort, and starts no more', async () => {
    const { api, tabs, service } = manyTabs(sources());
    const controller = new AbortController();
    api.scripting.executeScript.mockImplementation(async ({ target }) => {
      controller.abort();
      return hit(tabs, target);
    });
    const { results } = await service.searchContent('x', 10, { signal: controller.signal });
    expect(results).toEqual([]);
    expect(api.scripting.executeScript.mock.calls.length).toBeLessThanOrEqual(4); // Of 12 candidates.
  });

  it('rechecks website access per page, returning no stale snippets once revoked', async () => {
    const { api, tabs, service } = manyTabs(sources());
    api.scripting.executeScript.mockImplementation(async ({ target }) => {
      api.permissions.contains.mockResolvedValue(false);
      return hit(tabs, target);
    });
    expect(await service.searchContent('x', 10)).toEqual({
      results: [], coverage: { state: 'permission', searched: 0, total: 0, skipped: 0, truncated: 0 },
    });
    expect(api.scripting.executeScript.mock.calls.length).toBeLessThanOrEqual(4); // Of 12 candidates.
  });

  it('caps concurrent injections at four', async () => {
    const { api, tabs, service } = sources();
    for (let id = 20; id < 30; id++) tabs.push({ id, windowId: 10, url: `https://t${id}.test/` });
    let active = 0;
    let peak = 0;
    api.scripting.executeScript.mockImplementation(async ({ target }) => {
      active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 2));
      active--;
      return [{ result: { url: tabs.find(t => t.id === target.tabId).url, match: false } }];
    });
    await service.searchContent('x', 10);
    expect(peak).toBe(4);
  });
});

describe('bookmarks source (R15)', () => {
  const tree = () => [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Bookmarks bar', children: [
    { id: '11', parentId: '1', title: 'Example home', url: 'https://example.org', dateAdded: 1 },
    { id: '12', parentId: '1', title: 'Example docs', url: 'https://docs.example.org/', dateAdded: 2 },
  ] }] }];
  function withBookmarks({ granted = true } = {}) {
    const env = fixture();
    let allowed = granted;
    const listeners = {};
    const on = name => ({ addListener: vi.fn(fn => { (listeners[name] ??= []).push(fn); }) });
    env.api.permissions = { contains: vi.fn(async request => (request.permissions?.includes('bookmarks') ? allowed : false)), onAdded: on('added'), onRemoved: on('removed') };
    env.api.bookmarks = { getTree: vi.fn(async () => tree()), get: vi.fn(async id => tree()[0].children[0].children.filter(node => node.id === id)),
      onCreated: on('created'), onRemoved: on('bmRemoved'), onChanged: on('changed'), onMoved: on('moved') };
    env.api.tabs.create = vi.fn(async () => ({}));
    env.api.history = { search: vi.fn(async () => [{ url: 'https://docs.example.org/', lastVisitTime: 2 }, { url: 'https://h.example/', lastVisitTime: 1 }]) };
    const beforeOpen = vi.fn(async () => {});
    const service = createSearchService(env.api, { beforeOpen });
    service.installFocusTracking();
    return { ...env, service, listeners, beforeOpen, setAllowed: value => { allowed = value; } };
  }

  it('builds one in-memory index, reuses it, rebuilds after a change and drops it on revoke', async () => {
    const env = withBookmarks();
    expect((await env.service.searchBookmarks('example')).results.map(r => r.id)).toEqual(['12', '11']);
    await env.service.searchBookmarks('docs');
    expect(env.api.bookmarks.getTree).toHaveBeenCalledTimes(1);
    env.listeners.created[0]();
    await env.service.searchBookmarks('docs');
    expect(env.api.bookmarks.getTree).toHaveBeenCalledTimes(2);
    env.setAllowed(false);
    env.listeners.removed[0]({ permissions: ['bookmarks'] });
    expect(await env.service.searchBookmarks('docs')).toEqual({ results: [], urls: [], coverage: { state: 'permission' } });
    // Nothing about bookmarks is ever stored.
    expect(JSON.stringify(env.api.storage.session.set.mock.calls)).not.toContain('example');
  });

  it('marks bookmarked open tabs in the context whenever access is granted', async () => {
    const env = withBookmarks();
    const context = await env.service.getContext(10);
    expect(context).toMatchObject({ bookmarkPermission: true, bookmarked: [1], defaultSources: { tabs: true, bookmarks: false, history: false } });
    env.setAllowed(false);
    expect(await env.service.getContext(10)).toMatchObject({ bookmarkPermission: false, bookmarked: [] });
  });

  it('opens a bookmark by id in the origin window, reusing an open copy, also in private windows', async () => {
    const env = withBookmarks();
    expect(await env.service.activateBookmark('12', 10)).toEqual({ ok: true });
    expect(env.beforeOpen).toHaveBeenCalledWith('https://docs.example.org/', false);
    expect(env.api.tabs.create).toHaveBeenCalledWith({ url: 'https://docs.example.org/', windowId: 10, active: true });
    await env.service.activateBookmark('11', 10);
    expect(env.api.tabs.update).toHaveBeenCalledWith(1, { active: true }); // https://example.org is open.
    await env.service.activateBookmark('12', 30);
    expect(env.api.tabs.create).toHaveBeenLastCalledWith({ url: 'https://docs.example.org/', windowId: 30, active: true });
    // A private search exempts the page in the private duplicate store (R14.7).
    expect(env.beforeOpen).toHaveBeenLastCalledWith('https://docs.example.org/', true);
    await expect(env.service.activateBookmark('missing', 10)).rejects.toThrow('no longer available');
    await expect(env.service.activateBookmark({}, 10)).rejects.toThrow();
    env.setAllowed(false);
    await expect(env.service.activateBookmark('12', 10)).rejects.toThrow('not available');
  });

  it('counts history after removing open tabs and listed bookmarks, and never in private windows', async () => {
    const env = withBookmarks();
    const urls = (await env.service.searchBookmarks('docs')).urls;
    expect(await env.service.countSources('docs', 10, { tabsOn: true, bookmarks: true, history: true, bookmarkUrls: urls }))
      .toEqual({ bookmarks: { count: 1, limited: false }, history: { count: 2, limited: false, withBookmarks: 1 } });
    expect((await env.service.countSources('docs', 10, { tabsOn: true, bookmarksOn: true, bookmarks: false, history: true, bookmarkUrls: urls })).history)
      .toEqual({ count: 1, limited: false, withBookmarks: 1 });
    expect(await env.service.countSources('docs', 30, { tabsOn: true, bookmarks: false, history: true, bookmarkUrls: null }))
      .toEqual({ bookmarks: null, history: null });
    expect(env.api.history.search).toHaveBeenCalledTimes(2); // The two normal-window counts; never the private one.
  });

  it('records each tip once, never the retired "New" counter, and saves defaults without Contents', async () => {
    const env = withBookmarks();
    env.api.storage.local.get = vi.fn(async () => ({ searchTipsShown: { tabs: true }, searchBookmarksNew: 3 }));
    env.api.storage.local.set = vi.fn(async () => {});
    await env.service.noteHints({ opened: true, usedBookmarks: true });
    await env.service.noteHints({ tip: 'bookmarks' });
    await env.service.noteHints({ tip: 'tabs' });
    await env.service.noteHints({ tip: 'evil' });
    expect(env.api.storage.local.set.mock.calls).toEqual([[{ searchTipsShown: { tabs: true, bookmarks: true } }]]);
    expect(await env.service.saveDefaultSources({ tabs: false, bookmarks: true, content: true })).toEqual({ tabs: false, bookmarks: true, history: false });
    expect(env.api.storage.local.set).toHaveBeenLastCalledWith({ searchSources: { tabs: false, bookmarks: true, history: false } });
  });
});

describe('bookmark index after a revoke and a new grant (R15)', () => {
  it('listens on the new bookmarks namespace, so later changes still rebuild the index', async () => {
    const env = fixture();
    let allowed = true;
    const perms = {};
    env.api.permissions = { contains: vi.fn(async () => allowed),
      onAdded: { addListener: fn => { perms.added = fn; } }, onRemoved: { addListener: fn => { perms.removed = fn; } } };
    const namespace = () => {
      const listeners = [];
      const items = [];
      const ev = { addListener: fn => listeners.push(fn) };
      return { items, fire: () => listeners.forEach(fn => fn()), getTree: vi.fn(async () => [{ id: '0', title: '', children: items.map((url, i) => ({ id: String(i), parentId: '0', title: url, url })) }]),
        onCreated: ev, onRemoved: ev, onChanged: ev, onMoved: ev };
    };
    const first = namespace();
    env.api.bookmarks = first;
    const service = createSearchService(env.api);
    service.installFocusTracking();
    expect((await service.searchBookmarks('a')).results).toEqual([]);
    allowed = false; perms.removed({ permissions: ['bookmarks'] });
    const second = namespace();
    env.api.bookmarks = second;
    allowed = true; perms.added({ permissions: ['bookmarks'] });
    await service.searchBookmarks('a');
    second.items.push('https://a.example/');
    second.fire();
    expect((await service.searchBookmarks('a')).results.map(r => r.url)).toEqual(['https://a.example/']);
  });
});

describe('tab group context enrichment', () => {
  it('attaches groupId and optional tabGroups metadata when available', async () => {
    const env = fixture();
    env.tabs[0].groupId = 12;
    env.api.tabGroups = { query: vi.fn(async () => [{ id: 12, title: 'Work', color: 'blue' }]) };
    const ctx = await env.service.getContext(10);
    expect(ctx.tabs.find(t => t.id === env.tabs[0].id)).toMatchObject({ groupId: 12, groupTitle: 'Work', groupColor: 'blue' });
    expect(ctx.tabs.find(t => t.id === env.tabs[1].id).groupId).toBeUndefined();
  });

  it('keeps groupId gracefully when tabGroups API is absent', async () => {
    const env = fixture();
    env.tabs[0].groupId = 9;
    const ctx = await env.service.getContext(10);
    const grouped = ctx.tabs.find(t => t.id === env.tabs[0].id);
    expect(grouped.groupId).toBe(9);
    expect(grouped.groupTitle).toBeUndefined();
  });
});

describe('persistent Search filter (T58)', () => {
  it('persists pinned filter in storage.session per privacy mode and returns it in getContext', async () => {
    const env = fixture();
    const session = new Map([['search.focus.2', 100]]);
    env.api.storage.session = {
      get: vi.fn(async keys => {
        if (keys == null) return Object.fromEntries(session);
        const list = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(list.filter(k => session.has(k)).map(k => [k, session.get(k)]));
      }),
      set: vi.fn(async items => { for (const [k, v] of Object.entries(items)) session.set(k, v); }),
      remove: vi.fn(async keys => { for (const k of [].concat(keys)) session.delete(k); }),
    };
    expect(await env.service.getPinnedFilter(false)).toBeNull();
    const saved = await env.service.setPinnedFilter({ query: '  roadmap  ', sources: { tabs: true, history: true } }, false);
    expect(saved).toEqual({ query: 'roadmap', sources: { tabs: true, bookmarks: false, history: true, content: false } });
    // Normal context sees it; private context stays isolated.
    expect((await env.service.getContext(10)).pinnedFilter).toEqual(saved);
    expect(await env.service.getPinnedFilter(true)).toBeNull();
    expect((await env.service.getContext(30)).pinnedFilter).toBeUndefined();
    // Clearing removes it from session storage.
    expect(await env.service.setPinnedFilter(null, false)).toBeNull();
    expect((await env.service.getContext(10)).pinnedFilter).toBeUndefined();
  });

  it('clears the private pinned filter in Firefox when the last private window closes', async () => {
    const env = fixture();
    const session = new Map();
    let onWindowRemoved;
    let windows = [{ id: 10, incognito: false }, { id: 30, incognito: true }];
    env.api.windows.onRemoved = { addListener: fn => { onWindowRemoved = fn; } };
    env.api.windows.getAll = vi.fn(async () => windows);
    env.api.storage.session = {
      get: vi.fn(async keys => {
        const list = Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(list.filter(k => session.has(k)).map(k => [k, session.get(k)]));
      }),
      set: vi.fn(async items => { for (const [k, v] of Object.entries(items)) session.set(k, v); }),
      remove: vi.fn(async keys => { for (const k of [].concat(keys)) session.delete(k); }),
    };
    env.service.installFocusTracking();
    await env.service.setPinnedFilter({ query: 'normal-q', sources: { tabs: true } }, false);
    await env.service.setPinnedFilter({ query: 'secret-q', sources: { tabs: true } }, true);
    expect((await env.service.getPinnedFilter(true)).query).toBe('secret-q');

    windows = [{ id: 10, incognito: false }];
    onWindowRemoved(30);
    await vi.waitFor(async () => expect(await env.service.getPinnedFilter(true)).toBeNull());
    expect((await env.service.getPinnedFilter(false)).query).toBe('normal-q');
  });

  it("keeps Chrome's private pinned filter in incognito Cache storage, never in shared storage.session", async () => {
    const env = fixture();
    const entries = new Map();
    const caches = {
      open: async () => ({
        match: async key => entries.get(key)?.clone(),
        put: async (key, value) => { entries.set(key, value); },
        delete: async key => { entries.delete(key); },
      }),
    };
    env.api.runtime.getManifest = () => ({ incognito: 'split' });
    const service = createSearchService(env.api, { caches });
    await service.setPinnedFilter({ query: 'private-topic', sources: { tabs: true } }, true);
    expect(env.api.storage.session.set).not.toHaveBeenCalled();
    expect(await service.getPinnedFilter(true)).toEqual({
      query: 'private-topic',
      sources: { tabs: true, bookmarks: false, history: false, content: false },
    });
    // Survives a worker restart in the same private session, and clears cleanly.
    const restarted = createSearchService(env.api, { caches });
    expect((await restarted.getPinnedFilter(true)).query).toBe('private-topic');
    await restarted.setPinnedFilter(null, true);
    expect(await restarted.getPinnedFilter(true)).toBeNull();
  });
});

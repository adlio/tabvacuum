import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  MAX_BATCHES, MAX_STORE_CHARS, MAX_URL_CHARS, addBatch, buildBatch, canReopen, createProperties, planReopen, reopenMessage, undoLabel,
} from '../src/undo-core.js';
import { createUndoService, NOTHING_TO_UNDO } from '../src/undo-service.js';

const web = (id, extra) => ({ id, windowId: 1, index: id, url: `https://s.test/${id}`, title: `T${id}`, pinned: false, groupId: -1, incognito: false, ...extra });

describe('undo rules', () => {
  it.each([
    ['https://a.test/', true, true],
    ['about:blank', true, true],
    ['about:newtab', true, true],
    ['about:config', false, true],
    ['file:///tmp/a.html', false, true],
    ['data:text/html,x', false, true],
    ['chrome://settings/', false, true],
    ['', false, false],
    [`https://a.test/${'x'.repeat(MAX_URL_CHARS)}`, false, false],
  ])('%s can be reopened in Firefox: %s, Chrome: %s', (url, firefox, chrome) => {
    expect(canReopen({ url }, { firefox: true })).toBe(firefox);
    expect(canReopen({ url })).toBe(chrome);
  });

  it('never moves a container tab out of its container', () => {
    expect(canReopen(web(1, { cookieStoreId: 'firefox-container-2' }), { firefox: true })).toBe(false);
    expect(canReopen(web(1, { cookieStoreId: 'firefox-default' }), { firefox: true })).toBe(true);
    expect(canReopen(web(1, { cookieStoreId: 'firefox-private' }), { firefox: true })).toBe(true);
  });

  it('counts what cannot come back, and offers nothing when that is everything', () => {
    const lost = web(2, { url: 'about:config' });
    expect(buildBatch({ id: 'b', closed: [web(1), lost], firefox: true })).toMatchObject({ lost: 1, tabs: [{ id: 1 }] });
    expect(buildBatch({ id: 'b', closed: [lost], firefox: true })).toBeNull();
  });

  it('keeps a bounded number and size of closes, newest last', () => {
    let batches = [];
    for (let i = 0; i < MAX_BATCHES + 3; i++) batches = addBatch(batches, { id: i, tabs: [] });
    expect(batches).toHaveLength(MAX_BATCHES);
    expect(batches.at(-1).id).toBe(MAX_BATCHES + 2);
    const big = { id: 'big', tabs: ['x'.repeat(MAX_STORE_CHARS - 30)] };
    expect(addBatch(batches, big).map(b => b.id)).toEqual(['big']);
    expect(addBatch([], { id: 'huge', tabs: ['x'.repeat(MAX_STORE_CHARS)] })).toEqual([]);
  });

  it('opens by original position, skips tabs still open, and falls back when a window is gone', () => {
    const batch = buildBatch({ id: 'b', closed: [web(4), web(2), web(3), web(9, { windowId: 7, index: 0 })] });
    const plan = planReopen(batch, { openTabIds: [3], windowIds: [1], fallbackWindowId: 1 });
    expect(plan.map(t => [t.id, t.windowId, t.index])).toEqual([[2, 1, 2], [4, 1, 4], [9, 1, undefined]]);
  });

  it('builds what each browser accepts', () => {
    const tab = { url: 'https://a.test/', title: 'A', windowId: 1, index: 2 };
    expect(createProperties(tab)).toEqual({ windowId: 1, active: false, url: tab.url, index: 2 });
    expect(createProperties(tab, { firefox: true })).toMatchObject({ discarded: true, title: 'A' });
    // Firefox refuses these combinations.
    expect(createProperties({ ...tab, pinned: true }, { firefox: true })).toEqual({ windowId: 1, active: false, url: tab.url, index: 2, pinned: true });
    expect(createProperties({ ...tab, url: 'about:newtab' }, { firefox: true })).toEqual({ windowId: 1, active: false, index: 2 });
    expect(createProperties({ ...tab, url: 'about:blank' }, { firefox: true }).discarded).toBeUndefined();
  });

  it('says what came back and what did not, with optional group-access hint', () => {
    expect(reopenMessage(1, 0)).toBe('Reopened 1 tab');
    expect(reopenMessage(3, 1)).toBe("Reopened 3 tabs. 1 tab could not be reopened. Try your browser's Reopen Closed Tab command.");
    expect(reopenMessage(0, 2)).toMatch(/^Could not reopen 2 tabs\./);
    expect(reopenMessage(0, 0)).toBe('Those tabs are already open');
    expect(reopenMessage(2, 0, { groupAccessHint: true })).toMatch(/^Reopened 2 tabs\. Tab group names and colors were not kept\./);
    expect(reopenMessage(2, 1, { groupAccessHint: true })).toMatch(/Reopen Closed Tab command\. Tab group names and colors were not kept\./);
    expect(reopenMessage(0, 2, { groupAccessHint: true })).not.toMatch(/Tab group names/);
  });

  it('labels each close source and falls back to generic wording', () => {
    expect(undoLabel('duplicates')).toBe('Undo closing duplicates');
    expect(undoLabel('blanks')).toBe('Undo closing blank tabs');
    expect(undoLabel('stale')).toBe('Undo closing stale tabs');
    expect(undoLabel('search')).toBe('Undo closing from Search');
    expect(undoLabel(undefined)).toBe('Undo last close');
    expect(undoLabel('unknown')).toBe('Undo last close');
    expect(buildBatch({ id: 'b', closed: [web(1)], source: 'duplicates' }).source).toBe('duplicates');
    expect(buildBatch({ id: 'b', closed: [web(1)], source: 'bogus' })).not.toHaveProperty('source');
  });
});

describe('undo service', () => {
  let tabs, windows, session, api, removed;
  beforeEach(() => {
    tabs = [web(1), web(2), web(3)];
    windows = [{ id: 1, type: 'normal', focused: true, incognito: false }];
    session = {};
    removed = undefined;
    let next = 100;
    api = {
      runtime: { getURL: () => 'chrome-extension://x/' },
      extension: {},
      storage: { session: {
        get: async key => ({ [key]: structuredClone(session[key]) }),
        set: vi.fn(async items => { Object.assign(session, structuredClone(items)); }),
        remove: async key => { delete session[key]; },
      } },
      windows: { getAll: async () => windows, onRemoved: { addListener: fn => { removed = fn; } } },
      tabs: {
        query: async () => tabs.map(t => ({ ...t })),
        create: vi.fn(async p => { const tab = { id: next++, groupId: -1, incognito: false, ...p }; tabs.push(tab); return tab; }),
        group: vi.fn(async ({ groupId }) => groupId ?? 77),
      },
      tabGroups: { get: async () => ({ id: 5, title: 'Work', color: 'green', collapsed: true, windowId: 1 }), update: vi.fn(async () => {}) },
    };
  });
  const close = async (service, ids, isPrivate = false) => {
    const commit = await service.begin(ids, isPrivate);
    tabs = tabs.filter(t => !ids.includes(t.id));
    return commit(ids);
  };

  it('undoes closes newest first, and a named close out of order', async () => {
    const service = createUndoService(api);
    const first = await close(service, [1]);
    const second = await close(service, [2]);
    await close(service, [3]);
    expect(first.count).toBe(1);
    await service.undo({ isPrivate: false });
    expect(api.tabs.create.mock.lastCall[0].url).toBe('https://s.test/3');
    await service.undo({ isPrivate: false, batchId: first.id });
    expect(api.tabs.create.mock.lastCall[0].url).toBe('https://s.test/1');
    expect(await service.peek(false)).toEqual({ id: second.id, count: 1 });
  });

  it('two quick undos of one close open it once', async () => {
    const service = createUndoService(api);
    const { id } = await close(service, [1, 2]);
    const replies = await Promise.all([service.undo({ isPrivate: false, batchId: id }), service.undo({ isPrivate: false, batchId: id })]);
    expect(replies.map(r => r.message)).toEqual(['Reopened 2 tabs', NOTHING_TO_UNDO]);
    expect(api.tabs.create).toHaveBeenCalledTimes(2);
  });

  it('survives a restarted worker', async () => {
    await close(createUndoService(api), [2]);
    expect((await createUndoService(api).undo({ isPrivate: false })).message).toBe('Reopened 1 tab');
  });

  it('exempts each page from duplicate prevention before opening it', async () => {
    const order = [];
    const service = createUndoService(api, { beforeOpen: async url => { order.push(`allow ${url}`); throw new Error('x'); } });
    await close(service, [2]);
    api.tabs.create.mockImplementation(async p => { order.push(`open ${p.url}`); return { id: 9 }; });
    await service.undo({ isPrivate: false });
    expect(order).toEqual(['allow https://s.test/2', 'open https://s.test/2']);
  });

  it('rejoins a group that is still open, and rebuilds one that is not', async () => {
    tabs = [web(1, { groupId: 5 }), web(2, { groupId: 5 }), web(3)];
    const service = createUndoService(api);
    await close(service, [2]);
    await service.undo({ isPrivate: false });
    expect(api.tabs.group).toHaveBeenLastCalledWith({ groupId: 5, tabIds: [100] });
    expect(api.tabGroups.update).not.toHaveBeenCalled();
    tabs = [web(1, { groupId: 5 }), web(2, { groupId: 5 }), web(3)];
    await close(service, [1, 2]);
    await service.undo({ isPrivate: false });
    expect(api.tabs.group).toHaveBeenLastCalledWith({ tabIds: [101, 102], createProperties: { windowId: 1 } });
    expect(api.tabGroups.update).toHaveBeenCalledWith(77, { title: 'Work', color: 'green', collapsed: true });
  });

  it('hints how to keep group names only when rebuilding a closed group without optional tabGroups access', async () => {
    delete api.tabGroups;
    api.runtime.getManifest = () => ({ optional_permissions: ['bookmarks', 'tabGroups'] });
    const service = createUndoService(api);

    // Rejoining an existing group keeps its live metadata: no hint.
    tabs = [web(1, { groupId: 5 }), web(2, { groupId: 5 }), web(3)];
    await close(service, [2]);
    expect((await service.undo({ isPrivate: false })).message).toBe('Reopened 1 tab');

    // Rebuilding a closed group without optional tabGroups access shows the hint.
    tabs = [web(1, { groupId: 5 }), web(2, { groupId: 5 }), web(3)];
    await close(service, [1, 2]);
    expect((await service.undo({ isPrivate: false })).message).toMatch(/^Reopened 2 tabs\. .*allow tab group access in Settings/);

    // Ungrouped tabs show no hint.
    tabs = [web(1), web(2)];
    await close(service, [2]);
    expect((await service.undo({ isPrivate: false })).message).toBe('Reopened 1 tab');

    // A browser where tabGroups is not an optional permission shows no hint.
    api.runtime.getManifest = () => ({ optional_permissions: ['bookmarks'] });
    tabs = [web(1, { groupId: 5 }), web(2, { groupId: 5 }), web(3)];
    await close(service, [1, 2]);
    expect((await service.undo({ isPrivate: false })).message).toBe('Reopened 2 tabs');
  });

  it('preserves batch source in peek when provided', async () => {
    const service = createUndoService(api);
    const commit = await service.begin([1], false, { source: 'search' });
    tabs = tabs.filter(t => t.id !== 1);
    const batch = await commit([1]);
    expect(await service.peek(false)).toEqual({ id: batch.id, count: 1, source: 'search' });
  });

  it('works without tab groups, and reports a tab the browser refuses', async () => {
    delete api.tabGroups; delete api.tabs.group;
    tabs[0].groupId = 5;
    const service = createUndoService(api);
    await close(service, [1, 2]);
    api.tabs.create.mockRejectedValueOnce(new Error('Illegal URL'));
    expect((await service.undo({ isPrivate: false })).message).toMatch(/^Reopened 1 tab\. 1 tab could not/);
  });

  it('keeps the close when there is no window to open it in', async () => {
    const service = createUndoService(api);
    await close(service, [1]);
    windows = [];
    await expect(service.undo({ isPrivate: false })).rejects.toThrow(/Open a browser window/);
    expect((await service.peek(false)).count).toBe(1);
  });

  it('keeps private and normal closes apart, and forgets private ones with the last private window', async () => {
    const service = createUndoService(api);
    service.install();
    windows.push({ id: 8, type: 'normal', incognito: true });
    tabs.push(web(20, { windowId: 8, incognito: true }));
    expect(await close(service, [1, 20], true)).toMatchObject({ count: 1, isPrivate: true });
    expect(await service.peek(false)).toBeNull();
    expect((await service.peek(true)).count).toBe(1);
    windows.pop();
    removed(8);
    await vi.waitFor(() => expect(session).toEqual({}));
  });

  it("Chrome's private worker keeps closed tabs in private storage, never in shared session storage", async () => {
    api.runtime.getManifest = () => ({ incognito: 'split' });
    windows = [{ id: 8, type: 'normal', incognito: true }];
    tabs = [web(20, { windowId: 8, incognito: true })];
    const entries = new Map();
    const caches = { open: async () => ({ match: async key => entries.get(key)?.clone(), put: async (key, value) => { entries.set(key, value); } }) };
    await close(createUndoService(api, { caches }), [20], true);
    expect(session).toEqual({});
    const restarted = createUndoService(api, { caches });
    restarted.install();
    expect(removed).toBeUndefined();
    expect((await restarted.undo({ isPrivate: true })).message).toBe('Reopened 1 tab');
    expect(await restarted.peek(true)).toBeNull();
  });
});

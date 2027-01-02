// Exercises background.js through its real listeners: runtime messages,
// keyboard commands and context-menu clicks. All mocks are private to this file.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const launcher = vi.hoisted(() => ({
  handleMessage: vi.fn(),
  launch: vi.fn(),
  installCleanup: vi.fn(),
}));

vi.mock('../src/search-service.js', () => ({
  createSearchService: () => ({ installFocusTracking: vi.fn() }),
}));
vi.mock('../src/search-launcher.js', () => ({
  createSearchLauncher: () => launcher,
}));

const EXT = 'tabvacuum@adlio';
const BASE = 'moz-extension://uuid/';
const POPUP = { id: EXT, url: `${BASE}popup.html` };
const OPTIONS = { id: EXT, url: `${BASE}options.html` };

let api;
let listeners;

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const DAY = 24 * 60 * 60 * 1000;

function fakeBrowser() {
  listeners = {};
  // Calls every listener registered under a name (the stale service adds its
  // own); replies with the first defined return value.
  const registered = {};
  const on = name => ({
    addListener: fn => {
      (registered[name] ??= []).push(fn);
      listeners[name] = (...args) => {
        let result;
        for (const listener of registered[name]) {
          const value = listener(...args);
          if (result === undefined) result = value;
        }
        return result;
      };
    },
  });
  const old = Date.now() - 30 * DAY;
  const tab = (id, url, extra) => ({
    id, windowId: 1, index: id - 1, url, title: url, active: false, pinned: false, audible: false,
    incognito: false, status: 'complete', lastAccessed: old, ...extra,
  });
  const tabs = [
    tab(1, 'https://b.example/', { active: true, lastAccessed: Date.now() }),
    tab(2, 'https://a.example/'),
    tab(3, 'https://a.example/'),
  ];
  let local = {};
  let session = {};
  const read = (store, keys) => (keys && typeof keys === 'object' && !Array.isArray(keys)
    ? Object.fromEntries(Object.entries(keys).map(([k, d]) => [k, k in store ? store[k] : d]))
    : Object.fromEntries([keys].flat().filter(k => k in store).map(k => [k, store[k]])));
  const copy = value => JSON.parse(JSON.stringify(value));
  return {
    runtime: {
      id: EXT,
      getURL: path => BASE + path,
      onMessage: on('message'),
      onInstalled: on('installed'),
    },
    tabs: {
      query: vi.fn(async () => tabs.map(t => ({ ...t }))),
      get: vi.fn(async id => {
        const found = tabs.find(t => t.id === id);
        if (!found) throw new Error('No tab');
        return { ...found };
      }),
      remove: vi.fn(async () => {}),
      move: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
    },
    windows: {
      get: vi.fn(async (id, options) => (id === 1
        ? { id: 1, type: 'normal', incognito: false, ...(options?.populate ? { tabs: tabs.map(t => ({ ...t })) } : {}) }
        : Promise.reject(new Error('No window')))),
      getAll: vi.fn(async () => [{ id: 1, type: 'normal', incognito: false, tabs: tabs.map(t => ({ ...t })) }]),
      getCurrent: vi.fn(async () => ({ id: 1 })),
      getLastFocused: vi.fn(async () => ({ id: 1, incognito: false })),
      remove: vi.fn(async () => {}),
    },
    history: { search: vi.fn(async () => []), getVisits: vi.fn(async () => []) },
    storage: {
      local: {
        get: vi.fn(async keys => read(local, keys)),
        set: vi.fn(async items => { local = { ...local, ...copy(items) }; }),
        remove: vi.fn(async keys => { for (const k of [keys].flat()) delete local[k]; }),
      },
      session: {
        get: vi.fn(async keys => copy(read(session, keys))),
        set: vi.fn(async items => { session = { ...session, ...copy(items) }; }),
        remove: vi.fn(async keys => { for (const k of [keys].flat()) delete session[k]; }),
      },
    },
    alarms: {
      create: vi.fn(async () => {}), get: vi.fn(async () => undefined), clear: vi.fn(async () => true),
      onAlarm: on('alarm'),
    },
    action: { openPopup: vi.fn(async () => {}) },
    notifications: { create: vi.fn(async () => 'id') },
    contextMenus: { create: vi.fn(), onClicked: on('menu') },
    commands: { onCommand: on('command') },
  };
}

// Sends a message through the real onMessage listener; resolves with the reply.
function send(message, sender = POPUP) {
  let reply;
  const replied = new Promise(resolve => { reply = resolve; });
  const sendResponse = vi.fn(reply);
  const kept = listeners.message(message, sender, sendResponse);
  return { kept, replied, sendResponse };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const messages = () => api.notifications.create.mock.calls.map(args => args.at(-1).message);
// Firefox's notification for a close adds the undo hint after the result.
const withUndo = message => `${message.replace(/\.$/, '')}. Click here to undo.`;

beforeEach(async () => {
  vi.resetModules();
  launcher.handleMessage.mockReset().mockReturnValue(undefined);
  launcher.launch.mockReset().mockResolvedValue({ message: 'ok' });
  api = fakeBrowser();
  globalThis.browser = api;
  await import('../src/background.js');
  // Worker start observes tabs and reconciles the schedule; tests count calls after that.
  await flush();
  vi.clearAllMocks();
});

afterEach(() => {
  delete globalThis.browser;
});

describe('popup actions notify once and keep the reply shape', () => {
  it.each([
    ['closeDuplicates', {}],
    ['closeBlankTabs', {}],
    ['mergeWindows', {}],
    ['sortTabs', { criteria: 'url', direction: 'asc' }],
  ])('%s replies with its message after one notification', async (command, params) => {
    const { kept, replied } = send({ command, ...params });
    expect(kept).toBe(true);
    const result = await replied;
    expect(typeof result.message).toBe('string');
    expect(result.error).toBeUndefined();
    expect(result.notificationError).toBeUndefined();
    expect(messages()).toEqual([command === 'closeDuplicates' ? withUndo(result.message) : result.message]);
    expect(api.notifications.create.mock.lastCall.at(-1)).toEqual(
      expect.objectContaining({ type: 'basic', title: "Aaron's Tab Vacuum", iconUrl: 'icons/icon-96.png' }));
  });

  it('closes the duplicate tab and notifies its message', async () => {
    const result = await send({ command: 'closeDuplicates' }).replied;
    expect(api.tabs.remove).toHaveBeenCalledWith([3]);
    expect(messages()).toEqual([withUndo(result.message)]);
  });

  it('notifies a no-op result', async () => {
    api.tabs.query.mockResolvedValue([{ id: 1, windowId: 1, index: 0, url: 'https://only.example/' }]);
    const result = await send({ command: 'closeDuplicates' }).replied;
    expect(api.tabs.remove).not.toHaveBeenCalled();
    expect(result.error).toBeUndefined();
    expect(messages()).toEqual([result.message]);
  });

  it('reports an action failure as an error and notifies it once', async () => {
    api.tabs.remove.mockRejectedValue(new Error('Tab is gone'));
    const result = await send({ command: 'closeDuplicates' }).replied;
    expect(result).toEqual({ error: 'Tab is gone', message: 'Error: Tab is gone' });
    expect(messages()).toEqual(['Error: Tab is gone']);
  });

  it('keeps completed work as success when the notification fails', async () => {
    api.notifications.create.mockRejectedValue(new Error('Notifications blocked'));
    const result = await send({ command: 'closeDuplicates' }).replied;
    expect(api.tabs.remove).toHaveBeenCalledWith([3]);
    expect(result.error).toBeUndefined();
    expect(result.message).toMatch(/\S/);
    expect(result.notificationError).toBe('Notifications blocked');
    expect(api.notifications.create).toHaveBeenCalledTimes(1);
  });

  it('keeps an action error when the notification also fails', async () => {
    api.tabs.remove.mockRejectedValue(new Error('Tab is gone'));
    api.notifications.create.mockRejectedValue(new Error('Notifications blocked'));
    const result = await send({ command: 'closeDuplicates' }).replied;
    expect(result).toEqual({
      error: 'Tab is gone', message: 'Error: Tab is gone', notificationError: 'Notifications blocked',
    });
  });

  it('handles a synchronously throwing notifications API', async () => {
    api.notifications.create.mockImplementation(() => { throw new Error('No API'); });
    const result = await send({ command: 'closeBlankTabs' }).replied;
    expect(result.error).toBeUndefined();
    expect(result.notificationError).toBe('No API');
  });

  it('does not reply before the action and its notification finish', async () => {
    const removal = deferred();
    const shown = deferred();
    api.tabs.remove.mockReturnValue(removal.promise);
    api.notifications.create.mockReturnValue(shown.promise);
    const { replied, sendResponse } = send({ command: 'closeDuplicates' });

    await flush();
    expect(api.tabs.remove).toHaveBeenCalled();
    expect(api.notifications.create).not.toHaveBeenCalled();
    expect(sendResponse).not.toHaveBeenCalled();

    removal.resolve();
    await flush();
    expect(api.notifications.create).toHaveBeenCalledTimes(1);
    expect(sendResponse).not.toHaveBeenCalled();

    shown.resolve('id');
    const result = await replied;
    expect(result.error).toBeUndefined();
    expect(sendResponse).toHaveBeenCalledTimes(1);
  });

  it('finishes the action and notifies even when the caller has closed', async () => {
    const sendResponse = vi.fn(() => { throw new Error('Receiving end does not exist'); });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      expect(listeners.message({ command: 'closeDuplicates' }, POPUP, sendResponse)).toBe(true);
      await flush(); await flush();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
    expect(api.tabs.remove).toHaveBeenCalledWith([3]);
    expect(api.notifications.create).toHaveBeenCalledTimes(1);
    expect(sendResponse).toHaveBeenCalledTimes(1);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe('settings and search messages keep their behavior', () => {
  it('getSettings and saveSettings do not notify', async () => {
    const settings = await send({ command: 'getSettings' }, OPTIONS).replied;
    expect(settings.searchScope).toBe('all');
    const saved = await send({ command: 'saveSettings', settings: { skipPinned: false } }, OPTIONS).replied;
    expect(saved).toEqual({ message: 'Settings saved' });
    expect(api.storage.local.set).toHaveBeenCalledWith({ skipPinned: false, staleRuleRevision: expect.any(String) });
    expect(api.notifications.create).not.toHaveBeenCalled();
  });

  it('getSettings failure still replies with an error and does not notify', async () => {
    api.storage.local.get.mockRejectedValue(new Error('Storage down'));
    const result = await send({ command: 'getSettings' }, OPTIONS).replied;
    expect(result).toEqual({ error: 'Storage down', message: 'Error: Storage down' });
    expect(api.notifications.create).not.toHaveBeenCalled();
  });

  it('launchSearch success replies with the launcher result and does not notify', async () => {
    const result = await send({ command: 'launchSearch' }).replied;
    expect(result).toEqual({ message: 'ok' });
    expect(launcher.launch).toHaveBeenCalledWith(undefined, undefined);
    expect(api.notifications.create).not.toHaveBeenCalled();
  });

  it('launchSearch failure returns the error and notifies it once', async () => {
    launcher.launch.mockRejectedValue(new Error('denied'));
    const result = await send({ command: 'launchSearch' }).replied;
    expect(result.error).toMatch(/Could not open Search tabs/);
    expect(messages()).toEqual([result.error]);
  });

  it('launchSearch failure still replies when its notification fails', async () => {
    launcher.launch.mockRejectedValue(new Error('denied'));
    api.notifications.create.mockRejectedValue(new Error('blocked'));
    const result = await send({ command: 'launchSearch' }).replied;
    expect(result.error).toMatch(/Could not open Search tabs/);
  });

  it('token-authorized search messages still route to the launcher, untrusted senders included', async () => {
    const sender = { id: EXT, url: 'https://site.example/' };
    launcher.handleMessage.mockReturnValue(Promise.resolve({ closed: true }));
    const { kept, replied } = send({ command: 'closeSearch', token: 't' }, sender);
    expect(kept).toBe(true);
    expect(await replied).toEqual({ closed: true });
    expect(launcher.handleMessage).toHaveBeenCalledWith({ command: 'closeSearch', token: 't' }, sender);
    expect(api.notifications.create).not.toHaveBeenCalled();
  });
});

describe('untrusted senders stay restricted', () => {
  it.each([
    ['a content script', { id: EXT, url: 'https://site.example/' }],
    ['the embedded search page', { id: EXT, url: `${BASE}search.html` }],
    ['another extension', { id: 'other@ext', url: `${BASE}popup.html` }],
  ])('ignores tab actions from %s', async (_, sender) => {
    const sendResponse = vi.fn();
    expect(listeners.message({ command: 'closeDuplicates' }, sender, sendResponse)).toBeUndefined();
    await flush();
    expect(api.tabs.query).not.toHaveBeenCalled();
    expect(api.notifications.create).not.toHaveBeenCalled();
    expect(sendResponse).not.toHaveBeenCalled();
  });

  it('ignores unknown commands and inherited property names', () => {
    expect(listeners.message({ command: 'toString' }, POPUP, vi.fn())).toBeUndefined();
    expect(listeners.message({ command: 'nope' }, POPUP, vi.fn())).toBeUndefined();
  });
});

describe('keyboard commands', () => {
  it.each(['close-duplicates', 'merge-windows', 'sort-tabs', 'close-blank'])(
    '%s notifies its result once', async command => {
      await listeners.command(command, { id: 1 });
      expect(api.notifications.create).toHaveBeenCalledTimes(1);
      expect(messages()[0]).not.toMatch(/^Error/);
    });

  it('sort-tabs uses the saved sort settings without overwriting them', async () => {
    api.tabs.query.mockResolvedValue([
      { id: 1, windowId: 1, url: 'https://a.example/', title: 'Alpha', pinned: false },
      { id: 2, windowId: 1, url: 'https://z.example/', title: 'Zeta', pinned: false },
      { id: 3, windowId: 1, url: 'https://m.example/', title: 'Middle', pinned: false },
    ]);
    api.storage.local.get.mockImplementation(async d => ({ ...d, lastSortCriteria: 'title', lastSortDirection: 'desc' }));
    await listeners.command('sort-tabs', { id: 1 });
    expect(messages()).toEqual(['Sorted 3 tabs by title']);
    expect(api.tabs.move.mock.calls.map(([id]) => id)).toEqual([2, 3, 1]);
    expect(api.storage.local.set).not.toHaveBeenCalled();
  });

  it('one-off popup and context-menu sorts do not overwrite saved default sort settings', async () => {
    await send({ command: 'saveSettings', settings: { lastSortCriteria: 'frecency', lastSortDirection: 'desc' } }, OPTIONS).replied;
    api.storage.local.set.mockClear();

    await send({ command: 'sortTabs', criteria: 'url', direction: 'asc' }).replied;
    await listeners.menu({ menuItemId: 'tv-sort-title' });

    expect(api.storage.local.set).not.toHaveBeenCalled();
    const settings = await send({ command: 'getSettings' }, OPTIONS).replied;
    expect(settings).toMatchObject({ lastSortCriteria: 'frecency', lastSortDirection: 'desc' });
  });

  it('an action failure is notified and does not reject the listener', async () => {
    api.tabs.remove.mockRejectedValue(new Error('Tab is gone'));
    await expect(listeners.command('close-duplicates', { id: 1 })).resolves.toBeUndefined();
    expect(messages()).toEqual(['Error: Tab is gone']);
  });

  it('a notification failure does not reject the listener', async () => {
    api.notifications.create.mockRejectedValue(new Error('blocked'));
    await expect(listeners.command('close-blank', { id: 1 })).resolves.toBeUndefined();
  });

  it('search-tabs launches with the command tab and does not notify on success', async () => {
    const tab = { id: 7 };
    await listeners.command('search-tabs', tab);
    // Only the shortcut asks whether the page has keyboard focus (issue #27).
    expect(launcher.launch).toHaveBeenCalledWith(tab, { requireFocus: true });
    expect(api.notifications.create).not.toHaveBeenCalled();
  });

  it('search-tabs failure does not reject even when notifying fails', async () => {
    launcher.launch.mockRejectedValue(new Error('denied'));
    api.notifications.create.mockRejectedValue(new Error('blocked'));
    await expect(listeners.command('search-tabs', { id: 7 })).resolves.toBeUndefined();
  });

  it('unknown commands do nothing', async () => {
    await listeners.command('unknown', { id: 1 });
    expect(api.notifications.create).not.toHaveBeenCalled();
  });

  describe('toggle-vertical-tabs', () => {
    // The mock omits browserSettings, matching Chrome and Firefox < 142.
    it('reports the version requirement when the API is absent, changing nothing', async () => {
      await listeners.command('toggle-vertical-tabs', { id: 1 });
      expect(messages()).toEqual(['Vertical tabs are available in Firefox 142 or newer.']);
    });

    it('turns vertical tabs on when they are off', async () => {
      const set = vi.fn(async () => {});
      api.browserSettings = { verticalTabs: { get: vi.fn(async () => ({ value: false })), set } };
      await listeners.command('toggle-vertical-tabs', { id: 1 });
      expect(set).toHaveBeenCalledWith({ value: true });
      expect(messages()).toEqual(['Vertical tabs on']);
    });

    it('turns vertical tabs off when they are on', async () => {
      const set = vi.fn(async () => {});
      api.browserSettings = { verticalTabs: { get: vi.fn(async () => ({ value: true })), set } };
      await listeners.command('toggle-vertical-tabs', { id: 1 });
      expect(set).toHaveBeenCalledWith({ value: false });
      expect(messages()).toEqual(['Vertical tabs off']);
    });

    it('notifies the error and does not reject when the API fails', async () => {
      api.browserSettings = { verticalTabs: { get: vi.fn(async () => { throw new Error('API error'); }), set: vi.fn() } };
      await expect(listeners.command('toggle-vertical-tabs', { id: 1 })).resolves.toBeUndefined();
      expect(messages()).toEqual(['Error: API error']);
    });
  });
});

describe('context menu', () => {
  it.each(['tv-dupes', 'tv-merge', 'tv-sort-site', 'tv-sort-url', 'tv-sort-title', 'tv-sort-last', 'tv-sort-visit', 'tv-sort-frecency', 'tv-blank'])(
    '%s notifies its result once', async menuItemId => {
      await listeners.menu({ menuItemId });
      expect(api.notifications.create).toHaveBeenCalledTimes(1);
      expect(messages()[0]).not.toMatch(/^Error/);
    });

  it('an action failure is notified and does not reject the listener', async () => {
    api.windows.getAll.mockRejectedValue(new Error('No windows'));
    await expect(listeners.menu({ menuItemId: 'tv-merge' })).resolves.toBeUndefined();
    expect(messages()).toEqual(['Error: No windows']);
  });

  it('a notification failure does not reject the listener', async () => {
    api.notifications.create.mockRejectedValue(new Error('blocked'));
    await expect(listeners.menu({ menuItemId: 'tv-dupes' })).resolves.toBeUndefined();
    expect(api.tabs.remove).toHaveBeenCalledWith([3]);
  });

  it('the parent Sort Tabs item does nothing', async () => {
    await listeners.menu({ menuItemId: 'tv-sort' });
    expect(api.notifications.create).not.toHaveBeenCalled();
  });
});

describe('stale tabs', () => {
  const STALE_COMMANDS = ['getStaleState', 'setStaleRule', 'closeStalePreview', 'staleEditor', 'consumeStaleIntent'];

  it('the immediate stale-close command is gone', async () => {
    expect(listeners.message({ command: 'closeStaleTabs' }, POPUP, vi.fn())).toBeUndefined();
    await flush();
    expect(api.tabs.remove).not.toHaveBeenCalled();
  });

  it.each([
    ['a content script', { id: EXT, url: 'https://site.example/' }],
    ['the embedded search page', { id: EXT, url: `${BASE}search.html` }],
    ['another extension', { id: 'other@ext', url: `${BASE}popup.html` }],
  ])('ignores stale commands and settings writes from %s', async (_, sender) => {
    for (const command of [...STALE_COMMANDS, 'saveSettings']) {
      const message = { command, windowId: 1, previewId: 'p', settings: { autoCloseStaleEnabled: true }, open: true };
      expect(listeners.message(message, sender, vi.fn())).toBeUndefined();
    }
    await flush();
    expect(api.tabs.remove).not.toHaveBeenCalled();
    expect(api.storage.local.set).not.toHaveBeenCalled();
    expect(api.action.openPopup).not.toHaveBeenCalled();
  });

  it('previews, then closes only after an explicit close, with one notification', async () => {
    const state = await send({ command: 'getStaleState', windowId: 1 }).replied;
    expect(state.preview).toMatchObject({ count: 2, windowCount: 1 });
    expect(state.auto).toMatchObject({ enabled: false, available: true, count: 2 });
    expect(api.tabs.remove).not.toHaveBeenCalled();
    expect(api.notifications.create).not.toHaveBeenCalled();

    const result = await send({ command: 'closeStalePreview', windowId: 1, previewId: state.preview.id }).replied;
    expect(result).toEqual({ message: 'Closed 2 tabs.', closed: 2, skipped: 0, failed: 0 });
    expect(api.tabs.remove.mock.calls).toEqual([[2], [3]]);
    expect(messages()).toEqual([withUndo(result.message)]);

    const replay = await send({ command: 'closeStalePreview', windowId: 1, previewId: state.preview.id }).replied;
    expect(replay.error).toMatch(/out of date/);
    expect(api.tabs.remove).toHaveBeenCalledTimes(2);
  });

  it('setStaleRule validates and saves only the stale rule', async () => {
    expect(await send({ command: 'setStaleRule', windowId: 1, settings: { staleThresholdMs: 0 } }).replied)
      .toMatchObject({ error: expect.stringMatching(/whole number/) });
    expect(await send({ command: 'setStaleRule', windowId: 1, settings: { searchScope: 'current' } }).replied)
      .toMatchObject({ error: expect.any(String) });
    expect(await send({ command: 'setStaleRule', windowId: 1, settings: { staleThresholdMs: 2 * DAY } }).replied)
      .toEqual({ message: 'Settings saved' });
    expect(api.storage.local.set).toHaveBeenCalledTimes(1);
    expect(api.notifications.create).not.toHaveBeenCalled();
  });

  it('setStaleRule will not enable automation on a legacy threshold the editor would reject', async () => {
    await api.storage.local.set({ staleThresholdMs: 90 * 60 * 1000 });
    vi.clearAllMocks();
    const reply = await send({ command: 'setStaleRule', windowId: 1, settings: { autoCloseStaleEnabled: true } }).replied;
    expect(reply.error).toMatch(/whole number of hours or days/);
    expect(api.storage.local.set).not.toHaveBeenCalled();
    expect(api.alarms.create).not.toHaveBeenCalled();
    expect(api.tabs.remove).not.toHaveBeenCalled();
  });

  it('the generic saveSettings goes through the same gate', async () => {
    const bad = await send({ command: 'saveSettings', settings: { staleThresholdMs: -1 } }, OPTIONS).replied;
    expect(bad.error).toMatch(/whole number/);
    const noWindow = await send({ command: 'saveSettings', settings: { autoCloseStaleEnabled: true } }, OPTIONS).replied;
    expect(noWindow.error).toMatch(/normal/);
    expect(api.storage.local.set).not.toHaveBeenCalled();
    const ok = await send({ command: 'setStaleRule', windowId: 1, settings: { autoCloseStaleEnabled: true } }).replied;
    expect(ok).toEqual({ message: 'Settings saved' });
    expect(api.alarms.create).toHaveBeenCalledWith('atv-stale-sweep', { when: expect.any(Number) });
    expect(api.tabs.remove).not.toHaveBeenCalled();
  });

  it('serves the editor lease and the one-shot intent', async () => {
    const { editorId } = await send({ command: 'staleEditor', windowId: 1, open: true }).replied;
    expect(editorId).toMatch(/\S/);
    expect(await send({ command: 'staleEditor', windowId: 1, editorId, open: false }).replied).toEqual({ editorId: null });
    expect(await send({ command: 'consumeStaleIntent', windowId: 1 }).replied).toEqual({ open: false });
  });

  it.each([
    ['keyboard shortcut', () => listeners.command('close-stale', { id: 1, windowId: 1, incognito: false })],
    ['context menu', () => listeners.menu({ menuItemId: 'tv-stale' }, { id: 1, windowId: 1, incognito: false })],
  ])('the %s opens the toolbar menu at once with stale controls, closing nothing', async (_, invoke) => {
    const done = invoke();
    // Called before any await, so the user gesture still applies.
    expect(api.action.openPopup).toHaveBeenCalledWith({ windowId: 1 });
    await done;
    expect(await send({ command: 'consumeStaleIntent', windowId: 1 }).replied).toEqual({ open: true });
    expect(await send({ command: 'consumeStaleIntent', windowId: 1 }).replied).toEqual({ open: false });
    expect(api.tabs.remove).not.toHaveBeenCalled();
    expect(api.notifications.create).not.toHaveBeenCalled();
  });

  it('a refused popup explains the toolbar path, with no fallback window', async () => {
    api.action.openPopup.mockRejectedValue(new Error('not allowed'));
    await expect(listeners.command('close-stale', { id: 1, windowId: 1 })).resolves.toBeUndefined();
    expect(messages()).toEqual([expect.stringMatching(/toolbar button, then choose Stale Tabs/)]);
    expect(api.tabs.remove).not.toHaveBeenCalled();
    expect(await send({ command: 'consumeStaleIntent', windowId: 1 }).replied).toEqual({ open: false });
  });

  it('labels the context-menu item as opening the controls', () => {
    listeners.installed({ reason: 'update' });
    expect(api.contextMenus.create).toHaveBeenCalledWith(expect.objectContaining({ id: 'tv-stale', title: 'Review Stale Tabs…' }));
  });

  it('removes the retired Bookmarks "New" counter on update and stores nothing on install', async () => {
    await api.storage.local.set({ searchBookmarksNew: 4 });
    api.storage.local.set.mockClear();
    listeners.installed({ reason: 'update' });
    await Promise.resolve();
    expect(api.storage.local.remove).toHaveBeenCalledWith('searchBookmarksNew');
    expect(await api.storage.local.get({ searchBookmarksNew: null })).toEqual({ searchBookmarksNew: null });
    api.storage.local.remove.mockClear();
    listeners.installed({ reason: 'install' });
    expect(api.storage.local.remove).not.toHaveBeenCalled();
    expect(api.storage.local.set).not.toHaveBeenCalledWith(expect.objectContaining({ searchBookmarksNew: expect.anything() }));
  });
});

describe('bounded history sorting, context isolation, menus, and safe replies', () => {
  it('history-based sort counts visits to the exact URL once per URL, and skips pinned/non-web tabs', async () => {
    const now = Date.now();
    api.tabs.query.mockResolvedValue([
      { id: 1, windowId: 1, url: 'https://pinned.example/', pinned: true },
      { id: 2, windowId: 1, url: 'about:blank', pinned: false },
      { id: 3, windowId: 1, url: 'https://old-popular.example/', pinned: false },
      { id: 4, windowId: 1, url: 'https://old-popular.example/', pinned: false },
      { id: 5, windowId: 1, url: 'https://recent.example/', pinned: false },
    ]);
    const visits = (count, last) => Array.from({ length: count }, (_, i) => ({ visitTime: last - i }));
    api.history.getVisits.mockImplementation(async ({ url }) => {
      if (url === 'https://old-popular.example/') return visits(40, now - 10 * DAY).reverse();
      if (url === 'https://recent.example/') return visits(5, now - 1000);
      return [];
    });

    const result = await send({ command: 'sortTabs', criteria: 'frecency', direction: 'desc' }).replied;
    expect(result.error).toBeUndefined();
    // Only the 2 unique unpinned web URLs were queried (not pinned or about:blank).
    expect(api.history.getVisits.mock.calls.map(([{ url }]) => url)).toEqual(['https://old-popular.example/', 'https://recent.example/']);
    // old-popular frecency: 40 * 0.4 = 16; recent frecency: 5 * 1.0 = 5; about:blank: 0.
    expect(api.tabs.move.mock.calls.map(([id]) => id)).toEqual([3, 4, 5, 2]);
  });

  it('history-based sort uses history.search fast path for exact matches and falls back to getVisits when missing or failing', async () => {
    const now = Date.now();
    api.tabs.query.mockResolvedValue([
      { id: 4, windowId: 1, url: 'https://reloaded.example/', pinned: false },
      { id: 1, windowId: 1, url: 'https://heavy.example/', pinned: false },
      { id: 2, windowId: 1, url: 'https://subpages.example/', pinned: false },
      { id: 3, windowId: 1, url: 'https://search-err.example/', pinned: false },
    ]);
    api.history.search.mockImplementation(async ({ text }) => {
      if (text === 'https://heavy.example/') {
        return [
          { url: 'https://heavy.example/other', visitCount: 1, lastVisitTime: now },
          { url: 'https://heavy.example/', visitCount: 5000, lastVisitTime: now - 1000 },
        ];
      }
      if (text === 'https://subpages.example/') {
        return [{ url: 'https://subpages.example/newer', visitCount: 1, lastVisitTime: now }];
      }
      throw new Error('search failed');
    });
    api.history.getVisits.mockImplementation(async ({ url }) => {
      if (url === 'https://subpages.example/') return Array.from({ length: 20 }, (_, i) => ({ visitTime: now - 1000 - i }));
      if (url === 'https://reloaded.example/') return Array.from({ length: 30 }, (_, i) => ({ visitTime: now - i, transition: i < 29 ? 'reload' : 'link' }));
      if (url === 'https://search-err.example/') return [{ visitTime: now - 2000 }];
      return [];
    });

    const result = await send({ command: 'sortTabs', criteria: 'frecency', direction: 'desc' }).replied;
    expect(result.error).toBeUndefined();
    // heavy.example was answered directly by history.search without calling getVisits.
    expect(api.history.getVisits.mock.calls.map(([{ url }]) => url)).toEqual([
      'https://reloaded.example/',
      'https://subpages.example/',
      'https://search-err.example/',
    ]);
    // reloaded.example was visited once and reloaded 29 times: reloads don't count.
    expect(api.tabs.move.mock.calls.map(([id]) => id)).toEqual([1, 2, 4, 3]);
  });

  it('closeDuplicates keeps normal and private tabs separate', async () => {
    api.tabs.query.mockResolvedValue([
      { id: 1, windowId: 1, url: 'https://shared.example/', active: true, pinned: false, audible: false, incognito: false },
      { id: 2, windowId: 2, url: 'https://shared.example/', active: false, pinned: false, audible: false, incognito: true },
      { id: 3, windowId: 2, url: 'https://other.example/', active: true, pinned: false, audible: false, incognito: true },
    ]);
    api.windows.getCurrent.mockResolvedValue({ id: 1, incognito: false });
    const result = await send({ command: 'closeDuplicates' }).replied;
    expect(result.message).toBe('No duplicate tabs found');
    expect(api.tabs.remove).not.toHaveBeenCalled();
  });

  it('mergeWindows merges only normal windows matching the focused privacy context', async () => {
    api.windows.getCurrent.mockResolvedValue({ id: 1, type: 'normal', incognito: false });
    api.windows.getAll.mockResolvedValue([
      { id: 1, type: 'normal', incognito: false, tabs: [{ id: 10, pinned: false }] },
      { id: 2, type: 'normal', incognito: false, tabs: [{ id: 20, pinned: false }] },
      { id: 3, type: 'normal', incognito: true, tabs: [{ id: 30, pinned: false }] },
      { id: 4, type: 'popup', incognito: false, tabs: [{ id: 40, pinned: false }] },
    ]);
    const result = await send({ command: 'mergeWindows' }).replied;
    expect(result.message).toBe('Merged 2 windows (2 tabs)');
    expect(api.tabs.move).toHaveBeenCalledWith([20], { windowId: 1, index: -1 });
    expect(api.windows.remove).toHaveBeenCalledWith(2);
    expect(api.windows.remove).not.toHaveBeenCalledWith(3);
    expect(api.windows.remove).not.toHaveBeenCalledWith(4);
  });

  it('clears existing context menus via removeAll before recreating on update', async () => {
    const order = [];
    api.contextMenus.removeAll = vi.fn(async () => { order.push('removeAll'); });
    api.contextMenus.create.mockImplementation(() => { order.push('create'); });
    listeners.installed({ reason: 'update' });
    await flush();
    expect(order[0]).toBe('removeAll');
    expect(order.filter(x => x === 'create').length).toBeGreaterThan(0);
  });

  it('validates general settings in saveSettings', async () => {
    expect(await send({ command: 'saveSettings', settings: { searchScope: 'invalid' } }, OPTIONS).replied)
      .toMatchObject({ error: expect.stringMatching(/scope/i) });
    expect(await send({ command: 'saveSettings', settings: { blankCustomUrls: 'not-an-array' } }, OPTIONS).replied)
      .toMatchObject({ error: expect.stringMatching(/200 lines/) });
    expect(api.storage.local.set).not.toHaveBeenCalled();
  });

  it('handles non-Error launcher rejections and dead callers without unhandled rejections', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      launcher.handleMessage.mockReturnValue(Promise.reject('plain string failure'));
      const sendResponse = vi.fn(() => { throw new Error('Receiving end does not exist'); });
      expect(listeners.message({ command: 'getSearchContext', token: 't' }, { id: EXT, url: `${BASE}search.html` }, sendResponse)).toBe(true);
      await flush();
      expect(sendResponse).toHaveBeenCalledWith({ error: 'plain string failure', message: 'Error: plain string failure' });
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('sorts by moving whole groups, and takes out a loose tab the browser adds to one', async () => {
    const calls = [];
    api.tabGroups = { move: vi.fn(async (id, { index }) => { calls.push(['group', id, index]); }) };
    api.tabs.group = vi.fn();
    api.tabs.ungroup = vi.fn(async id => { calls.push(['ungroup', id]); });
    // Firefox answers with an array, and reports tab 3 as added to the group beside it.
    api.tabs.move.mockImplementation(async (id, { index }) => { calls.push(['tab', id, index]); return [{ id, groupId: 5 }]; });
    api.tabs.query.mockResolvedValue([
      { id: 1, windowId: 1, url: 'https://zeta.example/', pinned: false, groupId: 5 },
      { id: 2, windowId: 1, url: 'https://beta.example/', pinned: false, groupId: 5 },
      { id: 3, windowId: 1, url: 'https://alpha.example/', pinned: false, groupId: -1 },
    ]);
    await send({ command: 'sortTabs', criteria: 'url', direction: 'asc' }).replied;
    expect(calls).toEqual([['tab', 3, 0], ['ungroup', 3], ['group', 5, 1], ['tab', 2, 1], ['tab', 1, 2]]);
    expect(api.tabs.group).not.toHaveBeenCalled();
  });

  it('preserves tab groups during sortTabs and mergeWindows when tabs.group is available', async () => {
    api.tabs.group = vi.fn(async () => 99);
    api.tabGroups = {
      get: vi.fn(async () => ({ title: 'Project', color: 'green', collapsed: false })),
      update: vi.fn(async () => {}),
    };
    api.tabs.query.mockResolvedValue([
      { id: 1, windowId: 1, url: 'https://zeta.example/', pinned: false, groupId: 5 },
      { id: 2, windowId: 1, url: 'https://alpha.example/', pinned: false, groupId: 5 },
      { id: 3, windowId: 1, url: 'https://beta.example/', pinned: false, groupId: -1 },
    ]);
    await send({ command: 'sortTabs', criteria: 'url', direction: 'asc' }).replied;
    expect(api.tabs.move.mock.calls.map(([id]) => id)).toEqual([2, 1, 3]);
    expect(api.tabs.group).toHaveBeenCalledWith({ groupId: 5, tabIds: [2, 1] });

    api.tabs.group.mockClear();
    api.windows.getAll.mockResolvedValue([
      { id: 1, type: 'normal', incognito: false, tabs: [{ id: 10, pinned: false, groupId: -1 }] },
      { id: 2, type: 'normal', incognito: false, tabs: [
        { id: 20, pinned: false, groupId: 7 },
        { id: 21, pinned: false, groupId: 7 },
      ] },
    ]);
    await send({ command: 'mergeWindows' }).replied;
    expect(api.tabs.group).toHaveBeenCalledWith({ tabIds: [20, 21], createProperties: { windowId: 1 } });
    expect(api.tabGroups.update).toHaveBeenCalledWith(99, { title: 'Project', color: 'green', collapsed: false });
  });

  it('mergeWindows says how to keep group names only when access is optional and missing', async () => {
    api.tabs.group = vi.fn(async () => 99);
    const merge = async groupId => {
      api.windows.getAll.mockResolvedValue([
        { id: 1, type: 'normal', incognito: false, tabs: [{ id: 10, pinned: false, groupId: -1 }] },
        { id: 2, type: 'normal', incognito: false, tabs: [{ id: 20, pinned: false, groupId }] },
      ]);
      return (await send({ command: 'mergeWindows' }).replied).message;
    };
    expect(await merge(7)).toBe('Merged 2 windows (2 tabs)'); // A browser without the API or the permission.
    api.runtime.getManifest = () => ({ optional_permissions: ['bookmarks', 'tabGroups'] });
    expect(await merge(7)).toMatch(/^Merged 2 windows \(2 tabs\)\. .*allow tab group access in Settings/);
    expect(await merge(-1)).toBe('Merged 2 windows (2 tabs)');
    api.tabGroups = { get: vi.fn(async () => ({ title: 'Project', color: 'green' })), update: vi.fn(async () => {}) };
    expect(await merge(7)).toBe('Merged 2 windows (2 tabs)');
  });

  it('getCleanupCounts returns duplicate and blank tab counts scoped to the window privacy context', async () => {
    api.tabs.query.mockResolvedValue([
      { id: 1, windowId: 1, url: 'https://a.example/', active: true, pinned: false, audible: false, incognito: false },
      { id: 2, windowId: 1, url: 'https://a.example/', active: false, pinned: false, audible: false, incognito: false },
      { id: 3, windowId: 1, url: 'about:blank', active: false, pinned: false, audible: false, incognito: false },
      { id: 4, windowId: 2, url: 'about:blank', active: false, pinned: false, audible: false, incognito: true },
    ]);
    const counts = await send({ command: 'getCleanupCounts', windowId: 1 }).replied;
    expect(counts).toEqual({ duplicates: 1, blanks: 1, undo: null });
  });

  it('degrades gracefully when history lookups reject during visitCount sort', async () => {
    api.history.getVisits.mockRejectedValue(new Error('history db locked'));
    const result = await send({ command: 'sortTabs', criteria: 'visitCount', direction: 'desc' }).replied;
    expect(result.error).toBeUndefined();
    expect(result.message).toMatch(/Sorted \d+ tabs by visit count/);
  });

  it('routes dupeAskInfo messages through duplicate service authorization', async () => {
    const reply = await send({ command: 'dupeAskInfo' }, { id: EXT, url: `${BASE}ask.html`, tab: { id: 1, windowId: 1, incognito: false } }).replied;
    expect(reply).toEqual({ state: 'lost' });
  });

  it('opens the popup sort menu via session intent when sortShortcutMode is menu', async () => {
    await send({ command: 'saveSettings', settings: { sortShortcutMode: 'menu' } }).replied;
    await listeners.command('sort-tabs', { id: 1, windowId: 1 });
    expect(api.action.openPopup).toHaveBeenCalledWith({ windowId: 1 });

    // First consume returns open: true for window 1; wrong window ignores it; second consume is false.
    expect(await send({ command: 'consumeSortIntent', windowId: 99 }).replied).toEqual({ open: false });
    expect(await send({ command: 'consumeSortIntent', windowId: 1 }).replied).toEqual({ open: true });
    expect(await send({ command: 'consumeSortIntent', windowId: 1 }).replied).toEqual({ open: false });

    // Falls back to notification when openPopup rejects.
    api.action.openPopup.mockRejectedValueOnce(new Error('no gesture'));
    await listeners.command('sort-tabs', { id: 1, windowId: 1 });
    expect(api.notifications.create).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringMatching(/choose a sort order/i),
    }));
  });
});

describe('undo after closing tabs (R16)', () => {
  let created;
  // From here on, closing and opening tabs changes what tabs.query reports.
  function liveTabs() {
    let open = [
      { id: 1, windowId: 1, index: 0, url: 'https://b.example/', title: 'B', active: true, incognito: false },
      { id: 2, windowId: 1, index: 1, url: 'https://a.example/', title: 'A', active: false, incognito: false },
      { id: 3, windowId: 1, index: 2, url: 'https://a.example/', title: 'A', active: false, incognito: false },
    ];
    created = [];
    api.tabs.query.mockImplementation(async () => open.map(t => ({ ...t })));
    api.tabs.remove.mockImplementation(async ids => { open = open.filter(t => ![ids].flat().includes(t.id)); });
    api.tabs.create = vi.fn(async properties => { created.push(properties); return { id: 100 + created.length }; });
  }
  const counts = async () => (await send({ command: 'getCleanupCounts', windowId: 1 }).replied).undo;

  beforeEach(liveTabs);

  it('offers the close in the popup, reopens it in place, and then has nothing left', async () => {
    const closed = await send({ command: 'closeDuplicates' }).replied;
    expect(closed).toEqual({ message: 'Closed 1 duplicate tab' }); // no undo data leaks into the reply
    const offer = await counts();
    expect(offer).toEqual({ id: expect.any(String), count: 1, source: 'duplicates' });

    const result = await send({ command: 'undoClose', windowId: 1, batchId: offer.id }).replied;
    expect(result).toEqual({ message: 'Reopened 1 tab' });
    expect(created).toEqual([{ windowId: 1, index: 2, url: 'https://a.example/', active: false, discarded: true, title: 'A' }]);
    expect(await counts()).toBeNull();
    expect((await send({ command: 'undoClose', windowId: 1, batchId: offer.id }).replied).message).toBe('Nothing to undo');
    expect(created).toHaveLength(1);
  });

  it.each([
    ['shortcut', () => listeners.command('undo-close', { id: 1, windowId: 1, incognito: false })],
    ['context menu', () => listeners.menu({ menuItemId: 'tv-undo' }, { id: 1, windowId: 1, incognito: false })],
  ])('the %s undoes the last close', async (_, undo) => {
    await send({ command: 'closeDuplicates' }).replied;
    await undo();
    expect(created).toHaveLength(1);
    expect(messages().at(-1)).toBe('Reopened 1 tab');
  });

  it('a close that fails still offers undo for the tabs that did close', async () => {
    api.tabs.query.mockResolvedValueOnce([
      { id: 1, windowId: 1, index: 0, url: 'https://a.example/', active: true, incognito: false },
      { id: 3, windowId: 1, index: 2, url: 'https://a.example/', active: false, incognito: false },
    ]);
    const remove = api.tabs.remove.getMockImplementation();
    api.tabs.remove.mockImplementation(async ids => { await remove(ids); throw new Error('No tab with id'); });
    const result = await send({ command: 'closeDuplicates' }).replied;
    expect(result.error).toBe('No tab with id');
    expect((await counts()).count).toBe(1);
  });

  it('a close works even when it cannot be remembered', async () => {
    api.storage.session.set.mockRejectedValue(new Error('quota'));
    const result = await send({ command: 'closeDuplicates' }).replied;
    expect(result).toEqual({ message: 'Closed 1 duplicate tab' });
    expect(messages()).toEqual(['Closed 1 duplicate tab']);
  });

  it('tags blank-tab and stale-tab undo offers with their source', async () => {
    api.tabs.query.mockResolvedValue([
      { id: 1, windowId: 1, index: 0, url: 'https://keep.example/', active: true, pinned: false, audible: false, incognito: false, status: 'complete', lastAccessed: Date.now() },
      { id: 2, windowId: 1, index: 1, url: 'about:blank', active: false, pinned: false, audible: false, incognito: false, status: 'complete', lastAccessed: Date.now() - 30 * DAY },
    ]);
    await send({ command: 'closeBlankTabs' }).replied;
    expect(await counts()).toEqual({ id: expect.any(String), count: 1, source: 'blanks' });

    const staleTab = { id: 4, windowId: 1, index: 1, url: 'https://old.example/', active: false, pinned: false, audible: false, incognito: false, status: 'complete', lastAccessed: Date.now() - 30 * DAY };
    const staleTabs = [
      { id: 1, windowId: 1, index: 0, url: 'https://keep.example/', active: true, pinned: false, audible: false, incognito: false, status: 'complete', lastAccessed: Date.now() },
      staleTab,
    ];
    api.tabs.query.mockImplementation(async () => staleTabs.map(t => ({ ...t })));
    api.tabs.get.mockImplementation(async id => {
      const found = staleTabs.find(t => t.id === id);
      if (!found) throw new Error('No tab');
      return { ...found };
    });
    api.windows.get.mockImplementation(async (id, options) => ({
      id, type: 'normal', incognito: false, ...(options?.populate ? { tabs: staleTabs.map(t => ({ ...t })) } : {}),
    }));
    const state = await send({ command: 'getStaleState', windowId: 1 }).replied;
    await send({ command: 'closeStalePreview', windowId: 1, previewId: state.preview.id }).replied;
    expect(await counts()).toEqual({ id: expect.any(String), count: 1, source: 'stale' });
  });

  it('refuses undo from pages other than the popup and Settings', () => {
    expect(send({ command: 'undoClose' }, { id: EXT, url: `${BASE}search.html` }).kept).toBeUndefined();
  });
});

describe('undo from the notification', () => {
  async function start(base) {
    vi.resetModules();
    api = fakeBrowser();
    api.runtime.getURL = path => base + path;
    const clicked = {};
    for (const event of ['onClicked', 'onButtonClicked']) api.notifications[event] = { addListener: fn => { clicked[event] = fn; } };
    api.notifications.clear = vi.fn(async () => true);
    api.tabs.create = vi.fn(async () => ({ id: 50 }));
    let open = await api.tabs.query({});
    api.tabs.query.mockImplementation(async () => open);
    api.tabs.remove.mockImplementation(async ids => { open = open.filter(t => !ids.includes(t.id)); });
    globalThis.browser = api;
    await import('../src/background.js');
    await listeners.command('close-duplicates', { id: 1, windowId: 1, incognito: false });
    return clicked;
  }

  it('Firefox: clicking the notification undoes that close', async () => {
    const clicked = await start(BASE);
    expect(clicked.onButtonClicked).toBeUndefined();
    const [id, options] = api.notifications.create.mock.lastCall;
    expect(options.buttons).toBeUndefined(); // Firefox rejects the whole notification
    expect(options.message).toBe('Closed 1 duplicate tab. Click here to undo.');
    await clicked.onClicked(id);
    expect(api.tabs.create).toHaveBeenCalledTimes(1);
    await clicked.onClicked('some-other-notification');
    expect(api.tabs.create).toHaveBeenCalledTimes(1);
  });

  it('Chrome: the Undo button undoes it, and a click elsewhere does nothing', async () => {
    const clicked = await start('chrome-extension://abc/');
    expect(clicked.onClicked).toBeUndefined();
    const [id, options] = api.notifications.create.mock.lastCall;
    expect(options).toMatchObject({ message: 'Closed 1 duplicate tab', buttons: [{ title: 'Undo' }] });
    await clicked.onButtonClicked(id, 0);
    expect(api.tabs.create).toHaveBeenCalledWith({ windowId: 1, index: 2, url: 'https://a.example/', active: false });
  });
});

describe('group tabs by site (R17)', () => {
  const optional = () => ({ optional_permissions: ['bookmarks', 'tabGroups'] });
  const groupsApi = (existing = []) => ({ query: vi.fn(async () => existing), update: vi.fn(async () => {}) });
  const site = (id, host) => ({ id, windowId: 1, url: `https://${host}/${id}`, pinned: false, groupId: -1 });

  beforeEach(() => {
    let next = 70;
    api.tabs.group = vi.fn(async ({ groupId }) => groupId ?? next++);
  });

  it('creates and names one group per site in the menu\'s window, and joins a matching one', async () => {
    api.tabGroups = groupsApi([{ id: 5, title: 'b.example' }]);
    api.tabs.query.mockResolvedValue([site(1, 'a.example'), site(2, 'b.example'), site(3, 'www.a.example')]);
    const { message } = await send({ command: 'groupTabs', windowId: 1 }).replied;
    expect(api.tabs.query).toHaveBeenLastCalledWith({ windowId: 1 });
    expect(api.tabGroups.query).toHaveBeenCalledWith({ windowId: 1 });
    expect(api.tabs.group.mock.calls).toEqual([
      [{ tabIds: [1, 3], createProperties: { windowId: 1 } }],
      [{ groupId: 5, tabIds: [2] }],
    ]);
    expect(api.tabGroups.update.mock.calls).toEqual([[70, { title: 'a.example' }]]);
    expect(message).toBe('Grouped 3 tabs by site (2 groups)');
    expect(messages()).toEqual([message]);
  });

  it.each([
    ['the toolbar menu', () => send({ command: 'groupTabs', windowId: 1 }).replied],
    ['the right-click menu', () => listeners.menu({ menuItemId: 'tv-group' }, { id: 1, windowId: 1 })],
  ])('asks for access before any await from %s, then groups', async (_, start) => {
    api.runtime.getManifest = optional;
    api.permissions = { request: vi.fn(async () => { api.tabGroups = groupsApi(); return true; }) };
    const done = start();
    expect(api.permissions.request).toHaveBeenCalledWith({ permissions: ['tabGroups'] }); // Still inside the click.
    await done;
    expect(messages()).toEqual(['Grouped 2 tabs by site (1 group)']);
    api.permissions.request.mockClear();
    await start();
    expect(api.permissions.request).not.toHaveBeenCalled();
  });

  it('changes nothing when access is refused', async () => {
    api.runtime.getManifest = optional;
    api.permissions = { request: vi.fn(async () => false) };
    expect((await send({ command: 'groupTabs' }).replied).error).toMatch(/access was not allowed/);
    expect(api.tabs.group).not.toHaveBeenCalled();
  });

  it('groups the rest when one site fails, and reports an error when all do', async () => {
    api.tabGroups = groupsApi();
    api.tabs.query.mockResolvedValue([site(1, 'a.example'), site(2, 'a.example'), site(3, 'b.example'), site(4, 'b.example')]);
    api.tabs.group.mockRejectedValueOnce(new Error('No tab with id: 1'));
    expect((await send({ command: 'groupTabs' }).replied).message).toBe('Grouped 2 tabs by site (1 group). 1 could not be grouped');
    api.tabs.group.mockRejectedValue(new Error('No tab with id: 1'));
    expect((await send({ command: 'groupTabs' }).replied).error).toBe('No tab with id: 1');
  });

  it('is left out of the right-click menu in browsers without tab groups', () => {
    const ids = () => api.contextMenus.create.mock.calls.map(([item]) => item.id);
    listeners.installed({ reason: 'browser_update' });
    expect(ids()).not.toContain('tv-group');
    api.contextMenus.create.mockClear();
    api.tabGroups = groupsApi();
    listeners.installed({ reason: 'browser_update' });
    expect(ids().slice(1, 4)).toEqual(['tv-merge', 'tv-group', 'tv-sort']);
  });

  it('stays within the six top-level items Chrome shows', async () => {
    vi.resetModules();
    api = fakeBrowser();
    api.runtime.getURL = path => `chrome-extension://abc/${path}`;
    api.runtime.getManifest = optional;
    api.tabs.group = vi.fn();
    globalThis.browser = api;
    await import('../src/background.js');
    listeners.installed({ reason: 'update' });
    const items = api.contextMenus.create.mock.calls.map(([item]) => item);
    expect(items.filter(item => !item.parentId).map(item => item.id))
      .toEqual(['tv-dupes', 'tv-merge', 'tv-group', 'tv-sort', 'tv-cleanup', 'tv-undo']);
    expect(items.filter(item => item.parentId === 'tv-cleanup').map(item => item.id)).toEqual(['tv-stale', 'tv-blank']);
  });
});

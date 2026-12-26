import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { startOptions } from '../src/options.js';
import { El, mountFixture } from './mocks/dom.js';

const html = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/options.css', import.meta.url), 'utf8');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 9, 6, 21, 15).getTime();

function setup(handlers = {}, { win = { id: 4, incognito: false }, commands, tabs, manifest, platform = 'mac' } = {}) {
  const { document, byId } = mountFixture(html);
  const window = new El('#window', document);
  const storage = { listeners: new Set() };
  const all = {
    getSettings: async () => ({ searchScope: 'all', staleThresholdMs: 3 * DAY, autoCloseStaleEnabled: false, ignoreFragments: true, ignoreQueryParams: false, skipPinned: true, skipAudible: false, blankNewTab: true, blankWelcome: true, blankSearchEngines: false, blankCustomUrls: ['https://a.example/'] }),
    getStaleState: async () => state(),
    staleEditor: async () => ({ editorId: 'opt-1' }),
    ...handlers,
  };
  const sendMessage = vi.fn(message => (all[message.command] ?? (async () => ({ message: 'ok' })))(message));
  const browser = {
    runtime: {
      sendMessage,
      getPlatformInfo: vi.fn(async () => ({ os: platform })),
      getManifest: () => manifest ?? { version: '0.11.0', commands: { 'search-tabs': { suggested_key: { mac: 'Command+Shift+Period', default: 'Ctrl+Shift+Period' } }, 'close-duplicates': { suggested_key: { default: 'Alt+Shift+D' } } } },
    },
    windows: { getCurrent: async () => win },
    storage: { onChanged: { addListener: fn => storage.listeners.add(fn), removeListener: fn => storage.listeners.delete(fn) } },
    ...(commands ? { commands } : {}),
    ...(tabs ? { tabs } : {}),
  };
  const { ready } = startOptions({ document, window, browser, locale: 'en-US' });
  const $ = id => byId.get(id);
  const sent = command => sendMessage.mock.calls.map(([m]) => m).filter(m => m.command === command);
  return { $, window, document, browser, sendMessage, sent, ready, storage };
}

function state({ settings, auto, ageBasis } = {}) {
  return {
    ageBasis,
    settings: { staleThresholdMs: 3 * DAY, autoCloseStaleEnabled: false, skipPinned: true, skipAudible: false, ...settings },
    auto: { enabled: false, available: true, nextRunAt: new Date(2026, 9, 6, 22).getTime(), count: 2, error: null, ...auto },
    preview: { id: 'p', tabs: [], count: 0, windowCount: 1, unknownCount: 0 },
  };
}

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };

describe('settings: stale tabs', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'], now: NOW }));
  afterEach(() => vi.useRealTimers());

  it('shows the shared rule, the first-run projection and the closing warning', async () => {
    const ui = setup();
    await ui.ready;
    await settle();
    expect(ui.$('stale-value').value).toBe('3');
    expect(ui.$('stale-unit').value).toBe('days');
    expect(ui.$('stale-auto').checked).toBe(false);
    expect(ui.$('stale-auto-detail').textContent).toBe('If turned on, 2 tabs would close automatically at 10p. Includes tabs that reach 3 days before then. Nothing closes before then.');
    expect(html).toContain('Tabs are closed, not archived. Unsaved changes may be lost.');
    expect(html).toContain('Close tabs not used for');
    expect(html).toContain('Automatically close stale tabs');
    expect(ui.sent('getStaleState')).toEqual([{ command: 'getStaleState', windowId: 4 }]);
  });

  it('labels the duration prompt by the reported age basis', async () => {
    const ui = setup({ getStaleState: async () => state({ ageBasis: 'activated' }) });
    await ui.ready;
    await settle();
    expect(ui.$('stale-rule-label').textContent).toBe('Close tabs not activated for');
  });

  it('shows and saves Search by default, keeping at least one source on', async () => {
    const ui = setup();
    await ui.ready;
    expect(ui.$('search-default-tabs').checked).toBe(true);
    ui.$('search-default-history').checked = true;
    ui.$('search-default-history').dispatch('change');
    ui.$('search-default-tabs').checked = false;
    ui.$('search-default-tabs').dispatch('change');
    ui.$('search-default-history').checked = false;
    ui.$('search-default-history').dispatch('change');
    expect(ui.$('search-default-tabs').checked).toBe(true); // The last one cannot go off.
    ui.$('search-default-bookmarks').checked = true;
    ui.$('search-default-bookmarks').dispatch('change');
    await settle();
    expect(ui.sent('saveSettings').map(({ settings }) => settings.searchSources)).toEqual([
      { tabs: true, bookmarks: false, history: true }, { tabs: false, bookmarks: false, history: true },
      { tabs: true, bookmarks: false, history: false }, { tabs: true, bookmarks: true, history: false },
    ]);
  });

  it('generic auto-save never carries the stale rule or the automation preference', async () => {
    const ui = setup();
    await ui.ready;
    ui.$('ignore-query').checked = true;
    ui.$('ignore-query').dispatch('change');
    await settle();
    const [{ settings }] = ui.sent('saveSettings');
    expect(settings).toEqual({
      searchScope: 'all', ignoreFragments: true, ignoreQueryParams: true, skipPinned: true, skipAudible: false,
      blankNewTab: true, blankWelcome: true, blankSearchEngines: false, blankCustomUrls: ['https://a.example/'],
      preventDuplicates: false, preventDuplicatesMode: 'switch', preventDuplicatesNever: [],
      searchSources: { tabs: true, bookmarks: false, history: false },
      sortShortcutMode: 'sort', lastSortCriteria: 'frecency', lastSortDirection: 'desc',
    });
    expect(settings).not.toHaveProperty('staleThresholdMs');
    expect(settings).not.toHaveProperty('autoCloseStaleEnabled');
  });

  it('duplicate prevention is off when the setting is absent (upgrade) and saves the never list trimmed', async () => {
    const ui = setup();
    await ui.ready;
    await settle();
    expect(ui.$('prevent-duplicates').checked).toBe(false);
    ui.$('prevent-duplicates').checked = true;
    ui.$('prevent-duplicates-never').value = '  docs.example.com \n\n/^https:\\/\\/sso\\./\n';
    ui.$('prevent-duplicates').dispatch('change');
    await settle();
    const [{ settings }] = ui.sent('saveSettings');
    expect(settings.preventDuplicates).toBe(true);
    expect(settings.preventDuplicatesNever).toEqual(['docs.example.com', '/^https:\\/\\/sso\\./']);
    expect(html).toContain('Prevent duplicate tabs');
    expect(html).toContain("the line is the page's host name");
  });

  it('shows saved duplicate-prevention settings', async () => {
    const ui = setup({ getSettings: async () => ({ searchScope: 'all', preventDuplicates: true, preventDuplicatesNever: ['a.example', 'b.example'] }) });
    await ui.ready;
    await settle();
    expect(ui.$('prevent-duplicates').checked).toBe(true);
    expect(ui.$('prevent-duplicates-never').value).toBe('a.example\nb.example');
  });

  it('does not save defaults over settings that failed to load', async () => {
    const ui = setup({ getSettings: async () => { throw new Error('no background'); } });
    await ui.ready;
    expect(ui.$('status').textContent).toBe('Could not load settings: no background');
    expect(ui.$('status').dataset.tone).toBe('error');
    ui.$('skip-pinned').dispatch('change');
    await settle();
    expect(ui.sent('saveSettings')).toEqual([]);
  });

  it('reports saveSettings errors instead of claiming Settings saved', async () => {
    const ui = setup({ saveSettings: async () => ({ error: 'The never list takes up to 200 lines.' }) });
    await ui.ready;
    ui.$('ignore-query').checked = true;
    ui.$('ignore-query').dispatch('change');
    await settle();
    expect(ui.$('status').textContent).toBe('Could not save settings: The never list takes up to 200 lines.');
    expect(ui.$('status').dataset.tone).toBe('error');
  });

  it('reports rejected saveSettings sends instead of claiming Settings saved', async () => {
    const ui = setup({ saveSettings: async () => { throw new Error('background unavailable'); } });
    await ui.ready;
    ui.$('ignore-query').checked = true;
    ui.$('ignore-query').dispatch('change');
    await settle();
    expect(ui.$('status').textContent).toBe('Could not save settings: background unavailable');
    expect(ui.$('status').dataset.tone).toBe('error');
  });

  it('Escape abandons an unfinished duration edit and restores the saved rule', async () => {
    const ui = setup();
    await ui.ready;
    await settle();
    ui.$('stale-value').value = '99';
    ui.$('stale-value').dispatch('input');
    const event = ui.$('stale-value').dispatch('keydown', { key: 'Escape' });
    expect(event.defaultPrevented).toBe(true);
    expect(ui.$('stale-value').value).toBe('3');
    expect(ui.sent('setStaleRule')).toEqual([]);
  });

  it.each([['0'], ['2.5'], ['x'], ['104249992'], ['']])('rejects %s days inline and never saves it', async value => {
    const ui = setup();
    await ui.ready;
    await settle();
    ui.$('stale-value').value = value;
    ui.$('stale-value').dispatch('input');
    ui.$('stale-value').dispatch('change');
    await settle();
    expect(ui.$('stale-error').hidden).toBe(false);
    expect(ui.$('stale-error').textContent).toMatch(/whole number of days/);
    expect(ui.$('stale-value').getAttribute('aria-invalid')).toBe('true');
    expect(ui.sent('setStaleRule')).toEqual([]);
    expect(ui.sent('saveSettings')).toEqual([]);
  });

  it('accepts durations beyond a year, with no fixed upper limit', async () => {
    const ui = setup();
    await ui.ready;
    await settle();
    ui.$('stale-value').value = '400';
    ui.$('stale-value').dispatch('input');
    ui.$('stale-value').dispatch('change');
    expect(ui.sent('setStaleRule')).toEqual([{ command: 'setStaleRule', windowId: 4, settings: { staleThresholdMs: 400 * DAY } }]);
    expect(ui.$('stale-value').hasAttribute('max')).toBe(false);
  });

  it('saves a valid duration through setStaleRule and refreshes', async () => {
    let saved = 3 * DAY;
    const ui = setup({
      getStaleState: async () => state({ settings: { staleThresholdMs: saved } }),
      setStaleRule: async ({ settings }) => { saved = settings.staleThresholdMs; return { message: 'Saved' }; },
    });
    await ui.ready;
    await settle();
    ui.$('stale-unit').value = 'hours';
    ui.$('stale-unit').dispatch('change');
    // The unit change alone keeps 3 days as 72 hours and saves nothing.
    expect(ui.$('stale-value').value).toBe('72');
    expect(ui.sent('setStaleRule')).toEqual([]);
    ui.$('stale-value').value = '36';
    ui.$('stale-value').dispatch('input');
    ui.$('stale-value').dispatch('change');
    await settle();
    expect(ui.sent('setStaleRule')).toEqual([{ command: 'setStaleRule', windowId: 4, settings: { staleThresholdMs: 36 * HOUR } }]);
    expect(ui.sent('getStaleState').length).toBeGreaterThan(1);
    expect(ui.$('stale-value').value).toBe('36');
    expect(ui.$('stale-unit').value).toBe('hours');
  });

  it('enables only with a valid projection, and reverts on failure', async () => {
    const ui = setup({ setStaleRule: async () => ({ error: 'Alarms unavailable' }) });
    await ui.ready;
    await settle();
    ui.$('stale-auto').checked = true;
    ui.$('stale-auto').dispatch('change');
    await settle();
    expect(ui.sent('setStaleRule')).toEqual([{ command: 'setStaleRule', windowId: 4, settings: { autoCloseStaleEnabled: true } }]);
    expect(ui.$('stale-auto').checked).toBe(false);
    expect(ui.$('stale-message').textContent).toBe('Could not save the stale-tab rule: Alarms unavailable');
  });

  it.each([
    ['unavailable state', async () => ({ error: 'boom' })],
    ['no schedule', async () => state({ auto: { nextRunAt: null } })],
    ['private context', async () => state({ auto: { available: false } })],
  ])('refuses to enable with %s', async (_, getStaleState) => {
    const ui = setup({ getStaleState });
    await ui.ready;
    await settle();
    ui.$('stale-auto').checked = true;
    ui.$('stale-auto').dispatch('change');
    await settle();
    expect(ui.$('stale-auto').checked).toBe(false);
    expect(ui.sent('setStaleRule')).toEqual([]);
  });

  it('holds an editor lease while the stale controls have focus', async () => {
    const ui = setup();
    await ui.ready;
    await settle();
    ui.$('stale-fieldset').dispatch('focusin');
    await settle();
    expect(ui.sent('staleEditor')).toEqual([{ command: 'staleEditor', windowId: 4, open: true }]);
    // Moving within the fieldset keeps the lease.
    ui.$('stale-fieldset').dispatch('focusout', { relatedTarget: ui.$('stale-auto') });
    await vi.advanceTimersByTimeAsync(5000);
    expect(ui.sent('staleEditor').at(-1)).toEqual({ command: 'staleEditor', windowId: 4, open: true, editorId: 'opt-1' });
    ui.$('stale-fieldset').dispatch('focusout', { relatedTarget: ui.$('search-scope') });
    await settle();
    expect(ui.sent('staleEditor').at(-1)).toEqual({ command: 'staleEditor', windowId: 4, open: false, editorId: 'opt-1' });
  });

  it('releases the lease and stops refreshing on pagehide', async () => {
    const ui = setup();
    await ui.ready;
    await settle();
    ui.$('stale-fieldset').dispatch('focusin');
    await settle();
    ui.window.dispatch('pagehide');
    await settle();
    expect(ui.sent('staleEditor').at(-1)).toMatchObject({ open: false, editorId: 'opt-1' });
    expect(ui.storage.listeners.size).toBe(0);
    const count = ui.sendMessage.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ui.sendMessage.mock.calls.length).toBe(count);
  });

  // Regressions from the 0.6.0 UI review.
  const enabledSettings = async () => ({ searchScope: 'all', staleThresholdMs: 3 * DAY, autoCloseStaleEnabled: true, skipPinned: true, skipAudible: true, blankCustomUrls: [] });

  it('loads the automation switch from settings, and can turn it off when stale status fails', async () => {
    const ui = setup({ getSettings: enabledSettings, getStaleState: async () => ({ error: 'boom' }) });
    await ui.ready;
    await settle();
    expect(ui.$('stale-auto').checked).toBe(true);
    expect(ui.$('stale-auto').getAttribute('aria-disabled')).toBeNull();
    ui.$('stale-auto').checked = false;
    ui.$('stale-auto').dispatch('change');
    expect(ui.sent('setStaleRule')).toEqual([{ command: 'setStaleRule', windowId: 4, settings: { autoCloseStaleEnabled: false } }]);
    await settle();
    expect(ui.$('stale-auto').checked).toBe(false);
  });

  it('shows an unknown preference as unknown and still offers turning it off', async () => {
    const ui = setup({ getSettings: async () => { throw new Error('gone'); }, getStaleState: async () => ({ error: 'boom' }) });
    await ui.ready;
    await settle();
    expect(ui.$('stale-auto').indeterminate).toBe(true);
    expect(ui.$('stale-auto-detail').textContent).toContain('You can still turn it off.');
    ui.$('stale-auto').checked = true;
    ui.$('stale-auto').dispatch('change');
    expect(ui.sent('setStaleRule')).toEqual([{ command: 'setStaleRule', windowId: 4, settings: { autoCloseStaleEnabled: false } }]);
  });

  it('turns off at once while another save is pending', async () => {
    const first = deferred();
    let on = true;
    let call = 0;
    // Like the background: writes apply in arrival order, so the disable lands after the first save.
    const ui = setup({
      getStaleState: async () => state({ settings: { autoCloseStaleEnabled: on }, auto: { enabled: on } }),
      setStaleRule: ({ settings }) => {
        const turn = call++ ? first.promise.then(() => ({ message: 'Saved' })) : first.promise;
        return turn.then(reply => { if ('autoCloseStaleEnabled' in settings) on = settings.autoCloseStaleEnabled; return reply; });
      },
    });
    await ui.ready;
    await settle();
    ui.$('stale-value').value = '5';
    ui.$('stale-value').dispatch('input');
    ui.$('stale-value').dispatch('change');
    ui.$('stale-auto').checked = false;
    ui.$('stale-auto').dispatch('change');
    expect(ui.sent('setStaleRule').map(m => m.settings)).toEqual([{ staleThresholdMs: 5 * DAY }, { autoCloseStaleEnabled: false }]);
    first.resolve({ message: 'Saved' });
    await settle();
    expect(ui.$('stale-auto').checked).toBe(false);
  });

  it('keeps a second duration edit made while the first save is pending', async () => {
    const first = deferred();
    let call = 0;
    const ui = setup({ setStaleRule: () => (call++ ? Promise.resolve({ message: 'Saved' }) : first.promise) });
    await ui.ready;
    await settle();
    ui.$('stale-value').value = '5';
    ui.$('stale-value').dispatch('input');
    ui.$('stale-value').dispatch('change');
    ui.$('stale-value').value = '6';
    ui.$('stale-value').dispatch('input');
    first.resolve({ message: 'Saved' });
    await settle();
    expect(ui.$('stale-value').value).toBe('6');
    ui.$('stale-value').dispatch('change');
    expect(ui.sent('setStaleRule').map(m => m.settings)).toEqual([{ staleThresholdMs: 5 * DAY }, { staleThresholdMs: 6 * DAY }]);
  });

  it('a unit change that is not whole stays an invalid draft and saves nothing', async () => {
    const ui = setup({ getStaleState: async () => state({ settings: { staleThresholdMs: 36 * HOUR } }) });
    await ui.ready;
    await settle();
    expect(ui.$('stale-value').value).toBe('36');
    ui.$('stale-unit').value = 'days';
    ui.$('stale-unit').dispatch('change');
    expect(ui.$('stale-value').value).toBe('1.5');
    expect(ui.$('stale-error').hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(ui.$('stale-value').value).toBe('1.5');
    expect(ui.sent('setStaleRule')).toEqual([]);
  });

  it('releases the lease while the tab is hidden and reacquires only for a focused stale field', async () => {
    const ui = setup();
    await ui.ready;
    await settle();
    ui.document.activeElement = ui.$('stale-value');
    ui.$('stale-fieldset').dispatch('focusin', { target: ui.$('stale-value') });
    await settle();
    expect(ui.sent('staleEditor').at(-1)).toEqual({ command: 'staleEditor', windowId: 4, open: true });
    ui.document.visibilityState = 'hidden';
    ui.document.dispatch('visibilitychange');
    await settle();
    expect(ui.sent('staleEditor').at(-1)).toEqual({ command: 'staleEditor', windowId: 4, open: false, editorId: 'opt-1' });
    const released = ui.sent('staleEditor').length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ui.sent('staleEditor')).toHaveLength(released);
    ui.document.visibilityState = 'visible';
    ui.document.dispatch('visibilitychange');
    await settle();
    expect(ui.sent('staleEditor').at(-1)).toEqual({ command: 'staleEditor', windowId: 4, open: true });
    // Visible again with focus elsewhere: no lease.
    ui.$('stale-fieldset').dispatch('focusout', { relatedTarget: ui.$('search-scope') });
    ui.document.activeElement = ui.$('search-scope');
    ui.document.visibilityState = 'hidden';
    ui.document.dispatch('visibilitychange');
    ui.document.visibilityState = 'visible';
    ui.document.dispatch('visibilitychange');
    await settle();
    expect(ui.sent('staleEditor').at(-1)).toMatchObject({ open: false });
  });
  it('uses shared ui-theme tokens with no hardcoded hex colors', () => {
    expect(css).toMatch(/@import "ui-theme\.css"/);
    expect(css).not.toMatch(/#[0-9a-f]{3,6}\b/i);
  });

  it('debounces textarea input saves and cancels pending saves on pagehide', async () => {
    const ui = setup();
    await ui.ready;
    ui.$('blank-custom').value = 'https://custom.example/\n';
    ui.$('blank-custom').dispatch('input');
    expect(ui.sent('saveSettings')).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    await settle();
    expect(ui.sent('saveSettings')).toHaveLength(1);
    expect(ui.sent('saveSettings')[0].settings.blankCustomUrls).toEqual(['https://custom.example/']);

    ui.$('prevent-duplicates-never').value = 'docs.example.com';
    ui.$('prevent-duplicates-never').dispatch('input');
    ui.window.dispatch('pagehide');
    await vi.advanceTimersByTimeAsync(500);
    await settle();
    expect(ui.sent('saveSettings')).toHaveLength(1);
  });

  it('wires segmented controls, radio mode cards, stepper buttons, subpanel disable state, and rule counts', async () => {
    let savedMs = 3 * DAY;
    const ui = setup({
      getStaleState: async () => state({ settings: { staleThresholdMs: savedMs } }),
      setStaleRule: async ({ settings }) => { if (settings.staleThresholdMs) savedMs = settings.staleThresholdMs; return { message: 'Saved' }; },
    });
    await ui.ready;
    await settle();
    expect(ui.$('app-version').textContent).toBe('v0.11.0');
    expect(ui.$('blank-count').textContent).toBe('1 rule');
    expect(ui.$('never-count').textContent).toBe('0 rules');

    // Prevent duplicates starts off: subpanel controls are disabled.
    const askCard = ui.document.querySelectorAll('[data-mode]').find(el => el.dataset.mode === 'ask');
    expect(ui.$('prevent-subpanel').dataset.disabled).toBe('true');
    expect(askCard.disabled).toBe(true);
    expect(ui.$('prevent-duplicates-never').disabled).toBe(true);
    askCard.dispatch('click');
    expect(ui.$('prevent-duplicates-mode').value).toBe('switch');

    // Turning prevention on enables the radio cards and textarea.
    ui.$('prevent-duplicates').checked = true;
    ui.$('prevent-duplicates').dispatch('change');
    await settle();
    expect(ui.$('prevent-subpanel').dataset.disabled).toBe('false');
    expect(askCard.disabled).toBe(false);
    askCard.dispatch('click');
    await settle();
    expect(ui.$('prevent-duplicates-mode').value).toBe('ask');
    expect(askCard.getAttribute('aria-checked')).toBe('true');
    expect(ui.sent('saveSettings').at(-1).settings.preventDuplicatesMode).toBe('ask');

    // Window scope segmented control updates #search-scope and saves.
    const currentBtn = ui.document.querySelectorAll('[data-seg]').find(el => el.dataset.seg === 'scope' && el.dataset.val === 'current');
    currentBtn.dispatch('click');
    await settle();
    expect(ui.$('search-scope').value).toBe('current');
    expect(ui.sent('saveSettings').at(-1).settings.searchScope).toBe('current');

    // Stepper buttons increment/decrement stale days and commit through setStaleRule.
    ui.$('stale-inc').dispatch('click');
    await settle();
    expect(ui.$('stale-value').value).toBe('4');
    expect(ui.sent('setStaleRule').at(-1).settings).toEqual({ staleThresholdMs: 4 * DAY });
    ui.$('stale-dec').dispatch('click');
    await settle();
    expect(ui.$('stale-value').value).toBe('3');

    // Sidebar nav updates aria-current on click.
    const navLinks = ui.document.querySelectorAll('[data-nav]');
    navLinks[1].dispatch('click');
    expect(navLinks[1].getAttribute('aria-current')).toBe('true');
    expect(navLinks[0].getAttribute('aria-current')).toBeNull();
  });

  it('records, clears, and resets keyboard shortcuts inline on Firefox using physical event.code', async () => {
    const list = [
      { name: 'search-tabs', description: 'Search tabs', shortcut: 'Command+Shift+Period' },
      { name: 'close-duplicates', description: 'Close duplicate tabs', shortcut: 'Alt+Shift+D' },
      { name: 'sort-tabs', description: 'Sort tabs', shortcut: 'Alt+Shift+S' },
      { name: 'close-stale', description: 'Review stale tabs', shortcut: '' },
    ];
    const commands = {
      getAll: vi.fn(async () => list.map(item => ({ ...item }))),
      update: vi.fn(async ({ name, shortcut }) => {
        const entry = list.find(item => item.name === name);
        if (entry) entry.shortcut = shortcut;
      }),
      reset: vi.fn(async name => {
        const entry = list.find(item => item.name === name);
        if (entry && name === 'close-duplicates') entry.shortcut = 'Alt+Shift+D';
      }),
    };
    const ui = setup({}, { commands });
    await ui.ready;
    await settle();

    expect(ui.$('sc-chrome-bar').hidden).toBe(true);
    expect(ui.$('sidebar-search-sc').textContent).toBe('⌘⇧.');
    expect(ui.$('sc-list').textContent).toContain('Sort the current window by your default order, or open the sort menu');
    expect(html).toContain('keep group names and colors when merging windows or undoing closes');

    // Click Change on the inline close-duplicates row and record Option+Shift+K (macOS composed char).
    const dupeSlot = ui.document.querySelectorAll('[data-sc-inline]').find(el => el.dataset.scInline === 'close-duplicates');
    const changeBtn = dupeSlot.querySelectorAll('button').find(b => b.textContent === 'Change');
    changeBtn.dispatch('click');
    // Bare modifier ignored; invalid chord reports error.
    ui.document.dispatch('keydown', { key: 'Alt', code: 'AltLeft', altKey: true });
    expect(commands.update).not.toHaveBeenCalled();
    ui.document.dispatch('keydown', { key: 'k', code: 'KeyK' });
    expect(ui.$('status').dataset.tone).toBe('error');
    // Valid Option+Shift+K (even when event.key is macOS Option-composed '') records Alt+Shift+K!
    ui.document.dispatch('keydown', { key: '', code: 'KeyK', altKey: true, shiftKey: true });
    await settle();
    expect(commands.update).toHaveBeenCalledWith({ name: 'close-duplicates', shortcut: 'Alt+Shift+K' });
    expect(dupeSlot.textContent).toContain('⌥⇧K');

    // Reset button appears for modified binding and restores default.
    const resetBtn = dupeSlot.querySelectorAll('button').find(b => b.textContent === 'Reset');
    expect(resetBtn).toBeDefined();
    resetBtn.dispatch('click');
    await settle();
    expect(commands.reset).toHaveBeenCalledWith('close-duplicates');
    expect(dupeSlot.textContent).toContain('⌥⇧D');

    // Backspace clears a binding; Escape cancels recording.
    dupeSlot.querySelectorAll('button').find(b => b.textContent === 'Change').dispatch('click');
    ui.document.dispatch('keydown', { key: 'Backspace', code: 'Backspace' });
    await settle();
    expect(commands.update).toHaveBeenLastCalledWith({ name: 'close-duplicates', shortcut: '' });
    expect(dupeSlot.textContent).toContain('Unassigned');

    dupeSlot.querySelectorAll('button').find(b => b.textContent === 'Set shortcut').dispatch('click');
    ui.document.dispatch('keydown', { key: 'Escape', code: 'Escape' });
    expect(dupeSlot.textContent).not.toContain('Press shortcut');
  });

  it('falls back to opening chrome://extensions/shortcuts when commands.update is absent (Chrome)', async () => {
    const commands = {
      getAll: vi.fn(async () => [
        { name: 'search-tabs', description: 'Search tabs', shortcut: 'Ctrl+Shift+Period' },
      ]),
    };
    const tabs = { create: vi.fn(async () => ({})) };
    const ui = setup({}, { commands, tabs, platform: 'linux' });
    await ui.ready;
    await settle();

    expect(ui.$('sc-chrome-bar').hidden).toBe(false);
    ui.$('sc-open-chrome').dispatch('click');
    await settle();
    expect(tabs.create).toHaveBeenCalledWith({ url: 'chrome://extensions/shortcuts' });
  });

  it('configures sort shortcut mode, default sort order, and disables default order when Open sort menu is chosen', async () => {
    const ui = setup();
    await ui.ready;
    await settle();
    const menuCard = ui.document.querySelectorAll('[data-sort-mode]').find(el => el.dataset.sortMode === 'menu');
    const sortCard = ui.document.querySelectorAll('[data-sort-mode]').find(el => el.dataset.sortMode === 'sort');
    const ascBtn = ui.document.querySelectorAll('[data-seg]').find(el => el.dataset.seg === 'sortdir' && el.dataset.val === 'asc');

    expect(ui.$('sort-subpanel').dataset.disabled).toBe('false');
    expect(ui.$('sort-criteria').value).toBe('frecency');
    expect(ui.$('sort-direction').value).toBe('desc');
    ui.$('sort-criteria').value = 'title';
    ui.$('sort-criteria').dispatch('change');
    ascBtn.dispatch('click');
    await settle();
    expect(ui.sent('saveSettings').at(-1).settings).toMatchObject({
      sortShortcutMode: 'sort', lastSortCriteria: 'title', lastSortDirection: 'asc',
    });

    menuCard.dispatch('click');
    await settle();
    expect(ui.$('sort-subpanel').dataset.disabled).toBe('true');
    expect(ui.$('sort-criteria').disabled).toBe(true);
    expect(ascBtn.disabled).toBe(true);
    expect(ui.sent('saveSettings').at(-1).settings.sortShortcutMode).toBe('menu');

    sortCard.dispatch('click');
    await settle();
    expect(ui.$('sort-subpanel').dataset.disabled).toBe('false');
    expect(ui.$('sort-criteria').disabled).toBe(false);
  });
});

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

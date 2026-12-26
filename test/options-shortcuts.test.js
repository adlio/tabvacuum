import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { startShortcutSettings } from '../src/options-shortcuts.js';
import { mountFixture } from './mocks/dom.js';

const html = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r)); };

function setup({ list, commands = {}, tabs, os = 'mac', manifest } = {}) {
  const { document, byId } = mountFixture(html);
  const onStatus = vi.fn();
  const baseList = list ?? [
    { name: 'search-tabs', description: 'Search tabs', shortcut: 'Command+Shift+Period' },
    { name: 'close-duplicates', description: 'Close duplicate tabs', shortcut: 'Alt+Shift+D' },
    { name: 'sort-tabs', description: 'Sort tabs', shortcut: 'Alt+Shift+S' },
    { name: 'custom-extra', description: 'Custom extra command', shortcut: '' },
  ];
  const browser = {
    runtime: {
      getPlatformInfo: vi.fn(async () => ({ os })),
      getManifest: () => manifest ?? {
        commands: {
          'search-tabs': { suggested_key: { mac: 'Command+Shift+Period', default: 'Ctrl+Shift+Period' } },
          'close-duplicates': { suggested_key: { default: 'Alt+Shift+D' } },
          'sort-tabs': { suggested_key: { default: 'Alt+Shift+S' } },
        },
      },
    },
    commands: {
      getAll: vi.fn(async () => baseList.map(item => ({ ...item }))),
      update: vi.fn(async ({ name, shortcut }) => {
        const entry = baseList.find(item => item.name === name);
        if (entry) entry.shortcut = shortcut;
      }),
      reset: vi.fn(async () => {}),
      ...commands,
    },
    ...(tabs ? { tabs } : {}),
  };
  const controller = startShortcutSettings({ document, browser, onStatus });
  return { $, document, browser, onStatus, controller };
  function $(id) { return byId.get(id); }
}

describe('options keyboard shortcuts', () => {
  it('hides the shortcuts list cleanly when commands.getAll is unavailable', async () => {
    const { document, byId } = mountFixture(html);
    const controller = startShortcutSettings({ document, browser: {} });
    await controller.ready;
    expect(byId.get('sc-list').hidden).toBe(true);
    controller.teardown();
  });

  it('warns on shortcut conflict with another Tab Vacuum command without calling update', async () => {
    const ui = setup();
    await ui.controller.ready;

    // Start recording for close-duplicates, then press Alt+Shift+S (already used by sort-tabs).
    const dupeSlot = ui.document.querySelectorAll('[data-sc-inline]').find(el => el.dataset.scInline === 'close-duplicates');
    dupeSlot.querySelectorAll('button').find(b => b.textContent === 'Change').dispatch('click');
    ui.document.dispatch('keydown', { key: 'S', code: 'KeyS', altKey: true, shiftKey: true });
    await settle();

    expect(ui.browser.commands.update).not.toHaveBeenCalled();
    expect(ui.onStatus).toHaveBeenCalledWith(expect.stringMatching(/already used by Sort tabs/i), { error: true });
    // Recording stays active so the user can press another combo or click Cancel.
    const cancelBtn = dupeSlot.querySelectorAll('button').find(b => b.textContent === 'Cancel');
    expect(cancelBtn).toBeDefined();
    cancelBtn.dispatch('click');
    expect(dupeSlot.textContent).not.toContain('Press shortcut');
  });

  it('reports errors when update, clear, reset, or opening Chrome shortcuts fail', async () => {
    const ui = setup({
      commands: {
        update: vi.fn(async () => { throw new Error('Reserved by browser'); }),
        reset: vi.fn(async () => { throw new Error('Reset failed'); }),
      },
      manifest: { commands: { 'close-duplicates': { suggested_key: { default: 'Alt+Shift+K' } } } },
    });
    await ui.controller.ready;

    // Extra command outside COMMAND_ORDER still renders in the unified table.
    expect(ui.$('sc-list').textContent).toContain('Custom extra command');

    // Reset error
    const dupeSlot = ui.document.querySelectorAll('[data-sc-inline]').find(el => el.dataset.scInline === 'close-duplicates');
    dupeSlot.querySelectorAll('button').find(b => b.textContent === 'Reset').dispatch('click');
    await settle();
    expect(ui.onStatus).toHaveBeenCalledWith('Could not reset shortcut: Reset failed', { error: true });

    // Clear error
    dupeSlot.querySelectorAll('button').find(b => b.textContent === 'Change').dispatch('click');
    ui.document.dispatch('keydown', { key: 'Backspace', code: 'Backspace' });
    await settle();
    expect(ui.onStatus).toHaveBeenCalledWith('Could not clear shortcut: Reserved by browser', { error: true });

    // Set error
    dupeSlot.querySelectorAll('button').find(b => b.textContent === 'Change').dispatch('click');
    ui.document.dispatch('keydown', { key: 'J', code: 'KeyJ', altKey: true, shiftKey: true });
    await settle();
    expect(ui.onStatus).toHaveBeenCalledWith('Could not set shortcut: Reserved by browser', { error: true });

    ui.controller.teardown();
  });

  it('reports an error when opening chrome://extensions/shortcuts fails and handles getAll rejection', async () => {
    const chromeUi = setup({
      commands: { update: undefined, reset: undefined },
      tabs: { create: vi.fn(async () => { throw new Error('Tab blocked'); }) },
      os: 'win',
    });
    await chromeUi.controller.ready;
    chromeUi.$('sc-open-chrome').dispatch('click');
    await settle();
    expect(chromeUi.onStatus).toHaveBeenCalledWith('Could not open browser shortcuts: Tab blocked', { error: true });
    chromeUi.controller.teardown();

    const broken = setup({
      commands: { getAll: vi.fn(async () => { throw new Error('No commands'); }) },
    });
    await expect(broken.controller.ready).resolves.toBeUndefined();
    broken.controller.teardown();
  });
});

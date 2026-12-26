// Live keyboard shortcut display and inline editing (Firefox) / browser link (Chrome)
// for the Settings page. Uses DOM APIs only (never innerHTML).
import { formatShortcut, shortcutFromKeyEvent } from './shortcuts.js';
import { errorText } from './utils.js';

const COMMAND_DETAILS = {
  'search-tabs': 'Open the centered search palette from any page',
  'close-duplicates': 'Close extra duplicate tabs across windows',
  'sort-tabs': 'Sort the current window by your default order, or open the sort menu',
  'merge-windows': 'Pull tabs from every window into the active one',
  'toggle-vertical-tabs': 'Flip between horizontal tabs and the vertical sidebar',
  'close-stale': 'Open the Stale Tabs review panel',
  'close-blank': 'Remove new-tab, welcome, and empty search pages',
  'undo-close': 'Reopen the tabs Tab Vacuum closed last',
};

const COMMAND_ORDER = [
  'search-tabs',
  'close-duplicates',
  'sort-tabs',
  'merge-windows',
  'toggle-vertical-tabs',
  'close-stale',
  'close-blank',
  'undo-close',
];

function createKeyboardIcon(document) {
  const ns = 'http://www.w3.org/2000/svg';
  const create = document.createElementNS
    ? tag => document.createElementNS(ns, tag)
    : tag => document.createElement(tag);
  const svg = create('svg');
  svg.setAttribute('class', 'row-icon');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const rect = create('rect');
  rect.setAttribute('width', '20');
  rect.setAttribute('height', '14');
  rect.setAttribute('x', '2');
  rect.setAttribute('y', '5');
  rect.setAttribute('rx', '2');
  const path = create('path');
  path.setAttribute('d', 'M6 9h.01M10 9h.01M14 9h.01M18 9h.01M8 13h8');
  svg.append(rect, path);
  return svg;
}

function buildKeycaps(document, shortcut, os) {
  const wrap = document.createElement('span');
  wrap.className = 'sc-keys';
  const { keys, label } = formatShortcut(shortcut, os);
  if (!keys.length) {
    const empty = document.createElement('span');
    empty.className = 'sc-unassigned';
    empty.textContent = 'Unassigned';
    wrap.append(empty);
    return wrap;
  }
  wrap.setAttribute('aria-label', label);
  for (const key of keys) {
    const cap = document.createElement('kbd');
    cap.textContent = key;
    cap.setAttribute('aria-hidden', 'true');
    wrap.append(cap);
  }
  return wrap;
}

export function startShortcutSettings({ document, browser, onStatus = () => {} }) {
  const listEl = document.getElementById('sc-list');
  const chromeBar = document.getElementById('sc-chrome-bar');
  const openChromeBtn = document.getElementById('sc-open-chrome');
  const subtitle = document.getElementById('sc-subtitle');
  const sidebarSearch = document.getElementById('sidebar-search-sc');
  const inlineSlots = [...document.querySelectorAll('[data-sc-inline]')];

  if (!browser?.commands?.getAll) {
    if (listEl) listEl.hidden = true;
    return { ready: Promise.resolve(), teardown: () => {} };
  }

  const canUpdate = typeof browser.commands.update === 'function';
  const canReset = typeof browser.commands.reset === 'function';
  const defaults = new Map();
  let os = 'linux';
  let commands = [];
  let recording = null;
  let disposed = false;

  // Read suggested defaults from the manifest so Reset only shows when modified.
  try {
    const manifestCommands = browser.runtime?.getManifest?.()?.commands ?? {};
    for (const [name, entry] of Object.entries(manifestCommands)) {
      defaults.set(name, entry?.suggested_key ?? null);
    }
  } catch { /* manifest optional in tests */ }

  function openChromeShortcuts() {
    if (typeof browser.tabs?.create !== 'function') return;
    Promise.resolve(browser.tabs.create({ url: 'chrome://extensions/shortcuts' })).catch(err => {
      if (!disposed) onStatus(`Could not open browser shortcuts: ${errorText(err)}`, { error: true });
    });
  }

  function defaultShortcutFor(name) {
    const suggested = defaults.get(name);
    if (!suggested) return '';
    return (os === 'mac' && suggested.mac) ? suggested.mac : (suggested.default || '');
  }

  function sameShortcut(a, b) {
    return formatShortcut(a, os).keys.join('+') === formatShortcut(b, os).keys.join('+');
  }

  function buildControls(cmd) {
    const group = document.createElement('div');
    group.className = 'sc-controls';
    const isRec = recording === cmd.name;

    if (isRec) {
      const prompt = document.createElement('span');
      prompt.className = 'sc-recording';
      prompt.dataset.recording = 'true';
      prompt.textContent = 'Press shortcut… (Esc cancels, Backspace clears)';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'btn-subtle';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => { recording = null; render(); });
      group.append(prompt, cancel);
      return group;
    }

    group.append(buildKeycaps(document, cmd.shortcut, os));

    if (!canUpdate) {
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'btn-subtle';
      edit.textContent = 'Edit in Chrome ↗';
      edit.addEventListener('click', openChromeShortcuts);
      group.append(edit);
      return group;
    }

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn-outline';
    edit.textContent = cmd.shortcut ? 'Change' : 'Set shortcut';
    edit.addEventListener('click', () => {
      recording = cmd.name;
      render();
    });
    group.append(edit);

    if (canReset && !sameShortcut(cmd.shortcut, defaultShortcutFor(cmd.name))) {
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'btn-ghost';
      reset.textContent = 'Reset';
      reset.addEventListener('click', async () => {
        try {
          await browser.commands.reset(cmd.name);
          await refresh();
          if (!disposed) onStatus(`Reset ${cmd.description || cmd.name} shortcut`);
        } catch (err) {
          if (!disposed) onStatus(`Could not reset shortcut: ${errorText(err)}`, { error: true });
        }
      });
      group.append(reset);
    }
    return group;
  }

  function render() {
    if (chromeBar) chromeBar.hidden = canUpdate;
    if (subtitle) {
      subtitle.textContent = canUpdate
        ? 'All extension shortcuts in one place. Click Change to record a new key combination, Esc to cancel, or Backspace to clear.'
        : 'Showing your live Chrome bindings. Open Chrome’s shortcuts page to change them.';
    }

    const byName = new Map(commands.map(cmd => [cmd.name, cmd]));

    // Sidebar Search shortcut readout
    if (sidebarSearch) {
      sidebarSearch.replaceChildren();
      const searchCmd = byName.get('search-tabs');
      sidebarSearch.append(buildKeycaps(document, searchCmd?.shortcut, os));
    }

    // Inline shortcut rows inside feature cards
    for (const slot of inlineSlots) {
      const cmd = byName.get(slot.dataset.scInline);
      slot.replaceChildren();
      slot.hidden = !cmd;
      if (!cmd) continue;
      const row = document.createElement('div');
      row.className = 'sc-inline-inner';
      const info = document.createElement('div');
      info.className = 'sc-inline-label';
      const copy = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'subrow-title';
      title.textContent = 'Keyboard shortcut';
      const desc = document.createElement('div');
      desc.className = 'subrow-desc';
      desc.textContent = slot.dataset.scDesc || cmd.description || '';
      copy.append(title, desc);
      info.append(createKeyboardIcon(document), copy);
      row.append(info, buildControls(cmd));
      slot.append(row);
    }

    // Unified Keyboard Shortcuts table
    if (listEl) {
      listEl.replaceChildren();
      const ordered = [
        ...COMMAND_ORDER.map(name => byName.get(name)).filter(Boolean),
        ...commands.filter(cmd => !COMMAND_ORDER.includes(cmd.name)),
      ];
      for (const cmd of ordered) {
        const row = document.createElement('div');
        row.className = 'sc-table-row';
        const info = document.createElement('div');
        info.className = 'sc-row-info';
        const title = document.createElement('div');
        title.className = 'subrow-title';
        title.textContent = cmd.description || cmd.name;
        const detail = document.createElement('div');
        detail.className = 'subrow-desc';
        detail.textContent = COMMAND_DETAILS[cmd.name] || '';
        info.append(title);
        if (detail.textContent) info.append(detail);
        row.append(info, buildControls(cmd));
        listEl.append(row);
      }
    }
  }

  async function refresh() {
    try {
      const [list, info] = await Promise.all([
        browser.commands.getAll(),
        browser.runtime?.getPlatformInfo ? browser.runtime.getPlatformInfo().catch(() => ({ os: 'linux' })) : Promise.resolve({ os: 'linux' }),
      ]);
      if (disposed) return;
      os = info?.os || 'linux';
      commands = Array.isArray(list) ? list : [];
      render();
    } catch {
      // Missing commands metadata must never break Settings.
    }
  }

  async function onKeyDown(event) {
    if (!recording || disposed) return;
    event.preventDefault();
    event.stopPropagation?.();
    const cmdName = recording;
    if (event.key === 'Escape') {
      recording = null;
      render();
      return;
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      recording = null;
      try {
        await browser.commands.update({ name: cmdName, shortcut: '' });
        await refresh();
        if (!disposed) onStatus('Shortcut cleared');
      } catch (err) {
        render();
        if (!disposed) onStatus(`Could not clear shortcut: ${errorText(err)}`, { error: true });
      }
      return;
    }
    const parsed = shortcutFromKeyEvent(event, os);
    if (parsed.ignore) return;
    if (parsed.error) {
      onStatus(parsed.error, { error: true });
      return;
    }
    const conflict = commands.find(other => other.name !== cmdName && other.shortcut && sameShortcut(other.shortcut, parsed.shortcut));
    if (conflict) {
      onStatus(`${formatShortcut(parsed.shortcut, os).label} is already used by ${conflict.description || conflict.name}`, { error: true });
      return;
    }
    recording = null;
    try {
      await browser.commands.update({ name: cmdName, shortcut: parsed.shortcut });
      await refresh();
      if (!disposed) onStatus(`Shortcut updated (${formatShortcut(parsed.shortcut, os).label})`);
    } catch (err) {
      render();
      if (!disposed) onStatus(`Could not set shortcut: ${errorText(err)}`, { error: true });
    }
  }

  document.addEventListener('keydown', onKeyDown);
  if (openChromeBtn) openChromeBtn.addEventListener('click', openChromeShortcuts);

  const ready = refresh();
  const teardown = () => {
    disposed = true;
    recording = null;
    document.removeEventListener('keydown', onKeyDown);
  };
  return { ready, refresh, teardown };
}

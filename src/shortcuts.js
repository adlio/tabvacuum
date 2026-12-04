// Format browser-owned bindings for display; never infer a binding from defaults.
const names = {
  MacCtrl: 'Control', Ctrl: 'Control', Command: 'Command', Alt: 'Alt',
  Option: 'Option', Shift: 'Shift', Space: 'Space', Comma: ',', Period: '.',
  Up: '↑', Down: '↓', Left: '←', Right: '→',
};
const macKeys = { MacCtrl: '⌃', Ctrl: '⌘', Command: '⌘', Alt: '⌥', Option: '⌥', Shift: '⇧' };
const glyphNames = { '⌃': 'MacCtrl', '⌘': 'Command', '⌥': 'Alt', '⇧': 'Shift' };

export function formatShortcut(shortcut, os) {
  // Chromium can return Mac glyphs; Firefox returns names such as MacCtrl.
  const tokens = String(shortcut || '').replace(/[⌃⌘⌥⇧]/gu, glyph => `${glyphNames[glyph]}+`)
    .split('+').map(token => token.trim()).filter(Boolean);
  const mac = os === 'mac';
  return {
    keys: tokens.map(token => mac ? (macKeys[token] || names[token] || token) : (token === 'Ctrl' ? 'Ctrl' : names[token] || token)),
    label: tokens.map(token => mac && token === 'Ctrl' ? 'Command' : mac && token === 'Alt' ? 'Option' : names[token] || token).join(' + '),
  };
}

const SPECIAL_CODES = {
  Period: 'Period', Comma: 'Comma', Space: 'Space',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert',
};
const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift']);

/**
 * Converts a keydown event to a WebExtension commands.update() shortcut string
 * using physical event.code so macOS Option chords (e.g. Option+Shift+D -> "Î")
 * resolve cleanly to "Alt+Shift+D".
 * Returns { shortcut } on a valid chord, { ignore: true } for bare modifiers,
 * or { error } when the chord cannot be registered as an extension shortcut.
 */
export function shortcutFromKeyEvent(event, os) {
  if (MODIFIER_KEYS.has(event.key)) return { ignore: true };
  const code = String(event.code || '');
  let key = null;
  if (/^Key([A-Z])$/.test(code)) key = code.slice(3);
  else if (/^Digit([0-9])$/.test(code)) key = code.slice(5);
  else if (/^F([1-9]|1[0-2])$/.test(code)) key = code;
  else if (SPECIAL_CODES[code]) key = SPECIAL_CODES[code];
  if (!key) return { error: 'Use a letter, number, function key, arrows, Space, comma, or period.' };

  const mac = os === 'mac';
  const primary = [];
  if (event.metaKey && mac) primary.push('Command');
  if (event.ctrlKey) primary.push(mac ? 'MacCtrl' : 'Ctrl');
  if (event.altKey) primary.push('Alt');
  const isFn = /^F([1-9]|1[0-2])$/.test(key);
  if (!primary.length && !isFn) {
    return { error: mac ? 'Include Command, Option, or Control.' : 'Include Ctrl or Alt.' };
  }
  const mods = [...primary];
  if (event.shiftKey) mods.push('Shift');
  if (mods.length > 2) return { error: 'Use at most two modifier keys.' };
  return { shortcut: [...mods, key].join('+') };
}

export async function renderShortcuts(document, browser) {
  try {
    const [commands, { os }] = await Promise.all([
      browser.commands.getAll(), browser.runtime.getPlatformInfo(),
    ]);
    for (const target of document.querySelectorAll('[data-shortcut]')) {
      const binding = commands.find(command => command.name === target.dataset.shortcut)?.shortcut;
      const { keys, label } = formatShortcut(binding, os);
      target.replaceChildren();
      target.hidden = !keys.length;
      if (!keys.length) { target.removeAttribute('aria-label'); continue; }
      target.setAttribute('aria-label', label);
      for (const key of keys) {
        const cap = document.createElement('kbd');
        cap.textContent = key;
        cap.setAttribute('aria-hidden', 'true');
        target.append(cap);
      }
    }
  } catch {
    // Missing command metadata must not prevent using the menu or invent a key.
  }
}

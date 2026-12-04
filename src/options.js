// TabVacuum settings page
import { createStaleController } from './stale-ui.js';
import { startShortcutSettings } from './options-shortcuts.js';
import { errorText } from './utils.js';

export function startOptions({ document, window, browser, locale }) {
  const $ = id => document.getElementById(id);
  // Saved together through the generic saveSettings message.
  const general = {
    searchScope: $('search-scope'),
    searchDefaultTabs: $('search-default-tabs'),
    searchDefaultBookmarks: $('search-default-bookmarks'),
    searchDefaultHistory: $('search-default-history'),
    sortShortcutMode: $('sort-shortcut-mode'),
    lastSortCriteria: $('sort-criteria'),
    lastSortDirection: $('sort-direction'),
    ignoreFragments: $('ignore-fragments'),
    ignoreQuery: $('ignore-query'),
    preventDuplicates: $('prevent-duplicates'),
    preventDuplicatesMode: $('prevent-duplicates-mode'),
    preventDuplicatesNever: $('prevent-duplicates-never'),
    skipPinned: $('skip-pinned'),
    skipAudible: $('skip-audible'),
    blankNewTab: $('blank-newtab'),
    blankWelcome: $('blank-welcome'),
    blankSearchEngines: $('blank-search'),
    blankCustom: $('blank-custom'),
  };
  // Saved only through setStaleRule, which validates and reconciles scheduling.
  const staleEls = {
    fieldset: $('stale-fieldset'), label: $('stale-rule-label'), value: $('stale-value'), unit: $('stale-unit'),
    error: $('stale-error'), auto: $('stale-auto'), autoDetail: $('stale-auto-detail'), message: $('stale-message'),
  };
  const statusBox = $('status');
  const preventSubpanel = $('prevent-subpanel');
  const sortSubpanel = $('sort-subpanel');
  const staleDot = $('stale-dot');
  const neverCount = $('never-count');
  const blankCount = $('blank-count');
  const versionBadge = $('app-version');

  const segButtons = [...document.querySelectorAll('[data-seg]')];
  const modeCards = [...document.querySelectorAll('[data-mode]')];
  const sortModeCards = [...document.querySelectorAll('[data-sort-mode]')];
  const navItems = [...document.querySelectorAll('[data-nav]')];

  let loaded = false;     // never save over settings that failed to load
  let disposed = false;
  let statusTimer;
  let debounceTimer;

  if (versionBadge) {
    try {
      const version = browser.runtime?.getManifest?.()?.version;
      if (version) versionBadge.textContent = `v${version}`;
    } catch { /* manifest optional in unit tests */ }
  }

  function showStatus(message, { error = false } = {}) {
    statusBox.textContent = message;
    if (error) statusBox.dataset.tone = 'error';
    else delete statusBox.dataset.tone;
    statusBox.classList.add('visible');
    clearTimeout(statusTimer);
    if (!error) statusTimer = setTimeout(() => statusBox.classList.remove('visible'), 2000);
  }

  function countLines(textarea) {
    return textarea.value.split('\n').map(l => l.trim()).filter(Boolean).length;
  }

  function syncRuleCounts() {
    if (neverCount) {
      const n = countLines(general.preventDuplicatesNever);
      neverCount.textContent = `${n} ${n === 1 ? 'rule' : 'rules'}`;
    }
    if (blankCount) {
      const n = countLines(general.blankCustom);
      blankCount.textContent = `${n} ${n === 1 ? 'rule' : 'rules'}`;
    }
  }

  function syncSegmented(group, value) {
    for (const btn of segButtons) {
      if (btn.dataset.seg === group) btn.setAttribute('aria-pressed', String(btn.dataset.val === value));
    }
  }

  function syncPreventPanel() {
    const enabled = general.preventDuplicates.checked;
    const mode = general.preventDuplicatesMode.value === 'ask' ? 'ask' : 'switch';
    if (preventSubpanel) preventSubpanel.dataset.disabled = String(!enabled);
    for (const card of modeCards) {
      card.setAttribute('aria-checked', String(card.dataset.mode === mode));
      card.disabled = !enabled;
    }
    general.preventDuplicatesNever.disabled = !enabled;
  }

  function syncSortPanel() {
    const mode = general.sortShortcutMode.value === 'menu' ? 'menu' : 'sort';
    const disabled = mode === 'menu';
    if (sortSubpanel) sortSubpanel.dataset.disabled = String(disabled);
    for (const card of sortModeCards) {
      card.setAttribute('aria-checked', String(card.dataset.sortMode === mode));
    }
    general.lastSortCriteria.disabled = disabled;
    for (const btn of segButtons) {
      if (btn.dataset.seg === 'sortdir') btn.disabled = disabled;
    }
    syncSegmented('sortdir', general.lastSortDirection.value === 'desc' ? 'desc' : 'asc');
  }

  function syncStaleVisuals() {
    syncSegmented('unit', staleEls.unit.value === 'hours' ? 'hours' : 'days');
    if (staleDot) staleDot.dataset.active = String(Boolean(staleEls.auto.checked));
  }

  // Hold the editor lease only while a stale control has focus in a visible
  // tab, so a sweep does not start under someone editing the rule, and a
  // hidden Settings tab cannot postpone automation.
  const editing = () => document.visibilityState !== 'hidden' && staleEls.fieldset.contains(document.activeElement);

  const stale = createStaleController({
    browser, document, elements: staleEls, locale,
    isDisposed: () => disposed,
    includeErrorInAutoDetail: true,
    showUpdatingDetail: true,
    onSaved: () => { syncStaleVisuals(); showStatus('Settings saved'); },
    onReady: () => {
      syncStaleVisuals();
      if (editing()) stale.lease.open(); // focus arrived before the window was known
    },
  });

  // Escape abandons an unfinished duration edit instead of saving it on blur (R4.2).
  for (const field of [staleEls.value, staleEls.unit]) {
    field.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !stale.ruleDirty) return;
      stale.discardRuleEdit({ refreshAfter: true });
      syncStaleVisuals();
      event.preventDefault();
    });
  }

  staleEls.unit.addEventListener('change', syncStaleVisuals);
  staleEls.auto.addEventListener('change', syncStaleVisuals);

  // Precision stepper buttons adjust #stale-value and commit through its input/change handlers.
  const stepStale = delta => {
    const current = Number.parseInt(staleEls.value.value, 10);
    const next = Math.max(1, (Number.isFinite(current) ? current : 1) + delta);
    staleEls.value.value = String(next);
    const dispatch = el => {
      if (typeof el.dispatch === 'function') { el.dispatch('input'); el.dispatch('change'); }
      else { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
    };
    dispatch(staleEls.value);
  };
  $('stale-dec')?.addEventListener('click', () => stepStale(-1));
  $('stale-inc')?.addEventListener('click', () => stepStale(1));

  // Segmented controls sync with their underlying <select> elements.
  const segTargets = { unit: staleEls.unit, scope: general.searchScope, sortdir: general.lastSortDirection };
  for (const btn of segButtons) {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      const target = segTargets[btn.dataset.seg];
      if (!target || target.value === btn.dataset.val) return;
      target.value = btn.dataset.val;
      syncSegmented(btn.dataset.seg, target.value);
      if (typeof target.dispatch === 'function') target.dispatch('change');
      else target.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  // Radio option cards sync with #prevent-duplicates-mode and #sort-shortcut-mode.
  for (const card of modeCards) {
    card.addEventListener('click', () => {
      if (card.disabled) return;
      if (general.preventDuplicatesMode.value === card.dataset.mode) return;
      general.preventDuplicatesMode.value = card.dataset.mode;
      syncPreventPanel();
      saveGeneral();
    });
  }
  for (const card of sortModeCards) {
    card.addEventListener('click', () => {
      if (general.sortShortcutMode.value === card.dataset.sortMode) return;
      general.sortShortcutMode.value = card.dataset.sortMode;
      syncSortPanel();
      saveGeneral();
    });
  }

  // Sidebar nav active highlight on click.
  for (const link of navItems) {
    link.addEventListener('click', () => {
      for (const item of navItems) item.removeAttribute('aria-current');
      link.setAttribute('aria-current', 'true');
    });
  }

  staleEls.fieldset.addEventListener('focusin', () => {
    if (stale.windowId != null && !disposed && document.visibilityState !== 'hidden') stale.lease.open();
  });
  staleEls.fieldset.addEventListener('focusout', event => {
    if (!staleEls.fieldset.contains(event.relatedTarget)) stale.lease.close();
  });
  document.addEventListener('visibilitychange', () => {
    if (stale.windowId != null && !disposed && editing()) stale.lease.open();
    else stale.lease.close();
  });

  async function loadSettings() {
    const settings = await browser.runtime.sendMessage({ command: 'getSettings' });
    general.searchScope.value = settings.searchScope === 'current' ? 'current' : 'all';
    const defaults = settings.searchSources && typeof settings.searchSources === 'object' ? settings.searchSources : { tabs: true };
    general.searchDefaultTabs.checked = defaults.tabs === true || (!defaults.bookmarks && !defaults.history);
    general.searchDefaultBookmarks.checked = defaults.bookmarks === true;
    general.searchDefaultHistory.checked = defaults.history === true;
    general.sortShortcutMode.value = settings.sortShortcutMode === 'menu' ? 'menu' : 'sort';
    general.lastSortCriteria.value = ['url', 'title', 'lastAccessed', 'visitCount', 'frecency'].includes(settings.lastSortCriteria)
      ? settings.lastSortCriteria : 'frecency';
    general.lastSortDirection.value = settings.lastSortDirection === 'asc' ? 'asc' : 'desc';
    general.ignoreFragments.checked = settings.ignoreFragments;
    general.ignoreQuery.checked = settings.ignoreQueryParams;
    general.preventDuplicates.checked = settings.preventDuplicates === true;
    general.preventDuplicatesMode.value = settings.preventDuplicatesMode === 'ask' ? 'ask' : 'switch';
    general.preventDuplicatesNever.value = (settings.preventDuplicatesNever || []).join('\n');
    general.skipPinned.checked = settings.skipPinned;
    general.skipAudible.checked = settings.skipAudible;
    general.blankNewTab.checked = settings.blankNewTab;
    general.blankWelcome.checked = settings.blankWelcome;
    general.blankSearchEngines.checked = settings.blankSearchEngines;
    general.blankCustom.value = (settings.blankCustomUrls || []).join('\n');
    // Also sets the automation switch, so it is right even if stale status fails.
    stale.rule.learn(settings, { fill: true });
    stale.render();
    syncSegmented('scope', general.searchScope.value);
    syncPreventPanel();
    syncSortPanel();
    syncStaleVisuals();
    syncRuleCounts();
    loaded = true;
  }

  // Never includes the stale threshold or automation preference.
  async function saveGeneral() {
    if (!loaded || disposed) return;
    const settings = {
      searchScope: general.searchScope.value,
      // The background keeps at least one source on (R15).
      searchSources: {
        tabs: general.searchDefaultTabs.checked,
        bookmarks: general.searchDefaultBookmarks.checked,
        history: general.searchDefaultHistory.checked,
      },
      sortShortcutMode: general.sortShortcutMode.value === 'menu' ? 'menu' : 'sort',
      lastSortCriteria: general.lastSortCriteria.value,
      lastSortDirection: general.lastSortDirection.value === 'desc' ? 'desc' : 'asc',
      ignoreFragments: general.ignoreFragments.checked,
      ignoreQueryParams: general.ignoreQuery.checked,
      preventDuplicates: general.preventDuplicates.checked,
      preventDuplicatesMode: general.preventDuplicatesMode.value === 'ask' ? 'ask' : 'switch',
      preventDuplicatesNever: general.preventDuplicatesNever.value.split('\n').map(l => l.trim()).filter(Boolean),
      skipPinned: general.skipPinned.checked,
      skipAudible: general.skipAudible.checked,
      blankNewTab: general.blankNewTab.checked,
      blankWelcome: general.blankWelcome.checked,
      blankSearchEngines: general.blankSearchEngines.checked,
      blankCustomUrls: general.blankCustom.value.split('\n').map(l => l.trim()).filter(Boolean),
    };
    let reply;
    try {
      reply = await browser.runtime.sendMessage({ command: 'saveSettings', settings });
    } catch (err) {
      if (!disposed) showStatus(`Could not save settings: ${errorText(err)}`, { error: true });
      return;
    }
    if (disposed) return;
    if (reply?.error) {
      showStatus(`Could not save settings: ${reply.error}`, { error: true });
      return;
    }
    showStatus('Settings saved');
  }

  const debouncedSave = () => {
    syncRuleCounts();
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(saveGeneral, 400);
  };
  // Search by default keeps one source on, as Search itself does (R15).
  const searchDefaults = [general.searchDefaultTabs, general.searchDefaultBookmarks, general.searchDefaultHistory];
  for (const box of searchDefaults) {
    box.addEventListener('change', () => { if (!searchDefaults.some(other => other.checked)) general.searchDefaultTabs.checked = true; });
  }
  general.searchScope.addEventListener('change', () => syncSegmented('scope', general.searchScope.value));
  general.sortShortcutMode.addEventListener('change', syncSortPanel);
  general.lastSortDirection.addEventListener('change', syncSortPanel);
  general.preventDuplicates.addEventListener('change', syncPreventPanel);
  general.preventDuplicatesMode.addEventListener('change', syncPreventPanel);

  for (const element of Object.values(general)) {
    element.addEventListener('change', saveGeneral);
    if (element.tagName === 'TEXTAREA') element.addEventListener('input', debouncedSave);
  }

  const shortcuts = startShortcutSettings({ document, browser, onStatus: showStatus });

  window.addEventListener('pagehide', () => {
    disposed = true;
    stale.teardown();
    shortcuts.teardown();
    clearTimeout(statusTimer);
    clearTimeout(debounceTimer);
  });

  const ready = Promise.all([
    loadSettings().catch(err => {
      if (!disposed) showStatus(`Could not load settings: ${errorText(err)}`, { error: true });
    }),
    stale.start({ debounceMs: 300 }).then(syncStaleVisuals),
    shortcuts.ready,
  ]);
  return { ready };
}

if (globalThis.browser?.runtime && globalThis.document?.getElementById('settings-form')) {
  startOptions({ document, window, browser });
}

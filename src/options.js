// TabVacuum settings page
import { createStaleController } from './stale-ui.js';
import { errorText } from './utils.js';

export function startOptions({ document, window, browser, locale }) {
  const $ = id => document.getElementById(id);
  // Saved together through the generic saveSettings message.
  const general = {
    searchScope: $('search-scope'),
    searchDefaultTabs: $('search-default-tabs'),
    searchDefaultBookmarks: $('search-default-bookmarks'),
    searchDefaultHistory: $('search-default-history'),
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

  let loaded = false;     // never save over settings that failed to load
  let disposed = false;
  let statusTimer;
  let debounceTimer;

  function showStatus(message, { error = false } = {}) {
    statusBox.textContent = message;
    if (error) statusBox.dataset.tone = 'error';
    else delete statusBox.dataset.tone;
    statusBox.classList.add('visible');
    clearTimeout(statusTimer);
    if (!error) statusTimer = setTimeout(() => statusBox.classList.remove('visible'), 2000);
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
    onSaved: () => showStatus('Settings saved'),
    onReady: () => {
      if (editing()) stale.lease.open(); // focus arrived before the window was known
    },
  });

  // Escape abandons an unfinished duration edit instead of saving it on blur (R4.2).
  for (const field of [staleEls.value, staleEls.unit]) {
    field.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !stale.ruleDirty) return;
      stale.discardRuleEdit({ refreshAfter: true });
      event.preventDefault();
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
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(saveGeneral, 400);
  };
  // Search by default keeps one source on, as Search itself does (R15).
  const searchDefaults = [general.searchDefaultTabs, general.searchDefaultBookmarks, general.searchDefaultHistory];
  for (const box of searchDefaults) {
    box.addEventListener('change', () => { if (!searchDefaults.some(other => other.checked)) general.searchDefaultTabs.checked = true; });
  }
  $('search-default-reset').addEventListener('click', () => {
    general.searchDefaultTabs.checked = true;
    general.searchDefaultBookmarks.checked = false;
    general.searchDefaultHistory.checked = false;
    saveGeneral();
  });
  for (const element of Object.values(general)) {
    element.addEventListener('change', saveGeneral);
    if (element.tagName === 'TEXTAREA') element.addEventListener('input', debouncedSave);
  }

  window.addEventListener('pagehide', () => {
    disposed = true;
    stale.teardown();
    clearTimeout(statusTimer);
    clearTimeout(debounceTimer);
  });

  const ready = Promise.all([
    loadSettings().catch(err => {
      if (!disposed) showStatus(`Could not load settings: ${errorText(err)}`, { error: true });
    }),
    stale.start({ debounceMs: 300 }),
  ]);
  return { ready };
}

if (globalThis.browser?.runtime && globalThis.document?.getElementById('settings-form')) {
  startOptions({ document, window, browser });
}

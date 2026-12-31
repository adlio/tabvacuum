// TabVacuum popup UI
import { renderShortcuts } from './shortcuts.js';
import { undoLabel } from './undo-core.js';
import {
  NO_REPLY, createLatest, createStaleController, describeMain, describeManual, domainOf,
  formatViewedAgo, setGate, setText, tabCount,
} from './stale-ui.js';
import { errorText, lacksGroupAccess, supportsTabGroups } from './utils.js';

const ACTIONS = {
  closeDuplicates: { busy: 'Closing duplicate tabs...', failed: 'Could not close duplicate tabs' },
  mergeWindows: { busy: 'Merging windows...', failed: 'Could not merge windows' },
  groupTabs: { busy: 'Grouping tabs by site...', failed: 'Could not group tabs' },
  closeStalePreview: { busy: 'Closing stale tabs...', failed: 'Could not close stale tabs' },
  closeBlankTabs: { busy: 'Closing blank tabs...', failed: 'Could not close blank tabs' },
  undoClose: { busy: 'Reopening tabs...', failed: 'Could not reopen tabs' },
  sortTabs: { failed: 'Could not sort tabs' },
  launchSearch: { failed: 'Could not open Search tabs' },
};

const SORT_LABELS = {
  'site:asc': 'site, then title, A → Z', 'site:desc': 'site, then title, Z → A',
  'url:asc': 'URL, A → Z', 'url:desc': 'URL, Z → A',
  'title:asc': 'title, A → Z', 'title:desc': 'title, Z → A',
  'lastAccessed:desc': 'last accessed', 'visitCount:desc': 'most visited',
  'frecency:desc': 'frequent & recent',
};

// Sorts that look up every tab in history can take a while (R3).
const HISTORY_SORTS = new Set(['visitCount', 'frecency']);
const HISTORY_DETAIL = 'Reading browsing history. Press Esc to dismiss.';
const GROUP_ACCESS_DETAIL = 'Allow tab group access if your browser asks, so each group can show its site name.';
const EVENT_DEBOUNCE_MS = 300;

export function startPopup({ document, window, browser, locale }) {
  const $ = id => document.getElementById(id);
  const main = document.querySelector('main');
  const sortOptions = $('sort-options');
  const actionButtons = [
    $('btn-search'), $('btn-merge'), $('btn-group'), $('btn-sort'), $('btn-dupes'), $('btn-stale'), $('btn-blank'), $('btn-undo'),
    ...sortOptions.querySelectorAll('button'), $('stale-review'), $('stale-close'),
  ];
  const status = { box: $('status'), spinner: $('status-spinner'), title: $('status-title'), detail: $('status-detail'), close: $('status-close'), review: $('status-review') };
  let pending = false;
  let dismissed = false;
  let undoId; // the close that Undo names, from the latest counts

  function render({ tone, title, detail = '', busy = false, closable = false, reviewable = false }) {
    status.box.dataset.tone = tone;
    status.box.classList.add('visible');
    status.spinner.hidden = !busy;
    status.title.textContent = title;
    status.detail.textContent = detail;
    status.detail.hidden = !detail;
    status.close.hidden = !closable;
    status.review.hidden = !reviewable;
  }

  function clearStatus() {
    status.box.classList.remove('visible');
    delete status.box.dataset.tone;
    status.spinner.hidden = true;
    status.title.textContent = '';
    status.detail.textContent = '';
    status.detail.hidden = true;
    status.close.hidden = true;
    status.review.hidden = true;
  }

  // aria-disabled keeps focus on the pressed control, so keyboard users are not dropped to <body>.
  function setBusy(busy) {
    pending = busy;
    if (busy) main.setAttribute('aria-busy', 'true');
    else main.removeAttribute('aria-busy');
    for (const button of actionButtons) {
      if (busy) button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
    }
    stale.render();
  }

  function finishWithError(trigger, text, staleClose = false) {
    setBusy(false);
    render({
      tone: 'error', title: text,
      detail: staleClose ? 'The close result could not be confirmed. Review the remaining tabs before closing again.' : 'Try again, or close this menu.',
      closable: true, reviewable: staleClose,
    });
    if (!document.activeElement || document.activeElement === document.body) trigger?.focus();
  }

  // Resolves to 'closed', 'done' (completed, notification failed), 'error', or undefined when refused.
  async function run(trigger, command, params, busyLabel) {
    if (pending || dismissed) return undefined;
    // Keep progress visible within the browser's popup height limit. The status
    // names the selected sort, so its submenu can collapse while work runs.
    if (!sortOptions.hidden) {
      const focusInSort = sortOptions.contains(document.activeElement);
      if (sortOptions.contains(trigger)) trigger = $('btn-sort');
      sortOptions.hidden = true;
      $('btn-sort').setAttribute('aria-expanded', 'false');
      if (focusInSort) $('btn-sort').focus();
    }
    setBusy(true);
    if (busyLabel) render({ tone: 'busy', busy: true, ...busyLabel });
    else clearStatus();
    const failed = ACTIONS[command].failed;
    let result;
    try {
      result = await browser.runtime.sendMessage({ command, ...params });
    } catch (error) {
      if (dismissed) return undefined;
      finishWithError(trigger, `${failed}: ${errorText(error)}`, command === 'closeStalePreview');
      return 'error';
    }
    if (dismissed) return undefined;
    // Search errors are complete sentences from the background already.
    if (result?.error) {
      // A stale close cut short still reports what it actually closed.
      if (command === 'closeStalePreview' && Number.isSafeInteger(result.closed) && typeof result.message === 'string' && result.message.trim()) {
        setBusy(false);
        render({ tone: 'error', title: result.message, detail: String(result.error), closable: true, reviewable: true });
        if (!document.activeElement || document.activeElement === document.body) trigger?.focus();
        return 'error';
      }
      finishWithError(trigger, command === 'launchSearch' ? String(result.error) : `${failed}: ${result.error}`, command === 'closeStalePreview');
      return 'error';
    }
    const done = command === 'launchSearch' ? result && typeof result === 'object' : typeof result?.message === 'string' && result.message.trim();
    if (!done) {
      finishWithError(trigger, `${failed}: ${NO_REPLY}`, command === 'closeStalePreview');
      return 'error';
    }
    if (result.notificationError) {
      // The work completed; only the system notification failed. Never present it as a failure.
      setBusy(false);
      render({ tone: 'done', title: result.message, detail: `System notification unavailable: ${result.notificationError}`, closable: true });
      if (!document.activeElement || document.activeElement === document.body) trigger?.focus();
      return 'done';
    }
    window.close();
    return 'closed';
  }

  const bind = (id, command, busy) => $(id).addEventListener('click', event => run(event.currentTarget ?? $(id), command, {}, busy));
  bind('btn-dupes', 'closeDuplicates', { title: ACTIONS.closeDuplicates.busy });
  bind('btn-merge', 'mergeWindows', { title: ACTIONS.mergeWindows.busy });
  bind('btn-blank', 'closeBlankTabs', { title: ACTIONS.closeBlankTabs.busy });
  $('group-row').hidden = !supportsTabGroups(browser);
  // The background asks for access, because Chrome may close this menu when its prompt opens.
  $('btn-group').addEventListener('click', () => run($('btn-group'), 'groupTabs', stale.windowId == null ? {} : { windowId: stale.windowId }, {
    title: ACTIONS.groupTabs.busy, detail: lacksGroupAccess(browser) ? GROUP_ACCESS_DETAIL : '',
  }));
  $('btn-undo').addEventListener('click', () => {
    if (!undoId) return;
    run($('btn-undo'), 'undoClose', { windowId: stale.windowId, batchId: undoId }, { title: ACTIONS.undoClose.busy });
  });
  // Opening the menu granted activeTab for this window's page; the background
  // shows search over it (or in a separate window) and this menu gets out of the way.
  bind('btn-search', 'launchSearch');

  $('btn-sort').addEventListener('click', () => {
    if (pending) return;
    const opening = sortOptions.hidden;
    if (opening) setStaleOpen(false);
    sortOptions.hidden = !opening;
    $('btn-sort').setAttribute('aria-expanded', String(opening));
  });

  // Sort option buttons — each fires immediately
  sortOptions.addEventListener('click', event => {
    const button = event.target.closest('button[data-criteria]');
    if (!button) return;
    const { criteria, direction } = button.dataset;
    const label = SORT_LABELS[`${criteria}:${direction}`] ?? 'the selected order';
    run(button, 'sortTabs', { criteria, direction }, {
      title: `Sorting by ${label}...`,
      detail: HISTORY_SORTS.has(criteria) ? HISTORY_DETAIL : '',
    });
  });

  status.close.addEventListener('click', () => window.close());

  $('btn-settings')?.addEventListener('click', () => {
    if (dismissed) return;
    Promise.resolve(browser.runtime.openOptionsPage?.()).then(
      () => { if (!dismissed) window.close(); },
      () => {},
    );
  });

  // Live cleanup counts for Close duplicates and Close blank tabs.
  const countEls = { duplicates: $('dupes-count'), blanks: $('blank-count') };
  const countsLatest = createLatest();

  function setCountBadge(node, count, singular) {
    if (!node) return;
    if (Number.isSafeInteger(count) && count > 0) {
      setText(node, String(count));
      node.setAttribute('aria-label', `${count} ${singular}${count === 1 ? '' : 's'}`);
      node.hidden = false;
    } else {
      node.hidden = true;
      setText(node, '');
      node.removeAttribute('aria-label');
    }
  }

  async function refreshCounts() {
    if (dismissed || stale.windowId == null || pending) return;
    const isLatest = countsLatest.next();
    let reply;
    try {
      reply = await browser.runtime.sendMessage({ command: 'getCleanupCounts', windowId: stale.windowId });
    } catch {
      return;
    }
    if (dismissed || !isLatest()) return;
    setCountBadge(countEls.duplicates, reply?.duplicates, 'duplicate tab');
    setCountBadge(countEls.blanks, reply?.blanks, 'blank tab');
    undoId = reply?.undo?.id;
    $('undo-row').hidden = !undoId;
    setText($('undo-label'), undoLabel(reply?.undo?.source));
    setCountBadge($('undo-count'), reply?.undo?.count, 'closed tab');
  }

  // ---- Stale tabs (R4) ----
  // Opening, reviewing and editing never remove tabs. Only "Close N tabs now"
  // does, and only for the background-issued preview currently shown.
  const ui = {
    button: $('btn-stale'), panel: $('stale-panel'), title: $('stale-title'), caption: $('stale-caption'),
    label: $('stale-rule-label'), value: $('stale-value'), unit: $('stale-unit'), error: $('stale-rule-error'),
    auto: $('stale-auto'), autoDetail: $('stale-auto-detail'), count: $('stale-count'),
    protect: $('stale-protect'), review: $('stale-review'), close: $('stale-close'),
    list: $('stale-review-list'), message: $('stale-message'),
  };
  const formControls = [ui.value, ui.unit];
  let closing = false;
  let recovering = false;
  let listed = '';

  const stale = createStaleController({
    browser, document, elements: ui, locale,
    isDisposed: () => dismissed,
    isBlocked: () => pending || closing,
    canRefresh: () => !closing && !recovering,
    onRender: ({ now, on, shown }) => {
      const head = describeMain({ state: shown, enabled: on, error: stale.loadError, now, locale });
      setText(ui.title, head.title);
      setText(ui.caption, head.caption);
      ui.caption.hidden = !head.caption;
      if (head.tone) ui.caption.dataset.tone = head.tone;
      else delete ui.caption.dataset.tone;

      if (stale.settled()) {
        const manual = describeManual(stale.state, stale.incognito);
        setText(ui.count, manual.count);
        setText(ui.protect, manual.protections);
        setText(ui.close, `Close ${tabCount(stale.state.preview.count)} now`);
      } else {
        setText(ui.count, stale.loadError ? `Stale-tab status unavailable: ${stale.loadError}` : stale.state ? 'Updating count…' : 'Checking…');
        setText(ui.close, 'Close tabs now');
      }
      // The shared busy gate (setBusy) covers these too; this adds their own conditions.
      setGate(ui.close, canClose());
      setGate(ui.review, stale.settled() && !pending && !recovering);
      if (stale.loadError) setReviewOpen(false);
      for (const control of formControls) control.disabled = pending || closing;
      renderList();
    },
    onReady: () => {
      if (!ui.panel.hidden) stale.lease.open();
      loadSettings();
    },
    onRefresh: () => {
      refreshCounts();
    },
  });

  // A dismissed menu is gone for good: late replies must not touch it or reopen anything.
  window.addEventListener('pagehide', () => { dismissed = true; stale.teardown(); });

  const canClose = () => stale.settled() && !closing && !recovering && !pending && stale.state.preview.count > 0;

  function setStaleOpen(open) {
    if (open === !ui.panel.hidden) return;
    ui.panel.hidden = !open;
    ui.button.setAttribute('aria-expanded', String(open));
    if (open) {
      sortOptions.hidden = true;
      $('btn-sort').setAttribute('aria-expanded', 'false');
      if (stale.windowId != null) stale.lease.open();
    } else {
      setReviewOpen(false);
      stale.lease.close();
    }
  }

  function setReviewOpen(open) {
    ui.list.hidden = !open;
    ui.review.setAttribute('aria-expanded', String(open));
    if (open) renderList();
  }

  function renderList() {
    if (ui.list.hidden || !stale.state) return;
    const now = Date.now();
    const { tabs, count } = stale.state.preview;
    const rows = tabs.map(tab => ({
      title: String(tab.title || tab.url || 'Untitled tab'),
      meta: [domainOf(tab.url), formatViewedAgo(tab.lastViewedAt, now, locale, stale.state.ageBasis)].filter(Boolean).join(' · '),
    }));
    const key = JSON.stringify([rows, count]);
    if (key === listed) return;
    listed = key;
    const items = rows.map(row => {
      const item = document.createElement('li');
      const title = document.createElement('span');
      title.className = 'stale-tab-title';
      title.textContent = row.title;
      title.setAttribute('title', row.title);
      const meta = document.createElement('span');
      meta.className = 'stale-tab-meta';
      meta.textContent = row.meta;
      item.append(title, meta);
      return item;
    });
    const extra = count - tabs.length;
    if (!count || extra > 0) {
      const item = document.createElement('li');
      item.className = 'stale-tab-more';
      item.textContent = count ? `And ${extra} more ${extra === 1 ? 'tab' : 'tabs'}.` : 'No tabs to review.';
      items.push(item);
    }
    ui.list.replaceChildren(...items);
  }

  ui.button.addEventListener('click', () => {
    if (pending) return;
    setStaleOpen(ui.panel.hidden);
  });

  status.review.addEventListener('click', async () => {
    if (pending || dismissed || closing || recovering || stale.busy) return;
    recovering = true;
    try {
      setStaleOpen(true);
      setReviewOpen(false);
      stale.invalidate();
      stale.render();
      await stale.refresh({ force: true });
      if (dismissed) return;
      if (stale.current && !stale.loadError) {
        setReviewOpen(true);
        ui.list.scrollIntoView?.({ block: 'start' });
        ui.list.focus({ preventScroll: true });
      } else {
        ui.button.scrollIntoView?.({ block: 'nearest' });
        ui.button.focus();
      }
    } finally {
      recovering = false;
      if (!dismissed) stale.render();
    }
  });

  ui.review.addEventListener('click', () => {
    if (pending || recovering || !stale.settled()) return;
    setReviewOpen(ui.list.hidden);
  });

  ui.close.addEventListener('click', async () => {
    if (dismissed || !canClose()) return;
    const previewId = stale.state.preview.id;
    closing = true;
    stale.invalidateLatest();
    const outcome = await run(ui.close, 'closeStalePreview', { windowId: stale.windowId, previewId }, { title: ACTIONS.closeStalePreview.busy });
    closing = false;
    if (dismissed || outcome === 'closed') return;
    // A used preview never authorizes a second close; fetch a fresh one.
    stale.markStale();
    stale.render();
    stale.refresh();
  });

  // Escape collapses the review list, then the stale controls, before the browser dismisses the menu.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || pending) return;
    if (ui.list.hidden && ui.panel.hidden) return;
    stale.discardRuleEdit();
    if (!ui.list.hidden) {
      setReviewOpen(false);
      ui.review.focus();
    } else {
      setStaleOpen(false);
      ui.button.focus();
    }
    event.preventDefault();
  });

  // The saved preference comes from plain settings too, so it is known (and
  // can be turned off) even when the stale-state reply fails.
  async function loadSettings() {
    let settings;
    try {
      settings = await browser.runtime.sendMessage({ command: 'getSettings' });
    } catch {
      return;
    }
    if (dismissed) return;
    stale.rule.learn(settings, { fill: true });
    stale.render();
  }

  async function startStale() {
    await stale.start({ debounceMs: EVENT_DEBOUNCE_MS });
    if (dismissed || stale.windowId == null) return;
    let intent;
    try {
      intent = await stale.send('consumeStaleIntent');
    } catch {
      intent = null;
    }
    if (!dismissed && !pending && intent?.open === true) {
      setStaleOpen(true);
      ui.button.focus();
      return;
    }
    let sortIntent;
    try {
      sortIntent = await stale.send('consumeSortIntent');
    } catch {
      sortIntent = null;
    }
    if (!dismissed && !pending && sortIntent?.open === true) {
      setStaleOpen(false);
      sortOptions.hidden = false;
      $('btn-sort').setAttribute('aria-expanded', 'true');
      (sortOptions.querySelector('button') ?? $('btn-sort')).focus();
    }
  }

  startStale();
}

if (globalThis.browser?.runtime && globalThis.document?.getElementById('btn-merge')) {
  startPopup({ document, window, browser });
  renderShortcuts(document, browser);
  document.body.classList.add('ready');
}

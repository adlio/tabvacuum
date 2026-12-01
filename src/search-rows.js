// search-rows.js — DOM row construction, reuse cache, and row-group rendering
// for the search command palette (R11, R12, R15).
import { initial, isTab, plural, tabLabel } from './search-ui-format.js';

// Titles, URLs and snippets are untrusted: text only, never HTML, never fetched icons.
export function el(document, tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// Moves nodes only when the order changed: a moved node loses focus.
export function setChildren(parent, children) {
  const current = parent.children;
  if (current.length === children.length && children.every((child, i) => current[i] === child)) return;
  parent.replaceChildren(...children);
}

export const groupOf = result => (isTab(result) ? 'tabs' : result.kind === 'bookmark' ? 'bookmarks' : 'history');

export function createRowRenderer({ document, list }) {
  const make = (tag, className, text) => el(document, tag, className, text);

  // Row groups carry their labels; the visible headings are decorative so
  // they are never counted or navigated as rows.
  function group(label) {
    const element = make('div', 'result-group');
    element.setAttribute('role', 'rowgroup');
    element.setAttribute('aria-label', label);
    const heading = make('div', 'group-heading', label);
    heading.setAttribute('aria-hidden', 'true');
    element.append(heading);
    return { element, heading };
  }

  const groups = { tabs: group('Open tabs'), bookmarks: group('Bookmarks'), history: group('History') };
  let rowCache = new Map();
  let rowEls = [];
  let rowCloses = [];

  // Grid rows expose an option cell and an action cell. Open tabs get an
  // independently keyboard-accessible close button there; history/bookmark rows
  // keep the cell empty so every row has the same two columns.
  function buildRow({ tab, matchType, kind, snippet, path, folders, openTabId }, { context, bookmarkedIds, mixedList }) {
    const page = kind === 'history' || kind === 'bookmark';
    const wrapper = make('div', kind === 'bookmark' ? 'result result-history result-bookmark' : page ? 'result result-history' : 'result');
    wrapper.setAttribute('role', 'row');
    const option = make('div', 'result-option');
    option.setAttribute('role', 'gridcell');
    option.setAttribute('aria-selected', 'false');
    const letter = initial(tab);
    const tile = make('span', letter ? 'tile' : 'tile tile-fallback', letter);
    tile.setAttribute('aria-hidden', 'true');
    const line = make('div', 'line');
    line.append(make('span', 'title', tabLabel(tab)));
    // The URL is always shown, so only a URL-only match needs explaining.
    const badges = [];
    if (kind === 'bookmark') badges.push(['Bookmark', 'badge badge-source badge-bookmark']);
    else if (page) badges.push(['History', 'badge badge-source badge-history']);
    if (page && openTabId !== undefined) badges.push(['Open', 'badge badge-open']);
    if (!page) {
      // Each row names its source once the list mixes sources (R15).
      if (mixedList) badges.push(['Tab', 'badge badge-source badge-tab']);
      if (bookmarkedIds.has(tab.id)) {
        const star = make('span', 'star', '★');
        star.setAttribute('aria-hidden', 'true');
        line.append(star, make('span', 'sr-only', 'Bookmarked'));
      }
      if (matchType === 'url') badges.push(['URL match', 'badge badge-match']);
      if (Number.isInteger(tab.groupId) && tab.groupId >= 0) {
        badges.push([tab.groupTitle || 'Group', 'badge badge-group', tab.groupColor]);
      }
      if (tab.windowId !== context.windowId) badges.push(['Other window', 'badge']);
      if (tab.id === context.currentTabId) badges.push(['Current', 'badge']);
    }
    for (const [badge, className, groupColor] of badges) {
      const chip = make('span', className, badge);
      if (groupColor) chip.dataset.groupColor = groupColor;
      line.append(chip);
    }
    const text = make('div', 'text');
    text.append(line, make('div', 'url', tab.url || 'Address unavailable'));
    if (kind === 'bookmark' && path) text.append(make('div', 'path', folders ? `${path} · +${plural(folders, 'folder')}` : path));
    if (!page && typeof snippet === 'string' && snippet) text.append(make('div', 'snippet', snippet));
    // Drawn first via CSS order; last in the DOM so row text stays title-first.
    const box = make('span', 'check');
    box.setAttribute('aria-hidden', 'true');
    option.append(tile, text, box);
    const actionCell = make('div', 'result-action');
    actionCell.setAttribute('role', 'gridcell');
    let close = null;
    if (!page) {
      // Reached by the dialog's own Tab order (active row only), never natively.
      close = make('button', 'row-close');
      close.type = 'button';
      close.setAttribute('tabindex', '-1');
      close.setAttribute('title', 'Close tab');
      close.setAttribute('aria-label', `Close tab: ${tabLabel(tab)}`);
      close.dataset.closeId = String(tab.id);
      const icon = make('span', 'row-close-icon');
      icon.setAttribute('aria-hidden', 'true');
      close.append(icon);
      actionCell.append(close);
    }
    wrapper.append(option, actionCell);
    return { wrapper, option, close };
  }

  // Everything a row displays, so a changed title, URL, badge or snippet
  // rebuilds that row and nothing else.
  function rowSignature({ tab, matchType, kind, snippet, path, folders, openTabId }, { context, bookmarkedIds, mixedList }) {
    const tabRow = isTab({ kind });
    return JSON.stringify([
      kind, matchType, tab.title, tab.url,
      tabRow ? snippet : '', tab.windowId !== context.windowId, tab.id === context.currentTabId,
      tabRow && bookmarkedIds.has(tab.id), tab.groupId, tab.groupTitle, tab.groupColor,
      path, folders, openTabId, tabRow && mixedList,
    ]);
  }

  function place({ wrapper, option, close }, index) {
    wrapper.setAttribute('aria-rowindex', String(index + 1));
    option.id = `option-${index}`;
    option.dataset.index = String(index);
    if (close) close.id = `row-close-${index}`;
  }

  function renderRows({ results, context, bookmarkedIds, mixedList }) {
    const view = { context, bookmarkedIds, mixedList };
    const rowsBy = { tabs: [], bookmarks: [], history: [] };
    const cache = new Map();
    rowEls = [];
    rowCloses = [];
    for (const [index, result] of results.entries()) {
      const signature = rowSignature(result, view);
      const kept = rowCache.get(result.key);
      const entry = kept?.signature === signature ? kept : { ...buildRow(result, view), signature };
      place(entry, index);
      cache.set(result.key, entry);
      rowEls.push(entry.wrapper);
      rowCloses.push(entry.close);
      rowsBy[groupOf(result)].push(entry.wrapper);
    }
    rowCache = cache;
    const tabCount = rowsBy.tabs.length;
    const markCount = rowsBy.bookmarks.length;
    const historyCount = rowsBy.history.length;
    // A heading only when there is more than one group.
    const mixed = [tabCount, markCount, historyCount].filter(Boolean).length > 1;
    for (const [name, { element, heading }] of Object.entries(groups)) {
      heading.hidden = name === 'tabs' && !mixed;
      setChildren(element, [heading, ...rowsBy[name]]);
    }
    setChildren(list, Object.keys(groups).filter(name => rowsBy[name].length).map(name => groups[name].element));
    return { tabCount, markCount, historyCount };
  }

  return {
    renderRows,
    isRowClose: element => Boolean(element) && rowCloses.includes(element),
    get rowEls() { return rowEls; },
    get rowCloses() { return rowCloses; },
  };
}

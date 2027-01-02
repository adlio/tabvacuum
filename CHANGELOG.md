# Changelog

All notable changes to Aaron's Tab Vacuum are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Entries before this file was introduced were reconstructed from the Git history
and the auto-generated GitHub release notes for each tag.

## [Unreleased]

### Fixed
- **Search opens even when a page is frozen.** In Chrome, one page stuck in a script or
  showing an alert kept Search from opening there and in every other tab until it
  recovered. Search now opens in its own window over such a page.
- Opening Search right after closing its window no longer fails now and then.
- In Chrome, a tab's age stays right after a crash or restart on a busy computer. Stale
  tab cleanup could have taken such a tab for older than it was.

## [0.13.1] - 2027-01-02

### Fixed
- **Sorting in Firefox keeps your tab groups.** Sorting a window with tab groups could
  put tabs into the wrong group or make a group disappear. Each group now moves as a
  whole, and its tabs are sorted inside it ([#50]).
- In Chrome, **Most visited** and **Frequent & recent** no longer count reloads of some
  pages as visits, which ranked those pages too high ([#50]).

## [0.13.0] - 2026-12-31

### Added
- **Group tabs by site** puts the current window's loose tabs into the browser's own
  tab groups, one per site and named after it. Subdomains are separate sites, and
  `www.` is ignored. Pinned tabs, existing groups and sites with a single tab stay as
  they are, but a tab joins a group already named after its site. It's in the toolbar
  menu and the right-click menu. Chrome asks for tab group access the first time.
  Firefox needs version 139 or later ([#48]).
- **Sort by site, then title:** tabs from one site sort by title instead of
  address, and subdomains of the same domain stay next to each other. It is in
  the toolbar and right-click menus, and can be your **Default sort order** ([#47]).

### Changed
- In Chrome's right-click menu, **Review Stale Tabs** and **Close Blank Tabs** are now
  under **Clean Up Tabs**, because Chrome shows at most six items there ([#48]).

## [0.12.1] - 2026-12-25

### Added
- **Firefox shortcut conflict warnings:** Recording a keyboard shortcut in
  Settings now warns if the key combination is already bound to another Tab
  Vacuum command instead of silently overwriting or failing ([#44]).

### Changed
- **Undo** in the toolbar menu now names what will be reopened (duplicates,
  blank tabs, stale tabs, or tabs closed from Search) ([#43]).
- **One-off sorts** from the toolbar menu or right-click menu no longer
  overwrite your **Default sort order** in Settings ([#43]).

### Fixed
- **Private-window session hygiene:** Pinned Search filters and Duplicate
  prevention state in private windows now stay in incognito-only Cache storage
  on Chrome and are cleared automatically when the last private window closes
  on Firefox ([#44]).
- **Most visited** and **Frequent & recent** sorting now use a fast exact-URL
  history search first and fall back to `history.getVisits()` only when needed,
  avoiding per-URL timeouts on heavily visited pages ([#43]).
- **Undo** on Chrome now notes when rebuilt tab groups could not keep their
  names and colors because optional tab group access is not enabled, matching
  **Merge windows** and updated copy in Settings ([#43], [#44]).
- Updated duplicate-prevention notices and the **Ask before switching** prompt
  to point to **Settings → Duplicate Tabs** ([#44]).

## [0.12.0] - 2026-12-25

### Added
- **Undo last close** reopens the tabs ATV just closed, whether they were
  duplicates, blank, stale or closed from Search. They return to the same place,
  pinned or in their tab group as before. It's in the toolbar menu, the right-click
  menu and the notification, and you can assign it a shortcut. Repeat it to step
  back through earlier closes until the browser closes. No new permission is needed
  ([#37]).

### Changed
- Firefox 128 is now the oldest supported version. Firefox 115 to 127 were listed
  as supported but refused to install the extension, except Firefox 115.31 and later
  ([#39]).
- The extension no longer bundles the `webextension-polyfill` library. Every
  supported browser already provides what it was used for ([#34]).

### Fixed
- **Search** opens every history result it lists. Firefox refused pages whose
  address has encoded characters such as `%20`, and both browsers refused a page
  with more than 1,000 newer history entries under its address ([#36]).
- **Search** keeps its keyboard hints on screen in very small windows, where the
  source buttons used to push them off the bottom ([#35]).
- **Search** keeps its light or dark look when you close the tab it is open over.
  It used to switch to the look of the next page or window ([#41]).

## [0.11.2] - 2026-12-23

### Fixed
- **Merge all windows** keeps tab group names and colors, and **Search** matches
  group names. Both needed the `tabGroups` permission, which was never requested.
  Firefox includes it. In Chrome it is optional: allow it under **Settings → Tab
  Search → Tab groups**. Until then, merging groups says their names were not kept
  ([#31]).
- **Most visited** and **Frequent & recent** sorting count visits to each tab's
  exact address. A page could count as never visited when newer pages under the same
  address filled the history results ([#31]).

## [0.11.1] - 2026-12-04

### Added
- **Full-tab Settings redesign:** Settings now opens in its own dedicated browser
  tab (`options_ui.open_in_tab: true`) with a two-column sidebar layout
  (**Duplicate Tabs**, **Stale Tabs**, **Tab Search**, **Tab Sorting**,
  **Protection & Blank**, and **Keyboard Shortcuts**), integrated Bookmark and
  Page-contents permission controls inside Tab Search, rounded toggle switches,
  and clear **Switch automatically** / **Ask before switching** mode cards.
- **Live Keyboard Shortcuts in Settings:** Displays every active shortcut in
  both its feature card and a unified **Keyboard Shortcuts** section, with
  inline key recording/reset/clear on Firefox (`commands.update` /
  `commands.reset` using physical `event.code` for macOS Option chords) and a
  one-click `chrome://extensions/shortcuts` button on Chrome.
- **Configurable Tab Sorting shortcut:** Configure **Sort tabs** in Settings to
  either sort immediately using your chosen default order & direction or open
  the toolbar popup straight to the expanded Sort Tabs menu.

### Changed
- **Default sort order:** Changed the default sort order from URL ascending to
  **Frequent & recent (`frecency`), descending**.
- **Duplicate Tabs Settings hierarchy:** Moved **Prevent duplicate tabs** to the
  top of Duplicate Tabs, disabled its sub-controls when off, and grouped
  **Ignore URL fragments** / **Ignore query parameters** under shared **URL
  matching**.
- **Tooling & CI:** Declared `eslint` directly in `devDependencies`, updated
  GitHub Actions workflows to Node 22, and synced `README.md`.

### Fixed
- **Search keyboard focus:** Pressing the Search shortcut when the address bar
  or find bar has focus, while a page is still loading, or on pages that steal
  focus now reliably opens Search with keyboard focus in the query box
  ([#27], [#28]).
- **Firefox blank Preferences panel:** Opening Settings in its own tab avoids
  Firefox's blank inline `<inline-options-browser>` iframe bug in `about:addons`
  ([#29]).

## [0.11.0] - 2026-12-01

### Added
- **Toolbar menu Settings button & live cleanup counts:** Added a Settings button
  in the popup header and live non-zero count badges on **Close duplicates** and
  **Close blank tabs**, scoped to the current privacy mode.
- **Tab group awareness:** **Sort tabs** now keeps tab groups contiguous while
  sorting within each group, **Merge all windows** recreates source tab groups in
  the target window (preserving titles and colors where exposed), and **Search**
  shows group badges and matches group names—with no new permissions.
- **Persistent session filter in Search (T58):** Type a query and click **Pin
  filter** to keep that query and source selection active across Search reopenings
  for the current browser session (isolated per normal/private context, never
  stored on disk), with an active banner and one-click **Clear filter**.
- **Test coverage & JS linting:** Added ESLint and `@vitest/coverage-v8`
  (`npm run test:coverage`) with CI coverage thresholds.

### Changed
- **Domain-normalized URL sorting:** Sorting by URL now ignores `http://` vs
  `https://`, host capitalization, and a leading `www.` so tabs from the same
  site sort together.
- **Settings light/dark styling:** Migrated Settings onto the shared light/dark
  theme tokens (`ui-theme.css`), improving dark-mode error contrast.

### Fixed
- **History-based sorting (`visitCount` / `frecency`):** Now queries a bounded
  365-day lookback window with exact URL matching, URL deduplication, skipping
  pinned/non-web tabs, concurrency limiting, and a total wall-time budget instead
  of defaulting to the browser's 24-hour history window.
- **Duplicate-tab prevention (Ask first):** Closing an open copy after a Chrome
  service-worker restart now reloads session state and still restores the orphaned
  prompt tab.
- **Privacy & window isolation:** **Close duplicates** and **Close blank tabs**
  keep normal and private windows separate (and **Close duplicates** keeps
  Firefox containers separate); **Merge all windows** only merges ordinary windows
  in the focused privacy mode.
- **Context menu updates:** Clears existing menu items via `removeAll()` before
  recreating them on install/update to avoid duplicate-ID errors.
- **Settings error feedback & Escape:** Surfaces `loadSettings` and
  `saveSettings` errors instead of reporting "Settings saved", cancels pending
  debounced saves on `pagehide`, and discards uncommitted stale-threshold edits on
  Escape.
- **Background message replies & Search polling teardown:** Safely guards all
  async `sendResponse` callbacks against closed callers, and stops Search's
  polling timers/tab listeners on handoff retirement and `pagehide`.

## [0.10.1] - 2026-11-27

### Changed
- Tab now completes an `@` word in Search: type `@book`, press Tab, and Search
  shows only bookmarks ([#26]).
- A scope label such as "Only bookmarks" for a source that still needs access
  now shows only its Allow bookmarks or Enable in Settings button, with no
  results from other sources. Once you grant access, Search searches that
  source for what you typed ([#26]).

### Fixed
- Firefox: Search no longer stops responding after you press Enable in
  Settings, and it opens normally again afterwards ([#26]).

### Removed
- The "New" mark on the Bookmarks button and the caption under the source
  buttons ([#26]).

## [0.10.0] - 2026-11-27

### Added
- **Bookmarks** in Search ([#24], [#25]). Bookmarks are matched on title and
  URL with the same fuzzy ranking as tabs, up to 50 results, and each result
  shows its folder, such as "Bookmarks bar › Work". A bookmark saved in several
  folders appears once. The first time you turn Bookmarks on, Search asks for
  bookmark access. In Firefox, Search over a web page can't show the browser's
  prompt, so it offers **Enable in Settings** instead: allow access there, and
  Bookmarks turns on when you return to Search. Settings can remove that access
  again.
- **Source buttons** under the search box: **Tabs · Bookmarks · History ·
  Contents**. They are always visible and show which sources are being searched.
  Click one to turn it on or off for this search; at least one stays on. From the
  keyboard, press Shift+Tab from the query, move with the arrow keys and press
  Space or Enter. They replace the **Search in** menu.
- **Scope words.** Type `@tabs`, `@bookmarks`, `@history` or `@contents` (or
  `@t`, `@b`, `@h`, `@c`) as the whole query, then a space, to search only that
  source, or `@all` (`@a`) to search every source, page contents included. The
  word becomes a chip such as "Only bookmarks ×". Backspace right after it puts
  the typed word back as text; otherwise Backspace in an empty query removes the
  chip. Pasted text never converts, and queries such as `@types` stay text.
  Typing `@` lists the scope words.
- **A saved default.** Search still starts with Tabs only. When the sources on
  screen differ from your default, **Save as default** keeps them for next time,
  and Settings has a **Search by default** choice to view or reset it. Contents
  can be turned on for one search but can't be saved as the default.
- **Counts for sources that are off.** A source button that's off shows how many
  rows turning it on would add, such as "Bookmarks 3", or "50+" for Bookmarks
  and "100+" for History when more match. When nothing matches, Search says what
  would ("No open tabs match. 3 bookmarks and 12 history pages do.") and offers
  **Include them**; Enter does the same, for this search only. Bookmarks are
  counted only after you've granted access, history is never counted in private
  windows, and page contents are never counted.
- Results are grouped as Open tabs, Bookmarks, History. An open tab that is also
  bookmarked appears once, marked ★. With Tabs off, an open page found as a
  bookmark is marked "Open", and Enter switches to it.
- Hints for the new controls: the placeholder reads "Search tabs · type @ for
  more", the key-hint footer shows `@` Sources, each source button shows a
  one-time tip the first time you use it, and Bookmarks carries a "New" mark for
  a few launches after this update.

### Changed
- Sources you save as your default, such as History, stay on each time Search
  opens; before, extra sources turned off every time. After upgrading, Search
  starts with Tabs only, as before.

### Fixed
- Duplicate-tab prevention now keeps a page that Search opens from a private
  window, as it already did in normal windows.

### Safety
- Bookmark access is an optional permission, so updating doesn't disable the
  extension or ask for anything up front. Search only reads bookmarks: it never
  edits or deletes them, and bookmark rows can't be closed or selected.
- Queries, counts and bookmarks stay on your device and are not stored by
  Search.

## [0.9.0] - 2026-11-26

### Added
- An **Ask first** mode for duplicate-tab prevention. With **Prevent duplicate
  tabs** on, Settings > Duplicate Detection now has a **When it happens** choice:
  **Switch to the open tab** (the default, so nothing changes if you already use
  it) or **Ask first** ([#20], [#22]).
- In Ask first mode, a new tab that would have been switched instead shows
  "Already open: `<title>`" with two buttons. **Switch** has focus, so Enter takes
  you to the open copy and closes the new tab. **Keep both** loads the page in
  the new tab and leaves both open.
- A duplicate that opens in the background gets its prompt there, and focus stays
  where it is. Everything Switch mode already keeps (tabs opened from their match,
  a reopen within a minute, bulk opens, restored tabs, pages opened by Search and
  the **Never on these sites** list) gets no prompt.

### Safety
- Ask first never closes a tab without asking. If the open copy closes or moves to
  another page while the prompt shows, or the prompt can't be shown, the new tab
  keeps its page.
- Duplicate-tab prevention is still off by default. No new permissions are
  requested.

## [0.8.0] - 2026-11-25

### Added
- Opt-in **Prevent duplicate tabs** in Settings > Duplicate Detection, off by
  default and off after upgrading. When a new tab opens a page that is already
  open in the same kind of window (and the same Firefox container), Tab Vacuum
  switches to the open tab and closes the new copy, about a quarter second after
  it opens. Only new tabs are checked; navigating inside an existing tab is never
  touched ([#20], [#21]).
- Copies you make on purpose are kept: Duplicate Tab, links on a page to the same
  page, pages that Tab Vacuum's Search opens, and a page you reopen within a minute
  of it being closed, so Reopen Closed Tab (Ctrl+Shift+T, or Cmd+Shift+T on a Mac)
  undoes a switch. The first switch shows one notification saying so.
- A **Never on these sites** list: one URL prefix, host name (such as
  `docs.example.com`) or `/regex/` per line.
- This release ships the Switch mode only. An "Ask first" mode is still to come.

### Safety
- Bulk opens are left alone: 3 or more tabs created in one window within 200 ms
  of each other, up to 1 s in total (for example Open All in Tabs), are all
  kept. Tabs opened 400 ms or more apart count as separate opens. Restored tabs,
  tabs that open with a new window or in the 10 s after browser startup, blank
  and browser pages, and the last tab in a window are never closed.
- If you move to another tab before a duplicate is handled, the duplicate is
  closed without changing focus. No new permissions are requested.

## [0.7.0] - 2026-11-02

### Added
- **Toggle Vertical Tabs** keyboard command (Firefox only), bound to `Alt+Shift+V`
  by default. Switches the tab bar between Firefox's horizontal strip and its
  native vertical sidebar in one keystroke, using the `browser.browserSettings`
  API available on Firefox 142+. The mechanism is adapted from
  [Vertical Tab Keyboard Toggle](https://github.com/AndreiMiculita/vertical-tab-keyboard-toggle)
  (MIT). The command is a no-op on browsers without the API, so Chrome is
  unaffected and keeps its four-shortcut set ([#17]).

## [0.6.0] - 2026-10-06

### Added
- Opt-in stale-tab cleanup. The Stale Tabs menu opens inline review controls
  showing an inactivity duration, the eligible tab count, and an explicit
  "Close N tabs now" action. Optional automatic cleanup runs hourly and shows
  its enabled state, count, and next local closing time on the main menu. It
  starts off after upgrading, preserves assigned shortcuts, and uses the
  `alarms` permission ([#16]).

### Changed
- Chrome measures stale age from a tab's last activation and preserves that age
  across clean restarts via a local timestamp-only correction journal.

### Safety
- Automatic cleanup excludes private windows and protects every window's active
  tab, plus pinned, audio-playing, and last-remaining tabs. Tabs with an unknown
  age are kept, not closed.

## [0.5.3] - 2026-10-03

### Changed
- Release-preparation and housekeeping for the 0.5.3 build; no user-facing
  behavior change ([#15]).

## [0.5.2] - 2026-10-02

### Fixed
- Keep the search panel open while closing tabs from it ([#14]).

## [0.5.1] - 2026-09-29

### Fixed
- Improve action feedback and unify the search keyboard shortcuts ([#12], [#13]).

## [0.5.0] - 2026-09-28

### Added
- History and page-content search, extending search beyond open tabs ([#11]).

## [0.4.0] - 2026-09-27

### Added
- Tab search and closing: find tabs fast and close them from the results ([#10]).

## [0.3.3] - 2026-07-12

### Fixed
- Chrome messaging, duplicate-close safety, and textarea whitespace handling ([#6]).
- Preserve pinned tabs when merging windows ([#7]).
- Limit suggested keyboard shortcuts to four to clear Chrome Web Store review ([#9]).

## [0.3.2] - 2026-03-10

### Fixed
- Correct the inverted sort direction for last-accessed, visit-count, and
  frecency sorts.

## [0.3.1] - 2026-03-07

### Added
- Inject the manifest version from `package.json` at build time, so the built
  extension version always matches the package ([#5]).

### Changed
- Add `chrome-webstore-upload-cli` for automated Chrome Web Store publishing ([#4]).
- Documentation: standardize AGENTS.md commands on npm scripts, and add Firefox
  and Chrome store links to the README ([#2], [#3]).

## [0.3.0] - 2026-03-07

### Added
- Close Blank Tabs action ([#1]).

## [0.2.0] - 2026-03-02

### Added
- First packaged release: popup menu with close-duplicates, merge-windows, and
  sort-tabs actions; frecency sort; ES-module background script; and the
  packaging scripts for Firefox and Chrome builds.

[Unreleased]: https://github.com/adlio/tabvacuum/compare/v0.13.1...HEAD
[0.13.1]: https://github.com/adlio/tabvacuum/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/adlio/tabvacuum/compare/v0.12.1...v0.13.0
[0.12.1]: https://github.com/adlio/tabvacuum/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/adlio/tabvacuum/compare/v0.11.2...v0.12.0
[0.11.2]: https://github.com/adlio/tabvacuum/compare/v0.11.1...v0.11.2
[0.11.1]: https://github.com/adlio/tabvacuum/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/adlio/tabvacuum/compare/v0.10.1...v0.11.0
[0.10.1]: https://github.com/adlio/tabvacuum/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/adlio/tabvacuum/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/adlio/tabvacuum/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/adlio/tabvacuum/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/adlio/tabvacuum/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/adlio/tabvacuum/compare/v0.5.3...v0.6.0
[0.5.3]: https://github.com/adlio/tabvacuum/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/adlio/tabvacuum/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/adlio/tabvacuum/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/adlio/tabvacuum/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/adlio/tabvacuum/compare/v0.3.3...v0.4.0
[0.3.3]: https://github.com/adlio/tabvacuum/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/adlio/tabvacuum/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/adlio/tabvacuum/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/adlio/tabvacuum/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/adlio/tabvacuum/releases/tag/v0.2.0
[#47]: https://github.com/adlio/tabvacuum/pull/47
[#48]: https://github.com/adlio/tabvacuum/pull/48
[#50]: https://github.com/adlio/tabvacuum/pull/50
[#44]: https://github.com/adlio/tabvacuum/pull/44
[#43]: https://github.com/adlio/tabvacuum/pull/43
[#41]: https://github.com/adlio/tabvacuum/pull/41
[#39]: https://github.com/adlio/tabvacuum/pull/39
[#37]: https://github.com/adlio/tabvacuum/pull/37
[#36]: https://github.com/adlio/tabvacuum/pull/36
[#35]: https://github.com/adlio/tabvacuum/pull/35
[#34]: https://github.com/adlio/tabvacuum/pull/34
[#31]: https://github.com/adlio/tabvacuum/pull/31
[#29]: https://github.com/adlio/tabvacuum/pull/29
[#28]: https://github.com/adlio/tabvacuum/pull/28
[#27]: https://github.com/adlio/tabvacuum/issues/27
[#26]: https://github.com/adlio/tabvacuum/pull/26
[#25]: https://github.com/adlio/tabvacuum/pull/25
[#24]: https://github.com/adlio/tabvacuum/issues/24
[#22]: https://github.com/adlio/tabvacuum/pull/22
[#21]: https://github.com/adlio/tabvacuum/pull/21
[#20]: https://github.com/adlio/tabvacuum/issues/20
[#17]: https://github.com/adlio/tabvacuum/pull/17
[#16]: https://github.com/adlio/tabvacuum/pull/16
[#15]: https://github.com/adlio/tabvacuum/pull/15
[#14]: https://github.com/adlio/tabvacuum/pull/14
[#13]: https://github.com/adlio/tabvacuum/pull/13
[#12]: https://github.com/adlio/tabvacuum/pull/12
[#11]: https://github.com/adlio/tabvacuum/pull/11
[#10]: https://github.com/adlio/tabvacuum/pull/10
[#9]: https://github.com/adlio/tabvacuum/pull/9
[#7]: https://github.com/adlio/tabvacuum/pull/7
[#6]: https://github.com/adlio/tabvacuum/pull/6
[#5]: https://github.com/adlio/tabvacuum/pull/5
[#4]: https://github.com/adlio/tabvacuum/pull/4
[#3]: https://github.com/adlio/tabvacuum/pull/3
[#2]: https://github.com/adlio/tabvacuum/pull/2
[#1]: https://github.com/adlio/tabvacuum/pull/1

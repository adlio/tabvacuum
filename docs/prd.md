# TabVacuum - Product Requirements Document

## Overview

TabVacuum is a cross-browser WebExtension (Firefox + Chrome) for power-user tab
management. It provides bulk operations for cleaning up, organizing, and pruning
browser tabs across all windows.

## Target User

Power users with 50+ tabs across multiple windows who want fast, keyboard-accessible
tools to tame tab sprawl without leaving the browser.

## Terminology

- **Stale tab**: A tab whose trusted last-activity time—last viewed on Firefox, last activated (selected) on Chrome—meets the configured inactivity threshold; unknown age does not qualify.
- **Duplicate tab**: Two or more tabs sharing the same URL (after normalization).
- **Active tab**: The currently focused tab in a window. Never auto-closed or moved destructively.
- **Protected tab**: A pinned tab or a tab playing audio. Excluded from bulk-close operations by default.

---

## Requirements

### R1 - Close Duplicate Tabs

- **R1.1**: Identify duplicate tabs by URL across all open windows.
- **R1.2**: When duplicates exist, keep the oldest (first-opened) instance and close the rest.
- **R1.3**: Never close the active tab. If the active tab is a duplicate, close the other instances instead.
- **R1.4**: Never close pinned tabs. If a pinned tab is a duplicate of an unpinned tab, close the unpinned one.
- **R1.5**: Display a count of closed duplicates after the operation completes (e.g., "Closed 7 duplicate tabs").
- **R1.6**: URL comparison should normalize trailing slashes and optionally ignore URL fragments (`#...`) and query parameters (`?...`), configurable via settings (R5).

### R2 - Consolidate All Tabs to One Window

- **R2.1**: Move all tabs from all open windows into a single target window.
- **R2.2**: The target window is the currently focused window.
- **R2.3**: Preserve tab order within each source window (append each window's tabs in the order they appeared).
- **R2.4**: Close empty windows after all tabs have been moved out.
- **R2.5**: Display a count of consolidated tabs/windows (e.g., "Merged 3 windows (42 tabs)").

### R3 - Sort Tabs

- **R3.1**: Sort tabs in the current window by one of the following criteria:
  - **R3.1a**: URL (domain-normalized alpha or reverse alpha)
  - **R3.1b**: Title (alpha or reverse alpha)
  - **R3.1c**: Last Accessed (most recent first)
  - **R3.1d**: Visit Count (most visited first, using exact-URL `history.search` with `history.getVisits()` fallback; reloads don't count)
  - **R3.1e**: Frequent & recent (`frecency`, combining exact-URL visit count and recency; default sort order)
  - **R3.1f**: Site, then title (alpha or reverse alpha). A site is the full hostname, with `www.` and the naked domain as one. Subdomains of one domain are neighbors, naked domain first. Tabs that aren't web pages go last in both directions, by title.
- **R3.2**: Pinned tabs are never moved. Sorting applies only to unpinned tabs, keeping tab groups contiguous while sorting within each group. No tab changes group, and groups keep their names and colors.
- **R3.3**: The sort applies to the current window only.
- **R3.4**: Display the sort criteria used after the operation (e.g., "Sorted 28 tabs by URL"). One-off sorts from the toolbar menu or context menu do not overwrite the saved default sort order in Settings.

### R4 - Stale-Tab Review and Optional Automatic Cleanup

- **R4.1**: Treat a tab as stale only when trusted last-activity data establishes at least the configured elapsed duration: Firefox uses the native last-viewed time with current-session observations; Chrome uses the native last-activated time (the clock starts at selection) plus a timestamp-only correction journal. Unknown or inconsistent age keeps the tab. Background reloads and visits to another tab with the same URL do not reset this tab's age.
- **R4.2**: Default to seven days; support positive whole hours/days and preserve existing saved thresholds. Menu and Settings share one threshold. Changing units preserves duration, and Escape abandons an unfinished edit.
- **R4.3**: Both modes always protect the active tab of every window—regardless of how long since it was active—and the last tab in a window. Manual review honors saved pinned/audio protections within its invoking privacy context. Automatic cleanup always protects pinned/audio tabs, excludes private and non-normal windows, and skips loading, hidden, internal/protected and known media-sharing tabs. Never wake a sleeping tab.
- **R4.4**: Opening Stale Tabs only expands inline controls. Show the eligible count and a review list before an explicit Close N tabs now action. Removal is bounded to the background-issued preview and rechecks document, scope, age, protection and rule state. Never silently add new candidates.
- **R4.5**: Automatic cleanup is off by default, including upgrades. Enabling grants explicit permission to close eligible tabs on the next whole local hour, not immediately. Check hourly using browser alarms; disabling prevents further removals not already issued. Open stale editors defer cleanup.
- **R4.6**: Show exactly Stale Tabs (Auto-Close Enabled) while enabled and, when projected candidates exist, Closing N tabs automatically at TIME. Format the scheduler's actual next run in local time. Zero candidates hide only the caption. Use current eligibility for manual Close now and projected eligibility for the caption, explaining any higher projected count inside the controls.
- **R4.7**: Serialize manual and automatic batches, consume preview authorization once, and preserve actual partial results. Never retry an uncertain removal. Review remaining tabs is a read-only refresh with visible focus. Report automatic changes but not empty checks; bound repeated failure notifications.
- **R4.8**: Restore opt-in and scheduling through worker restarts without duplicating sweeps. Full browser restart schedules a future check; device wake may run one delayed sweep, never replaying a backlog. Handle local-hour boundaries, time-zone changes and DST.
- **R4.9**: Disclose age continuity limits. Chrome preserves ages across a clean restart using native last-activated timestamps plus a timestamp-only correction/rollback journal in local storage that holds no tab IDs, URLs, hashes, titles, or private-window activity and needs no extra permission; the earlier reset-on-restart limitation no longer applies to clean restarts. Crash immunity is not promised: if an abrupt crash loses recent activity in both the browser and the extension, the restored native age can be older than the real one. Chrome private-window age records stay session-only. Firefox uses its native last-viewed time with no new durable store. Keep this claim honest and do not assert stronger tracking than new test evidence verifies.
- **R4.10**: Report tab age with browser-appropriate wording driven by the background's age basis (`ageBasis`: `viewed` on Firefox, `activated` on Chrome), defaulting to neutral wording when the basis is unknown or absent. The threshold prompt, review-row ages and manual-close scope follow this basis without altering the agreed enabled title or automatic caption.

### R5 - User Settings

- **R5.1**: Provide a full-tab options page (`options_ui.open_in_tab: true`) accessible from the toolbar menu and the browser's extension management UI.
- **R5.2**: Configurable settings:
  - **R5.2a**: Stale tab threshold (default: 7 days). Input as a number with a unit selector (hours/days).
  - **R5.2b**: URL normalization for duplicate detection: toggle to ignore fragments, toggle to ignore query parameters (both default off).
  - **R5.2c**: Manual protected-tab behavior: toggle to skip pinned tabs (default on), toggle to skip tabs playing audio (default on). Automatic stale cleanup always protects both.
  - **R5.2d**: Automatically close stale tabs (default off), shared between the inline toolbar controls and Settings; enabling explains the first future check and warns that tabs are closed, not archived.
  - **R5.2e**: Tab Sorting shortcut mode (**Sort immediately** using the configured default sort order & direction, defaulting to **Frequent & recent** descending, or **Open sort menu** in the toolbar popup).
  - **R5.2f**: Tab Search window scope, default sources (**Search by default**), and optional permission controls (Bookmarks, Page contents, and Chrome Tab groups).
  - **R5.2g**: Live Keyboard Shortcuts shown inline per feature and in a unified table, with inline key recording/reset/clear and conflict detection on Firefox (`commands.update` / `commands.reset`) and a link to `chrome://extensions/shortcuts` on Chrome.
- **R5.3**: Settings are persisted via `browser.storage.local`.

### R6 - User Interface

- **R6.1**: **Toolbar popup** — primary UI with a Settings button, Search launch, live non-zero count badges for duplicates and blank tabs, a source-labeled Undo row when available, Group tabs by site where the browser has tab groups (R17), a sort-criteria submenu for R3, and inline Stale Tabs controls (R4).
- **R6.2**: **Tab context menu** — right-click any tab to access all actions. Items appear at the top level of the tab context menu (not nested under a submenu). Note: both Firefox and Chrome automatically group an extension's context menu items into a submenu named after the extension when there are more than one. This is browser-enforced and cannot be overridden. The items should be well-organized within this automatic grouping, with a "Sort Tabs" submenu for the sort criteria. Chrome shows at most six top-level items on the toolbar icon, so there the stale and blank items sit in a "Clean Up Tabs" submenu.
- **R6.3**: **Keyboard shortcuts** — one shortcut per action except Group Tabs by Site, user-remappable in Settings on Firefox or browser shortcut settings on Chrome. Default bindings:
  - Close Duplicates: `Alt+Shift+D`
  - Merge Windows: `Alt+Shift+M`
  - Sort Tabs: `Alt+Shift+S` (sorts immediately with the saved default order or opens the toolbar Sort menu, per R5.2e)
  - Search Tabs: `Ctrl+Shift+Period` (`Command+Shift+Period` on macOS). Firefox reserves `Ctrl+Shift+K` for its web console on Windows/Linux; the Mac console shortcut is `Command+Option+K`.
  - Close Stale, Close Blank and Undo Last Close: unassigned (manually assignable)
  - Group Tabs by Site has no command (R17.7)
- **R6.4**: Report every explicit Sort, Merge and cleanup outcome consistently from every surface. The stale-tab row, shortcut and context-menu entry first open the same inline review controls; they do not execute cleanup. Automatic stale cleanup separately adds the alarms permission and scheduler state (R4):
  - **R6.4a**: From the toolbar popup, show an action label and spinner in the status area and ignore further action commands until it settles. The background shows a `browser.notifications` notification on completion; close the popup on success or no-op once that notification is accepted.
  - **R6.4b**: From the context menu or a keyboard shortcut, the background shows a `browser.notifications` notification.
  - **R6.4c**: Zero matches (nothing to change) is informational, not an error.
  - **R6.4d**: A genuine failure stays visible inline while the popup is open.
  - **R6.4e**: If notification delivery fails, preserve and show the action's actual completion result (inline when the popup is open); never report the tab mutation itself as failed. Notification visibility depends on OS settings.
  - **R6.4f**: Closing rows or batches from the search palette keeps the palette open and reports inline (R11.13).

### R7 - Safety

- **R7.1**: Never close the last remaining tab in a window (browsers require at least one tab per window).
- **R7.2**: Never close the active tab in any window via bulk operations.
- **R7.3**: Explain that closing is not archiving. The browser's Reopen Closed Tab command may recover a page, but unsaved page state and an unlimited recovery window are not guaranteed. One-click Undo (R16) reopens pages closed by TabVacuum in this browser session; it is not an archive.
- **R7.4**: Unknown age or safety state cannot authorize automatic closure. A lost reply must not trigger a second removal request; recover by reading a fresh preview. Keep the automation off switch available even when preview loading or alarm scheduling fails.

### R8 - Platform

- **R8.1**: Manifest V3 (current standard for both Firefox and Chrome).
- **R8.2**: Cross-browser: Firefox and Chrome (including Chromium-based browsers like Edge, Brave, etc).
- **R8.3**: Use the `browser.*` API namespace. On Chrome versions without it, `src/polyfill.js` points `browser` at Chrome's promise-based `chrome.*` API.
- **R8.4**: Separate manifest files per browser where needed (Firefox uses background scripts; Chrome uses service workers).
- **R8.5**: Minimal build step: a script to assemble browser-specific `dist/` directories from shared source.

### R9 - Testing

- **R9.1**: Unit tests via Vitest for all core logic (pure functions extracted from browser API calls).
- **R9.2**: Browser API interactions are mocked in tests using manual mocks (no third-party mock libraries).
- **R9.3**: `web-ext lint` runs in CI to validate the extension structure.
- **R9.4**: All tests and linting must pass before merge (enforced by GitHub Actions on PRs).

### R10 - Distribution

- **R10.1**: Published to [Firefox Add-ons](https://addons.mozilla.org) (AMO).
- **R10.2**: Published to the [Chrome Web Store](https://chromewebstore.google.com).
- **R10.3**: GitHub Releases created automatically on version tags.
- **R10.4**: CI/CD pipeline automates building, testing, and publishing to both stores on tagged releases.
- **R10.5**: README includes badges for CI status, Firefox Add-ons, and Chrome Web Store.

### R11 - Tab Search

- **R11.1**: Open search from a TabVacuum toolbar-menu item or the default Ctrl+Shift+Period shortcut (Command+Shift+Period on macOS). Remove the Close Stale Tabs default, retaining its command and all cleanup actions. Keep four suggested shortcuts. Show actual user-assigned shortcuts as platform-native keycaps; do not overwrite existing assignments.
- **R11.2**: Search tab titles and URLs while typing. Fuzzy matching is enabled by default; exact/literal matches outrank fuzzy matches. Results show titles, URLs, match source, and other-window context without runtime configuration controls.
- **R11.3**: For an empty/whitespace-only query, sort by most recent focus descending and force the current tab last, then take the first 10. With two tabs, the other tab is first; with one, the current tab remains selectable. For every nonempty query, apply no current-tab ranking exception.
- **R11.4**: Arrow keys move the highlighted result without activating tabs. Enter activates that tab and focuses its window without moving the tab. Escape dismisses without navigation. Clicking a result also selects it.
- **R11.5**: Search all windows by default. Offer current-window-only scope on the Settings page, not the search UI. Keep normal and private window results separate.
- **R11.6**: Use the same search UI across Firefox and Chrome and verify real built extensions in isolated browser profiles on kirodesk. Do not substitute mocked browser APIs for these acceptance tests.
- **R11.7**: Session-only persistent filtering (Pin filter) keeps a chosen query and source set active across Search reopenings for the current browser session, isolated per privacy mode and cleared when private windows end. Deep content indexing remains deferred; R12 adds only explicit history and loaded-page content search. No Tree Style Tab integration, audio-tab search, runtime fuzzy slider, or automatic hiding/multi-selection.
- **R11.8**: Present a centered in-page command palette with shadcn-inspired neutral light/dark styling, compact two-line results, visible keyboard selection, and no settings controls. Use native CSS/JS, not a UI framework. Constrain the palette to the viewport and keep Tab/Shift+Tab focus inside it; Escape and backdrop dismissal restore the page's prior focus.
- **R11.9**: For default tab search use `activeTab` and `scripting` only after user invocation, without required broad host permissions or permanent content scripts. Optional page-content access follows R12's explicit permission flow. Isolate titles, URLs, queries, and launch authorization from website scripts. Bind privileged messages to the launch token, tab, frame, and private/normal context. Never expose generic cleanup/settings operations to the embedded search page; explicit closing uses the same validated search capability and scope.
- **R11.10**: When the current page cannot host search, use a separate centered extension-owned window without navigating the source tab. Support private-window fallback with Chrome split incognito execution; keep normal/private worker session keys distinct. Revoke sessions on dismissal, activation, replacement, navigation, and tab closure; reject expired or replayed authorization.
- **R11.11**: Provide explicit tab closing using an × button on each result row, closing only that row even when other rows are checked. Tab enters tab-menu mode without checkboxes. In that mode arrows/j/k navigate, Enter activates, x/Delete closes the highlight, and m enters multi-select. In multi-select use arrows/j/k, Space/Enter to Toggle Selection, and a (or platform Cmd/Ctrl+A) to select the current result snapshot including off-scroll results. x/Delete and Close N tabs close checked tabs only, never an unchecked fallback. Empty-query select-all is limited to ten recent results; later arriving tabs stay unchecked. Keep browser-native multi-selection unchanged.
- **R11.12**: Show mode-specific inline hints, a mode indicator, and a selected count. Show a header Close N tabs button only in multi-select; individual closing belongs on rows. x/Delete/Backspace closes only with result focus; text editing retains its normal keys. Escape steps multi-select → tab menu → search → dismissal; m or Done returns from multi-select to tab menu. Query focus clears checks and returns to search. Keep keyboard focus inside the palette; row × controls must be keyboard accessible, retain native button activation and survive refresh without moving to an unrelated external replacement.
- **R11.13**: Close only explicitly targeted IDs after Close. Allow the current/active tab even in a batch; close the host last and finish accepted work in the background. Before closing an embedded palette's host, initialize an authenticated replacement on a loaded, already-permitted surviving page in the same window and privacy mode, excluding the closing set. Use the standalone extension window if that fails or access is absent; never prompt for new access during closing. If neither replacement becomes ready, close nothing in the batch. Preserve query, sources, checks, current mode, light or dark look and keyboard focus across the handoff, cancelling queued keys. Dismissing a pending replacement cancels the close. Preserve existing results' relative order for an unchanged query across refresh and handoff, so browser activation cannot change the next close target; query edits rank afresh. A standalone search remains usable after it closes its origin, scoped to that origin's window. Preserve pinned/audio settings and last-tab protection, reporting skips/failures inline. Do not change automatic cleanup safeguards. Preserve query, current mode and keyboard focus even with zero matches. Highlight the next row at the same index so j/x sequences close alternating original rows. Preserve fast navigation/close keystroke order during ordinary asynchronous closing; cancel pending keys on focus/mode change or partial failure. Ignore key autorepeat and never hide post-close refresh failures.

### R12 - Expanded Search (0.5.0)

- **R12.1**: Sources (Tabs, Bookmarks, History, Contents) are chosen from the always-visible source toolbar (R15.2) or a scope word (R15.4). Each search starts from the user's saved default sources, Tabs alone unless the user saved otherwise (R15.3); Contents is never part of the default. Changing a source preserves the query and shows the enabled sources. Counting what off sources would add is allowed (R15.5), and the empty-list action adds them only when the user chooses it; no source is ever added without the user's choice. A saved default chosen by the user is the one persistent source setting; there is no automatic source expansion and no extra global shortcut.
- **R12.2**: Show all open-tab matches first, then Bookmarks (R15.6), then History. Deduplicate history by the exact URL, keeping its most recent visit; preserve query parameters and fragments. An eligible open tab replaces its exact-URL history row, even when the old history title matched better. Multiple real open tabs remain separate. One tab matching title/URL and contents appears once with its snippet.
- **R12.3**: History searches title/URL using the browser's native matching over all stored time, returning up to the latest 100 candidates with a limit indicator. Repeated visits produce one row. History results never expose ×, checkboxes or deletion; multi-select covers only tabs. Enter revalidates the history URL, reuses a same-context exact-URL tab if available, or opens a new tab without navigating the source page. Permit HTTP/HTTPS results only, without embedded credentials. History is unavailable in private search.
- **R12.4**: Content search is explicit and limited to already-loaded website tabs in the configured window/privacy scope. Request optional HTTP/HTTPS host access only from a Settings button and browser permission prompt (bookmark access follows R15.8 instead). Opening Settings or granting permission alone does not enable a source. Provide permission revocation. Keep required permissions unchanged and install no permanent content scripts.
- **R12.5**: Read rendered main-document text only. Exclude form values, editable regions, hidden elements, scripts/styles, frames, shadow trees and the search overlay. Match all terms literally, case-insensitive, with snippets at most 240 characters. Do not activate, reload, fetch or wake tabs. Report skipped and truncated coverage; bound each request to 100 eligible tabs with four concurrent scans, 100,000 characters/10,000 nodes/75ms per page and a 1.5s injection timeout. Expanded queries over 256 characters are explained rather than silently truncated.
- **R12.6**: Render ordinary open-tab results immediately. Preserve highlighted result identity when extra results arrive; if it disappears, disarm closing and clear queued list actions until deliberate navigation/selection. Cancel superseded/disabled/dismissed scans, discard results from revoked sessions or changed page URLs, and retain existing authorization and private-window separation. Running page scripts may finish within their bounds but their cancelled results are discarded.
- **R12.7**: Search queries, snippets, counts and bookmark data are never persisted or sent off-device; they stay in memory for one reply. Settled queries cross the authorized background boundary to list on sources and to count off ones (R15.5). Keep content processing and counting out of the serialized close/launch queue. Tab, Escape, row closing and multi-select remain compatible with R11; Escape closes the `@` list before changing palette mode. Shift+Tab from the query reaches the source toolbar. Verify source controls, history deduplication, permissions and old closing flows in real Firefox and Chromium.


### R13 - Toggle Vertical Tabs (Firefox only)

- **R13.1**: Provide a keyboard command that toggles Firefox's native vertical tabs between the horizontal tab strip and the vertical sidebar, flipping the `browser.browserSettings.verticalTabs` setting. Default binding `Alt+Shift+V`, user-remappable via browser settings. The feature is Firefox-only: the setting exists on Firefox 142+ and the `browserSettings` permission and command appear only in the Firefox manifest, so Chrome keeps its four suggested shortcuts (R11.1). When the API is unavailable (Chrome or Firefox below 142), the command reports the version requirement via `browser.notifications` (R6.4b) and changes nothing. The toggle mechanism is adapted from the MIT-licensed Vertical Tab Keyboard Toggle add-on, attributed in `LICENSE` and `README.md`.

### R14 - Duplicate-Tab Prevention (opt-in, issue #20)

- **R14.1**: Settings > Duplicate Tabs offers **Prevent duplicate tabs**, off by default and off after upgrading (R4.5 precedent), plus a **Never on these sites** list. **When a duplicate opens** offers **Switch automatically** (the default) and **Ask before switching** (R14.11). Close Duplicates is unchanged.
- **R14.2**: Only brand-new tabs are judged: from creation until 3 s after their first completed http(s) load, and never more than 15 s after creation. Every committed URL change in that time is judged again, so redirectors (link wrappers, sign-in bounces, script redirects) reach the final page. A tab the extension did not see created (an existing tab, or one created while the worker was asleep) is never judged, so a tab with back history is never closed.
- **R14.3**: Never judged: tabs created in the 10 s after browser startup, restored tabs (`discarded: true`, or Chromium status `unloaded`), tabs created within 1 s of their window (reopened window, restored session), and three or more tabs created in one window within 1 s (bulk opens such as Open All in Tabs). No new tab is judged until no other tab has been created in its window for 200 ms (each new tab re-arms the wait), and never later than 1 s after its own creation for that reason, so a bulk open is recognized before any of its tabs is judged, whichever tab commits first. When a burst is recognized, every tab in it is marked, including tabs created earlier and tabs already waiting; both the settle timer and the commit path re-read the mark right before acting. A lone new tab is judged 200 ms after it opens. If the user has moved from a duplicate that was in front to another tab by the time it is judged, the duplicate is closed and focus stays where the user put it; a duplicate that opened in the background still brings the open copy forward. Moving tabs between windows fires no creation and is never judged. Without the `sessions` permission the extension cannot tell Reopen Closed Tab of a tab the user closed from any other new tab, so that tab is judged like one (it switches if a copy is open).
- **R14.4**: Only `http:`/`https:` URLs are judged or matched; blank, New Tab, browser, extension, `data:`, `blob:` and `view-source:` pages never are. A match uses Duplicate Detection's normalization (exact URL by default), the same Firefox container (an absent `cookieStoreId` equals an absent one) and the same private/normal context. A still-new copy counts by where it is going, so when one click opens two copies the older copy wins; an established tab navigating away does not count. The never list is checked against the new tab's URL: a plain line matches when the URL starts with it or the URL's host equals it, and `/pattern/` is a regular expression.
- **R14.5**: A new tab is kept when its opener is the matching tab and its first real URL was already that page (Duplicate Tab, or a link on the page to the same page). A tab opened blank from the match (Chromium sets the opener on Ctrl+T) and then typed into is not kept by this rule. There is no tab-index fallback.
- **R14.6**: A new tab is kept when TabVacuum closed the same normalized URL, in the same container and private/normal context, in the last 60 s, with no lower bound, so Reopen Closed Tab undoes a switch. A tab that already existed when its twin was closed, and was created within 1 s of it, is the same click fired twice and is still closed. This is a keep rule, separate from Undo (R16).
- **R14.7**: A page that TabVacuum Search is about to open itself is kept for 5 s. Search's own reuse rule (R12.3) is unchanged. Tabs opened by other extensions cannot be told apart; the never list covers them.
- **R14.8**: Otherwise the extension activates the matching tab, focuses its window when needed, re-reads the new tab and closes it only if it still shows the same page within its new-tab period. A closed or vanished tab is a silent no-op. In Chromium it waits for the URL to commit, because Chromium does not offer an uncommitted tab to Reopen Closed Tab; Firefox also reports the URL at commit, so the page may already have started loading in both browsers.
- **R14.9**: Safety: prevention closes one tab, the new one, inside its new-tab period. R7.1 applies (it never closes the last tab in a window). R7.2 does not, because this is not a bulk operation: the new tab is usually active. It never uses the bulk-closing filters.
- **R14.10**: The first automatic switch shows one notification saying that Reopen Closed Tab keeps a second copy and where the setting lives. The shown flag is stored in `storage.local`, so it appears once per profile. No new permission is added.
- **R14.11**: Ask before switching. Every new tab that R14.4-R14.8 would switch instead shows TabVacuum's own prompt page in that tab: "Already open: <title>", with **Switch** (focused, so Enter switches) and **Keep both**. Nothing else is activated or closed while it shows. Switch focuses the open copy and its window and closes the prompt tab, but only while the open copy still shows the same page in the same container and private/normal context; otherwise the tab keeps its page. Keep both loads the original URL in place of the prompt (`location.replace`, so the prompt leaves no history entry) and the tab is never judged again. Everything R14.3-R14.7 already keeps is kept with no prompt. If the open copy closes while the prompt shows, the prompt tab gets its page back. Leaving the prompt any other way (typing an address, Back where the browser offers it) keeps whatever the tab then shows. A prompt tab brought back by Reopen Closed Tab has no prompt state, so it returns to its page and is kept. If the prompt cannot be shown, the tab is kept: Ask before switching never closes a tab without asking. The prompt page sends only its choice; the background reads the URL and the open copy from the prompt's own tab, accepts messages only from the prompt page in that tab, renders the title as text, and does not list the page in `web_accessible_resources`. No permission, host access or content script is added. In Firefox the page may already have started loading before the prompt replaces it.

### R15 - Bookmarks and source controls (issue #24)

- **R15.1**: Bookmarks is a fourth source. The background builds one in-memory index from `bookmarks.getTree()` on first use per worker lifetime, rebuilds it after any bookmark change (created, removed, changed, moved, reordered, import ended), drops it when bookmark access is removed, and never stores it. Only http/https bookmarks without embedded credentials are listed; folders, separators, bookmarklets and `place:`/`file:` URLs are skipped. Bookmarks are ranked with the tab rules (R11.2), newest first on ties, and capped at 50. Each row shows its folder path in the browser's own folder names; a URL in several folders appears once with "+N folders".
- **R15.2**: A toolbar under the query lists Tabs · Bookmarks · History · Contents as toggle buttons (`role="toolbar"`, `aria-pressed`), each with an icon, a label and an "On" mark, not color alone. Clicking a button turns its source on or off for this search; at least one source always stays on. The toolbar is one Tab stop reached by Shift+Tab from the query; Left/Right/Home/End move within it, and Space or Enter toggles.
- **R15.3**: The default sources live in `storage.local` as `searchSources: { tabs, bookmarks, history }`, Tabs alone by default and after upgrading. **Save as default** appears at the end of the toolbar when the row differs from the default, ignoring Contents, and never stores Contents. Settings offers **Search by default** with a reset to Tabs only. A source this window cannot use (Bookmarks without access, History in a private window) is left out; if nothing remains, Tabs is on.
- **R15.4**: Scope words `@tabs`/`@t`, `@bookmarks`/`@b`, `@history`/`@h`, `@contents`/`@c` limit Search to one source, and `@all`/`@a` turns on every source for this search, Contents included. A word converts only when it is the whole query so far and the user then types a space; never on paste, drop, autocomplete or input-method text, and a full-width ＠ stays literal. It becomes a chip before the query ("Only bookmarks ×"); the chip is source state, never query text. Backspace right after a conversion restores the typed text, which is then searched as text; otherwise Backspace in an empty query removes the chip. Typing a bare `@` prefix opens a listbox of matching words (arrow keys move; Enter or Tab picks the highlighted word, so `@book` then Tab gives "Only bookmarks"; Escape closes it; Shift+Tab closes it and keeps its R11 meaning); while the query is such a prefix, nothing is ranked or counted. A source that still needs access (Bookmarks or Contents without access, History in a private window) shows its enable action instead of being searched. When every source a chip names needs access, the chip never shows another source's results: nothing is listed or counted, no source is marked On, and the enable action (**Allow bookmarks**, or **Enable in Settings** where the prompt can't run) or the private-window status is the main content. Once access is granted, that source turns on and is searched with the current query, with no further steps. `@all` with some sources locked searches the allowed ones and shows the enable actions for the rest. Pressing a source button replaces the chip with the toolbar's state.
- **R15.5**: Each off source's button shows how many rows turning on that source alone would add, counted after removing repeats: open-tab URLs while Tabs is on, and for History also the bookmark URLs while Bookmarks is on. Counts come in the same reply as results, are tagged by request generation, and only repaint the buttons; they never re-render the list, move the highlight or arm a row. Bookmarks reads "50+" and History "100+" when more match than they list. Bookmarks are counted only with access, History never in private windows, Contents never; its button is described as "Search page contents". When nothing matches, the list says so ("No open tabs match. 3 bookmarks and 12 history pages do."), counting History without the pages those bookmarks already list, and offers **Include them**, a real button that a fresh (non-repeat) Enter also presses; it adds those sources for this search and leaves no row armed until the user moves.
- **R15.6**: Results are grouped Open tabs, Bookmarks, History, each URL once. An open tab whose URL is bookmarked shows ★ whenever bookmark access is granted, even with the Bookmarks source off; with Tabs on it appears once, as the tab. A bookmark also in history appears once, as the bookmark. In mixed lists every row names its source. An empty query always shows recent tabs (R11.3), whatever sources are on.
- **R15.7**: With Tabs off, an open page found through a bookmark or history is that row, marked Open, and Enter switches to the open tab. Select multiple and the close and select hints are hidden whenever no tab rows are listed; Tab still enters the list for navigation and Enter. Handoff (R11.13) carries all four sources, dropping any that lost access.
- **R15.8**: `bookmarks` is an optional permission in both browsers, so an update adds no install-time warning. Search requests it synchronously inside the user's click or key press where the frame has the permissions API (Chromium overlay and window, Firefox's standalone window). Firefox gives a framed overlay no permissions API, so there the enable action is **Enable in Settings**, which opens Settings in a new tab; returning to Search re-reads access and turns Bookmarks on. No explanatory caption sits under the source row; the enable buttons stand alone. Settings grants and revokes bookmark access; a revoke while Search is open drops Bookmarks and every ★.
- **R15.9**: Opening a bookmark re-reads it by id in the background, revalidates its URL, reuses a same-context exact-URL open tab, and otherwise opens it in the origin window with the default container, after duplicate prevention's Search exemption (R14.7) in the store for that window's privacy mode, so a private window's duplicate check keeps it. Search never edits or deletes bookmarks; bookmark rows cannot be closed or selected. Bookmarks work in private windows, since both browsers share one bookmark store; Chrome's split incognito worker builds its own index.
- **R15.10**: Hints: the placeholder reads "Search tabs · type @ for more" (naming the sources that are on); the search footer shows an `@` Sources hint; the first press of each source button shows a one-time tip such as "Tip: type @b to search only bookmarks", in the footer and announced once. Tip state lives in `storage.local` and is written at most once per tip. There is no "New" mark; an update removes the `searchBookmarksNew` counter 0.10.0 stored.

### R16 - Undo Closing Tabs

- **R16.1**: After TabVacuum closes duplicate, blank or stale tabs (by hand or automatically), or tabs chosen in Search, one action reopens everything that close removed. Duplicate prevention (R14) is not included: it closes a tab as it opens, and has its own keep rule (R14.6).
- **R16.2**: Offer Undo in the toolbar menu (naming the close source and tab count, shown only when there is something to undo), in the notification that reports the close, in the context menu, and as an unassigned keyboard command. The notification uses an Undo button in Chrome; Firefox does not support notification buttons, so clicking the notification undoes, and its text says so.
- **R16.3**: Put tabs back at their original position in their original window, pinned if they were pinned and in their tab group. When rebuilding a closed group on Chrome without optional `tabGroups` permission, note how to enable tab group access in Settings. If the window is gone, add them to the end of the current window with the same privacy mode. Never switch tabs or windows.
- **R16.4**: Repeating Undo steps back through earlier closes, up to 25. The menu and the notification undo exactly the close they name, never a newer one, and a repeated click never opens tabs twice.
- **R16.5**: Need no new permission. Pages reopen from their address, so back history, scroll position and form contents do not return. Tabs that cannot be reopened this way (Firefox container tabs, and Firefox pages closed to extensions such as `about:config` and `file:`) are not counted in the offer, and the result says how many were left out and points to Reopen Closed Tab.
- **R16.6**: Remember closed tabs in memory only, until the browser closes. Never write them to disk. Keep private and normal closes apart, and forget private ones when the private session ends.
- **R16.7**: Undo must never make a close fail: if a close cannot be remembered, the tabs still close and no Undo is offered.
- **R16.8**: Duplicate prevention keeps the tabs Undo reopens.

### R17 - Group Tabs by Site

- **R17.1**: One command puts the current window's loose tabs into the browser's own tab groups, one per site, each named after its site. It runs only when the user chooses it; nothing is grouped automatically.
- **R17.2**: A site is the full hostname, lowercased, without a leading `www.`. `docs.google.com` and `mail.google.com` are different sites; `example.com` and `www.example.com` are the same one. The scheme and port don't matter. Pages that aren't `http` or `https` have no site.
- **R17.3**: Leave pinned tabs and existing groups as they are. A site needs at least two loose tabs to get a new group.
- **R17.4**: If the window has a group whose name is exactly the site, its loose tabs join that group, even a single one. Repeating the command therefore changes nothing until new tabs open.
- **R17.5**: In Chrome, ask for the optional `tabGroups` permission the first time the command is used. If it is refused, group nothing and say why.
- **R17.6**: Hide the command from both menus where the browser has no tab groups API (Firefox before 139).
- **R17.7**: Offer it as "Group tabs by site" in the toolbar menu and "Group Tabs by Site" in the context menu, between merging and sorting. Report the result as R6.4 describes, for example "Grouped 12 tabs by site (3 groups)".

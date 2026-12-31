# Aaron's Tab Vacuum

[![CI](https://github.com/adlio/tabvacuum/actions/workflows/ci.yml/badge.svg)](https://github.com/adlio/tabvacuum/actions/workflows/ci.yml)
[![Firefox Add-on](https://img.shields.io/amo/v/tabvacuum.svg)](https://addons.mozilla.org/en-US/firefox/addon/tabvacuum/)

Aaron's Tab Vacuum (ATV) is a browser extension for power-user tab management. Find tabs fast, sort them your way, and clear duplicates, stale tabs and blank pages, with keyboard control throughout. Works in Firefox and Chrome.

## Features

- **Search tabs** — fuzzy search across all your open tabs by title, URL, or tab group name, with exact matches ranked first. Arrow keys to highlight, Enter to switch, Escape to dismiss. An empty query shows your 10 most recently used tabs. Pin a search filter to keep it across reopenings for the current session, or search your bookmarks, browsing history, and loaded page text.
- **Close duplicate tabs** — find tabs that share a URL and close the extras, across every window (with a live count badge in the toolbar menu).
- **Prevent duplicate tabs** (opt-in) — stop a duplicate from opening in the first place: switch straight to the tab that's already open, or ask before switching.
- **Merge all windows** — pull every tab into your current window while preserving tab groups. In Chrome, keeping group names and colors needs tab group access, which you allow in Settings.
- **Group tabs by site** — put the current window's loose tabs into named browser tab groups, one per site. `docs.google.com` and `mail.google.com` are separate sites; `www.` is ignored. Pinned tabs, existing groups and sites with only one tab stay as they are, though a tab joins a group already named after its site. Chrome asks for tab group access the first time; Firefox needs version 139 or later.
- **Sort tabs** — by site then title (keeping a domain's subdomains together), domain-normalized URL (grouping `http`/`https`, case, and `www.` together), title, last accessed, visit count, or Frequent & recent (visit frequency combined with recency), in either direction, while keeping tab groups contiguous.
- **Close stale tabs** — review tabs you haven't touched in a while and close them, or opt in to automatic hourly cleanup.
- **Close blank tabs** — clear out new-tab pages, welcome pages, and search engine homepages (with a live count badge in the toolbar menu).
- **Undo last close** — reopen the tabs ATV just closed, back where they were, in one click.
- **Toggle vertical tabs** (Firefox only) — flip Firefox's tab bar between the horizontal strip and the native vertical sidebar with one keystroke.

Search, sorting, merging, grouping and cleanup are in the toolbar popup, and all but grouping have keyboard shortcuts. Everything there except Search is also in the right-click menu: on a tab in Firefox, or on the ATV toolbar icon in Chrome. Vertical tabs is shortcut-only. A system notification tells you what each action did, and the popup shows any failure.

## Install

**Firefox**: [Firefox Add-ons](https://addons.mozilla.org/en-US/firefox/addon/tabvacuum/)

**Chrome**: [Chrome Web Store](https://chromewebstore.google.com/detail/tabvacuum/hhhpnpjhdjfhdflffpgnknlmbfogachb)

### Install from source

```bash
git clone https://github.com/adlio/tabvacuum.git
cd tabvacuum
npm install
npm run build
```

**Firefox**: open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on...**, and select `dist/firefox/manifest.json`.

**Chrome**: open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `dist/chrome/` directory.

## Keyboard shortcuts

| Action | Default shortcut |
|---|---|
| Search tabs | `Ctrl+Shift+.` (`Cmd+Shift+.` on macOS) |
| Close duplicates | `Alt+Shift+D` |
| Merge windows | `Alt+Shift+M` |
| Sort tabs | `Alt+Shift+S` |
| Toggle vertical tabs (Firefox only) | `Alt+Shift+V` |
| Close stale tabs | *(unassigned — set manually)* |
| Close blank tabs | *(unassigned — set manually)* |
| Undo last close | *(unassigned — set manually)* |

Chrome only allows four suggested shortcuts per extension, so **Close stale tabs**, **Close blank tabs** and **Undo last close** ship without defaults. You can set or change any shortcut yourself:

- **Firefox**: `about:addons` → gear icon → **Manage Extension Shortcuts**.
- **Chrome**: `chrome://extensions/shortcuts`.

ATV never overwrites a shortcut your browser already has assigned, so after upgrading, check your browser's shortcut settings if a binding looks different than expected.

In Chrome you can set **Search tabs** to Cmd+K or Ctrl+K. Firefox accepts that key but keeps it for its own search bar, so Search won't open with it there; pick another key in Firefox.

## Tab search

Search opens over the current page, or in its own small window where extensions can't run. Type to filter, use the arrow keys to choose, and press Enter to switch. It covers every window unless you limit it to the current one in Settings.

Press **Tab** to move from the search box into the results. There, arrows or `j`/`k` move, `x` closes the highlighted tab, and `m` starts selecting several tabs to close together. You can also click a row's **×** at any time.

### Search sources

The buttons under the search box turn four sources on or off for the current search. To search just one from the keyboard, type its scope word and a space before anything else:

| Source | Scope word | What it searches |
|---|---|---|
| **Tabs** | `@tabs` or `@t` | open tabs, by title, URL or group name |
| **Bookmarks** | `@bookmarks` or `@b` | bookmark titles and URLs |
| **History** | `@history` or `@h` | titles and URLs of pages you've visited; not available in private windows |
| **Contents** | `@contents` or `@c` | text of pages already loaded in your tabs |
| All four | `@all` or `@a` | everything above |

Typing `@` lists the scope words. To remove one, press Backspace in an empty search box.

Each page appears once, and an open tab that's also bookmarked shows a ★. A source that's off shows how many results it would add. Search starts with Tabs only; **Save as default** keeps a different choice, except Contents, which is always chosen per search.

Bookmarks and Contents need extra access. The browser asks for bookmark access when you first turn Bookmarks on, though over a web page in Firefox you allow it in Settings instead. Website access for Contents is always allowed from Settings. You can remove either one there. Search never edits or deletes bookmarks or history.

## Stale tabs

Choose **Stale Tabs** from the toolbar menu to expand a review panel: set how long a tab can sit untouched (7 days by default), see how many qualify, and close them with **Close N tabs now**. Nothing closes until you confirm.

Turn on **Automatically close stale tabs** in the panel or in Settings to have ATV close qualifying tabs once an hour, with no further confirmation. It's off by default, including after an upgrade, and the toolbar tells you when it's on and roughly when the next automatic close will happen. Either mode always protects the active tab in every window, the last tab in a window, and (optionally) pinned or audio-playing tabs.

Closing is not archiving. [Undo last close](#undo) reopens the pages, but unsaved changes on them may be lost. See the [design notes](docs/design.md#stale-tab-review-and-opt-in-scheduling-r4r7) for how age is tracked and cleanup is scheduled.

## Undo

After ATV closes tabs, choose **Undo last close** in the toolbar menu, or use the notification: press **Undo** in Chrome, or click the notification itself in Firefox. The tabs return to their old positions, pinned or in their tab group as before. Repeat it to undo earlier closes.

Pages are reopened from their address, so back history and anything typed on the page don't return. ATV remembers closed tabs only until you close the browser, and private ones only until you close your private windows. Firefox doesn't let ATV reopen container tabs or some built-in pages; for those, use the browser's Reopen Closed Tab.

## Duplicate tabs

**Close duplicate tabs** finds tabs that already share a URL and closes the extras.

**Prevent duplicate tabs**, in Settings, acts as a new tab opens: if the page is already open, ATV switches to that tab and closes the new one. Choose **Ask first** to decide each time instead.

ATV leaves copies you make on purpose alone, such as Duplicate Tab, a link to the page you're on, or several tabs opened at once. If it closes a tab you wanted, Reopen Closed Tab within a minute brings it back to stay. List sites to skip under **Never on these sites**, one URL prefix, host name or `/regex/` per line.

See the [design notes](docs/design.md#duplicate-tab-prevention-r14-issue-20) for the detection rules.

## Settings

Open from the **Settings** button in the toolbar menu, or from your browser's extension settings page (Aaron's Tab Vacuum → Preferences/Options). Settings opens in its own full tab.

- **Duplicate Tabs:** prevent duplicate tabs (Switch automatically or Ask before switching, plus a never-list) and shared URL-matching rules (ignore fragments, ignore query parameters)
- **Stale Tabs:** inactivity threshold (default: 7 days) and optional hourly automatic cleanup
- **Tab Search:** window scope, default search sources, and inline optional access for bookmarks, page contents and (Chrome) tab groups
- **Protection & Blank Tabs:** skip pinned or audio-playing tabs, blank-tab categories, and custom URLs/patterns
- **Keyboard Shortcuts:** live display of every binding, with inline shortcut editing on Firefox and a direct link to Chrome's shortcuts page on Chrome

## Permissions and privacy

- **Nothing leaves your device.** ATV has no analytics and keeps no index of your browsing or copy of your bookmarks.
- **Web pages can't see your search.** Your query, tab titles and URLs stay inside the extension. No script runs on a page until you open Search on it or search its contents.
- **Private windows stay separate** from normal ones.
- **Extra access is optional.** Bookmarks, page contents and, in Chrome, tab groups each ask first, and you can remove access in Settings. The bookmark prompt mentions changing bookmarks because browsers offer no read-only access; ATV only reads them.

The design notes explain [each permission](docs/design.md#permissions) and [how Search is isolated from web pages](docs/design.md#centered-tab-search-r11).

## Credits

The **Toggle Vertical Tabs** feature adapts the flip-the-setting mechanism from the
[Vertical Tab Keyboard Toggle](https://github.com/AndreiMiculita/vertical-tab-keyboard-toggle)
add-on by Andrei-Lucian Miculita, used under the MIT License. See `LICENSE` for the
upstream copyright notice.

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the development workflow, the full browser test suite, and CI details. Architecture and design decisions live in [`docs/design.md`](docs/design.md); requirements in [`docs/prd.md`](docs/prd.md).

## License

Aaron's Tab Vacuum is released under the MIT License. See `LICENSE`.

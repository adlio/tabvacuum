# TabVacuum - Agent Instructions

Aaron's Tab Vacuum is a Manifest V3 extension for Firefox and Chrome, written in vanilla
JavaScript with no UI framework and no bundler. `scripts/build.js` copies `src/` into
`dist/firefox/` and `dist/chrome/`, adding each browser's manifest.

## Where things are

- `docs/prd.md`: numbered requirements (R1-R17).
- `docs/design.md`: architecture, permissions, and the reasons behind non-obvious behavior.
- `CONTRIBUTING.md`: setup, commands and the real-browser test suites.

| Area | Rules (pure, no browser API) | Browser wiring | UI |
|---|---|---|---|
| Entry points, settings, merge, group by site, sort, blank and duplicate closing | `core.js` | `background.js` | `popup.*`, `options.*` |
| Search | `search-core.js` (ranking), `search-sources-core.js` (bookmarks, history, contents) | `search-service.js` (data), `search-launcher.js` (opening, authorization) | `search.*`, `search-rows.js`, `search-ui-format.js` |
| Stale tabs | `stale-core.js`, `stale-age.js` | `stale-service.js` | `stale-ui.js`, shared by the popup and Settings |
| Duplicate prevention | `duplicate-core.js` | `duplicate-service.js` | `ask.*` |
| Undo closing tabs | `undo-core.js` | `undo-service.js` | `popup.*`, notifications |
| Shortcuts and permissions | `shortcuts.js` | | `options-shortcuts.js`, `content-permissions.js` |

`utils.js` holds shared helpers. `search-overlay.js` and `search-content.js` are injected
into web pages, so each exported function must be self-contained.

## Conventions

1. Put decisions in a pure module and browser calls in a service or `background.js`, so the rules can be tested without a browser.
2. Use `browser.*` with `async`/`await`, never `chrome.*`.
3. The popup and Settings send `{ command, ...params }` to `background.js`, which accepts commands only from those two pages. Search and the Ask first prompt authorize their own messages. Keep new commands behind one of these checks.
4. Treat tab titles, URLs and page text as untrusted: use `textContent`, never `innerHTML`.
5. Cite an R-number in a comment only where the logic is non-obvious. When behavior changes, update the requirement, the README if users will notice, and `CHANGELOG.md` under Unreleased.
6. Before opening a PR, run `npm run build`, `npm test` and `npm run lint`. For browser-facing changes, also run the matching real-browser suite; mocks can't catch a missing permission.
7. Avoid new permissions. A new one can disable the extension for existing Chrome users until they accept it, and it needs a justification in the Chrome Web Store dashboard before a release can publish.

## Common pitfalls

- `tabs.query({})` returns tabs from every window, private ones included. Filter by window and privacy mode.
- Pinned tabs can't be moved after unpinned tabs. Leave them out of sorts and moves.
- Firefox adds a tab to any group it is moved next to, and a group that empties is gone. Move whole groups with `tabGroups.move`.
- Never close the last tab in a window.
- Before closing tabs for the user, call the undo service's `begin()`, and its `commit()` with the tabs that closed.
- `history.search({ text: url })` matches text, newest first, and can omit the page itself. Use `history.getVisits({ url })` for one URL's visits.
- Chrome shows at most six top-level items in the toolbar icon's context menu and silently drops the rest. Nest new ones.
- `browser.tabGroups` is absent without the `tabGroups` permission (required in Firefox, optional in Chrome).
- Chrome can stop the service worker at any time. Register listeners synchronously at top level, and keep state that must survive in `storage.session` or `storage.local`.
- Chrome runs a separate worker for private windows, but both share `storage.session`. Use a separate key for each.
- Use `browser.contextMenus` and the `contextMenus` permission in both browsers, not Firefox's `menus`.
- `permissions.request()` and `action.openPopup()` must run inside the user's click or key press, before any `await`.

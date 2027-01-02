# Contributing to Aaron's Tab Vacuum

See [`docs/prd.md`](docs/prd.md) for requirements and [`docs/design.md`](docs/design.md) for architecture before making a change. `AGENTS.md` has conventions for AI coding agents working in this repo.

## Development

```bash
npm install           # Install dev dependencies
npm test               # Run unit tests (Vitest)
npm run build          # Build dist/firefox/ and dist/chrome/
npm start              # Build + launch Firefox with extension loaded
npm run start:chrome   # Build + launch Chromium with extension loaded
npm run package        # Build + create zip files in artifacts/
npm run lint           # ESLint, then build and web-ext lint
```

`npm start` and `npm run start:chrome` use `web-ext run` to open a temporary browser profile with the extension installed. The browser auto-reloads when files in the `dist` directory change, so the workflow is: edit source, run `npm run build` in another terminal, and the browser picks up the changes.

`npm run package` produces upload-ready zip files in `artifacts/`.

## Browser test gate

`npm run test:browsers` builds `dist/` once, then runs every real-browser suite in order: search and search focus (Firefox and Chromium), stale-tab cleanup (Firefox and Chromium), the Chromium last-activated age journal/restart check, toolbar action feedback (Firefox and Chromium), window merging and history sorting (Firefox and Chromium), and duplicate-tab prevention (Firefox and Chromium). The suites drive the actual built extensions — in-page palettes, protected-page fallback windows, native toolbar menus, and local fixture tabs — in fresh profiles. Success paths use real browser APIs; fault cases and accelerated age fixtures are labelled in the results. Test pages bind only to loopback.

**Prerequisites.** Linux with Python 3 and Pillow, D-Bus, Xvfb, X11/XTest libraries, ffmpeg, Firefox, geckodriver, and Chromium installed. Set `KIROCREW_SCRATCH` (or `TMPDIR`) to a disposable test directory. Optional binary paths are `FIREFOX_BINARY`, `GECKODRIVER`, `CHROMIUM_BINARY`, and `XVFB_BINARY`. Firefox/geckodriver/Xvfb default to the session's `browsers/` install; Chromium defaults to Playwright's browser. On hosts with locally extracted Xvfb libraries, the harness also searches `browsers/usr/lib64` under scratch.

**Focused reruns.** The gate builds once, and the focused scripts below do not rebuild — run `npm run build` first (or let the gate build), then rerun only what you need:

| Script | Covers |
|---|---|
| `npm run test:search:firefox` / `npm run test:search:chromium` | command palette: open, close-from-search, expanded History/Page-contents, and the privacy/lifecycle checks |
| `npm run test:focus:firefox` / `npm run test:focus:chromium` | where Search opens and whether its query really has keyboard focus: address bar, find bar, restored address-bar focus, loading pages, pages that call `window.focus()`, protected pages, private windows, reopening. Native keys only; the query is never focused by the test. Pass the opens per scenario as an argument (default 5) |
| `npm run test:stale:firefox` / `npm run test:stale:chromium` | stale-tab review and automatic cleanup |
| `npm run test:age:chromium` | Chromium last-activated age tracking and the restart-safety journal |
| `npm run test:feedback:firefox` / `npm run test:feedback:chromium` | toolbar action feedback, the period search shortcut, and Chrome's tab group access prompt |
| `npm run test:organize:firefox` / `npm run test:organize:chromium` | Merge windows keeps group names and colors, Group tabs by site makes the right groups, sorting keeps every tab in its group, history sorts count the right page, Search opens a page with many newer ones under its address, and Undo puts closed tabs back. Headless; needs no Xvfb |
| `npm run test:dupes:firefox` / `npm run test:dupes:chromium` | duplicate-tab prevention: Switch mode, Ask first, the never-list, and the bulk/restore heuristics |

`npm run test:firefox` and `npm run test:chromium` keep their previous meaning: build, then run that browser's search suite. Narrow a search suite further by passing a flag, e.g. `npm run test:search:firefox -- --acceptance-only` (also `--closing-only` and `--expanded-only`).

**Screenshots and recordings.** Screenshots go under `tabvacuum-firefox/` and `tabvacuum-chromium/` in scratch. `RECORD_BROWSER=1 npm run test:chromium` additionally records the actual desktop flow to MP4; for action feedback, `RECORD_BROWSER=1` records a real frecency sort and asserts its returned result. Firefox uses its native Marionette actor for popup content because ordinary WebDriver frame APIs exclude these remote extension views. Physical shortcut keys are sent through XTest on the isolated X display. The action-feedback suite's success/no-op checks use real browser APIs on disposable tabs; busy-state screenshots deliberately delay the test transport, and failure cases inject transport errors or a notification-only failure. These checks establish notification API acceptance, not OS-banner visibility. This verifies Linux browser behavior; it does not claim OS-level macOS shortcut testing. The Firefox harness selects the privileged-inspection opt-in supported by the installed geckodriver, only for its throwaway profile.

The duplicate-tab-prevention probe behind the design doc (`scripts/probe-duplicate-tabs.mjs`) is a separate, manually-run diagnostic — not part of the test gate. It loads a disposable probe extension and logs how each browser reports tab-creation events for the cases in [`docs/design.md`](docs/design.md#probe-what-the-browsers-report).

## Continuous integration

CI (`.github/workflows/ci.yml`) runs ESLint, the unit tests with coverage limits, the build, and the Firefox `web-ext lint` on every PR against `main` and every push to it. It also runs each browser suite above as its own job, on the runner's Firefox and Playwright's pinned Chromium, and the search focus, action feedback and organize suites (plus stale tabs in Firefox) on the oldest versions the manifests support. A failed job keeps its screenshots and results as an artifact. The `CI passed` check succeeds only when all of them do.

The other suites are not run on the oldest versions because the tests themselves depend on newer browsers: the search suite's simulated typing does not reach Search in Firefox 128 (native keys in the focus suite do) and it loses track of the Search frame in Chrome 127, the stale suite needs an age for never-opened tabs that Chrome 127 does not report (the extension keeps those tabs), and duplicate prevention relies on newer startup and age behavior.

## Releasing

1. Merge a PR that sets the new version (`npm version X.Y.Z --no-git-tag-version`) and moves the `CHANGELOG.md` entries from Unreleased into a section for it.
2. On GitHub, open **Actions > Release**, choose **Run workflow**, and run it from `main`. Pushing a `vX.Y.Z` tag starts the same workflow.

`.github/workflows/release.yml` first checks that the version, changelog, tag and store credentials are in order. It then re-runs all of CI, browser suites included, creates the tag and the GitHub release, and publishes to each store in its own job. If a store fails, fix the cause and choose **Re-run jobs > Re-run failed jobs**; the other store is not repeated.

When the Chrome manifest lists a permission the last release did not, `.github/workflows/new-permissions.yml` comments on the PR. Chrome accepts the upload but refuses to publish until the permission is explained in the dashboard's **Privacy practices** tab, so the "Publish to Chrome" job fails once and is then re-run.

The workflow reads these repository secrets: `WEB_EXT_API_KEY`, `WEB_EXT_API_SECRET`, `CHROME_EXTENSION_ID`, `CHROME_PUBLISHER_ID` (developer dashboard, Account settings), `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET` and `CHROME_REFRESH_TOKEN`.

// Where Search opens and whether its query really has keyboard focus, in real
// Firefox or Chromium on an isolated X display (issue #27).
//
//   node scripts/test-search-focus.mjs firefox|chromium [opens per scenario]
//
// Each open presses the real shortcut as native X keys, then types a native
// marker key. The harness never focuses the query or the Search frame: it
// reads document.hasFocus() and activeElement inside Search, then checks
// where the marker landed. Only browser state is set up (address bar, find
// bar, tabs, private windows), and only with the user's own keys where the
// browser accepts them.
//
// There is no window manager on the test display, so nothing gives a new
// top-level window X keyboard focus. Before typing into the Search window the
// harness gives that window X input focus, as a desktop's window manager does;
// it never touches focus inside the browser.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { startDisplay } from './test-display.mjs';
import { SEARCH_KEYS } from './test-popup-fixture.mjs';
import { outputDir, checker, until, sleep, captureDisplay, nativeClick, WORKER_READY } from './test-browser-fixtures.mjs';

const BROWSER = process.argv[2];
if (!['firefox', 'chromium'].includes(BROWSER)) throw new Error('Usage: test-search-focus.mjs firefox|chromium [opens]');
const OPENS = Number(process.argv[3] || process.env.FOCUS_OPENS || 5);
const MARKER = 'x';
const SEARCH_TITLE = 'Search tabs';

// ---- fixture pages ---------------------------------------------------------
// Pages that steal focus count their window focus and blur events in the
// DOM, so a focus loop between Search and the page shows as a rising count.
const COUNT = "const html = document.documentElement; for (const type of ['focus', 'blur']) window.addEventListener(type, () => { html.dataset.changes = Number(html.dataset.changes || 0) + 1; });";
const PAGES = {
  plain: '<input id="pi"><p>Plain page with an input.</p>',
  autofocus: '<input id="pi" autofocus><p>Autofocus input.</p>',
  // Answers losing focus by pulling it straight back to the page.
  'steal-window': `<input id="pi"><script>
    window.addEventListener('blur', () => setTimeout(() => window.focus(), 0)); ${COUNT}</script>`,
  // Takes focus back once, a turn after it first loses it.
  'steal-window-once': `<input id="pi"><script>
    window.addEventListener('blur', () => setTimeout(() => window.focus(), 0), { once: true }); ${COUNT}</script>`,
  // The same, from inside the blur handler itself.
  'steal-window-sync': `<input id="pi"><script>
    window.addEventListener('blur', () => window.focus()); ${COUNT}</script>`,
  // window.focus() on blur plus input.focus() every 50 ms.
  'steal-both': `<input id="pi"><script>
    const i = document.getElementById('pi'); i.focus();
    const t = setInterval(() => i.focus(), 50); setTimeout(() => clearInterval(t), 15000);
    window.addEventListener('blur', () => setTimeout(() => { window.focus(); i.focus(); }, 0)); ${COUNT}</script>`,
};
// Freezes the page as a runaway script does, after this call has returned.
const FREEZE_MS = 5000;
const FREEZE = `(() => { setTimeout(() => { const end = Date.now() + ${FREEZE_MS}; while (Date.now() < end); document.documentElement.dataset.thawed = 1; }, 50); return 1; })()`;
const server = createServer((req, res) => {
  const [route, query = ''] = req.url.split('?');
  const name = route.slice(1);
  const title = `${name} ${query}`.trim();
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (name === 'slow') {
    // An input arrives at once; the rest trickles in for 5 s, so the page is still loading.
    res.write(`<!doctype html><title>${title}</title><input id="pi" autofocus><p>loading`);
    let n = 0;
    const timer = setInterval(() => { res.write(' .'); if (++n === 50) { clearInterval(timer); res.end('</p>'); } }, 100);
    req.on('close', () => clearInterval(timer));
    return;
  }
  res.end(`<!doctype html><title>${title}</title>${PAGES[name] ?? PAGES.plain}`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
let pageSeq = 0;
const url = name => `${base}/${name}?p${++pageSeq}`;

const { scratch, directory } = await outputDir(`tabvacuum-focus-${BROWSER}`);
// geckodriver creates its throwaway profile under TMPDIR; keep it in scratch.
if (BROWSER === 'firefox') process.env.TMPDIR = directory;
const display = await startDisplay(scratch);
const env = display.env;
process.env.DISPLAY = env.DISPLAY;
const { check, finish } = checker();

const keyTool = path.resolve('scripts/test-native-key.py');
function xkeys(keys, title) {
  const args = [keyTool, ...(title ? ['--focus-title', title] : []), ...keys];
  for (let attempt = 0; ; attempt++) {
    try { return execFileSync('python3', args, { env, stdio: ['ignore', 'ignore', 'pipe'] }); } catch (error) {
      if (attempt > 10) throw new Error(String(error.stderr ?? error.message).replace(/token=[A-Za-z0-9_-]+/g, 'token=<redacted>'));
      execFileSync('sleep', ['0.2']);
    }
  }
}

const B = BROWSER === 'firefox' ? await firefoxAdapter() : await chromiumAdapter();

// ---- one open ---------------------------------------------------------------
// expect: 'overlay' | 'window'. Returns the record and reports one check.
async function open(label, expect, { typeAt = 700, loading = false, title, beforeKey, loopCheck = false, settle = 3000 } = {}) {
  await B.watch?.();
  const t0 = Date.now();
  B.shortcut(title ?? await B.title());
  let kind = null; let flash = false; let loadingAtMount = null;
  while (Date.now() - t0 < typeAt) {
    const seen = await B.seen();
    if (seen.overlay && expect === 'window') flash = true;
    if (!kind && seen.overlay) { kind = 'overlay'; if (loading) loadingAtMount = await B.loading(); }
    if (!kind && seen.window) kind = 'window';
    await sleep(15);
  }
  if (!kind) {
    await until(async () => { const seen = await B.seen(); kind = seen.overlay ? 'overlay' : seen.window ? 'window' : null; return kind; }, `${label}: Search shown`, 8000).catch(() => {});
  }
  if (!kind) console.log(`INFO ${label}: Search did not open ${JSON.stringify(await B.whyNot?.().catch(error => String(error)))}`);
  // A busy machine can show Search well before it finishes loading and takes focus.
  let before = null;
  const settled = Date.now() + settle;
  while (kind) {
    before = await B.state(kind).catch(error => ({ error: String(error).slice(0, 120) }));
    if ((before.hasFocus && before.activeElement === 'query') || Date.now() > settled) break;
    await sleep(50);
  }
  const loadingAtKey = loading ? await B.loading() : null;
  await beforeKey?.();
  B.typeMarker(kind);
  await sleep(300);
  const after = kind ? await B.state(kind).catch(() => null) : null;
  // No loop: the page's focus changes are few and have stopped a second later.
  let blurs;
  if (loopCheck) {
    const first = Number(await B.pageBlurs());
    await sleep(1000);
    const later = Number(await B.pageBlurs());
    blurs = { first, later, loop: later !== first || later > 30 };
  }
  const page = await B.pageInput().catch(() => null);
  const urlbar = await B.urlbarHasMarker().catch(() => null);
  const landed = after?.query?.includes(MARKER) ? 'query' : urlbar ? 'address bar' : page?.includes(MARKER) ? 'page' : 'elsewhere';
  const record = { kind, flash, hasFocus: before?.hasFocus, activeElement: before?.activeElement, landed,
    ...(loading ? { loadingAtMount, loadingAtKey } : {}), ...(blurs ? { focusChanges: blurs } : {}), ...(before?.private !== undefined ? { private: before.private } : {}) };
  const ok = kind === expect && !flash && before?.hasFocus === true && before?.activeElement === 'query' && landed === 'query' &&
    (!loading || loadingAtMount === true) && !blurs?.loop;
  return { ok, record, overlayKept: kind === 'overlay' && !flash && !blurs?.loop };
}

// FOCUS_ONLY=<text> runs only the scenarios whose name contains it.
async function scenario(name, expect, setup, options = {}) {
  if (process.env.FOCUS_ONLY && !name.includes(process.env.FOCUS_ONLY)) return;
  const records = [];
  for (let i = 0; i < (options.opens ?? OPENS); i++) {
    try {
      await B.closeSearch();
      await setup(i);
      const result = await open(name, expect, options.open);
      // Search runs in the opener's privacy mode: private only from a private window.
      if (result.record.kind && result.record.private !== Boolean(options.private)) result.ok = result.overlayKept = false;
      records.push(result);
      if (!result.ok && records.filter(r => !r.ok).length === 1) {
        try { captureDisplay(env, path.join(directory, `${name}-${i}.png`)); } catch { /* Screenshot is evidence only. */ }
      }
      await options.after?.(result);
    } catch (error) {
      records.push({ ok: false, record: { error: String(error.message ?? error).slice(0, 200) } });
    }
  }
  const passed = records.filter(r => r.ok).length;
  const first = records.find(r => !r.ok) ?? records[0];
  if (options.knownLimit) {
    // Not counted as a pass: Search keeps the overlay and stops retaking, but
    // the page ends up with focus. Only the absence of a loop is asserted.
    const kept = records.filter(r => r.overlayKept).length;
    check(kept === records.length, `${BROWSER} ${name}: overlay kept, no focus loop (${kept}/${records.length})`, first?.record);
    console.log(`KNOWN-LIMIT ${BROWSER} ${name}: query focused in ${passed}/${records.length} (${options.knownLimit}) ${JSON.stringify(first?.record)}`);
    return;
  }
  check(passed === records.length, `${BROWSER} ${name}: opens ${expect}, query focused, native key lands in query (${passed}/${records.length})`, first?.record);
  console.log(`INFO ${name} ${JSON.stringify(first?.record)}`);
}

try {
  console.log(`INFO ${BROWSER} ${await B.version()}, ${OPENS} opens per scenario`);
  await B.scenarios({ scenario, open, url });
  await B.closeSearch();
} finally {
  await B.quit().catch(() => {});
  display.stop();
  server.close();
}
finish({ browser: BROWSER, opens: OPENS, artifacts: directory });

// ---- Firefox ------------------------------------------------------------------
async function firefoxAdapter() {
  const { Builder } = await import('selenium-webdriver');
  const firefox = (await import('selenium-webdriver/firefox.js')).default;
  const UUID = 'a3906219-0180-4fa2-a2d8-a90270e6e501';
  const SEARCH = `moz-extension://${UUID}/search.html`;
  const ADDON = 'tabvacuum@adlio';
  const driverPath = process.env.GECKODRIVER || path.join(scratch, 'browsers/geckodriver');
  const service = new firefox.ServiceBuilder(driverPath).addArguments('--host', '127.0.0.1');
  const options = new firefox.Options()
    .setBinary(process.env.FIREFOX_BINARY || path.join(scratch, 'browsers/firefox/firefox'))
    .setPreference('browser.startup.homepage_override.mstone', 'ignore')
    .setPreference('extensions.webextensions.uuids', JSON.stringify({ [ADDON]: UUID }));
  if (execFileSync(driverPath, ['--help'], { encoding: 'utf8' }).includes('--allow-system-access')) service.addArguments('--allow-system-access');
  else options.addArguments('-remote-allow-system-access');
  const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build();
  await driver.manage().window().setRect({ x: 0, y: 0, width: 1280, height: 900 });
  await driver.installAddon(path.resolve('dist/firefox'), true);
  await driver.setContext('chrome');
  const LOCATE = `function locate(kind, url) {
    const found = [];
    for (const win of Services.wm.getEnumerator('navigator:browser')) for (const b of win.gBrowser.browsers) {
      const top = b.browsingContext; if (!top) continue;
      if (kind === 'window') { if (top.currentURI?.spec.startsWith(url + '?')) found.push(top); continue; }
      for (const c of top.getAllBrowsingContextsInSubtree()) if (c !== top && c.currentURI?.spec === url && !c.name) found.push(c);
    }
    return found;
  }
  function actor(bc) { return bc.currentWindowGlobal.getActor('MarionetteCommands'); }
`;
  // The browser window being tested: private while a private window is open.
  let privateMode = false;
  const pick = `const w = (() => { const all = [...Services.wm.getEnumerator('navigator:browser')].filter(w => !w.gBrowser.selectedBrowser.currentURI.spec.startsWith(${JSON.stringify(SEARCH)}));
    return all.find(w => PrivateBrowsingUtils.isWindowPrivate(w) === ${'${PRIVATE}'}) ?? all[0]; })();`;
  const W = () => pick.replace('${PRIVATE}', String(privateMode));
  const chrome = (script, ...args) => driver.executeScript(`${LOCATE} ${W()} ${script}`, ...args);
  const chromeAsync = (body, ...args) => driver.executeAsyncScript(`${LOCATE} ${W()}
    const done = arguments[arguments.length - 1];
    (async () => { ${body} })().then(done, e => done({ error: String(e) }));`, ...args);
  const inSearch = (kind, script) => chromeAsync(`const [kind, url, script] = arguments; const [bc] = locate(kind, url);
    if (!bc?.currentWindowGlobal) throw new Error('no ' + kind);
    return actor(bc).sendQuery('MarionetteCommandsParent:executeScript', { script, args: [], opts: {} });`, kind, SEARCH, script);
  const inPage = script => chromeAsync(`return actor(w.gBrowser.selectedBrowser.browsingContext)
    .sendQuery('MarionetteCommandsParent:executeScript', { script: arguments[0], args: [], opts: {} });`, script);
  const settle = async target => {
    await until(() => chrome(`const b = w.gBrowser.selectedBrowser; return b.currentURI.spec === arguments[0] && !b.webProgress.isLoadingDocument;`, target), `loaded ${target}`);
  };
  const go = async (target, wait = true) => {
    await chrome('w.gBrowser.selectedBrowser.fixupAndLoadURIString(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });', target);
    if (wait) await settle(target);
  };
  const focusPage = () => chrome('w.focus(); w.gBrowser.selectedBrowser.focus();');
  const title = () => chrome('return w.document.title');
  const focused = () => chrome(`const fe = Services.focus.focusedElement;
    return { urlbar: w.gURLBar.focused, findbar: Boolean(fe) && w.gBrowser.getCachedFindBar()?._findField === fe, element: fe ? (fe.id || fe.localName) : null, content: Services.focus.focusedContentBrowsingContext?.currentURI?.spec ?? null };`);
  const privateAllowed = () => chrome('return WebExtensionPolicy.getByID(arguments[0])?.privateBrowsingAllowed === true', ADDON);

  const adapter = {
    version: async () => (await driver.getCapabilities()).get('browserVersion'),
    title,
    shortcut: windowTitle => xkeys(SEARCH_KEYS, windowTitle),
    seen: async () => chrome(`return { overlay: locate('overlay', arguments[0]).length, window: locate('window', arguments[0]).length };`, SEARCH),
    state: async kind => ({
      ...await inSearch(kind, `const a = document.activeElement;
        return { hasFocus: document.hasFocus(), activeElement: a?.id || a?.localName || null, query: document.getElementById('query')?.value ?? null };`),
      private: await chrome('return locate(arguments[0], arguments[1])[0]?.usePrivateBrowsing ?? null', kind, SEARCH),
    }),
    loading: () => chrome('return w.gBrowser.selectedBrowser.webProgress.isLoadingDocument'),
    pageInput: () => inPage('return document.getElementById("pi")?.value ?? null'),
    pageBlurs: () => inPage('return document.documentElement.dataset.changes ?? 0'),
    urlbarHasMarker: () => chrome('return w.gURLBar.value.endsWith(arguments[0]) || w.gBrowser.getCachedFindBar()?._findField?.value?.includes(arguments[0]) === true', MARKER),
    typeMarker: async kind => {
      if (kind === 'window') xkeys([MARKER], SEARCH_TITLE); // The window manager's job; see the header.
      else xkeys([MARKER]);
    },
    async closeSearch() {
      for (let i = 0; i < 5; i++) {
        const seen = await adapter.seen();
        if (!seen.overlay && !seen.window) return;
        if (seen.window) await chrome(`for (const win of Services.wm.getEnumerator('navigator:browser')) if (win.gBrowser.selectedBrowser.currentURI.spec.startsWith(arguments[0])) win.close();`, SEARCH);
        if (seen.overlay) {
          if (i < 2) await inSearch('overlay', 'window.parent.postMessage({ type: "tabvacuum:escape" }, "*"); return 1;').catch(() => {});
          else xkeys(['Escape'], await title()); // The user's own key, if the signal was lost.
        }
        await sleep(200);
      }
      throw new Error('Search did not close');
    },
    quit: () => driver.quit(),

    async scenarios({ scenario, open }) {
      const plain = async () => { await go(url('plain')); await focusPage(); await sleep(150); };
      // Firefox's own keys put focus in its UI; checked before the shortcut.
      const browserUi = async (keys, want) => {
        await plain();
        xkeys(keys, await title());
        let last;
        await until(async () => want(last = await focused()), `focus after ${keys.join('+')}`, 3000)
          .catch(error => { throw new Error(`${error.message}: ${JSON.stringify(last)}`); });
      };
      const closeFindBar = () => chromeAsync('(await w.gBrowser.getFindBar()).close(true); return 1;');

      await scenario('normal loaded page', 'overlay', plain);
      await scenario('page with autofocus input', 'overlay', async () => { await go(url('autofocus')); await focusPage(); await sleep(150); });
      await scenario('address bar focused (Ctrl+L)', 'window', () => browserUi(['Control_L', 'l'], f => f.urlbar));
      await scenario('find bar focused (Ctrl+F)', 'window', () => browserUi(['Control_L', 'f'], f => f.findbar),
        { after: closeFindBar });
      await scenario('address-bar focus restored on tab switch', 'window', async () => {
        await plain();
        await chrome(`if (w.gBrowser.tabs.length < 2) w.gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
          w.gBrowser.selectedTab = w.gBrowser.tabs[0];`, url('autofocus'));
        await sleep(200);
        xkeys(['Control_L', 'l'], await title());
        await until(async () => (await focused()).urlbar, 'address bar focused', 3000);
        xkeys(['Control_L', 'Next']);
        await until(() => chrome('return w.gBrowser.selectedTab === w.gBrowser.tabs[1]'), 'switched away', 3000);
        await sleep(200);
        const away = await focused();
        if (away.urlbar) throw new Error('setup: other tab kept address-bar focus');
        xkeys(['Control_L', 'Prior']);
        await until(() => chrome('return w.gBrowser.selectedTab === w.gBrowser.tabs[0]'), 'switched back', 3000);
        await until(async () => (await focused()).urlbar, 'Firefox restored address-bar focus', 3000);
      });
      await scenario('page still loading', 'overlay', async () => {
        await go(url('slow'), false);
        await sleep(400);
        await focusPage();
      }, { open: { typeAt: 900, loading: true } });
      const loop = { open: { loopCheck: true } };
      await scenario('page calls window.focus() on blur (next turn)', 'overlay', async () => { await go(url('steal-window')); await focusPage(); await sleep(150); }, loop);
      await scenario('page calls window.focus() on blur (in handler)', 'overlay', async () => { await go(url('steal-window-sync')); await focusPage(); await sleep(150); }, loop);
      await scenario('page calls window.focus() once after blur', 'overlay', async () => { await go(url('steal-window-once')); await focusPage(); await sleep(150); }, loop);
      await scenario('page calls window.focus() on blur and input.focus() every 50 ms', 'overlay', async () => { await go(url('steal-both')); await focusPage(); await sleep(150); }, loop);
      await scenario('about:blank (protected page)', 'window', async () => { await go('about:blank'); await focusPage(); await sleep(150); });
      // The everyday chain: Search switches to another tab, then Search again there.
      await scenario('after Search switched to another tab', 'overlay', async () => {
        await chrome('while (w.gBrowser.tabs.length > 1) w.gBrowser.removeTab(w.gBrowser.tabs.at(-1)); w.gBrowser.selectedTab = w.gBrowser.tabs[0];');
        await plain();
        const target = url('autofocus');
        await chrome('w.gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });', target);
        await until(() => chrome('const b = w.gBrowser.tabs.at(-1).linkedBrowser; return b.currentURI.spec === arguments[0] && !b.webProgress.isLoadingDocument;', target), 'other tab loaded');
        const first = await open('Search to switch', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
        xkeys(['BackSpace']);
        for (const key of 'autofocus') xkeys([key]);
        await sleep(400);
        xkeys(['Return']);
        await until(() => chrome('return w.gBrowser.selectedBrowser.currentURI.spec === arguments[0]', target), 'Search switched tabs', 4000);
        await until(async () => !(await adapter.seen()).overlay, 'Search closed after switching', 4000);
        await sleep(300);
      }, { after: () => chrome('while (w.gBrowser.tabs.length > 1) w.gBrowser.removeTab(w.gBrowser.tabs.at(-1)); w.gBrowser.selectedTab = w.gBrowser.tabs[0];') });
      await scenario('back with Ctrl+PageUp to the tab Search switched away from', 'overlay', async () => {
        await chrome('while (w.gBrowser.tabs.length > 1) w.gBrowser.removeTab(w.gBrowser.tabs.at(-1)); w.gBrowser.selectedTab = w.gBrowser.tabs[0];');
        await plain();
        const home = await chrome('return w.gBrowser.selectedBrowser.currentURI.spec');
        const target = url('autofocus');
        await chrome('w.gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(), inBackground: true });', target);
        await until(() => chrome('const b = w.gBrowser.tabs.at(-1).linkedBrowser; return b.currentURI.spec === arguments[0] && !b.webProgress.isLoadingDocument;', target), 'other tab loaded');
        const first = await open('Search to switch', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
        xkeys(['BackSpace']);
        for (const key of 'autofocus') xkeys([key]);
        await sleep(400);
        xkeys(['Return']);
        await until(() => chrome('return w.gBrowser.selectedBrowser.currentURI.spec === arguments[0]', target), 'Search switched tabs', 4000);
        await sleep(300);
        xkeys(['Control_L', 'Prior']);
        await until(() => chrome('return w.gBrowser.selectedBrowser.currentURI.spec === arguments[0]', home), 'back on the first tab', 4000);
        await sleep(400);
      }, { after: () => chrome('while (w.gBrowser.tabs.length > 1) w.gBrowser.removeTab(w.gBrowser.tabs.at(-1)); w.gBrowser.selectedTab = w.gBrowser.tabs[0];') });
      // Reopen: the shortcut again while Search is open and focused.
      await scenario('reopen over an open overlay', 'overlay', async () => {
        await plain();
        const first = await open('reopen first open', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
      });
      await scenario('reopen after Escape', 'overlay', async () => {
        await plain();
        const first = await open('reopen first open', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
        xkeys(['Escape']);
        await until(async () => !(await adapter.seen()).overlay, 'overlay closed by Escape', 3000);
        await sleep(150);
      });
      await scenario('reopen from address bar after an overlay', 'window', async () => {
        await plain();
        const first = await open('reopen first open', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
        xkeys(['Escape']);
        await until(async () => !(await adapter.seen()).overlay, 'overlay closed by Escape', 3000);
        xkeys(['Control_L', 'l'], await title());
        await until(async () => (await focused()).urlbar, 'address bar focused', 3000);
      });

      // Private windows, allowed in this throwaway profile only, through the
      // permission store about:addons' "Run in Private Windows" toggle writes.
      if (!await privateAllowed()) {
        await chromeAsync(`const { ExtensionPermissions } = ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs');
          const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
          await ExtensionPermissions.add(arguments[0], { permissions: ['internal:privateBrowsingAllowed'], origins: [] });
          await (await AddonManager.getAddonByID(arguments[0])).reload();
          return true;`, ADDON);
        await until(privateAllowed, 'private allowed after reload', 10000);
        await sleep(1000);
      }
      await chromeAsync(`const p = OpenBrowserWindow({ private: true });
        await new Promise(r => p.addEventListener('load', r, { once: true }));
        await new Promise(r => setTimeout(r, 500));
        p.moveTo(0, 0); p.resizeTo(1280, 900); p.focus();
        return true;`);
      privateMode = true;
      await until(() => chrome('return PrivateBrowsingUtils.isWindowPrivate(w)'), 'private window open');
      await scenario('private window, normal page', 'overlay', plain, { private: true });
      await scenario('private window, address bar focused', 'window', () => browserUi(['Control_L', 'l'], f => f.urlbar), { private: true });
      await scenario('private window, about:blank', 'window', async () => { await go('about:blank'); await focusPage(); await sleep(150); }, { private: true });
      await chrome('w.close();');
      privateMode = false;
    },
  };
  return adapter;
}

// ---- Chromium -----------------------------------------------------------------
// Driven over raw DevTools Protocol, not Playwright: Playwright emulates page
// focus, so document.hasFocus() would be true whatever really had focus.
async function chromiumAdapter() {
  const { chromium } = await import('playwright'); // Only for its browser binary path.
  const { spawn } = await import('node:child_process');
  const { readFile } = await import('node:fs/promises');
  const extension = path.resolve('dist/chrome');
  const profile = await mkdtemp(path.join(directory, 'profile-'));
  const child = spawn(process.env.CHROMIUM_BINARY || chromium.executablePath(), [
    `--user-data-dir=${profile}`, `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
    '--remote-debugging-port=0', '--no-sandbox', '--disable-component-extensions-with-background-pages', '--no-first-run', '--no-default-browser-check',
    '--window-position=0,0', '--window-size=1280,900', '--disable-search-engine-choice-screen', 'about:blank',
  ], { env, stdio: 'ignore' });
  let port;
  await until(async () => (port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n'))[1], 'DevTools port', 20000);
  const ws = new WebSocket(`ws://127.0.0.1:${port[0]}${port[1].trim()}`);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(message.error.message)); else waiter.resolve(message.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const targets = async () => (await send('Target.getTargets')).targetInfos;
  async function evalIn(targetId, expression) {
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    try {
      const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
      return reply.result?.value;
    } finally {
      await send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }
  let extOrigin;
  const ours = t => t.type === 'service_worker' && t.url.endsWith('/background.js') && t.url.startsWith(extOrigin ?? 'chrome-extension://');
  const workers = async () => (await targets()).filter(ours);
  await until(async () => {
    for (const t of await workers()) {
      const name = await evalIn(t.targetId, 'chrome.runtime.getManifest().name').catch(() => '');
      if (name.includes('Tab Vacuum') && await evalIn(t.targetId, WORKER_READY)) return (extOrigin = t.url.replace(/\/background\.js$/, ''));
    }
  }, 'extension worker', 20000);
  const searchUrl = `${extOrigin}/search.html`;
  // The worker for the context under test (split mode: private has its own).
  let privateMode = false;
  async function worker() {
    for (const t of await workers()) {
      const incognito = await evalIn(t.targetId, `${WORKER_READY} ? chrome.windows.getAll().then(ws => ws.length > 0 && ws.every(w => w.incognito)) : undefined`).catch(() => undefined);
      if (incognito === privateMode) return t.targetId;
    }
    throw new Error('no worker');
  }
  const api = async (fn, ...args) => evalIn(await worker(), `(${fn})(...${JSON.stringify(args)})`);
  let tabId = await api(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
  const tab = () => api(id => chrome.tabs.get(id), tabId);
  const pageTarget = async () => {
    const { url: current } = await tab();
    const found = (await targets()).find(t => t.type === 'page' && t.url === current);
    if (!found) throw new Error(`no page target for ${current}`);
    return found.targetId;
  };
  const inPage = async expression => evalIn(await pageTarget(), expression);
  const searchTargets = async () => (await targets()).filter(t => t.url === searchUrl || t.url.startsWith(`${searchUrl}?`));
  const STATE = `(() => { const a = document.activeElement; return { hasFocus: document.hasFocus(), activeElement: a?.id || a?.localName || null,
    query: document.getElementById('query')?.value ?? null, private: chrome.extension.inIncognitoContext }; })()`;
  const title = async () => (await tab()).title;
  const go = async (target, wait = true) => {
    await api((id, url) => chrome.tabs.update(id, { url }), tabId, target);
    if (wait) await until(async () => { const t = await tab(); return t.url === target && t.status === 'complete'; }, `loaded ${target}`);
  };
  // A real click in the page body puts keyboard focus in the page, as a user's would.
  const focusPage = async () => {
    await api(async id => { const t = await chrome.tabs.update(id, { active: true }); await chrome.windows.update(t.windowId, { focused: true }); }, tabId);
    xkeys(['Shift_L'], await title());
    nativeClick(env, 640, 700);
    await sleep(150);
  };
  const pageHasFocus = () => inPage('document.hasFocus()');

  const adapter = {
    version: async () => (await send('Browser.getVersion')).product,
    // Notes when the shortcut reaches the extension, so a missing Search can be
    // told apart: no event, a launch that failed (it notifies), or one that hangs.
    watch: () => api(() => {
      if (!globalThis.harnessCommands) chrome.commands.onCommand.addListener((command, tab) => globalThis.harnessCommands.push({ command, tab: tab?.id, at: Date.now() }));
      globalThis.harnessCommands = [];
    }),
    whyNot: () => api(async () => ({
      now: Date.now(), commands: globalThis.harnessCommands,
      notifications: Object.keys(await chrome.notifications.getAll()).length,
      sessions: Object.values((await chrome.storage.session.get('search.sessions'))['search.sessions'] ?? {}).map(s => [s.mode, s.originTabId, s.launcherWindowId]),
      windows: (await chrome.windows.getAll({ populate: true })).map(w => [w.id, w.type, w.focused, w.tabs.map(t => [t.id, t.active, t.status])]),
    })),
    title,
    shortcut: windowTitle => xkeys(SEARCH_KEYS, windowTitle),
    async seen() {
      const found = await searchTargets();
      return { overlay: found.filter(t => t.url === searchUrl && t.type === 'iframe').length, window: found.filter(t => t.url !== searchUrl && t.type === 'page').length };
    },
    async state(kind) {
      const target = (await searchTargets()).find(t => (kind === 'overlay' ? t.type === 'iframe' : t.type === 'page' && t.url !== searchUrl));
      if (!target) throw new Error(`no ${kind}`);
      return evalIn(target.targetId, STATE);
    },
    loading: async () => (await inPage('document.readyState')) === 'loading',
    pageInput: () => inPage('document.getElementById("pi")?.value ?? null'),
    pageBlurs: () => inPage('document.documentElement.dataset.changes ?? 0'),
    // Chromium's omnibox and find bar can't be read; a key that went there counts as 'elsewhere'.
    urlbarHasMarker: async () => null,
    typeMarker: kind => {
      if (kind === 'window') xkeys([MARKER], SEARCH_TITLE); // The window manager's job; see the header.
      else xkeys([MARKER]);
    },
    async closeSearch() {
      for (let i = 0; i < 5; i++) {
        const seen = await adapter.seen();
        if (!seen.overlay && !seen.window) return;
        await api(async searchUrl => {
          for (const w of await chrome.windows.getAll({ populate: true })) {
            if (w.tabs.some(t => t.url?.startsWith(`${searchUrl}?`))) await chrome.windows.remove(w.id);
          }
        }, searchUrl).catch(() => {});
        if (seen.overlay) {
          const target = (await searchTargets()).find(t => t.type === 'iframe');
          if (target) await evalIn(target.targetId, 'window.parent.postMessage({ type: "tabvacuum:escape" }, "*"); 1').catch(() => {});
        }
        await sleep(200);
      }
      throw new Error('Search did not close');
    },
    async quit() { ws.close(); child.kill(); },

    async scenarios({ scenario, open }) {
      const plain = async () => { await go(url('plain')); await focusPage(); };
      const browserUi = async keys => {
        await plain();
        xkeys(keys, await title());
        await sleep(300);
        if (await pageHasFocus()) throw new Error(`setup: page kept focus after ${keys.join('+')}`);
      };
      await scenario('normal loaded page', 'overlay', plain);
      await scenario('page with autofocus input', 'overlay', async () => { await go(url('autofocus')); await focusPage(); });
      await scenario('address bar focused (Ctrl+L)', 'window', () => browserUi(['Control_L', 'l']));
      await scenario('find bar focused (Ctrl+F)', 'window', () => browserUi(['Control_L', 'f']),
        { after: async () => { await adapter.closeSearch(); await focusPage(); xkeys(['Escape'], await title()); } });
      await scenario('address-bar focus restored on tab switch', 'window', async () => {
        await plain();
        const first = await tab();
        const second = await api((windowId, url) => chrome.tabs.create({ windowId, url, active: false }), first.windowId, url('autofocus'));
        await until(async () => (await api(id => chrome.tabs.get(id), second.id)).status === 'complete', 'second tab loaded');
        xkeys(['Control_L', 'l'], await title());
        await sleep(300);
        if (await pageHasFocus()) throw new Error('setup: page kept focus after Ctrl+L');
        xkeys(['Control_L', 'Next']);
        await until(async () => (await api(id => chrome.tabs.get(id), second.id)).active, 'switched away', 3000);
        await sleep(300);
        xkeys(['Control_L', 'Prior']);
        await until(async () => (await tab()).active, 'switched back', 3000);
        await sleep(400);
        if (await pageHasFocus()) throw new Error('setup: Chromium did not restore address-bar focus');
        await api(id => chrome.tabs.remove(id), second.id);
        await sleep(300);
        if (await pageHasFocus()) throw new Error('setup: page took focus back after the other tab closed');
      });
      await scenario('page still loading', 'overlay', async () => {
        await focusPage();
        await go(url('slow'), false);
        await until(async () => (await tab()).url.includes('/slow') && await adapter.loading().catch(() => false), 'slow page loading', 3000);
        await sleep(300);
      }, { open: { typeAt: 900, loading: true } });
      // Chromium runs the page's own window blur listeners before Search's, so
      // a page that takes focus back after every blur keeps it (issue #27).
      const loop = { open: { loopCheck: true } };
      const limit = { open: { loopCheck: true, settle: 0 }, knownLimit: 'Chromium runs page blur listeners first; bounded retake only' };
      await scenario('page calls window.focus() on blur (next turn)', 'overlay', async () => { await go(url('steal-window')); await focusPage(); }, limit);
      await scenario('page calls window.focus() on blur (in handler)', 'overlay', async () => { await go(url('steal-window-sync')); await focusPage(); }, loop);
      await scenario('page calls window.focus() once after blur', 'overlay', async () => { await go(url('steal-window-once')); await focusPage(); }, loop);
      await scenario('page calls window.focus() on blur and input.focus() every 50 ms', 'overlay', async () => { await go(url('steal-both')); await focusPage(); }, limit);
      // Back from another browser window the way the window manager does it:
      // the other window had focus in its page, this one gets X focus again.
      await scenario('after switching back from another window', 'overlay', async () => {
        await plain();
        const other = url('autofocus');
        const created = await api(async (target) => (await chrome.windows.create({ url: target, left: 0, top: 0, width: 1280, height: 900, focused: true })).id, other);
        await until(async () => (await targets()).some(t => t.url === other && t.title.startsWith('autofocus')), 'other window loaded');
        xkeys(['Shift_L'], 'autofocus p');
        nativeClick(env, 640, 700);
        await sleep(300);
        await api(async (id, windowId) => { await chrome.windows.update(windowId, { focused: true }); await chrome.windows.remove(id); }, created, (await tab()).windowId);
        await sleep(400);
      });
      // The everyday chain: Search switches to another tab, then Search again there.
      const home = tabId;
      await scenario('after Search switched to another tab', 'overlay', async i => {
        tabId = home;
        await plain();
        const target = url('autofocus');
        const other = await api((windowId, url) => chrome.tabs.create({ windowId, url, active: false }).then(t => t.id), (await tab()).windowId, target);
        await until(async () => (await api(id => chrome.tabs.get(id), other)).status === 'complete', 'other tab loaded');
        const first = await open('Search to switch', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
        xkeys(['BackSpace']);
        for (const key of 'autofocus') xkeys([key]);
        await sleep(400);
        xkeys(['Return']);
        await until(async () => (await api(id => chrome.tabs.get(id), other)).active, 'Search switched tabs', 4000);
        await until(async () => !(await adapter.seen()).overlay, 'Search closed after switching', 4000);
        tabId = other;
        await sleep(300);
      }, { after: async () => { await api(id => chrome.tabs.remove(id), tabId).catch(() => {}); tabId = home; } });
      tabId = home;
      // Then back to the tab Search was opened over, with the keyboard.
      await scenario('back with Ctrl+PageUp to the tab Search switched away from', 'overlay', async () => {
        tabId = home;
        await plain();
        const target = url('autofocus');
        const other = await api((windowId, url, index) => chrome.tabs.create({ windowId, url, active: false, index }).then(t => t.id), (await tab()).windowId, target, (await tab()).index + 1);
        await until(async () => (await api(id => chrome.tabs.get(id), other)).status === 'complete', 'other tab loaded');
        const first = await open('Search to switch', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
        xkeys(['BackSpace']);
        for (const key of 'autofocus') xkeys([key]);
        await sleep(400);
        xkeys(['Return']);
        await until(async () => (await api(id => chrome.tabs.get(id), other)).active, 'Search switched tabs', 4000);
        await sleep(300);
        xkeys(['Control_L', 'Prior']);
        await until(async () => (await tab()).active, 'back on the first tab', 4000);
        await api(id => chrome.tabs.remove(id), other);
        await sleep(400);
      });
      tabId = home;
      // Settings opened from Search, then closed with the keyboard.
      await scenario('after closing a Settings tab with Ctrl+W', 'overlay', async () => {
        await plain();
        await api(async (windowId, index) => { await chrome.tabs.create({ windowId, url: chrome.runtime.getURL('options.html'), active: true, index }); },
          (await tab()).windowId, (await tab()).index + 1);
        await until(async () => (await targets()).some(t => t.type === 'page' && t.url.endsWith('/options.html') && t.title), 'Settings open');
        await sleep(300);
        const settingsTitle = (await targets()).find(t => t.type === 'page' && t.url.endsWith('/options.html')).title;
        xkeys(['Shift_L'], settingsTitle);
        nativeClick(env, 1250, 860);
        await sleep(200);
        xkeys(['Control_L', 'w'], settingsTitle);
        await until(async () => (await tab()).active, 'back on the page', 4000);
        await sleep(400);
      });
      // An open overlay that the background closed because Search opened in
      // another window, then back to this window.
      await scenario('back to a window whose overlay Search closed', 'overlay', async () => {
        await plain();
        const first = await open('overlay to be closed', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
        const other = url('autofocus');
        const created = await api(async (target) => (await chrome.windows.create({ url: target, left: 0, top: 0, width: 1280, height: 900, focused: true })).id, other);
        await until(async () => (await targets()).some(t => t.url === other && t.title.startsWith('autofocus')), 'other window loaded');
        xkeys(['Shift_L'], 'autofocus p');
        nativeClick(env, 640, 700);
        await sleep(300);
        xkeys(SEARCH_KEYS, 'autofocus p');
        await until(async () => (await searchTargets()).length === 1 && !(await adapter.seen()).window && (await targets()).some(t => t.type === 'iframe' && t.url === searchUrl), 'Search moved to the other window', 5000).catch(() => {});
        await sleep(500);
        xkeys(['Escape'], 'autofocus p');
        await sleep(300);
        await api(async (id, windowId) => { await chrome.windows.update(windowId, { focused: true }); await chrome.windows.remove(id); }, created, (await tab()).windowId);
        xkeys(['Shift_L'], await title());
        await sleep(400);
      });
      await scenario('about:blank (protected page)', 'window', async () => { await go('about:blank'); await focusPage(); });
      // A page that answers nothing must not stop Search, here or in any other tab: it
      // opens as a window, and no overlay turns up once the page recovers. Chromium only:
      // Firefox itself holds the shortcut back until the page has answered the key.
      await scenario('page frozen by a script', 'window', async () => { await plain(); await inPage(FREEZE); await sleep(200); },
        { opens: 2, after: async result => {
          await until(() => inPage('document.documentElement.dataset.thawed === "1"'), 'page recovered', FREEZE_MS + 10000);
          await sleep(500);
          if ((await adapter.seen()).overlay) { result.ok = false; result.record.lateOverlay = true; }
        } });
      await scenario('reopen over an open overlay', 'overlay', async () => {
        await plain();
        const first = await open('reopen first open', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
      });
      await scenario('reopen after Escape', 'overlay', async () => {
        await plain();
        const first = await open('reopen first open', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
        xkeys(['Escape']);
        await until(async () => !(await adapter.seen()).overlay, 'overlay closed by Escape', 3000);
        await sleep(150);
      });
      await scenario('reopen from address bar after an overlay', 'window', async () => {
        await plain();
        const first = await open('reopen first open', 'overlay');
        if (!first.ok) throw new Error(`first open failed: ${JSON.stringify(first.record)}`);
        xkeys(['Escape']);
        await until(async () => !(await adapter.seen()).overlay, 'overlay closed by Escape', 3000);
        xkeys(['Control_L', 'l'], await title());
        await sleep(300);
        if (await pageHasFocus()) throw new Error('setup: page kept focus after Ctrl+L');
      });

      // Private windows: allowed through chrome://extensions' own settings
      // API, in this throwaway profile only.
      const { targetId: manager } = await send('Target.createTarget', { url: 'chrome://extensions/' });
      await until(async () => (await evalIn(manager, 'document.readyState')) === 'complete', 'extensions page');
      await evalIn(manager, `(async () => {
        const call = (name, arg) => new Promise(resolve => chrome.developerPrivate[name](arg, resolve));
        await call('updateProfileConfiguration', { inDeveloperMode: true });
        await call('updateExtensionConfiguration', { extensionId: ${JSON.stringify(new URL(extOrigin).host)}, incognitoAccess: true });
      })()`);
      await send('Target.closeTarget', { targetId: manager });
      await sleep(1500);
      // The reloaded worker wakes on its first event; opening the private window is one.
      const { targetId: wake } = await send('Target.createTarget', { url: `${extOrigin}/options.html` });
      await until(async () => (await workers()).length > 0, 'reloaded worker', 15000);
      await send('Target.closeTarget', { targetId: wake }).catch(() => {});
      // Split mode: the normal context can open a private window but can't see it.
      const privateUrl = url('plain');
      await api(target => { chrome.windows.create({ url: target, incognito: true, left: 0, top: 0, width: 1280, height: 900, focused: true }); }, privateUrl);
      let privatePage;
      await until(async () => (privatePage = (await targets()).find(t => t.type === 'page' && t.url === privateUrl)), 'private page target');
      privateMode = true;
      // The private worker starts on its first event: one press of the shortcut.
      await until(async () => (privatePage = (await targets()).find(t => t.targetId === privatePage.targetId))?.title?.startsWith('plain'), 'private page title');
      await sleep(500);
      xkeys(SEARCH_KEYS, privatePage.title);
      await until(() => worker().then(Boolean, () => false), 'private worker', 15000);
      await until(async () => { const seen = await adapter.seen(); return seen.overlay || seen.window; }, 'private wake-up Search', 8000);
      tabId = await api(async target => (await chrome.tabs.query({ url: target }))[0].id, privateUrl);
      await scenario('private window, normal page', 'overlay', plain, { private: true });
      await scenario('private window, address bar focused', 'window', () => browserUi(['Control_L', 'l']), { private: true });
      await scenario('private window, about:blank', 'window', async () => { await go('about:blank'); await focusPage(); }, { private: true });
      await api(async id => chrome.windows.remove((await chrome.tabs.get(id)).windowId), tabId).catch(() => {});
      privateMode = false;
    },
  };
  return adapter;
}

// Real-browser checks for Merge windows, Group tabs by site, history-based sorting, opening a history
// result and Undo, against the built extension. Unit tests mock the browser APIs,
// so they cannot notice a missing manifest permission or how each browser's
// history search ranks pages.
//
// Usage, from the package root after `npm run build`:
//   node scripts/test-organize.mjs firefox|chromium
// Env: FIREFOX_BINARY and GECKODRIVER (default: browsers/ under KIROCREW_SCRATCH or
//   TMPDIR), CHROMIUM_BINARY (default: Playwright's), TABVACUUM_DIST (a different
//   build directory to test). Runs headless.
//
// Chromium's tab group access is optional and its permission dialog cannot be
// answered headless. So Chromium merges once with the build as shipped, then with
// a copy whose manifest already grants the same permission.
//
// A second, throwaway "observer" extension sets up tabs and groups and reads
// them back, so results never depend on the permissions of the build under test.
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checker, until, WORKER_READY } from './test-browser-fixtures.mjs';

const BROWSER = process.argv[2];
if (!['firefox', 'chromium'].includes(BROWSER)) throw new Error('usage: node scripts/test-organize.mjs firefox|chromium');
const dist = path.resolve(process.env.TABVACUUM_DIST || (BROWSER === 'firefox' ? 'dist/firefox' : 'dist/chrome'));
const work = await mkdtemp(path.join(tmpdir(), 'tabvacuum-organize-'));

const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!doctype html><title>Page ${req.url.replace(/[^\w/-]/g, '')}</title>`);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const observerDir = path.join(work, 'observer');
await mkdir(observerDir);
await writeFile(path.join(observerDir, 'manifest.json'), JSON.stringify({
  manifest_version: 3, name: 'Tab Vacuum test observer', version: '1.0',
  permissions: ['tabs', 'tabGroups', 'history'],
  background: BROWSER === 'firefox' ? { scripts: ['background.js'] } : { service_worker: 'background.js' },
  browser_specific_settings: { gecko: { id: 'observer@tabvacuum.test' } },
}));
await writeFile(path.join(observerDir, 'background.js'), 'globalThis.ready = true;\n');
await writeFile(path.join(observerDir, 'page.html'), '<!doctype html><title>observer</title>');

const { check, finish } = checker();
let B;
try {
  await session(dist, async () => {
    console.log(`INFO ${BROWSER} ${B.version}`);
    await visitSort();
    await reloadSort();
    await siteSort();
    await openHistoryPage();
    await mergeGroups({ allowed: BROWSER === 'firefox' });
    await undoClose();
    await undoGroup();
    await sortGroups();
    if (BROWSER === 'firefox') await groupBySite();
  });
  if (BROWSER === 'chromium') {
    const granted = path.join(work, 'granted');
    await cp(dist, granted, { recursive: true });
    const manifest = JSON.parse(await readFile(path.join(granted, 'manifest.json'), 'utf8'));
    check(manifest.optional_permissions?.includes('tabGroups'), 'tab group access can be requested');
    manifest.permissions.push('tabGroups');
    manifest.optional_permissions = manifest.optional_permissions.filter(name => name !== 'tabGroups');
    await writeFile(path.join(granted, 'manifest.json'), JSON.stringify(manifest));
    await session(granted, async () => {
      await mergeGroups({ allowed: true });
      await undoGroup();
      await sortGroups();
      await groupBySite();
    });
  }
} finally {
  server.close();
  await rm(work, { recursive: true, force: true }).catch(() => {});
}
finish({ browser: BROWSER });

async function session(build, run) {
  B = BROWSER === 'firefox' ? await firefoxAdapter(build) : await chromiumAdapter(build);
  try { await run(); } finally { await B.quit().catch(() => {}); }
}

// A homepage visited far more often than its newer subpages must sort first.
async function visitSort() {
  const home = `${base}/`;
  const rare = `${base}/rare`;
  const loads = [];
  for (let i = 0; i < 12; i++) loads.push(home, `${base}/between`);
  await B.visit([...loads, rare]);
  await B.observer(`for (const url of args) await api.tabs.create({ url, active: false });
    for (let i = 0; i < 100; i++) {
      const tabs = await api.tabs.query({});
      if (args.every(url => tabs.some(t => t.url === url && t.status === 'complete'))) return true;
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error('Tabs did not load.');`, [rare, home]);
  // The homepage tab stays open while 12 pages below it are visited, so a
  // "most recent matches" history search no longer returns the homepage.
  await B.visit(Array.from({ length: 12 }, (_, i) => `${base}/newer-${i}`));
  const visits = await B.observer(`const out = {};
    for (const url of args) out[url] = (await api.history.getVisits({ url })).length;
    return out;`, [home, rare]);
  const search = await B.observer(`const found = await api.history.search({ text: args, startTime: 0, maxResults: 10 });
    return { results: found.length, includesPage: found.some(item => item.url === args) };`, home);
  console.log(`INFO visits: homepage ${visits[home]}, rare page ${visits[rare]}; 10-result history search for the homepage: ${JSON.stringify(search)}`);
  for (const criteria of ['visitCount', 'frecency']) {
    const reply = await B.send({ command: 'sortTabs', criteria, direction: 'desc' });
    const order = await B.observer(`return (await api.tabs.query({})).sort((a, b) => a.index - b.index).map(t => t.url);`);
    const web = order.filter(url => url.startsWith(base)).map(url => url.slice(base.length));
    check(web.indexOf('/') !== -1 && web.indexOf('/') < web.indexOf('/rare'), `${criteria}: the most visited page sorts first`, { reply, web });
  }
}

// Chrome lists reloads as visits but leaves them out of visitCount. A homepage that
// newer pages push out of the text search must not gain from its reloads.
async function reloadSort() {
  const { port } = server.address();
  const reloaded = `http://reloaded.localhost:${port}/`;
  const visited = `http://visited.localhost:${port}/`;
  await B.visit([visited, reloaded, visited, reloaded, visited, `${base}/between`, visited]);
  const ids = await B.observer(`const loaded = async id => {
      for (let i = 0; i < 100; i++) {
        const t = await api.tabs.get(id);
        if (t.status === 'complete' && t.url.startsWith('http')) return;
        await new Promise(r => setTimeout(r, 50));
      }
      throw new Error('Tab did not load.');
    };
    const ids = [];
    for (const url of args) { const { id } = await api.tabs.create({ url, active: false }); await loaded(id); ids.push(id); }
    for (let i = 0; i < 8; i++) { await api.tabs.reload(ids[0]); await new Promise(r => setTimeout(r, 150)); await loaded(ids[0]); }
    return ids;`, [reloaded, visited]);
  await B.visit(Array.from({ length: 7 }, (_, i) => `${reloaded}newer-${i}`));
  const visits = await B.observer('return (await api.history.getVisits({ url: args })).map(v => v.transition);', reloaded);
  console.log(`INFO ${visits.length} visits listed for the reloaded page, ${visits.filter(t => t === 'reload').length} of them reloads`);
  const reply = await B.send({ command: 'sortTabs', criteria: 'visitCount', direction: 'desc' });
  const order = (await B.observer('return (await api.tabs.query({ currentWindow: true })).sort((a, b) => a.index - b.index).map(t => t.id);')).filter(id => ids.includes(id));
  check(order[0] === ids[1], 'visitCount: reloads do not count as visits', { reply, order, ids });
  await B.observer('await api.tabs.remove(args);', ids);
}

// Sites sort by domain, then subdomain, with tabs in title order. *.localhost
// reaches the test server without DNS.
async function siteSort() {
  const { port } = server.address();
  const at = (host, page) => `http://${host}:${port}/site/${page}`;
  const sorted = [
    at('alpha.localhost', 'c'), at('docs.beta.localhost', 'a'), at('docs.beta.localhost', 'b'),
    at('mail.beta.localhost', 'a'), at('docs.gamma.localhost', 'a'),
  ];
  await B.observer(`for (const url of args) await api.tabs.create({ url, active: false });
    for (let i = 0; i < 100; i++) {
      const tabs = await api.tabs.query({});
      if (args.every(url => tabs.some(t => t.url === url && t.status === 'complete' && t.title.startsWith('Page')))) return;
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error('Tabs did not load.');`, [3, 0, 4, 2, 1].map(i => sorted[i]));
  for (const [direction, expected] of [['asc', sorted], ['desc', [...sorted].reverse()]]) {
    const reply = await B.send({ command: 'sortTabs', criteria: 'site', direction });
    const all = await B.observer(`return (await api.tabs.query({ currentWindow: true })).sort((a, b) => a.index - b.index).map(t => t.url);`);
    const order = all.filter(url => url.includes('/site/'));
    check(JSON.stringify(order) === JSON.stringify(expected), `site ${direction}: sites stay together in title order`, { reply, order });
    const web = all.map(url => url.startsWith('http'));
    check(web.includes(false) && web.lastIndexOf(true) < web.indexOf(false), `site ${direction}: extension pages sort last`, all);
  }
}

// Sorting reorders groups and the tabs inside them, but no tab may change group.
// Firefox adds a tab to a group it is moved next to.
async function sortGroups() {
  if (!await B.observer('return Boolean(api.tabs.group);')) return;
  const layouts = [
    ['n:1', 'd:2', 'n:1', 'd:2', 'm:3', 'm:3', 's:'],
    ['z:', 'c:1', 'x:1', 'a:', 'y:2', 'b:', 'w:3', 'e:3', 'f:3', 'd:'],
    ['k:1', 'j:2', 'i:', 'h:3', 'g:', 'f:3'],
  ];
  const { port } = server.address();
  for (const [n, layout] of layouts.entries()) {
    const made = await B.observer(`const pinned = (await api.tabs.query({ currentWindow: true })).filter(t => t.pinned).length;
      const tabs = []; const groups = {};
      for (const [i, { url, key }] of args.entries()) {
        const { id } = await api.tabs.create({ url, active: false, index: pinned + i });
        tabs.push({ id, key });
      }
      for (const key of new Set(tabs.map(t => t.key).filter(Boolean))) {
        groups[key] = await api.tabs.group({ tabIds: tabs.filter(t => t.key === key).map(t => t.id) });
      }
      for (let i = 0; i < 100; i++) {
        const all = await api.tabs.query({});
        if (tabs.every(({ id }) => all.some(t => t.id === id && t.status === 'complete' && t.url.startsWith('http')))) break;
        await new Promise(r => setTimeout(r, 50));
      }
      return tabs.map(t => ({ id: t.id, groupId: t.key ? groups[t.key] : -1 }));`,
    layout.map((entry, i) => { const [name, key] = entry.split(':'); return { url: `http://${name}.localhost:${port}/sorted/${i}`, key }; }));
    const groupOf = new Map(made.map(t => [t.id, t.groupId]));
    const name = new Map(made.map((t, i) => [t.id, layout[i][0] + i]));
    for (const direction of ['asc', 'desc']) {
      const reply = await B.send({ command: 'sortTabs', criteria: 'url', direction });
      const now = (await B.observer(`return (await api.tabs.query({ currentWindow: true })).sort((a, b) => a.index - b.index).map(t => ({ id: t.id, groupId: t.groupId }));`))
        .filter(t => name.has(t.id));
      const compare = (a, b) => (direction === 'asc' ? 1 : -1) * name.get(a).localeCompare(name.get(b));
      const units = new Map();
      for (const { id, groupId } of made) {
        const key = groupId < 0 ? `tab ${id}` : groupId;
        units.set(key, [...(units.get(key) ?? []), id].sort(compare));
      }
      const expected = [...units.values()].sort((a, b) => compare(a[0], b[0])).flat();
      check(now.every(t => t.groupId === groupOf.get(t.id)) && JSON.stringify(now.map(t => t.id)) === JSON.stringify(expected),
        `sort with groups, layout ${n + 1} ${direction}: tabs in order, every tab still in its own group`,
        { reply, now: now.map(t => [name.get(t.id), t.groupId]), expected: expected.map(id => [name.get(id), groupOf.get(id)]) });
    }
    await B.observer('await api.tabs.remove(args);', made.map(t => t.id));
  }
}

// Search opens a page that is in history however many newer pages share its
// address, and still refuses one that is not. Runs the built service against
// the browser's own history.
async function openHistoryPage() {
  const site = `${base}/news/`;
  await B.observer(`await api.history.addUrl({ url: args });
    for (let i = 0; i < 1100; i++) await api.history.addUrl({ url: args + 'story-' + i });`, site);
  const activate = url => B.atv(`const { createSearchService } = await import(api.runtime.getURL('search-service.js'));
    const { id } = await api.windows.getCurrent();
    return createSearchService(api).activateHistory(args, id).then(() => 'opened', error => error.message);`, url);
  const opened = await activate(site);
  check(opened === 'opened', 'history: a page with 1,100 newer pages under its address opens', opened);
  const missing = await activate(`${site}never-visited`);
  check(/no longer in your history/.test(missing), 'history: a page that is not in history is refused', missing);
}

// Merging moves a named, colored group between windows. With tab group access it
// keeps both; without it the group survives and the result says what was lost.
async function mergeGroups({ allowed }) {
  if (!await B.observer('return Boolean(api.tabs.group && api.tabGroups);')) {
    console.log('SKIP merge: this browser has no tab groups API (Firefox before 139)');
    return;
  }
  await B.observer(`
    const win = await api.windows.create({ url: args });
    const tabs = await api.tabs.query({ windowId: win.id });
    const groupId = await api.tabs.group({ tabIds: tabs.slice(0, 2).map(t => t.id), createProperties: { windowId: win.id } });
    await api.tabGroups.update(groupId, { title: 'Work', color: 'green' });`, [`${base}/g1`, `${base}/g2`, `${base}/solo`]);
  await B.focusMain();
  const read = `return (await api.tabGroups.query({})).map(g => ({ title: g.title, color: g.color }));`;
  const before = await B.observer(read);
  const reply = await B.send({ command: 'mergeWindows' });
  const after = await B.observer(read);
  console.log(`INFO groups before ${JSON.stringify(before)}, after ${JSON.stringify(after)}, ATV sees tabGroups: ${await B.hasTabGroups()}`);
  if (allowed) {
    check(after.length === 1 && after[0].title === 'Work' && after[0].color === 'green', 'merge keeps the group name and color', { reply, after });
    check(/^Merged 2 windows \(\d+ tabs\)$/.test(reply.message), 'merge reports a plain result', reply);
  } else {
    check(after.length === 1 && /allow tab group access in Settings/.test(reply.message), 'merge without access keeps the group and says how to keep names', { reply, after });
  }
}

// Loose tabs are grouped by hostname in the given window only; pinned tabs, single
// tabs and groups under other names stay as they are. Every *.localhost name is loopback.
async function groupBySite() {
  if (!await B.observer('return Boolean(api.tabs.group && api.tabGroups);')) {
    const { error } = await B.send({ command: 'groupTabs' });
    check(/does not support tab groups/.test(error), 'group by site: refused without tab groups', error);
    return;
  }
  const page = (host, slug) => `${base.replace('127.0.0.1', host)}/${slug}`;
  const windowId = await B.observer(`
    const win = await api.windows.create({ url: args });
    const tabs = (await api.tabs.query({ windowId: win.id })).sort((a, b) => a.index - b.index);
    await api.tabs.update(tabs[0].id, { pinned: true });
    const group = async (indexes, title) => api.tabGroups.update(
      await api.tabs.group({ tabIds: indexes.map(i => tabs[i].id), createProperties: { windowId: win.id } }), { title });
    await group([6], 'Mine');
    await group([7], 'old.localhost');
    for (let i = 0; i < 100; i++) {
      if ((await api.tabs.query({ windowId: win.id })).every(t => t.status === 'complete')) return win.id;
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error('Tabs did not load.');`, [
    page('docs.localhost', 'pinned'), page('docs.localhost', '1'), page('mail.localhost', '1'), page('www.docs.localhost', '2'),
    page('solo.localhost', '1'), page('mail.localhost', '2'), page('docs.localhost', 'mine'), page('old.localhost', '1'), page('old.localhost', '2'),
  ]);
  const read = () => B.observer(`const titles = new Map((await api.tabGroups.query({ windowId: args })).map(g => [g.id, g.title]));
    return Object.fromEntries((await api.tabs.query({ windowId: args })).map(t => [new URL(t.url).hostname + new URL(t.url).pathname, titles.get(t.groupId) ?? null]));`, windowId);
  const outside = () => B.observer(`return (await api.tabs.query({})).filter(t => t.windowId !== args).map(t => [t.id, t.groupId]).sort((a, b) => a[0] - b[0]);`, windowId);
  const others = await outside();
  const expected = {
    'docs.localhost/pinned': null, 'docs.localhost/1': 'docs.localhost', 'www.docs.localhost/2': 'docs.localhost',
    'mail.localhost/1': 'mail.localhost', 'mail.localhost/2': 'mail.localhost', 'solo.localhost/1': null,
    'docs.localhost/mine': 'Mine', 'old.localhost/1': 'old.localhost', 'old.localhost/2': 'old.localhost',
  };
  const matches = found => Object.keys(found).length === 9 && Object.entries(expected).every(([key, title]) => found[key] === title);
  const reply = await B.send({ command: 'groupTabs', windowId });
  const found = await read();
  check(matches(found), 'group by site: one named group per hostname; pinned, single and grouped tabs stay', { reply, found });
  check(reply.message === 'Grouped 5 tabs by site (3 groups)', 'group by site: reports what it grouped', reply);
  const again = await B.send({ command: 'groupTabs', windowId });
  check(again.message === 'No tabs to group by site' && matches(await read()), 'group by site: running it again changes nothing', again);
  check(JSON.stringify(await outside()) === JSON.stringify(others), 'group by site: other windows are untouched');
  await B.observer('await api.windows.remove(args);', windowId);
}

// Undo puts closed tabs back in place, in their group, from each entry point.
async function undoClose() {
  const url = slug => `${base}/undo-${slug}`;
  const strip = () => B.observer(`return (await api.tabs.query({})).filter(t => (t.pendingUrl || t.url).includes('/undo-') || /undo-/.test(t.title))
    .sort((a, b) => a.index - b.index).map(t => ({ url: t.pendingUrl || t.url, group: t.groupId, active: t.active }));`);
  const settled = async (expected, label) => {
    let now;
    await until(async () => JSON.stringify((now = await strip()).map(t => t.url)) === JSON.stringify(expected.map(url)), label)
      .catch(() => {});
    check(JSON.stringify(now?.map(t => t.url)) === JSON.stringify(expected.map(url)), label, now);
    return now;
  };
  const offer = async () => (await B.send({ command: 'getCleanupCounts' })).undo;

  const grouping = await B.observer('return Boolean(api.tabs.group && api.tabGroups);');
  // Two copies to close: one inside a named group, one between ungrouped tabs.
  await B.observer(`
    const ids = [];
    for (const url of args) ids.push((await api.tabs.create({ url, active: false })).id);
    if (api.tabs.group && api.tabGroups) {
      const groupId = await api.tabs.group({ tabIds: ids.slice(1, 4) });
      await api.tabGroups.update(groupId, { title: 'Undo', color: 'red' });
    }
    for (let i = 0; i < 100; i++) {
      if ((await Promise.all(ids.map(id => api.tabs.get(id)))).every((t, i) => t.url === args[i] && t.status === 'complete')) return;
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error('Tabs did not load.');`, ['a', 'b', 'a', 'c', 'd', 'a', 'e'].map(url));
  const original = ['a', 'b', 'a', 'c', 'd', 'a', 'e'];
  const start = await settled(original, 'undo fixture is open');
  const groupId = start[1].group;

  const closed = await B.send({ command: 'closeDuplicates' });
  await settled(['a', 'b', 'c', 'd', 'e'], 'duplicates closed');
  const { id, count } = await offer() ?? {};
  check(count === 2, 'the menu offers to undo both tabs', { closed, count });
  const undone = await B.send({ command: 'undoClose', batchId: id });
  const back = await settled(original, 'undo puts every tab back where it was');
  check(undone.message === 'Reopened 2 tabs', 'undo reports the tabs it reopened', undone);
  if (grouping) check(back.map(t => t.group === groupId).join() === 'false,true,true,true,false,false,false', 'the grouped tab is back in its group', back);
  check(back.every(t => !t.active), 'undo does not switch tabs');
  check(await offer() === null, 'nothing is left to undo');

  // The notification's Undo, with the background stopped since the close.
  // Duplicate prevention is on, and must not close the reopened copies.
  await B.send({ command: 'saveSettings', settings: { preventDuplicates: true } });
  await B.send({ command: 'closeDuplicates' });
  await settled(['a', 'b', 'c', 'd', 'e'], 'duplicates closed again');
  const clicked = await B.clickUndoNotification(`undo:normal:${(await offer()).id}`);
  await settled(original, `undo from the notification${clicked.stopped ? ', after the background stopped' : ''}`);
  await new Promise(r => setTimeout(r, 2500));
  await settled(original, 'duplicate prevention keeps the reopened tabs');
  await B.send({ command: 'saveSettings', settings: { preventDuplicates: false } });
}

// A group that closed completely is rebuilt, and a pinned tab comes back pinned.
async function undoGroup() {
  await B.send({ command: 'saveSettings', settings: { skipPinned: false } });
  await B.observer(`
    await api.tabs.create({ url: args[0], active: false });
    await api.tabs.create({ url: args[1], active: false, pinned: true, index: 0 });
    const twins = [];
    for (let i = 0; i < 2; i++) twins.push((await api.tabs.create({ url: args[0], active: false })).id);
    await api.tabs.create({ url: args[1], active: false, pinned: true, index: 0 });
    if (api.tabs.group && api.tabGroups) await api.tabGroups.update(await api.tabs.group({ tabIds: twins }), { title: 'Gone', color: 'cyan' });
    for (let i = 0; i < 100; i++) {
      if ((await api.tabs.query({})).filter(t => args.includes(t.url) && t.status === 'complete').length === 5) return;
      await new Promise(r => setTimeout(r, 50));
    }
    throw new Error('Tabs did not load.');`, [`${base}/whole`, `${base}/pinned`]);
  const whole = () => B.observer(`return {
    tabs: (await api.tabs.query({})).sort((a, b) => a.index - b.index).filter(t => args.includes(t.pendingUrl || t.url)).map(t => [args.indexOf(t.pendingUrl || t.url), t.pinned, t.groupId >= 0]),
    group: (await api.tabGroups?.query({}) ?? []).filter(g => g.title !== 'Undo' && g.title !== 'Work').map(g => [g.title, g.color]) };`, [`${base}/whole`, `${base}/pinned`]);
  const full = await whole();
  await B.send({ command: 'closeDuplicates' });
  const gone = await whole();
  const undone = await B.send({ command: 'undoClose' });
  let again;
  await until(async () => JSON.stringify((again = await whole()).tabs) === JSON.stringify(full.tabs), 'tabs reopened').catch(() => {});
  check(gone.tabs.length === 2 && JSON.stringify(again.tabs) === JSON.stringify(full.tabs), 'undo restores pinned tabs and a group that closed completely', { full, gone, again });
  if (await B.hasTabGroups()) {
    check(JSON.stringify(again.group).includes('["Gone","cyan"]'), 'the rebuilt group keeps its name and color', again.group);
    check(!/allow tab group access/.test(undone.message), 'undo with access reports a plain result', undone);
  } else if (BROWSER === 'chromium') {
    check(/allow tab group access in Settings/.test(undone.message), 'undo without access says how to keep group names', undone);
  }
  await B.send({ command: 'saveSettings', settings: { skipPinned: true } });
}

async function chromiumAdapter(build) {
  const { chromium } = await import('playwright');
  const context = await chromium.launchPersistentContext(await mkdtemp(path.join(work, 'profile-')), {
    headless: true, executablePath: process.env.CHROMIUM_BINARY || chromium.executablePath(),
    // Older Chromium only runs extensions in the new headless mode.
    args: ['--headless=new', `--disable-extensions-except=${build},${observerDir}`, `--load-extension=${build},${observerDir}`],
  });
  const names = new Map();
  for (let i = 0; i < 100 && names.size < 2; i++) {
    for (const worker of context.serviceWorkers()) {
      const ready = await worker.evaluate(`globalThis.ready ? 'observer' : ${WORKER_READY} ? 'atv' : ''`).catch(() => '');
      if (ready) names.set(ready, worker);
    }
    if (names.size < 2) await new Promise(r => setTimeout(r, 100));
  }
  const page = await context.newPage();
  await page.goto(names.get('atv').url().replace('background.js', 'options.html'));
  const visitor = await context.newPage();
  return {
    version: context.browser()?.version() ?? 'unknown',
    send: message => page.evaluate(m => chrome.runtime.sendMessage(m), message),
    atv: (body, args = null) => page.evaluate(`(async (api, args) => { ${body} })(chrome, ${JSON.stringify(args)})`),
    hasTabGroups: () => page.evaluate(() => Boolean(chrome.tabGroups)),
    observer: (body, args = null) => names.get('observer').evaluate(
      `(async (api, args) => { ${body} })(chrome, ${JSON.stringify(args)})`),
    visit: async urls => { for (const url of urls) await visitor.goto(url); },
    focusMain: () => page.bringToFront(),
    // Chromium has no native banner to press here, so the browser's own event
    // object delivers the press to the extension's listener.
    clickUndoNotification: async id => {
      await names.get('atv').evaluate(async name => {
        if (!(name in await chrome.notifications.getAll())) throw new Error('No undo notification');
        chrome.notifications.onButtonClicked.dispatch(name, 0);
      }, id);
      return { stopped: false };
    },
    quit: () => context.close(),
  };
}

async function firefoxAdapter(build) {
  const { Builder } = await import('selenium-webdriver');
  const firefox = (await import('selenium-webdriver/firefox.js')).default;
  const browsers = path.join(process.env.KIROCREW_SCRATCH || process.env.TMPDIR || '', 'browsers');
  const binary = process.env.FIREFOX_BINARY || path.join(browsers, 'firefox/firefox');
  const driverPath = process.env.GECKODRIVER || path.join(browsers, 'geckodriver');
  const ids = { 'tabvacuum@adlio': 'a3906219-0180-4fa2-a2d8-a90270e6e501', 'observer@tabvacuum.test': 'a3906219-0180-4fa2-a2d8-a90270e6e502' };
  const options = new firefox.Options().setBinary(binary).addArguments('-headless')
    .setPreference('browser.startup.homepage_override.mstone', 'ignore')
    .setPreference('extensions.webextensions.uuids', JSON.stringify(ids));
  const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options)
    .setFirefoxService(new firefox.ServiceBuilder(driverPath).addArguments('--allow-system-access')).build();
  await driver.manage().setTimeouts({ script: 60_000 });
  await driver.installAddon(build, true);
  await driver.installAddon(observerDir, true);
  // WebDriver may not navigate to extension pages, so the browser itself opens them.
  const open = async url => {
    const known = new Set(await driver.getAllWindowHandles());
    await driver.setContext('chrome');
    await driver.executeScript(`gBrowser.selectedTab = gBrowser.addTrustedTab(arguments[0]);`, url);
    await driver.setContext('content');
    let handle;
    await until(async () => (handle = (await driver.getAllWindowHandles()).find(h => !known.has(h))), `opened ${url}`);
    await driver.switchTo().window(handle);
    await until(async () => (await driver.getCurrentUrl()) === url && await driver.executeScript('return document.readyState') === 'complete', `loaded ${url}`);
    return handle;
  };
  const visitor = await driver.getWindowHandle();
  const main = await open(`moz-extension://${ids['tabvacuum@adlio']}/options.html`);
  const observer = await open(`moz-extension://${ids['observer@tabvacuum.test']}/page.html`);
  // Results cross as JSON, so page objects never need structured access here.
  const run = async (handle, body, args) => {
    await driver.switchTo().window(handle);
    const reply = await driver.executeAsyncScript(`const done = arguments[arguments.length - 1];
      const api = window.wrappedJSObject?.browser ?? browser; const args = JSON.parse(arguments[0]);
      (async () => { ${body} })().then(v => done(JSON.stringify({ value: v ?? null })), e => done(JSON.stringify({ error: String(e) })));`, JSON.stringify(args ?? null));
    const { value, error } = JSON.parse(reply);
    if (error) throw new Error(error);
    return value;
  };
  return {
    version: (await driver.getCapabilities()).get('browserVersion'),
    send: message => run(main, 'return await api.runtime.sendMessage(args);', message),
    atv: (body, args) => run(main, body, args),
    hasTabGroups: () => run(main, 'return Boolean(api.tabGroups);'),
    observer: (body, args) => run(observer, body, args),
    visit: async urls => { await driver.switchTo().window(visitor); for (const url of urls) await driver.get(url); },
    // Headless Firefox shows no notification to click, so this sends the event a
    // click produces, after stopping the event page. Before Firefox 135 a click
    // does not wake a stopped page (bug 1932263), so there it is left running.
    clickUndoNotification: async id => {
      const wakes = parseInt((await driver.getCapabilities()).get('browserVersion'), 10) >= 135;
      await driver.setContext('chrome');
      try {
        const error = await driver.executeAsyncScript(`const done = arguments[arguments.length - 1];
          (async (id, stop) => {
            const { extension } = WebExtensionPolicy.getByID('tabvacuum@adlio');
            if (stop) {
              await extension.terminateBackground();
              if (extension.backgroundState !== 'stopped') throw new Error('Background is ' + extension.backgroundState);
            }
            extension.apiManager.getAPI('notifications', extension).notificationsMap.emit('clicked', id);
          })(arguments[0], arguments[1]).then(() => done(null), e => done(String(e)));`, id, wakes);
        if (error) throw new Error(error);
      } finally { await driver.setContext('content'); }
      return { stopped: wakes };
    },
    focusMain: () => run(observer, `const t = await api.tabs.getCurrent(); await api.windows.update(t.windowId, { focused: true });`),
    quit: () => driver.quit(),
  };
}

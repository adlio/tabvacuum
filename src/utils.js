// utils.js — Shared browser-independent helpers and constants.

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export const CONTENT_ORIGINS = Object.freeze(['http://*/*', 'https://*/*']);
export const BOOKMARK_PERMISSION = Object.freeze({ permissions: ['bookmarks'] });

export const TAB_GROUP_PERMISSION = Object.freeze({ permissions: ['tabGroups'] });
export const GROUP_ACCESS_HINT = 'Tab group names and colors were not kept. To keep them next time, allow tab group access in Settings > Tab Search.';

export const hasOptionalTabGroups = api =>
  Boolean(api?.runtime?.getManifest?.()?.optional_permissions?.includes('tabGroups'));

export const lacksGroupAccess = api => !api?.tabGroups && hasOptionalTabGroups(api);

/** False only in browsers without tab groups (Firefox before 139). Chrome may still need to ask for access. */
export const supportsTabGroups = api =>
  typeof api?.tabs?.group === 'function' && (Boolean(api.tabGroups) || hasOptionalTabGroups(api));

/**
 * Session-scoped key/value store split by privacy mode.
 *
 * Normal mode uses `storage.session`.
 * Private mode uses the Cache API in Chrome split-incognito workers (where
 * `storage.session` is shared with the normal worker and outlives incognito)
 * and `storage.session` in Firefox (where a single background serves both
 * contexts and clears private data when the last private window closes).
 */
export function createSessionStore(api, {
  namespace,
  normalKey,
  privateKey,
  caches = globalThis.caches,
}) {
  const split = api.runtime.getManifest?.()?.incognito === 'split';
  const sessionEntry = key => ({
    read: async () => (await api.storage.session.get(key))?.[key],
    write: value => (value === undefined ? api.storage.session.remove(key) : api.storage.session.set({ [key]: value })),
    clear: () => api.storage.session.remove(key),
  });
  const cacheEntry = () => {
    const url = `https://${namespace}.invalid/${privateKey}`;
    const open = () => caches.open(namespace);
    const remove = async cache => {
      if (typeof cache.delete === 'function') await cache.delete(url);
      else await cache.put(url, new Response(JSON.stringify(null)));
    };
    return {
      read: async () => {
        const res = await (await open()).match(url);
        if (!res) return undefined;
        const parsed = await res.json();
        return parsed === null ? undefined : parsed;
      },
      write: async value => {
        const cache = await open();
        if (value === undefined) await remove(cache);
        else await cache.put(url, new Response(JSON.stringify(value)));
      },
      clear: async () => remove(await open()),
    };
  };
  const normal = sessionEntry(normalKey);
  const priv = split && caches ? cacheEntry() : sessionEntry(privateKey);
  const of = isPrivate => (isPrivate ? priv : normal);
  return {
    split,
    read: isPrivate => of(isPrivate).read(),
    write: (isPrivate, value) => of(isPrivate).write(value),
    clear: isPrivate => of(isPrivate).clear(),
    /** Firefox (non-split): runs `onEmpty` when the last private window closes. */
    onPrivateSessionEnd(onEmpty) {
      if (split) return;
      api.windows?.onRemoved?.addListener?.(() => {
        Promise.resolve(api.windows.getAll?.())
          .then(windows => {
            if (Array.isArray(windows) && !windows.some(w => Boolean(w.incognito))) {
              return onEmpty();
            }
          })
          .catch(() => {});
      });
    },
  };
}

export const errorText = err => String(err?.message ?? err ?? 'Unknown error');

export const isWebUrl = url => typeof url === 'string' && /^https?:\/\//i.test(url);

/** True when `url` is `pageUrl` itself, optionally followed by a query or fragment. */
export function isExtensionPageUrl(url, pageUrl) {
  if (typeof url !== 'string' || !url.startsWith(pageUrl)) return false;
  const next = url[pageUrl.length];
  return next === undefined || next === '?' || next === '#';
}

/** Runs async functions one at a time, in call order. A failure does not block later calls. */
export function serial() {
  let tail = Promise.resolve();
  return fn => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}

/** Runs fn over items with at most `limit` in flight; stops starting work once `signal` aborts. */
export async function mapLimit(items, limit, fn, signal) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length && !signal?.aborted) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Rejects after ms; the timer is always cleared. */
export function withTimeout(promise, ms, schedule = setTimeout, cancel = clearTimeout) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = schedule(() => reject(new Error('Timed out.')), ms); });
  return Promise.race([promise, timeout]).finally(() => cancel(timer));
}

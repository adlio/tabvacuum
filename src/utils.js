// utils.js — Shared browser-independent helpers and constants.

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

export const CONTENT_ORIGINS = Object.freeze(['http://*/*', 'https://*/*']);
export const BOOKMARK_PERMISSION = Object.freeze({ permissions: ['bookmarks'] });

export const TAB_GROUP_PERMISSION = Object.freeze({ permissions: ['tabGroups'] });
export const GROUP_ACCESS_HINT = 'Tab group names and colors were not kept. To keep them next time, allow tab group access in Settings > Tab Search.';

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

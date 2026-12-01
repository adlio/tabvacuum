// ESM background namespace helper.
// Extension HTML pages load browser-polyfill.js directly via <script>.
// Chrome's MV3 ES-module service worker cannot use importScripts, and
// Chrome 127+ exposes Promise-returning chrome.* APIs natively, so aliasing
// globalThis.browser = chrome keeps background modules browser.*-uniform.
// Firefox provides native browser.* globally.
if (typeof browser === 'undefined') {
  globalThis.browser = chrome;
}

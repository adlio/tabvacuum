// Gives every context a browser.* namespace. Firefox and recent Chrome provide
// one; older Chrome has only chrome.*, which returns promises in every version
// the manifest supports. Extension pages load this as a plain script before their
// modules, and background.js imports it first, so it must work as both.
if (typeof browser === 'undefined') {
  globalThis.browser = chrome;
}

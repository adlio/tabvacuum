// Pure rules for releases, shared by release-check.mjs and new-permissions.mjs.

const PERMISSION_KEYS = ['permissions', 'optional_permissions', 'host_permissions', 'optional_host_permissions'];
export const STORE_SECRETS = [
  'WEB_EXT_API_KEY', 'WEB_EXT_API_SECRET',
  'CHROME_EXTENSION_ID', 'CHROME_PUBLISHER_ID', 'CHROME_CLIENT_ID', 'CHROME_CLIENT_SECRET', 'CHROME_REFRESH_TOKEN',
];

/** Permissions, required or optional, that the last release did not list anywhere. */
export function newPermissions(before, after) {
  const all = manifest => PERMISSION_KEYS.flatMap(key => manifest?.[key] ?? []);
  const known = new Set(all(before));
  return [...new Set(all(after))].filter(name => !known.has(name));
}

/** What Aaron has to do for new permissions, as Markdown; empty when there are none. */
export function permissionNotice(names, since) {
  if (!names.length) return '';
  const list = names.map(name => `\`${name}\``).join(', ');
  return `**Chrome will ask for a privacy justification.** New since ${since}: ${list}.\n\n` +
    'The dashboard can only take it once this version is uploaded, so expect the "Publish to Chrome" job of the release to fail. Then:\n\n' +
    '1. Open the [Chrome developer dashboard](https://chrome.google.com/webstore/devconsole), choose the extension, and open **Privacy practices**.\n' +
    '2. Explain why each new permission is needed, and save the draft.\n' +
    '3. In the release run on GitHub, choose **Re-run jobs > Re-run failed jobs**.';
}

/** Reasons this commit cannot be released; empty when it can. */
export function releaseProblems({ version, lockVersion, changelog, ref, onMain, head, tagCommit, env }) {
  const tag = `v${version}`;
  const problems = [];
  if (!/^\d+(\.\d+){1,3}$/.test(version)) problems.push(`package.json has version "${version}", which the stores do not accept.`);
  if (lockVersion !== version) problems.push(`package-lock.json has version ${lockVersion}, but package.json has ${version}.`);
  if (!changelog.split('\n').some(line => line.startsWith(`## [${version}]`))) problems.push(`CHANGELOG.md has no section for ${version}.`);
  if (ref.startsWith('refs/tags/')) {
    if (ref !== `refs/tags/${tag}`) problems.push(`The tag is ${ref.slice('refs/tags/'.length)}, but package.json has version ${version}.`);
  } else if (ref !== 'refs/heads/main') problems.push('Run this workflow from main.');
  if (!onMain) problems.push('This commit is not on main.');
  if (tagCommit && tagCommit !== head) problems.push(`${tag} already exists on another commit. Merge a release PR with a new version first.`);
  const missing = STORE_SECRETS.filter(name => !env[name]);
  if (missing.length) problems.push(`Missing repository secrets: ${missing.join(', ')}.`);
  return problems;
}

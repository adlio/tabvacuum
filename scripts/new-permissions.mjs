// Prints what Chrome will ask for when this version lists permissions that the
// last released version did not. Prints nothing when there are none.
//
// Usage: node scripts/new-permissions.mjs   (needs the repository's tags)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { newPermissions, permissionNotice } from './release-rules.mjs';

const MANIFEST = 'src/manifest.chrome.json';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

// During a release this commit may already carry its own tag; compare with the one before.
const tagsHere = new Set(git('tag', '--points-at', 'HEAD').split('\n'));
const last = git('tag', '--list', 'v*', '--sort=-version:refname', '--merged', 'HEAD').split('\n').find(tag => tag && !tagsHere.has(tag));
if (last) {
  const before = JSON.parse(git('show', `${last}:${MANIFEST}`));
  const notice = permissionNotice(newPermissions(before, JSON.parse(readFileSync(MANIFEST, 'utf8'))), last);
  if (notice) console.log(notice);
}

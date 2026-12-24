import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { STORE_SECRETS, newPermissions, permissionNotice, releaseProblems } from '../scripts/release-rules.mjs';

const ready = (over = {}) => ({
  version: '1.2.3', lockVersion: '1.2.3', changelog: '# Changelog\n\n## [1.2.3] - 2027-01-01\n', ref: 'refs/heads/main',
  onMain: true, head: 'abc', tagCommit: null, env: Object.fromEntries(STORE_SECRETS.map(name => [name, 'x'])), ...over,
});

describe('release check', () => {
  it('accepts main without a tag, the matching tag, and a tag already on this commit', () => {
    expect(releaseProblems(ready())).toEqual([]);
    expect(releaseProblems(ready({ ref: 'refs/tags/v1.2.3', tagCommit: 'abc' }))).toEqual([]);
    expect(releaseProblems(ready({ tagCommit: 'abc' }))).toEqual([]);
  });

  it.each([
    ['a tag for another version', { ref: 'refs/tags/v1.2.4' }, /The tag is v1\.2\.4/],
    ['another branch', { ref: 'refs/heads/feature' }, /from main/],
    ['a commit that is not on main', { onMain: false }, /not on main/],
    ['a version that is already released', { tagCommit: 'old' }, /already exists/],
    ['a lockfile left behind', { lockVersion: '1.2.2' }, /package-lock/],
    ['no changelog section', { changelog: '## [1.2.30]\nSee [1.2.3]' }, /CHANGELOG/],
    ['a version the stores refuse', { version: '1.2.3-beta', lockVersion: '1.2.3-beta', changelog: '## [1.2.3-beta]' }, /do not accept/],
    ['a missing secret', { env: { ...ready().env, CHROME_PUBLISHER_ID: '' } }, /secrets: CHROME_PUBLISHER_ID\./],
  ])('refuses %s', (_, over, message) => {
    const problems = releaseProblems(ready(over));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(message);
  });

  it('checks every secret the release workflow uses', () => {
    const workflow = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
    const used = [...workflow.matchAll(/secrets\.(\w+)/g)].map(match => match[1]);
    expect([...new Set(used)].sort()).toEqual([...STORE_SECRETS].sort());
  });
});

describe('new permission notice', () => {
  const before = { permissions: ['tabs'], optional_permissions: ['bookmarks'] };

  it('names permissions the last release did not list anywhere', () => {
    expect(newPermissions(before, { permissions: ['tabs', 'bookmarks'], optional_permissions: ['tabGroups'],
      optional_host_permissions: ['https://*/*'] })).toEqual(['tabGroups', 'https://*/*']);
    expect(newPermissions(before, { permissions: ['tabs'] })).toEqual([]);
  });

  it('says what to do, and stays silent when nothing is new', () => {
    expect(permissionNotice([], 'v1.0.0')).toBe('');
    expect(permissionNotice(['tabGroups'], 'v1.0.0')).toMatch(/New since v1\.0\.0: `tabGroups`[\s\S]*Privacy practices[\s\S]*Re-run failed jobs/);
  });
});

// First step of the release workflow: stops a release that could not finish,
// before anything is tagged or published. Signs in to the Chrome Web Store
// read-only, so a wrong publisher ID or an expired token is caught here too.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import chromeWebstoreUpload from 'chrome-webstore-upload';
import { releaseProblems } from './release-rules.mjs';

const { env } = process;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const attempt = run => { try { return run(); } catch { return null; } };
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));

const problems = releaseProblems({
  version,
  lockVersion: lock.version,
  changelog: readFileSync('CHANGELOG.md', 'utf8'),
  ref: env.GITHUB_REF ?? '',
  head: git('rev-parse', 'HEAD'),
  onMain: attempt(() => git('merge-base', '--is-ancestor', 'HEAD', 'origin/main')) !== null,
  tagCommit: attempt(() => git('rev-parse', '--verify', '--quiet', `refs/tags/v${version}^{commit}`)),
  env,
});

if (!problems.length) {
  try {
    const status = await chromeWebstoreUpload({
      extensionId: env.CHROME_EXTENSION_ID,
      publisherId: env.CHROME_PUBLISHER_ID,
      clientId: env.CHROME_CLIENT_ID,
      clientSecret: env.CHROME_CLIENT_SECRET,
      refreshToken: env.CHROME_REFRESH_TOKEN,
    }).get();
    const submitted = status.submittedItemRevisionStatus?.state;
    console.log(`Chrome Web Store: published ${status.publishedItemRevisionStatus?.state ?? 'none'}, submitted ${submitted ?? 'none'}`);
    if (submitted === 'PENDING_REVIEW') console.log('::warning::The last Chrome version is still in review. Chrome may refuse this upload until that review ends.');
  } catch (error) {
    problems.push(`The Chrome Web Store refused the sign-in check: ${error.message}. Check CHROME_PUBLISHER_ID and the other CHROME_ secrets.`);
  }
}

for (const problem of problems) console.log(`::error::${problem}`);
if (problems.length) process.exit(1);
if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `version=${version}\ntag=v${version}\n`);
console.log(`Ready to release ${version}.`);

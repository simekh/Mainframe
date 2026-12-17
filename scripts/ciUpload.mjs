// CI's last step for an installer (.github/workflows/release.yml): checks the files against their update feed and,
// on a release tag, uploads both to the tag's draft release. A missing or misnamed file fails a branch run too.
//   node scripts/ciUpload.mjs <feed.yml> <files…>
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { feedFilesMissing } from './release.mjs';

/** Why `files` can't go up with their feed, or null: the feed names a file not among them, and the app's update request would 404 on it. */
export function feedProblem(feedPath, feed, files) {
  const unlisted = feedFilesMissing(feed, files.map((file) => basename(file)));
  return unlisted.length ? `${feedPath} names ${unlisted.join(', ')}, which is not among: ${files.join(' ')}` : null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hasRelease = (tag) => spawnSync('gh', ['release', 'view', tag], { stdio: 'ignore' }).status === 0;

async function main() {
  const [feed, ...files] = process.argv.slice(2);
  const absent = [feed, ...files].filter((file) => !file || !existsSync(file));
  if (absent.length || !files.length) throw new Error(`Not found: ${absent.join(', ') || 'the files'}.`);
  const problem = feedProblem(feed, readFileSync(feed, 'utf8'), files);
  if (problem) throw new Error(problem);
  for (const file of [...files, feed]) console.log(`${statSync(file).size}\t${file}`);
  if (process.env.GITHUB_REF_TYPE !== 'tag') return;

  // npm run release creates the tag's draft release just after pushing the tag: give it up to 10 minutes.
  const tag = process.env.GITHUB_REF_NAME;
  for (let tries = 1; !hasRelease(tag); tries++) {
    if (tries === 40) {
      throw new Error(`There is no release for ${tag} after 10 minutes. Create its draft (gh release create ${tag} --draft --verify-tag), then re-run this job.`);
    }
    await sleep(15_000);
  }
  if (spawnSync('gh', ['release', 'upload', tag, ...files, feed, '--clobber'], { stdio: 'inherit' }).status !== 0) {
    throw new Error(`The upload to ${tag} failed.`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

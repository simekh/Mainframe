// `node scripts/rerunDropped.mjs <run id>`: GitHub cancels a job that has waited 15 minutes for one of its runners,
// which turns the run red though nothing failed, mostly on macOS. This re-runs such a run's cancelled jobs, up to
// MAX_RERUNS times, waiting for each re-run to end. A run where anything else went wrong, or that a newer one of its
// branch has replaced, is left as it is.
// .github/workflows/rerun-dropped.yml runs it after each red Tests run. It needs gh, and GH_REPO outside a clone.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { redJobs } from './release.mjs';

const MAX_RERUNS = 5;
const POLL_MS = 30_000;
const MAX_FAILED_READS = 10;

/** Whether the red `jobs`, each with its annotations' `messages`, are all ones GitHub never found a runner for. */
export function onlyDropped(jobs) {
  const red = redJobs(jobs);
  return red.length > 0 && red.every((job) => job.messages.some((message) => message.includes('was not acquired by Runner')));
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reads from GitHub's API, over again when a read fails: nothing else would take up the re-runs this script gives up on. */
async function api(path) {
  for (let failed = 1; ; failed++) {
    try {
      return JSON.parse(gh('api', `repos/{owner}/{repo}/${path}`));
    } catch (error) {
      if (failed === MAX_FAILED_READS) throw error;
      await sleep(POLL_MS);
    }
  }
}

/** The latest attempt's jobs. Only a cancelled one's annotations are read: a job that got no runner ends as cancelled. */
async function jobsOf(runId) {
  const { jobs } = await api(`actions/runs/${runId}/jobs?per_page=100`);
  const annotations = ({ id, conclusion }) => (conclusion === 'cancelled' ? api(`check-runs/${id}/annotations`) : []);
  return Promise.all(jobs.map(async (job) => ({ conclusion: job.conclusion, messages: (await annotations(job)).map((a) => a.message) })));
}

/** Whether a newer run of the same workflow, branch and event exists: a re-run could cancel it, as they share a concurrency group. */
async function replaced({ id, workflow_id, head_branch, event }) {
  const query = `branch=${encodeURIComponent(head_branch)}&event=${event}&per_page=1`;
  const [newest] = (await api(`actions/workflows/${workflow_id}/runs?${query}`)).workflow_runs;
  return newest.id !== id;
}

async function main() {
  const runId = process.argv[2];
  if (!/^\d+$/.test(runId ?? '')) throw new Error('Usage: node scripts/rerunDropped.mjs <run id>');
  let run = await api(`actions/runs/${runId}`);
  for (let reruns = 0; onlyDropped(await jobsOf(runId)); reruns++) {
    if (await replaced(run)) return console.log(`A newer run has replaced run ${runId}: not re-run.`);
    if (reruns === MAX_RERUNS) throw new Error(`Some jobs still got no runner after ${MAX_RERUNS} re-runs. Try later: gh run rerun ${runId} --failed`);
    console.log(`Some jobs got no runner: re-run ${reruns + 1} of ${MAX_RERUNS}.`);
    gh('run', 'rerun', runId, '--failed');
    do {
      await sleep(POLL_MS);
      run = await api(`actions/runs/${runId}`);
    } while (run.status !== 'completed');
  }
  console.log(`Run ${runId} has no jobs to re-run: ${run.conclusion}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

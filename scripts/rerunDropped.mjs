// `node scripts/rerunDropped.mjs <run id>`: GitHub cancels a job that has waited 15 minutes for one of its runners,
// which turns the run red though nothing failed, mostly on macOS. This re-runs such a run's cancelled jobs, up to
// MAX_RERUNS times, waiting for each re-run to end. A run where anything else went wrong is left as it is.
// .github/workflows/rerun-dropped.yml runs it after each red Tests run. It needs gh, and GH_REPO outside a clone.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAX_RERUNS = 5;
const POLL_MS = 30_000;

/** Whether the red `jobs`, each with its annotations' `messages`, are all ones GitHub never found a runner for. */
export function onlyDropped(jobs) {
  const red = jobs.filter((job) => !['success', 'skipped'].includes(job.conclusion));
  return red.length > 0 && red.every((job) => job.messages.some((message) => message.includes('was not acquired by Runner')));
}

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const api = (path) => JSON.parse(gh('api', `repos/{owner}/{repo}/${path}`));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The latest attempt's jobs. Only a cancelled one's annotations are read: a job that got no runner ends as cancelled. */
const jobsOf = (runId) =>
  api(`actions/runs/${runId}/jobs?per_page=100`).jobs.map(({ id, name, conclusion }) => ({
    name,
    conclusion,
    messages: conclusion === 'cancelled' ? api(`check-runs/${id}/annotations`).map((annotation) => annotation.message) : [],
  }));

async function main() {
  const runId = process.argv[2];
  if (!/^\d+$/.test(runId ?? '')) throw new Error('Usage: node scripts/rerunDropped.mjs <run id>');
  for (let reruns = 0; onlyDropped(jobsOf(runId)); reruns++) {
    if (reruns === MAX_RERUNS) throw new Error(`Some jobs still got no runner after ${MAX_RERUNS} re-runs. Try later: gh run rerun ${runId} --failed`);
    console.log(`Some jobs got no runner: re-run ${reruns + 1} of ${MAX_RERUNS}.`);
    gh('run', 'rerun', runId, '--failed');
    do await sleep(POLL_MS);
    while (api(`actions/runs/${runId}`).status !== 'completed');
  }
  console.log(`Run ${runId} has no jobs to re-run: ${api(`actions/runs/${runId}`).conclusion}.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

// The status line Mainframe gives a Claude Code session whose user has none of their own (see claudeStatusLine.ts).
// Parts split by │: a context bar with tokens used of the auto-compact window, model, effort, git branch (● when there
// are uncommitted changes), whether the prompt cache is still warm (and for how long), 5-hour usage and when it resets,
// 7-day usage. Runs locally on the JSON Claude Code sends on stdin; uses no tokens.
const { execFileSync } = require('child_process');

const colour = (code, text) => `\x1b[${code}m${text}\x1b[0m`;
const CELLS = 12;
const thousands = (tokens) => Math.round(tokens / 1000);

// used_percentage counts against the auto-compact window, which the JSON doesn't name, and comes as a whole number.
// So the window is worked back from it, to the nearest 50K, and only from 10% up, where that is close enough.
function context(window) {
  const tokens = window?.total_input_tokens;
  const percent = window?.used_percentage;
  if (!tokens || typeof percent !== 'number') return null;
  const filled = Math.min(CELLS, Math.round((percent / 100) * CELLS));
  const bar = '█'.repeat(filled) + '░'.repeat(CELLS - filled);
  const size = percent >= 10 ? `/${thousands(Math.round((tokens * 100) / percent / 50_000) * 50_000)}` : '';
  return colour(percent >= 80 ? 31 : percent >= 50 ? 33 : 32, `${bar} ${thousands(tokens)}${size}K`);
}

function branch(workspace) {
  if (!workspace?.current_dir) return null;
  let status;
  try {
    status = execFileSync('git', ['--no-optional-locks', '-C', workspace.current_dir, 'status', '--porcelain', '--branch'], {
      encoding: 'utf8',
      timeout: 1000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
  const [head, ...changes] = status.trimEnd().split('\n');
  const name = workspace.git_worktree ?? head.replace(/^## (No commits yet on )?/, '').split('...')[0];
  return changes.length ? `${name} ●` : name;
}

function clock(epochSeconds) {
  const at = new Date(epochSeconds * 1000);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

let raw = '';
process.stdin.on('data', (chunk) => (raw += chunk)).on('end', () => {
  let s;
  try {
    s = JSON.parse(raw);
  } catch {
    return;
  }
  const parts = [context(s.context_window), s.model?.display_name, s.effort?.level, branch(s.workspace)];
  const cache = s.prompt_cache;
  if (cache) {
    const minutesLeft = cache.warm && cache.expires_at ? Math.floor((cache.expires_at * 1000 - Date.now()) / 60_000) : -1;
    parts.push(minutesLeft >= 0 ? `cache ${minutesLeft}m` : 'cache cold');
  }
  const fiveHour = s.rate_limits?.five_hour;
  if (typeof fiveHour?.used_percentage === 'number') {
    parts.push(`5h ${Math.round(fiveHour.used_percentage)}%${fiveHour.resets_at ? ` ↻ ${clock(fiveHour.resets_at)}` : ''}`);
  }
  const sevenDay = s.rate_limits?.seven_day?.used_percentage;
  if (typeof sevenDay === 'number') parts.push(`7d ${Math.round(sevenDay)}%`);
  process.stdout.write(parts.filter(Boolean).join(' │ '));
});

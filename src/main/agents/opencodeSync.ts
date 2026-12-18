import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelChoices, SyncModel } from '../../shared/types';
import { syncPrompt, type SyncStep } from '../todo/syncRun';
import { parseSyncAnswer, SYNC_ANSWER_JSON, type SyncAnswer } from '../todo/todoSchema';
import type { Instructions, NamingAdapter, SyncAdapter, SyncWords } from './agent';
import type { runOpencode } from './opencode';

export type Rule = { action: string; resource: '*'; effect: 'allow' | 'deny' | 'ask' };

const rule = (action: string, effect: Rule['effect']): Rule => ({ action, resource: '*', effect });

/**
 * Discover sees every tool by name but may call none: a `run` refuses every `ask` (it can't ask anyone), and the
 * built-in tools that act are denied by name too, in case one runs without asking. Read may call the confirmed tools
 * alone; a denied tool is not even offered.
 */
export function syncRules(step: SyncStep, tools: string[]): Rule[] {
  if (step.kind === 'discover') {
    return [rule('*', 'ask'), ...['execute', 'shell', 'write', 'edit', 'subagent', 'webfetch', 'opencode_*'].map((a) => rule(a, 'deny'))];
  }
  return [rule('*', 'deny'), ...tools.map((t) => rule(t, 'allow'))];
}

/** The run's OPENCODE_CONFIG_CONTENT. The rules sit under the run's agent as well, since an agent's own rules come last. */
export function syncConfig(step: SyncStep, tools: string[], instructionsFile: string | null): string {
  const permissions = syncRules(step, tools);
  return JSON.stringify({
    permissions,
    agents: { 'mainframe-sync': { mode: 'primary', steps: 12, permissions }, title: { disabled: true } },
    ...(instructionsFile && { instructions: [instructionsFile] }),
  });
}

/** The project's instructions file: the run has the project's config off, so it is handed by path. */
export function instructionsFileOf(projectDir: string): string | null {
  return ['AGENTS.md', 'CLAUDE.md'].map((f) => join(projectDir, f)).find((f) => existsSync(f)) ?? null;
}

/** A connector's tool, `<server>_<tool>`: OpenCode's own are unprefixed, `opencode_…` or `experimental_…`. */
const isOpencodeToolName = (name: string): boolean => /^(?!opencode_|experimental_)[A-Za-z0-9-]+_[A-Za-z0-9_-]+$/.test(name);

type Event = { type?: string; sessionID?: string; error?: { message?: string; type?: string }; part?: Record<string, unknown> };

/** The JSON objects among a run's output lines; any other line is skipped. */
export function jsonLines<T extends object>(stdout: string): T[] {
  return stdout.split('\n').flatMap((line) => {
    try {
      const e: unknown = JSON.parse(line);
      return typeof e === 'object' && e !== null ? [e as T] : [];
    } catch {
      return [];
    }
  });
}

/** Why a run failed; undefined when it didn't. */
function failureOf(all: Event[]): string | undefined {
  const failed = all.find((e) => e.type === 'error');
  return failed && (failed.error?.message ?? failed.error?.type ?? 'unknown error');
}

/** The text of the message the run stopped on; undefined when none stopped. */
function stoppedText(all: Event[]): string | undefined {
  const stopped = all.findLast((e) => e.type === 'step_finish' && e.part?.reason === 'stop')?.part?.messageID;
  if (stopped === undefined) return undefined;
  return all
    .filter((e) => e.type === 'text' && e.part?.messageID === stopped)
    .map((e) => String(e.part?.text ?? ''))
    .join('')
    .trim();
}

/** Deletes the session a run in `cwd` saved, by the id in what it printed. Never throws. */
function deleteRunSession(run: typeof runOpencode, o: { bin: string; cwd: string; env: Record<string, string>; stdout: string }): void {
  const id = jsonLines<Event>(o.stdout).find((e) => typeof e.sessionID === 'string')?.sessionID;
  if (id === undefined) return;
  // `session delete` takes its folder from PWD, as `run` does.
  run([o.bin, '--standalone', 'session', 'delete', id], { cwd: o.cwd, env: { ...o.env, PWD: o.cwd, OPENCODE_DISABLE_PROJECT_CONFIG: '1' } }).catch(() => {});
}

/**
 * The run's answer from its JSON events: the text of the message that stopped, checked against SYNC_ANSWER. A run
 * that failed, or that completed a tool outside `tools`, has no answer. Throws an Error whose message is for the panel.
 */
export function readOpencodeAnswer(stdout: string, tools: string[]): SyncAnswer {
  const all = jsonLines<Event>(stdout);
  const failure = failureOf(all);
  if (failure !== undefined) throw new Error(`The sync run failed: ${failure}`);
  for (const e of all) {
    const tool = e.part?.tool;
    const status = (e.part?.state as { status?: string } | undefined)?.status;
    if (e.type === 'tool_use' && status === 'completed' && !tools.includes(String(tool))) {
      throw new Error(`The sync used a tool that wasn't allowed: ${String(tool)}`);
    }
  }
  const text = stoppedText(all);
  if (text === undefined) throw new Error('The sync run ended without an answer');
  const unfenced = /^```[A-Za-z]*\n([\s\S]*)\n```$/.exec(text)?.[1] ?? text;
  let printed: unknown;
  try {
    printed = JSON.parse(unfenced);
  } catch {
    throw new Error("The sync run's answer wasn't JSON");
  }
  return parseSyncAnswer(printed);
}

/** The empty folder the run starts in, so that no project's config or instructions are read from where it runs. */
const runDirOf = (dir: string) => join(dir, 'opencode-run');

type Cost = { tier?: unknown; input: number; output: number };
type ListedModel = { id: string; providerID: string; name: string; status: string; enabled?: boolean; cost?: Cost[]; variants?: { id: string }[] };

/** The price of the base tier: the entry without a `tier`, else the first. */
function priceOf(cost: Cost[] = []): SyncModel['price'] {
  const base = cost.find((c) => c.tier === undefined) ?? cost[0];
  return base ? { input: base.input, output: base.output } : null;
}

const byPrice = (a: SyncModel, b: SyncModel): number => {
  if (!a.price || !b.price) return Number(!a.price) - Number(!b.price);
  return a.price.input - b.price.input || a.price.output - b.price.output;
};

/**
 * `opencode api <what>.list` run in `cwd`, its rows mapped by `rows`. Every failure, the mapping's too, says which list
 * it was. `makeCwd` makes the folder first, when it is Mainframe's own.
 */
export async function apiList<T>(
  run: typeof runOpencode,
  what: 'agent' | 'model',
  o: { bin: string; cwd: string; env: Record<string, string>; makeCwd?: boolean },
  rows: (data: unknown[]) => T,
): Promise<T> {
  try {
    if (o.makeCwd) mkdirSync(o.cwd, { recursive: true });
    // `api` takes its folder from PWD before the process's own.
    const stdout = await run([o.bin, '--standalone', 'api', `${what}.list`], { cwd: o.cwd, env: { ...o.env, PWD: o.cwd } });
    let data: unknown;
    try {
      data = (JSON.parse(stdout) as { data?: unknown }).data;
    } catch {
      // Not JSON.parse's own message, which quotes the output.
      throw new Error('its answer was not JSON');
    }
    if (!Array.isArray(data)) throw new Error(`its answer held no list of ${what}s`);
    return rows(data);
  } catch (err) {
    throw new Error(`OpenCode could not list its ${what}s: ${(err as Error).message}`);
  }
}

/**
 * The enabled models in OpenCode's order, each mapped by `pick`, listed with no project's config. `api model.list` can
 * hold API keys (a model's and a variant's `settings` and `headers`): `pick` keeps only what may leave.
 */
function enabledModels<T>(run: typeof runOpencode, { bin, dir, env }: { bin: string; dir: string; env: Record<string, string> }, pick: (m: ListedModel) => T): Promise<T[]> {
  const o = { bin, cwd: runDirOf(dir), env: { ...env, OPENCODE_DISABLE_PROJECT_CONFIG: '1' }, makeCwd: true };
  return apiList(run, 'model', o, (data) => (data as ListedModel[]).filter((m) => m.enabled !== false).map(pick));
}

/** The id `run -m` takes. */
const modelId = (m: ListedModel): string => `${m.providerID}/${m.id}`;

/** The enabled models, cheapest first with the unpriced last: only the id, the name, the status and the price leave here. */
export async function listModels(run: typeof runOpencode, o: { bin: string; dir: string; env: Record<string, string> }): Promise<SyncModel[]> {
  const models = await enabledModels(run, o, (m) => ({ id: modelId(m), name: m.name, status: m.status, price: priceOf(m.cost) }));
  return models.sort(byPrice);
}

/** The enabled models for a new task, in OpenCode's order, each with its variants' names as its efforts. */
export async function listTaskModels(run: typeof runOpencode, o: { bin: string; dir: string; env: Record<string, string> }): Promise<ModelChoices> {
  const models = await enabledModels(run, o, (m) => ({ id: modelId(m), name: m.name, efforts: (m.variants ?? []).map((v) => v.id) }));
  // Variants belong to each model: Default has none to offer.
  return { models, defaultEfforts: [] };
}

/** OpenCode's sync. `run` runs `session delete` after a run; tests hand it a fake. */
export function makeOpencodeSync({ run, instructions }: { run: typeof runOpencode; instructions: Instructions }): SyncAdapter {
  const words: SyncWords = {
    sessions: 'coding agent sessions',
    instructions,
    toolNames: '(as your tool list names them, such as tracker_get_card)',
    noConnector: "Mainframe looked in OpenCode's connectors: set your tracker up there, as an MCP server in OpenCode's config, then sync again.",
  };
  return {
    words,
    prepare: ({ bin, dir, projectDir, env, step, tools, setting }) => {
      if (!setting.syncModel) throw new Error('Pick a model for the sync first');
      const runDir = runDirOf(dir);
      mkdirSync(runDir, { recursive: true });
      return {
        // Never `--auto`: it says yes to every `ask`. `--standalone` keeps a running OpenCode service from taking
        // the run without these rules.
        argv: [bin, 'run', '--standalone', '--format', 'json', '--agent', 'mainframe-sync', '--title', 'sync', '--archived', '-m', setting.syncModel],
        cwd: runDir,
        env: {
          ...env,
          // `run` takes its folder from PWD before its own.
          PWD: runDir,
          OPENCODE_DISABLE_PROJECT_CONFIG: '1',
          OPENCODE_DISABLE_CLAUDE_CODE: '1',
          OPENCODE_CONFIG_CONTENT: syncConfig(step, tools, instructionsFileOf(projectDir)),
        },
      };
    },
    prompt: (step) =>
      `${syncPrompt(step, words)}\n\nAnswer with one JSON object and nothing else, with no code fence. It must match this JSON Schema: ${SYNC_ANSWER_JSON}`,
    readAnswer: readOpencodeAnswer,
    isToolName: isOpencodeToolName,
    // Every run is saved as a session; `--archived` keeps it out of the user's lists until it is gone.
    afterRun: ({ bin, dir, env, stdout }) => deleteRunSession(run, { bin, cwd: runDirOf(dir), env, stdout }),
    models: (o) => listModels(run, o),
  };
}

/**
 * OpenCode's naming run: on the sync's model, with every tool denied and no project config, in the naming folder; none
 * while no sync model is picked. Every run is saved as a session, which `afterRun` deletes.
 */
export function makeOpencodeNaming({ run }: { run: typeof runOpencode }): NamingAdapter {
  const permissions = [rule('*', 'deny')];
  return {
    prepare: ({ bin, dir, env, setting }) => {
      if (!setting.syncModel) return null;
      return {
        argv: [bin, 'run', '--standalone', '--format', 'json', '--agent', 'mainframe-name', '--title', 'name', '--archived', '-m', setting.syncModel],
        cwd: dir,
        env: {
          ...env,
          PWD: dir,
          OPENCODE_DISABLE_PROJECT_CONFIG: '1',
          OPENCODE_DISABLE_CLAUDE_CODE: '1',
          OPENCODE_CONFIG_CONTENT: JSON.stringify({ permissions, agents: { 'mainframe-name': { mode: 'primary', steps: 1, permissions }, title: { disabled: true } } }),
        },
      };
    },
    readAnswer: (stdout) => {
      const all = jsonLines<Event>(stdout);
      const failure = failureOf(all);
      if (failure !== undefined) throw new Error(`the run failed: ${failure}`);
      const text = stoppedText(all);
      if (text === undefined) throw new Error('the run ended without an answer');
      return text;
    },
    afterRun: ({ bin, dir, env, stdout }) => deleteRunSession(run, { bin, cwd: dir, env, stdout }),
  };
}

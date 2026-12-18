import {
  AGENT_ORDER,
  isGitIdentity,
  type AgentChoice,
  type AgentName,
  type GitIdentity,
  type GitInstalling,
  type ProgramCheck,
  type SetupView,
} from '../../shared/types';
import type { ExecutableLookup } from '../pty/findExecutable';
import { hasProjectsFile, rememberedProjects } from '../projects';
import { ADAPTERS } from '../agents/adapters';
import type { AgentSetting } from '../agents/agent';
import { agentStatus, runDefault, usableChecks } from './agentChoice';
import type { GitInstaller } from './gitInstall';
import type { IdentityStore } from './gitIdentity';
import { checkGit, type VersionRunner } from './programChecks';
import { readSettings, writeSettings, type AppSettings } from './settings';

export interface SetupDeps {
  dataDir: string;
  /** MAINFRAME_CLAUDE_BIN, MAINFRAME_OPENCODE_BIN and MAINFRAME_CODEX_BIN: each is the only place looked for its agent, and nothing is saved about it. */
  envBins: Partial<Record<AgentName, string>>;
  lookup: ExecutableLookup;
  run: VersionRunner;
  /** Null when no node was found: a first start then doesn't offer an agent that needs it while another works. */
  nodeBin: string | null;
  /** Asks for the agent's program file; undefined when the user cancels. */
  pickAgent(name: AgentName): Promise<string | undefined>;
  /** Asks for a project folder, a git repository with a commit by then; undefined when the user gives up. */
  pickFolder(): Promise<string | undefined>;
  /** The setup screen to show, or null when it is to go. */
  onChange(view: SetupView | null): void;
  /** Starts Mainframe on these projects with what was found, and settles once they have answered. */
  start(found: { settings: AppSettings; checks: Record<AgentName, ProgramCheck> }, projectDirs: string[]): Promise<void>;
  warn(msg: string): void;
  installer: GitInstaller;
  identity: IdentityStore;
  /** How often git is looked for while it isn't found. */
  pollMs: number;
  /** Git works, at this path: called before anything starts, so it can be put where sessions and Mainframe run it. */
  gitFound(path: string): void;
  /** The projects couldn't start from a look of the flow's own (the git poll): told, as the screen's actions tell theirs. */
  startFailed(err: unknown): void;
  /** Tells the user something went wrong that the screen can go on from. */
  showError(title: string, message: string): void;
}

type Checks = Record<AgentName, ProgramCheck>;

/**
 * Decides at start whether Mainframe can open the board without a word or needs the setup screen,
 * and what each answer on that screen does. It knows nothing of Electron: `start`, the dialogs and
 * the screen are handed to it.
 */
export class SetupFlow {
  private settings: AppSettings = {};
  /** No projects remembered and no welcome seen. Any other start is a later one. */
  private firstStart = false;
  private lookedAgain = false;
  // Nothing has been looked at before `begin`, so its first pass runs every check.
  private git: ProgramCheck = { state: 'missing' };
  private agents: Checks = { claude: { state: 'missing' }, opencode: { state: 'missing' }, codex: { state: 'missing' } };
  private current: SetupView | null = null;
  /** The action in progress, so a second click while it waits on a dialog or a check starts nothing new. */
  private pending: Promise<void> | null = null;
  private started = false;
  private installing: GitInstalling = null;
  /** An installer is running: a second Install git starts nothing. */
  private installRunning = false;
  /** Git's name and email while one is missing at a first start. */
  private identity: GitIdentity | null = null;
  private poll: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: SetupDeps) {}

  /** Null while no screen is needed: before this settles, and once the projects have started. */
  view(): SetupView | null {
    return this.current;
  }

  /** With everything found at a later start, the projects have started when this settles, and no view was published. */
  begin(): Promise<void> {
    return this.once(async () => {
      this.settings = readSettings(this.deps.dataDir, this.deps.warn);
      this.firstStart = !hasProjectsFile(this.deps.dataDir) && !this.settings.welcomeSeen;
      await this.recheck();
      await this.proceed();
    });
  }

  lookAgain(): Promise<void> {
    return this.once(async () => {
      await this.recheck();
      this.lookedAgain = this.ready() === null;
      await this.proceed();
    });
  }

  /** Not offered while the agent's env var names it: that path wins, and nothing is saved. */
  findAgent(name: AgentName): Promise<void> {
    return this.once(async () => {
      if (this.deps.envBins[name]) return;
      const picked = await this.deps.pickAgent(name);
      if (picked === undefined) return;
      this.agents = { ...this.agents, [name]: await ADAPTERS[name].check(picked, this.deps.run, this.deps.lookup.files) };
      this.rememberBins([name]);
      await this.proceed();
    });
  }

  /**
   * Starts the platform's installer. It runs beside the other actions, as it can take minutes, and git is looked for
   * all along: Apple's installer returns before it is done, and winget once it is.
   */
  async installGit(): Promise<void> {
    const { install } = this.deps.installer;
    if (!install || this.installRunning || this.started || this.git.state === 'found') return;
    this.installRunning = true;
    try {
      this.installing = 'running';
      this.republish();
      this.installing = await install();
      // Git may be there already (winget has finished); if not, the screen says how the install stands.
      if (this.installing === null) await this.lookForGit();
      this.republish();
    } finally {
      this.installRunning = false;
    }
  }

  /** At a later start whose ticked agents don't work: ticks a found agent and makes it the default, then starts as usual. */
  useAgent(name: AgentName): Promise<void> {
    return this.once(async () => {
      if (this.agents[name].state !== 'found') return;
      this.save({ defaultAgent: name, agents: { [name]: { enabled: true } } });
      await this.proceed();
    });
  }

  /** The welcome counts as seen only here, so quitting before a project is chosen shows it again. */
  chooseProject(choice: AgentChoice, identity?: GitIdentity): Promise<void> {
    return this.once(async () => {
      const { git } = this;
      if (git.state !== 'found' || this.ready() === null) return;
      const found = this.foundAgents();
      if (choice.ticked.length === 0 || !choice.ticked.every((name) => found.includes(name)) || !choice.ticked.includes(choice.defaultAgent)) {
        throw new Error("That choice of agents can't be used");
      }
      if (this.identity !== null) {
        if (!isGitIdentity(identity)) throw new Error('Git needs a name and an email for your commits');
        try {
          await this.deps.identity.save(git.path, identity);
        } catch (err) {
          // Git's settings file can be locked or not the user's: said, and the screen stays for another try.
          this.deps.showError("Git couldn't save your name and email", err instanceof Error ? err.message : String(err));
          return;
        }
        this.identity = null;
      }
      const dir = await this.deps.pickFolder();
      if (dir === undefined) return;
      const bins = this.foundBins(found);
      const agents = Object.fromEntries(found.map((name) => [name, { enabled: choice.ticked.includes(name), ...bins[name] }]));
      this.save({ welcomeSeen: true, defaultAgent: choice.defaultAgent, agents });
      await this.startProjects([dir]);
      this.publish(null);
    });
  }

  /**
   * One action at a time: a call made while another is pending gets that one's promise, so no second
   * dialog, check or start. Once the projects have started there is nothing left to do.
   */
  private once(action: () => Promise<void>): Promise<void> {
    if (this.pending) return this.pending;
    if (this.started) return Promise.resolve();
    this.pending = action().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private async startProjects(projectDirs: string[]): Promise<void> {
    // Set before `start` runs and kept when it fails: a failed start is final. Main shows "Mainframe
    // could not start" and ends the app, so no further action follows.
    this.started = true;
    if (this.poll !== null) clearTimeout(this.poll);
    await this.deps.start({ settings: this.settings, checks: this.agents }, projectDirs);
  }

  /**
   * Looks again at what is not found. A failing agent is tried at its own path first, since a file
   * picked by hand may have been updated, and then at the saved one, which may have failed only for a moment.
   */
  private async recheck(): Promise<void> {
    const { envBins, lookup, run } = this.deps;
    const look = (name: AgentName): ProgramCheck | Promise<ProgramCheck> => {
      const check = this.agents[name];
      if (check.state === 'found') return check;
      const saved = [check.path, this.settings.agents?.[name]?.bin].filter((path) => path !== undefined);
      return ADAPTERS[name].find({ fromEnv: envBins[name], saved, lookup, run });
    };
    const [git, claude, opencode, codex] = await Promise.all([
      this.git.state === 'found' ? this.git : checkGit(lookup, run),
      look('claude'),
      look('opencode'),
      look('codex'),
    ]);
    this.foundGit(git);
    this.agents = { claude, opencode, codex };
  }

  private foundGit(git: ProgramCheck): void {
    if (git.state === 'found' && this.git.state !== 'found') this.deps.gitFound(git.path);
    this.git = git;
  }

  /**
   * Looks for git alone, as the poll does; once it works, looks again at everything and goes on. The look itself runs
   * beside the screen's actions, so a click during it is never lost: only going on waits its turn.
   */
  private async lookForGit(): Promise<void> {
    if (this.started || this.git.state === 'found') return;
    const git = await checkGit(this.deps.lookup, this.deps.run);
    // Not found, or an action is running: the next tick tries again.
    if (git.state !== 'found' || this.pending) {
      this.schedulePoll();
      return;
    }
    await this.once(async () => {
      if (this.git.state === 'found') return;
      this.foundGit(git);
      await this.recheck();
      await this.proceed();
    });
  }

  private schedulePoll(): void {
    if (this.poll !== null || this.started) return;
    this.poll = setTimeout(() => {
      this.poll = null;
      // The look may start the projects: a start that fails is told as any other is.
      void this.lookForGit().catch((err: unknown) => this.deps.startFailed(err));
    }, this.deps.pollMs);
    // A pending look never keeps Mainframe from quitting.
    this.poll.unref?.();
  }

  /** The agent to run by default, once git works and so does a ticked agent. */
  private ready(): AgentName | null {
    return this.git.state === 'found' ? runDefault(this.settings, this.agents) : null;
  }

  private foundAgents(): AgentName[] {
    return AGENT_ORDER.filter((name) => this.agents[name].state === 'found');
  }

  private async proceed(): Promise<void> {
    const run = this.ready();
    if (run === null) {
      this.show(null);
    } else if (this.firstStart) {
      // Ready means git was found; asked at each pass, so one set in a terminal meanwhile counts.
      const identity = this.git.state === 'found' ? await this.deps.identity.read(this.git.path) : null;
      this.identity = identity && (!identity.name || !identity.email) ? identity : null;
      this.show(this.firstAsk(run));
    } else {
      this.rememberBins(AGENT_ORDER);
      await this.startProjects(rememberedProjects(this.deps.dataDir, this.deps.warn));
      if (this.current !== null) this.publish(null);
    }
  }

  /**
   * The choice a first start begins from: every found agent ticked, `run` the default. Without node an agent that needs
   * it is left out, unless no other is found; the start then says node is needed.
   */
  private firstAsk(run: AgentName): AgentChoice {
    const usable = usableChecks(this.agents, this.deps.nodeBin);
    const ticked = this.foundAgents().filter((name) => usable[name].state === 'found');
    if (ticked.length === 0) return { ticked: this.foundAgents(), defaultAgent: run };
    return { ticked, defaultAgent: ticked.includes(run) ? run : ticked[0] };
  }

  /** The paths to save of the found agents among `names`: none for an agent its env var names. */
  private foundBins(names: readonly AgentName[]): Partial<Record<AgentName, AgentSetting>> {
    const bins: Partial<Record<AgentName, AgentSetting>> = {};
    for (const name of names) {
      const check = this.agents[name];
      if (check.state === 'found' && !this.deps.envBins[name]) bins[name] = { bin: check.path };
    }
    return bins;
  }

  /** Saves the paths of the found agents among `names`, when one differs from the saved one. */
  private rememberBins(names: readonly AgentName[]): void {
    const bins = this.foundBins(names);
    if (AGENT_ORDER.some((name) => bins[name] !== undefined && bins[name].bin !== this.settings.agents?.[name]?.bin)) this.save({ agents: bins });
  }

  /** Each agent in the patch is merged into its saved entry. */
  private save(patch: AppSettings): void {
    const agents = { ...this.settings.agents };
    for (const name of AGENT_ORDER) if (patch.agents?.[name]) agents[name] = { ...agents[name], ...patch.agents[name] };
    this.settings = { ...this.settings, ...patch, ...(patch.agents && { agents }) };
    writeSettings(this.deps.dataDir, this.settings);
  }

  private show(ask: AgentChoice | null): void {
    this.publish({
      intro: this.firstStart ? 'welcome' : 'moved',
      git: this.git,
      agents: agentStatus(this.settings, this.agents, this.deps.envBins),
      // The hint is for what is still missing; an agent picked by hand since may have fixed it.
      lookedAgain: this.lookedAgain && ask === null,
      ask,
      gitInstall: this.deps.installer.offer,
      gitInstalling: this.installing,
      identity: ask === null ? null : this.identity,
    });
    if (this.git.state !== 'found') this.schedulePoll();
  }

  /** The screen on show again, with what has changed. */
  private republish(): void {
    if (this.current !== null && !this.started) this.show(this.current.ask);
  }

  private publish(view: SetupView | null): void {
    this.current = view;
    this.deps.onChange(view);
  }
}

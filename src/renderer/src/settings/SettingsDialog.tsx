import { createEffect, createResource, createSignal, For, Index, on, Show } from 'solid-js';
import {
  AGENT_NAMES,
  AGENT_ORDER,
  type AgentName,
  GIT_FLAGS,
  type GitFlag,
  type GitSettings,
  type SettingsView,
  type SyncModel,
  TERMINAL_FONTS,
  TERMINAL_TEXT_LIMITS,
  type TerminalFont,
  type TerminalText,
} from '../../../shared/types';
import { THEMES, type ThemeName } from '../../../shared/theme';
import { errorMessage } from '../bridgeError';
import { notifyProblem } from '../notify/notifyStore';
import { checkLine } from '../setup/setupCopy';
import { openShortcuts } from '../shortcuts/shortcutsStore';
import { TERMINAL_FONT_FAMILY } from '../terminal/terminalOptions';
import { checkNow, updateView, versionOf } from '../updates/updateStore';
import { defaultChoice, works } from './defaultChoice';
import { closeSettings, settingsOpen, settingsView } from './settingsStore';
import TrelloSection from './TrelloSection';

const price = (m: SyncModel) => (m.price ? `$${m.price.input} / $${m.price.output}` : 'price unknown');

/** A row per agent: its tick, what was found of it, and Find… unless its env var names it. */
function AgentRow(props: { name: AgentName; view: SettingsView; act: (run: () => Promise<void>) => void }) {
  const agent = () => props.view.agents[props.name];
  const isDefault = () => props.view.defaultAgent === props.name;
  const check = () => agent().check;
  return (
    <div class="settings-row settings-agent" data-works={String(works(props.view, props.name))}>
      <label class="settings-agent-name">
        <input
          type="checkbox"
          data-testid={`settings-tick-${props.name}`}
          checked={agent().ticked}
          disabled={isDefault() || (!agent().ticked && !works(props.view, props.name))}
          title={isDefault() ? 'Make another agent the default first' : undefined}
          onChange={(e) => {
            const box = e.currentTarget;
            const ticked = box.checked;
            // The view main sends sets the box; until then, and after a refusal, it shows what is saved.
            box.checked = agent().ticked;
            props.act(() => window.mainframe.setAgentTicked(props.name, ticked));
          }}
        />
        {AGENT_NAMES[props.name]}
      </label>
      <Show
        when={check().state === 'found' ? check() : undefined}
        fallback={<span class="settings-why">{checkLine(props.name, check(), true)}</span>}
      >
        {(found) => <span class="settings-version">v{found().version}</span>}
      </Show>
      <Show when={check().path}>
        {(path) => (
          <span class="settings-path" title={path()}>
            <span>{path()}</span>
          </span>
        )}
      </Show>
      <Show when={!agent().fromEnv}>
        <button
          class="btn settings-find"
          type="button"
          data-testid={`settings-find-${props.name}`}
          onClick={() => props.act(() => window.mainframe.settingsFindAgent(props.name))}
        >
          Find…
        </button>
      </Show>
    </div>
  );
}

/** OpenCode's manager's agent and sync model, from its own lists, asked for each time the section shows. */
function OpencodeSection(props: { view: SettingsView }) {
  const [choices] = createResource(() => window.mainframe.opencodeChoices());
  const [error, setError] = createSignal<string | null>(null);
  const setting = () => props.view.agents.opencode;
  const save = (patch: { managerAgent?: string | null; syncModel?: string }) => {
    setError(null);
    window.mainframe.setAgentOptions('opencode', patch).catch((err: unknown) => setError(errorMessage(err)));
  };
  const savedModelGone = () => {
    const id = setting().syncModel;
    return id !== undefined && !choices()?.models.some((m) => m.id === id) ? id : undefined;
  };

  return (
    <section class="settings-section" aria-labelledby="settings-opencode">
      <h3 id="settings-opencode" class="settings-title">
        OpenCode
      </h3>
      <Show
        when={choices.state === 'ready' ? choices() : undefined}
        fallback={
          <p class={choices.error ? 'settings-error' : 'settings-quiet'} role={choices.error ? 'alert' : undefined}>
            {choices.error ? errorMessage(choices.error) : 'Looking…'}
          </p>
        }
      >
        {(lists) => (
          <>
            <div class="settings-row">
              <label class="settings-key" for="settings-manager-agent">
                Manager's agent
              </label>
              <select
                id="settings-manager-agent"
                class="settings-select"
                data-testid="settings-manager-agent"
                onChange={(e) => save({ managerAgent: e.currentTarget.value || null })}
              >
                <option value="" selected={setting().managerAgent === undefined}>
                  Your default ({lists().agents.find((a) => a.isDefault)?.id ?? 'none'})
                </option>
                <For each={lists().agents}>
                  {(a) => (
                    <option value={a.id} selected={setting().managerAgent === a.id}>
                      {a.id}
                    </option>
                  )}
                </For>
              </select>
            </div>
            <p class="settings-hint" data-testid="settings-manager-agent-hint">
              A new manager chat starts on this agent. A chat that carries on keeps its agent until you switch it in the
              manager's terminal.
            </p>
            <div class="settings-row">
              <label class="settings-key" for="settings-sync-model">
                Todo sync model
              </label>
              <Show when={setting().syncModel} fallback={<span class="settings-quiet">None yet</span>}>
                <select
                  id="settings-sync-model"
                  class="settings-select"
                  data-testid="settings-sync-model"
                  onChange={(e) => save({ syncModel: e.currentTarget.value })}
                >
                  <Show when={savedModelGone()}>{(id) => (
                      <option value={id()} selected>
                        {id()} (gone from OpenCode)
                      </option>
                    )}</Show>
                  <For each={lists().models}>
                    {(m) => (
                      <option value={m.id} selected={setting().syncModel === m.id}>
                        {m.name}, {m.id} ({price(m)})
                      </option>
                    )}
                  </For>
                </select>
              </Show>
            </div>
          </>
        )}
      </Show>
      <p class="settings-hint">Cheapest first, with the price per million tokens in and out. Asked the first time a sync runs.</p>
      <Show when={error()}>
        {(message) => (
          <p class="settings-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}

/**
 * − value +, a step at a time within its limits. A step shows at once and the next one goes on from it, also before
 * main has sent the saved value back; a step that couldn't be saved shows the saved value again.
 */
function Stepper(props: {
  id: string;
  testId: string;
  value: number;
  limits: { min: number; max: number; step: number };
  digits: number;
  unit: string;
  onStep: (next: number) => Promise<void>;
}) {
  const [pending, setPending] = createSignal<number>();
  const value = () => pending() ?? props.value;
  createEffect(on(() => props.value, (saved) => saved === pending() && setPending(undefined)));
  const go = (way: -1 | 1) => {
    const next = Number((value() + way * props.limits.step).toFixed(props.digits));
    setPending(next);
    props.onStep(next).catch(() => setPending(undefined));
  };
  return (
    <div class="settings-stepper" role="group" aria-labelledby={props.id} data-testid={props.testId}>
      <button type="button" aria-label="Smaller" disabled={value() <= props.limits.min} onClick={() => go(-1)}>
        −
      </button>
      <output aria-live="polite">
        {value().toFixed(props.digits)}
        {props.unit}
      </output>
      <button type="button" aria-label="Larger" disabled={value() >= props.limits.max} onClick={() => go(1)}>
        +
      </button>
    </div>
  );
}

/** The pings for a card that needs the user: one tick; the system's own settings choose how they look and sound. */
function NotificationsSection(props: { on: boolean }) {
  const [error, setError] = createSignal<string | null>(null);
  return (
    <section class="settings-section" aria-labelledby="settings-notifications">
      <h3 id="settings-notifications" class="settings-title">
        Notifications
      </h3>
      <div class="settings-row">
        <label class="settings-agent-name">
          <input
            type="checkbox"
            data-testid="settings-notify"
            checked={props.on}
            onChange={(e) => {
              const box = e.currentTarget;
              const on = box.checked;
              // The view main sends sets the box; until then, and after a refusal, it shows what is saved.
              box.checked = props.on;
              setError(null);
              window.mainframe.setNotify(on).catch((err: unknown) => setError(errorMessage(err)));
            }}
          />
          Ping when a card needs you
        </label>
      </div>
      <p class="settings-hint settings-hint-tick">
        Your system's notification settings choose the sound and the banner style, and on macOS the number on the icon.
      </p>
      <Show when={notifyProblem()}>
        {(why) => (
          <p class="settings-hint settings-hint-tick" data-testid="settings-notify-problem" role="status">
            {why()}
          </p>
        )}
      </Show>
      <Show when={window.mainframe.platform === 'darwin'}>
        <p class="settings-hint settings-hint-tick">
          No banner? macOS may be waiting for you to allow Mainframe: see Notification Center, or System Settings › Notifications.
        </p>
      </Show>
      <Show when={error()}>
        {(message) => (
          <p class="settings-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}

const GIT_FLAG_LABELS: Record<GitFlag, string> = {
  colours: 'Colours in the diff window',
  liveDiff: 'Refresh the diff window, and viewed marks',
  comments: 'Line comments sent to the session',
  commits: 'Commit picker in the diff window',
  cardStatus: 'Git status on cards',
  buttons: 'Commit, push and merge buttons',
};

/** Each code-review and git feature's switch, and the command a file opens with. */
function GitSection(props: { git: GitSettings }) {
  const [error, setError] = createSignal<string | null>(null);
  const save = (patch: Partial<GitSettings>) => {
    setError(null);
    window.mainframe.setGit(patch).catch((err: unknown) => setError(errorMessage(err)));
  };
  return (
    <section class="settings-section" aria-labelledby="settings-git">
      <h3 id="settings-git" class="settings-title">
        Git
      </h3>
      <For each={GIT_FLAGS}>
        {(field) => (
          <>
            <div class="settings-row">
              <label class="settings-agent-name">
                <input
                  type="checkbox"
                  data-testid={`settings-git-${field}`}
                  checked={props.git[field]}
                  onChange={(e) => {
                    const box = e.currentTarget;
                    const on = box.checked;
                    // The view main sends sets the box; until then, and after a refusal, it shows what is saved.
                    box.checked = props.git[field];
                    save({ [field]: on });
                  }}
                />
                {GIT_FLAG_LABELS[field]}
              </label>
            </div>
            <Show when={field === 'buttons'}>
              <p class="settings-hint settings-hint-tick">
                These run git yourself, outside the agent: hooks the agent's project set up for it (such as a review before a push) don't run.
              </p>
            </Show>
          </>
        )}
      </For>
      <div class="settings-row">
        <label class="settings-key" for="settings-git-editor">
          Open files with
        </label>
        <input
          id="settings-git-editor"
          class="settings-input"
          type="text"
          spellcheck={false}
          autocomplete="off"
          placeholder="Your system's default app"
          data-testid="settings-git-editor"
          value={props.git.editor}
          onChange={(e) => {
            const box = e.currentTarget;
            const editor = box.value;
            box.value = props.git.editor;
            save({ editor });
          }}
        />
      </div>
      <p class="settings-hint">
        Empty: your system's default app opens the file. Otherwise the command to run, with <code>{'{file}'}</code> and <code>{'{line}'}</code> where they go, e.g.{' '}
        <code>{'my-editor --line {line} {file}'}</code>
        <Show when={window.mainframe.platform === 'win32'}>
          {' '}On Windows, give the full path to the editor's <code>.exe</code>: a <code>.cmd</code> launcher isn't run.
        </Show>
      </p>
      <Show when={error()}>
        {(message) => (
          <p class="settings-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}

const THEME_LABELS: Record<ThemeName, string> = { ember: 'Ember', midnight: 'Midnight' };

/** The colour theme, the terminals' font, text size and line height, applied everywhere as each is saved. */
function TextAndColoursSection(props: { text: TerminalText; theme: ThemeName }) {
  const [error, setError] = createSignal<string | null>(null);
  const save = (patch: Partial<TerminalText>) => {
    setError(null);
    return window.mainframe.setTerminalText(patch).catch((err: unknown) => {
      setError(errorMessage(err));
      throw err;
    });
  };
  return (
    <section class="settings-section" aria-labelledby="settings-text-and-colours">
      <h3 id="settings-text-and-colours" class="settings-title">
        Text and colours
      </h3>
      <div class="settings-row">
        <span class="settings-key" id="settings-theme-label">
          Theme
        </span>
        <div class="settings-themes" role="group" aria-labelledby="settings-theme-label">
          <For each={THEMES}>
            {(name) => (
              <button
                type="button"
                class="settings-theme"
                data-testid={`settings-theme-${name}`}
                aria-pressed={props.theme === name ? 'true' : 'false'}
                onClick={() => {
                  if (props.theme === name) return;
                  setError(null);
                  window.mainframe.setTheme(name).catch((err: unknown) => setError(errorMessage(err)));
                }}
              >
                <span class="settings-swatch" data-theme={name} aria-hidden="true">
                  Aa
                </span>
                {THEME_LABELS[name]}
              </button>
            )}
          </For>
        </div>
      </div>
      <div class="settings-row">
        <label class="settings-key" for="settings-terminal-font">
          Terminal font
        </label>
        <select
          id="settings-terminal-font"
          class="settings-select"
          data-testid="settings-terminal-font"
          onChange={(e) => {
            const select = e.currentTarget;
            // After a refusal the choice shows what is saved again.
            save({ font: select.value as TerminalFont }).catch(() => (select.value = props.text.font));
          }}
        >
          <For each={TERMINAL_FONTS}>
            {(font) => (
              <option value={font} selected={props.text.font === font}>
                {TERMINAL_FONT_FAMILY[font]}
              </option>
            )}
          </For>
        </select>
      </div>
      <div class="settings-row">
        <span class="settings-key" id="settings-font-size-label">
          Size
        </span>
        <Stepper
          id="settings-font-size-label"
          testId="settings-font-size"
          value={props.text.fontSize}
          limits={TERMINAL_TEXT_LIMITS.fontSize}
          digits={0}
          unit=" px"
          onStep={(fontSize) => save({ fontSize })}
        />
      </div>
      <div class="settings-row">
        <span class="settings-key" id="settings-line-height-label">
          Line height
        </span>
        <Stepper
          id="settings-line-height-label"
          testId="settings-line-height"
          value={props.text.lineHeight}
          limits={TERMINAL_TEXT_LIMITS.lineHeight}
          digits={1}
          unit=""
          onStep={(lineHeight) => save({ lineHeight })}
        />
      </div>
      <Show when={error()}>
        {(message) => (
          <p class="settings-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </section>
  );
}

/** Mainframe's own version, Check for Updates… and Keyboard shortcuts: the way in on Windows and Linux, which have no menu bar. */
function MainframeSection() {
  const [checking, setChecking] = createSignal(false);
  const check = () => {
    setChecking(true);
    void checkNow().finally(() => setChecking(false));
  };
  return (
    <section class="settings-section" aria-labelledby="settings-mainframe">
      <h3 id="settings-mainframe" class="settings-title">
        Mainframe
      </h3>
      <div class="settings-row" data-testid="settings-version-row">
        <span class="settings-key">Version</span>{' '}
        <span class="settings-version">{updateView() ? versionOf(updateView()) : '…'}</span>
        <button class="btn settings-check" type="button" data-testid="settings-check-updates" disabled={checking()} onClick={check}>
          {checking() ? 'Checking…' : 'Check for Updates…'}
        </button>
      </div>
      <button
        class="settings-link"
        type="button"
        data-testid="settings-shortcuts"
        onClick={(e) => {
          // Keyboard Shortcuts takes Settings' place: it would not open over it.
          e.currentTarget.closest('dialog')?.close();
          openShortcuts();
        }}
      >
        Keyboard shortcuts
      </button>
    </section>
  );
}

/** Settings, for the whole app: mounted once, shown over the window while `settingsOpen()`. */
export default function SettingsDialog() {
  let dialog!: HTMLDialogElement;
  const [error, setError] = createSignal<string | null>(null);
  // One change at a time; what main refuses shows in the section.
  const act = (run: () => Promise<void>) => {
    setError(null);
    run().catch((err: unknown) => setError(errorMessage(err)));
  };
  createEffect(() => {
    if (settingsOpen() && !dialog.open) {
      setError(null);
      dialog.showModal();
    }
  });

  return (
    <dialog ref={dialog} class="nt-dialog settings-dialog" data-testid="settings-dialog" aria-labelledby="settings-heading" onClose={closeSettings}>
      <div class="settings-head">
        <h2 id="settings-heading">Settings</h2>
        <button class="settings-close" type="button" data-testid="settings-close" title="Close" aria-label="Close" onClick={() => dialog.close()}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <Show when={settingsOpen() ? settingsView() : undefined}>
        {(view) => (
          <>
            <section class="settings-section" aria-labelledby="settings-agents">
              <h3 id="settings-agents" class="settings-title">
                Agents
              </h3>
              <For each={AGENT_ORDER}>{(name) => <AgentRow name={name} view={view()} act={act} />}</For>
              <Show when={defaultChoice(view()).length > 0}>
                <div class="settings-row settings-default">
                  <span class="settings-key" id="settings-default-label">
                    Default agent
                  </span>
                  <div class="settings-seg" role="radiogroup" aria-labelledby="settings-default-label">
                    {/* By position, which AGENT_ORDER keeps: each view's new objects would otherwise rebuild the buttons and drop their focus. */}
                    <Index each={defaultChoice(view())}>
                      {(choice) => (
                        <button
                          type="button"
                          role="radio"
                          data-testid={`settings-default-${choice().name}`}
                          aria-checked={view().defaultAgent === choice().name ? 'true' : 'false'}
                          disabled={!choice().works}
                          title={choice().works ? undefined : checkLine(choice().name, view().agents[choice().name].check, true)}
                          onClick={() => {
                            if (view().defaultAgent !== choice().name) act(() => window.mainframe.setDefaultAgent(choice().name));
                          }}
                        >
                          {AGENT_NAMES[choice().name]}
                        </button>
                      )}
                    </Index>
                  </div>
                </div>
                <p class="settings-hint">Runs the manager, new tasks and the Todo sync, except for a Trello list Mainframe reads itself. Tasks that are already running keep their own agent.</p>
              </Show>
              <Show when={error()}>
                {(message) => (
                  <p class="settings-error" role="alert" data-testid="settings-error">
                    {message()}
                  </p>
                )}
              </Show>
            </section>
            <Show when={view().agents.opencode.ticked && works(view(), 'opencode')}>
              <OpencodeSection view={view()} />
            </Show>
            <TrelloSection />
            <NotificationsSection on={view().notify} />
            <GitSection git={view().git} />
            <TextAndColoursSection text={view().terminalText} theme={view().theme} />
            <MainframeSection />
          </>
        )}
      </Show>
    </dialog>
  );
}

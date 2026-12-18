import { createEffect, For, Index, Show } from 'solid-js';
import { ALTGR_NOTE, shortcutRows, systemOf } from '../../../shared/shortcuts';
import { closeShortcuts, shortcutsOpen } from './shortcutsStore';

/** Every key for the system Mainframe runs on, from the table the key handlers read: mounted once, for the whole window. */
export default function ShortcutsDialog() {
  let dialog!: HTMLDialogElement;
  const system = systemOf(window.mainframe.platform);
  const groups = shortcutRows(system);
  createEffect(() => {
    if (shortcutsOpen() && !dialog.open) dialog.showModal();
  });

  return (
    <dialog
      ref={dialog}
      class="nt-dialog settings-dialog shortcuts-dialog"
      data-testid="shortcuts-dialog"
      aria-labelledby="shortcuts-heading"
      onClose={closeShortcuts}
    >
      <div class="settings-head">
        <h2 id="shortcuts-heading">Keyboard Shortcuts</h2>
        <button class="settings-close" type="button" title="Close" aria-label="Close" onClick={() => dialog.close()}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>
      <For each={groups}>
        {(group, i) => (
          <section class="settings-section" aria-labelledby={`shortcuts-group-${i()}`}>
            <h3 id={`shortcuts-group-${i()}`} class="settings-title">
              {group.group}
            </h3>
            <ul class="shortcuts-list">
              <For each={group.rows}>
                {(row) => (
                  <li class="shortcuts-row">
                    <div class="shortcuts-does">
                      {row.does}
                      <Show when={row.note}>{(note) => <p class="settings-hint">{note()}</p>}</Show>
                    </div>
                    <div class="shortcuts-keys">
                      <Index each={row.keys}>
                        {(key, k) => (
                          <>
                            <Show when={k > 0}>
                              <span class="shortcuts-or">or</span>
                            </Show>
                            <kbd>{key()}</kbd>
                          </>
                        )}
                      </Index>
                    </div>
                  </li>
                )}
              </For>
            </ul>
          </section>
        )}
      </For>
      <Show when={system !== 'mac'}>
        <p class="settings-hint shortcuts-foot">{ALTGR_NOTE}</p>
      </Show>
    </dialog>
  );
}

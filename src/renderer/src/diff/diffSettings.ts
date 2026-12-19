import { createSignal } from 'solid-js';
import { GIT_SETTINGS_DEFAULT, type GitSettings } from '../../../shared/types';

/**
 * Settings → Git, as the diff window knows it: the defaults until main answers, then each change main sends. Its own
 * copy, as the diff page must not load the Settings store (that one subscribes the setup's).
 */
const [gitSettings, setGitSettings] = createSignal<GitSettings>(GIT_SETTINGS_DEFAULT);
let changed = false;
window.mainframe.onSettings((view) => {
  changed = true;
  setGitSettings(view.git);
});
// A change sent while this was asked for is newer than the answer.
window.mainframe
  .getSettings()
  .then((view) => {
    if (!changed) setGitSettings(view.git);
  })
  .catch((err: unknown) => console.warn('[diff] could not get the settings', err));

export { gitSettings };

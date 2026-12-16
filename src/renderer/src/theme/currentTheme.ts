import { createRenderEffect, createRoot, createSignal, type Accessor } from 'solid-js';
import { isThemeName, THEME_DEFAULT, type ThemeName } from '../../../shared/theme';

/**
 * The colour theme this window shows. Main puts it in the page's query, so it is known before the first paint, and
 * sends each change to every window; both views read it from here.
 */
const fromQuery = new URLSearchParams(location.search).get('theme');
const [current, setCurrent] = createSignal<ThemeName>(isThemeName(fromQuery) ? fromQuery : THEME_DEFAULT);
window.mainframe.onTheme(setCurrent);

export const theme: Accessor<ThemeName> = current;

// A render effect runs at once, so html[data-theme] is set before main.tsx renders a view.
createRoot(() => createRenderEffect(() => (document.documentElement.dataset.theme = current())));

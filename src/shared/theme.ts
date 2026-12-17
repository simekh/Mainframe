/** The colour themes: Ember (plain neutral greys, one orange accent) and Midnight (Parallel Code's blue-black look). */
export const THEMES = ['ember', 'midnight'] as const;
export type ThemeName = (typeof THEMES)[number];

export const THEME_DEFAULT: ThemeName = 'ember';

export const isThemeName = (v: unknown): v is ThemeName => (THEMES as readonly unknown[]).includes(v);

/** Each theme's `--bg` in app.css, for the window behind the page before it paints. */
export const WINDOW_BACKGROUND: Record<ThemeName, string> = { midnight: '#080c10', ember: '#050505' };

/** The colour themes: Ink (plain neutral greys, one orange accent) and Classic (Parallel Code's blue-black look). */
export const THEMES = ['ink', 'classic'] as const;
export type ThemeName = (typeof THEMES)[number];

export const THEME_DEFAULT: ThemeName = 'ink';

export const isThemeName = (v: unknown): v is ThemeName => (THEMES as readonly unknown[]).includes(v);

/** Each theme's `--bg` in app.css, for the window behind the page before it paints. */
export const WINDOW_BACKGROUND: Record<ThemeName, string> = { classic: '#080c10', ink: '#050505' };

import type { HighlighterCore } from 'shiki/core';
import type { ThemeName } from '../../../shared/theme';
import type { DiffLine } from '../../../shared/types';

/**
 * Colours by language for the diff window, with Shiki. Nothing here loads Shiki until the first hunk is coloured, so a
 * window with Colours off loads none of it; then each language and theme loads once, on first use.
 */

// One literal import per id: Vite can't bundle a computed path.
const LANGS = {
  typescript: () => import('@shikijs/langs/typescript'),
  tsx: () => import('@shikijs/langs/tsx'),
  javascript: () => import('@shikijs/langs/javascript'),
  jsx: () => import('@shikijs/langs/jsx'),
  json: () => import('@shikijs/langs/json'),
  jsonc: () => import('@shikijs/langs/jsonc'),
  markdown: () => import('@shikijs/langs/markdown'),
  css: () => import('@shikijs/langs/css'),
  scss: () => import('@shikijs/langs/scss'),
  less: () => import('@shikijs/langs/less'),
  html: () => import('@shikijs/langs/html'),
  vue: () => import('@shikijs/langs/vue'),
  svelte: () => import('@shikijs/langs/svelte'),
  python: () => import('@shikijs/langs/python'),
  ruby: () => import('@shikijs/langs/ruby'),
  go: () => import('@shikijs/langs/go'),
  rust: () => import('@shikijs/langs/rust'),
  java: () => import('@shikijs/langs/java'),
  kotlin: () => import('@shikijs/langs/kotlin'),
  swift: () => import('@shikijs/langs/swift'),
  c: () => import('@shikijs/langs/c'),
  cpp: () => import('@shikijs/langs/cpp'),
  csharp: () => import('@shikijs/langs/csharp'),
  php: () => import('@shikijs/langs/php'),
  shellscript: () => import('@shikijs/langs/shellscript'),
  powershell: () => import('@shikijs/langs/powershell'),
  yaml: () => import('@shikijs/langs/yaml'),
  toml: () => import('@shikijs/langs/toml'),
  xml: () => import('@shikijs/langs/xml'),
  sql: () => import('@shikijs/langs/sql'),
  dart: () => import('@shikijs/langs/dart'),
  lua: () => import('@shikijs/langs/lua'),
  r: () => import('@shikijs/langs/r'),
  scala: () => import('@shikijs/langs/scala'),
  elixir: () => import('@shikijs/langs/elixir'),
  erlang: () => import('@shikijs/langs/erlang'),
  haskell: () => import('@shikijs/langs/haskell'),
  clojure: () => import('@shikijs/langs/clojure'),
  groovy: () => import('@shikijs/langs/groovy'),
  terraform: () => import('@shikijs/langs/terraform'),
  graphql: () => import('@shikijs/langs/graphql'),
  proto: () => import('@shikijs/langs/proto'),
  docker: () => import('@shikijs/langs/docker'),
  make: () => import('@shikijs/langs/make'),
};

export type LangId = keyof typeof LANGS;

const BY_EXTENSION: Record<string, LangId> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx',
  json: 'json', jsonc: 'jsonc', md: 'markdown',
  css: 'css', scss: 'scss', less: 'less', html: 'html', htm: 'html', vue: 'vue', svelte: 'svelte',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', cs: 'csharp', php: 'php',
  sh: 'shellscript', bash: 'shellscript', zsh: 'shellscript', ps1: 'powershell',
  yaml: 'yaml', yml: 'yaml', toml: 'toml', xml: 'xml', sql: 'sql', dart: 'dart', lua: 'lua', r: 'r',
  scala: 'scala', ex: 'elixir', exs: 'elixir', erl: 'erlang', hs: 'haskell', clj: 'clojure',
  groovy: 'groovy', gradle: 'groovy', tf: 'terraform', graphql: 'graphql', gql: 'graphql', proto: 'proto',
};

const BY_NAME: Record<string, LangId> = { Dockerfile: 'docker', Makefile: 'make' };

/** The language a file's path names, by its extension and then its name, or null when it is none of these. */
export function languageOf(path: string): LangId | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (Object.hasOwn(BY_EXTENSION, extension)) return BY_EXTENSION[extension];
  return Object.hasOwn(BY_NAME, name) ? BY_NAME[name] : null;
}

/** The Shiki theme under each of Mainframe's. */
export const SHIKI_THEME: Record<ThemeName, string> = { ember: 'vitesse-black', midnight: 'github-dark-default' };

const THEMES = {
  ember: () => import('@shikijs/themes/vitesse-black'),
  midnight: () => import('@shikijs/themes/github-dark-default'),
} satisfies Record<ThemeName, unknown>;

export interface Token {
  text: string;
  color?: string;
}

let highlighter: Promise<HighlighterCore> | null = null;
const loaded = new Map<string, Promise<void>>();

// A load that failed is forgotten, so a later hunk tries it again.
function highlighterFor(lang: LangId, theme: ThemeName): Promise<HighlighterCore> {
  if (!highlighter) {
    const loading = Promise.all([import('shiki/core'), import('shiki/engine/javascript')]).then(
      ([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
        createHighlighterCore({ themes: [], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) }),
    );
    loading.catch(() => highlighter === loading && (highlighter = null));
    highlighter = loading;
  }
  const once = (key: string, load: (h: HighlighterCore) => Promise<void>) =>
    highlighter!.then((h) => {
      if (!loaded.has(key)) {
        const loading = load(h);
        loading.catch(() => loaded.get(key) === loading && loaded.delete(key));
        loaded.set(key, loading);
      }
      return loaded.get(key)!.then(() => h);
    });
  return Promise.all([
    once(`lang:${lang}`, (h) => h.loadLanguage(LANGS[lang]())),
    once(`theme:${theme}`, (h) => h.loadTheme(THEMES[theme]())),
  ]).then(([h]) => h);
}

/** A hunk's tokens per side, each indexed by the line's place in the hunk: `old` holds context and removed lines, `new` context and added ones. */
export interface HunkTokens {
  old: Token[][];
  new: Token[][];
}

// The hunks coloured last, by their lines, language and theme: a re-read builds new hunks, and one whose lines are
// unchanged then shows its colours at once instead of plain until Shiki reads it again. Bounded by its keys' length,
// as a whole-file hunk's key holds the file: the oldest go first.
const CACHED_CHARS = 2_000_000;
const cache = new Map<string, HunkTokens>();
let cachedChars = 0;
const cacheKey = (hunk: DiffLine[], lang: LangId, theme: ThemeName) =>
  JSON.stringify([lang, theme, hunk.map((l) => [l.kind, l.text])]);

/** The hunk's tokens when a hunk with the same lines was coloured lately in this language and theme. */
export const cachedHunk = (hunk: DiffLine[], lang: LangId, theme: ThemeName): HunkTokens | undefined =>
  cache.get(cacheKey(hunk, lang, theme));

/**
 * The hunk's lines as coloured tokens. Each side (old, new) is read as one piece of code, so a string or comment
 * spanning lines colours right, and a context line has each side's own tokens.
 */
export async function highlightHunk(hunk: DiffLine[], lang: LangId, theme: ThemeName): Promise<HunkTokens> {
  const key = cacheKey(hunk, lang, theme);
  const known = cache.get(key);
  if (known) return known;
  const h = await highlighterFor(lang, theme);
  const tokenize = (kind: DiffLine['kind']): Token[][] => {
    const side = hunk.flatMap((l, i) => (l.kind === kind ? [] : [i]));
    const lines = h.codeToTokensBase(side.map((i) => hunk[i].text).join('\n'), {
      lang,
      theme: SHIKI_THEME[theme],
      tokenizeMaxLineLength: 1000,
      tokenizeTimeLimit: 500,
    });
    const result: Token[][] = [];
    side.forEach(
      (i, n) => (result[i] = lines[n]?.map((t): Token => ({ text: t.content, color: t.color })) ?? [{ text: hunk[i].text }]),
    );
    return result;
  };
  const tokens = { old: tokenize('add'), new: tokenize('remove') };
  // Two reads of one hunk at once both land here: it counts once.
  if (!cache.has(key)) cachedChars += key.length;
  cache.set(key, tokens);
  for (const old of cache.keys()) {
    if (cachedChars <= CACHED_CHARS) break;
    cache.delete(old);
    cachedChars -= old.length;
  }
  return tokens;
}

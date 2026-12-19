import { execFileSync } from 'node:child_process';
import os from 'node:os';

/**
 * What must never be on screen: the home folder, this computer's name, the user's name on it, and the name and email
 * git signs commits with.
 */
export function privateWords(): string[] {
  const gitGlobal = (key: string) => {
    try {
      return execFileSync('git', ['config', '--global', '--includes', key], { encoding: 'utf8' }).trim();
    } catch {
      return '';
    }
  };
  const words = [
    os.homedir(),
    os.hostname().split('.')[0],
    os.userInfo().username,
    gitGlobal('user.email'),
    ...gitGlobal('user.name').split(/\s+/),
  ];
  // An initial names nobody, and would be found everywhere.
  return [...new Set(words.filter((word) => word.length > 1))];
}

/**
 * The words the text shows, whatever their capitals. A word inside a longer one doesn't count ("jan" in "January"),
 * and one a terminal broke across two rows does.
 */
export function leaksIn(text: string, words: string[]): string[] {
  const rowsJoined = text.replace(/\s*\n\s*/g, '');
  const alone = (word: string) => `(?<![\\p{L}\\p{N}])${word.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}(?![\\p{L}\\p{N}])`;
  return words.filter((word) => [text, rowsJoined].some((shown) => new RegExp(alone(word), 'iu').test(shown)));
}

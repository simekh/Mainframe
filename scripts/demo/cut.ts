import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';

/**
 * The colour the take flashes the window in before the story, by its name in CSS and in ffmpeg: nothing else is all
 * this colour. The recording shows it paler, as the display's colour profile makes it, so near it counts too.
 */
export const FLASH = 'magenta';

/** What the story notes while it plays, each a time on the clock in ms. */
export interface Take {
  /** The moment the window turned FLASH: where that shows in the recording says when the recording began. */
  flash: number;
  /** The story's first and last moment: the film is what lies between. */
  start: number;
  end: number;
  /** The waits of unknown length (a session thinking), in order, each to play in `fit` ms of film. */
  waits: { from: number; to: number; fit: number }[];
  /** The moment the poster shows. */
  poster: number;
}

/** A stretch of the recording, in its own seconds, and how many times faster the film plays it. */
export interface Segment {
  from: number;
  to: number;
  speed: number;
}

/** GitHub takes a video of up to 10 MB in a README. */
const MAX_BYTES = 10 * 1000 * 1000;

/** The film as stretches of the recording, which began at `recordingStart` on the clock: the story, its waits sped up to fit. */
export function segments(take: Take, recordingStart: number): Segment[] {
  const at = (clock: number) => (clock - recordingStart) / 1000;
  const parts: Segment[] = [];
  let from = take.start;
  for (const wait of take.waits) {
    const speed = (wait.to - wait.from) / wait.fit;
    if (speed <= 1) continue;
    parts.push({ from: at(from), to: at(wait.from), speed: 1 }, { from: at(wait.from), to: at(wait.to), speed });
    from = wait.to;
  }
  parts.push({ from: at(from), to: at(take.end), speed: 1 });
  return parts.filter((part) => part.to > part.from);
}

/** ffmpeg's filter graph that cuts the parts out of input 0 and joins them as `[film]`. */
function filterGraph(parts: Segment[]): string {
  const cuts = parts.map((part, i) => `[0:v]trim=start=${part.from}:end=${part.to},setpts=(PTS-STARTPTS)/${part.speed}[part${i}]`);
  const joined = `${parts.map((_, i) => `[part${i}]`).join('')}concat=n=${parts.length}:v=1:a=0,fps=25[film]`;
  return [...cuts, joined].join(';');
}

const ffmpeg = (...args: string[]) => void execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });

/**
 * When on the clock the recording's first frame was shown. Playwright doesn't say, and the first frame comes a moment
 * after the recording starts, so it is counted back from where the take's flash shows.
 */
function recordingStart(raw: string, flash: number): number {
  const allFlash = `format=rgba,colorkey=${FLASH}:0.4:0,alphaextract,blackdetect=d=0.1:pic_th=0.99`;
  const found = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', raw, '-vf', `${allFlash},metadata=print:key=lavfi.black_start:file=-`, '-an', '-f', 'null', '-'],
    { encoding: 'utf8' },
  );
  const shown = /lavfi\.black_start=([\d.]+)/.exec(found);
  if (!shown) throw new Error(`${raw} doesn't show the flash its take began with`);
  return flash - Number(shown[1]) * 1000;
}

/**
 * Cuts the recording `raw` (Playwright's WebM) into the film `mp4` (H.264, no sound, under 10 MB) and the still
 * `poster`, with the ffmpeg and ffprobe on PATH; resolves with the film's length and size.
 */
export function cut(o: { raw: string; take: Take; mp4: string; poster: string }): { seconds: number; bytes: number } {
  const began = recordingStart(o.raw, o.take.flash);
  ffmpeg(
    '-i', o.raw, '-filter_complex', filterGraph(segments(o.take, began)), '-map', '[film]', '-an',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', o.mp4,
  );
  const bytes = statSync(o.mp4).size;
  if (bytes >= MAX_BYTES) throw new Error(`${o.mp4} is over 10 MB: shorten the story`);
  ffmpeg('-ss', String((o.take.poster - began) / 1000), '-i', o.raw, '-frames:v', '1', o.poster);
  const seconds = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', o.mp4], { encoding: 'utf8' });
  return { seconds: Number(seconds), bytes };
}

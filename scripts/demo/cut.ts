import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';

/** What the story notes while it plays, each a time on the clock in ms. */
export interface Take {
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
/** Quality steps for libx264, best first: the first that fits MAX_BYTES is kept. */
const CRF_STEPS = [20, 24, 28, 32];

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

export const filmSeconds = (parts: Segment[]): number => parts.reduce((sum, part) => sum + (part.to - part.from) / part.speed, 0);

/** ffmpeg's filter graph that cuts the parts out of input 0 and joins them as `[film]`. */
function filterGraph(parts: Segment[]): string {
  const cuts = parts.map((part, i) => `[0:v]trim=start=${part.from}:end=${part.to},setpts=(PTS-STARTPTS)/${part.speed}[part${i}]`);
  const joined = `${parts.map((_, i) => `[part${i}]`).join('')}concat=n=${parts.length}:v=1:a=0,fps=25[film]`;
  return [...cuts, joined].join(';');
}

const ffmpeg = (...args: string[]) => void execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });

const probe = (file: string, entry: string) =>
  execFileSync('ffprobe', ['-v', 'error', '-show_entries', entry, '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' }).trim();

/**
 * Cuts the recording `raw` (Playwright's WebM) into the film `mp4` (H.264, no sound, under 10 MB) and the still
 * `poster`, with the ffmpeg and ffprobe on PATH; resolves with the film's length and size.
 */
export function cut(o: { raw: string; take: Take; mp4: string; poster: string }): { seconds: number; bytes: number } {
  // Playwright stamps the WebM with the time on the clock its first frame stands for.
  const recordingStart = Date.parse(probe(o.raw, 'format_tags=creation_time'));
  if (Number.isNaN(recordingStart)) throw new Error(`${o.raw} doesn't say when its recording began`);
  const graph = filterGraph(segments(o.take, recordingStart));
  const fits = CRF_STEPS.some((crf) => {
    ffmpeg(
      '-i', o.raw, '-filter_complex', graph, '-map', '[film]', '-an',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', o.mp4,
    );
    return statSync(o.mp4).size < MAX_BYTES;
  });
  if (!fits) throw new Error(`${o.mp4} is over 10 MB even at the lowest quality: shorten the story`);
  ffmpeg('-ss', String((o.take.poster - recordingStart) / 1000), '-i', o.raw, '-frames:v', '1', o.poster);
  return { seconds: Number(probe(o.mp4, 'format=duration')), bytes: statSync(o.mp4).size };
}

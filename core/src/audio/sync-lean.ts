// sync.lean: parts a little behind the beat ("laid back") or ahead of it ("pushing"). All of them
// move by the same amount, so parts that sit together stay together.
import type { Song, Track } from '../model/types.ts';
import { shiftClipSounds } from './sync-move.ts';
import { measureSync } from './sync.ts';
import type { SyncTarget } from './sync.ts';

/** A move under this is not made: the reading it comes from is no finer. */
const FINE_MS = 2;

export interface LeanRequest {
  song: Song;
  songDir: string;
  /** What moves; none of it lies on the reference track. */
  targets: SyncTarget[];
  /** + = later. */
  ms: number;
  /** The recording they end up `ms` behind; null: they move by `ms` from where they are. */
  reference: Track | null;
}

export interface Lean {
  moved: { clipId: string; ms: number }[];
  text: string;
}

/**
 * Without a reference the text says how far they moved and no more. The hearing could read them
 * against the beat, but it reads the first string of a chord: on made chords strummed over 24 ms
 * that is 12 ms before the middle of the strum, so "now N ms behind the beat" would be wrong by
 * about as much as they lean.
 */
export async function leanClips(request: LeanRequest): Promise<Lean> {
  const { song, targets, ms, reference } = request;
  const one = new Set(targets.map((t) => t.track)).size === 1;
  const sat = reference ? await offsetFrom(request, reference) : null;
  const move = ms - (sat ?? 0);
  if (reference && Math.abs(move) < FINE_MS) {
    const why =
      sat === null
        ? `How ${one ? 'it sits' : 'they sit'} against ${reference.name} could not be read.`
        : `${one ? 'It sits' : 'They sit'} ${beside(sat, reference.name)} already.`;
    return { moved: [], text: `${why} Nothing moved.` };
  }
  const moved = shiftClipSounds(targets, move, song.tempo);
  const says: string[] = [];
  if (moved.length > 0) {
    const how = `Moved ${far(move)} ms ${move < 0 ? 'earlier' : 'later'}`;
    if (!reference) {
      says.push(`${how}.`);
    } else if (sat === null) {
      const [was, sits] = one ? ['it was', 'it sits'] : ['they were', 'they sit'];
      says.push(
        `${how} from where ${was}: how ${sits} against ${reference.name} could not be read.`,
      );
    } else {
      says.push(`${one ? 'It' : 'They'} sat ${beside(sat, reference.name)}.`);
      says.push(`${how}: now ${beside(ms, 'it')}.`);
    }
  }
  const stuck = targets.length - moved.length;
  if (stuck === 1) says.push('1 clip has no room to move and stays.');
  else if (stuck > 1) says.push(`${stuck} clips have no room to move and stay.`);
  return { moved: moved.map((clip) => ({ clipId: clip.id, ms: move })), text: says.join(' ') };
}

/**
 * How many ms the recordings sit behind the reference, all taken together (a long clip counts for
 * more than a short one); null when none of them could be read. In whole ms, so that the numbers
 * of the text add up.
 */
async function offsetFrom(
  { song, songDir, targets }: LeanRequest,
  reference: Track,
): Promise<number | null> {
  const lengths = new Map(targets.map(({ clip }) => [clip.id, clip.length]));
  const { measured } = await measureSync({
    song,
    songDir,
    clipIds: [...lengths.keys()],
    reference: reference.id,
  });
  let sum = 0;
  let beats = 0;
  for (const { reading } of measured) {
    if (reading.verdict === 'unsure') continue;
    const length = lengths.get(reading.clipId)!;
    sum += reading.offsetMs * length;
    beats += length;
  }
  return beats > 0 ? Math.round(sum / beats) : null;
}

const far = (ms: number) => Math.round(Math.abs(ms));

/** "13 ms ahead of GUITAR" */
function beside(ms: number, what: string): string {
  if (far(ms) === 0) return `right with ${what}`;
  return `${far(ms)} ms ${ms < 0 ? 'ahead of' : 'behind'} ${what}`;
}

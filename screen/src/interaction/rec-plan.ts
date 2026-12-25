// What F9 will record, said before the take: which tracks, and from where. The rules are the
// core's own: `recorder.ts` records every armed track that has an input, and `recordArgs` starts
// the take at the loop start while the loop is on.
import type { Beats, Song } from '../../../core/src/model/types.ts';
import { recordArgs } from '../api/contract.ts';
import { barBeatSixteenth, barNumber, beatsPerBar } from './format.ts';

export interface RecPlan {
  /** The tracks F9 records, in song order. */
  tracks: string[];
  /** Armed, but with NO INPUT: the core leaves them out. */
  silent: string[];
  /** Where the take starts. */
  from: Beats;
  /** The loop the take repeats in, while the loop is on. */
  loop: { start: Beats; end: Beats } | null;
}

export function recPlan(song: Song, cursor: Beats): RecPlan {
  const armed = song.tracks.filter((t) => song.session.tracks[t.id]?.armed);
  const deaf = (id: string) => song.session.tracks[id]?.input === 'none';
  const loop = song.session.loop;
  const looping = loop.on && loop.end > loop.start;
  return {
    tracks: armed.filter((t) => !deaf(t.id)).map((t) => t.name),
    silent: armed.filter((t) => deaf(t.id)).map((t) => t.name),
    from: recordArgs(cursor, loop).from,
    loop: looping ? { start: loop.start, end: loop.end } : null,
  };
}

/** "A", "A and B", "A, B and C". */
function list(names: readonly string[]): string {
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "bar 25" on a bar line, else bar.beat ("25.2"), with the sixteenth when it is not the first. */
function place(beat: Beats, timeSig: readonly [number, number]): string {
  const [bar, b, sixteenth] = barBeatSixteenth(beat, timeSig);
  if (b === 1 && sixteenth === 1) return `bar ${bar}`;
  return sixteenth === 1 ? `${bar}.${b}` : `${bar}.${b}.${sixteenth}`;
}

/** "→ VOCALS" and "+1": the first track, and how many more (the part that must never be cut). */
export function toTracks(names: readonly string[]): { to: string; more: string } {
  return { to: `→ ${names[0] ?? ''}`, more: names.length > 1 ? `+${names.length - 1}` : '' };
}

/**
 * The REC button's two lines before a take ("→ VOCALS" with "+1", "From bar 25" or "Loop 31–32")
 * and the whole of it in one sentence, for its tooltip and the screen reader.
 */
export function recPlanText(
  plan: RecPlan,
  timeSig: readonly [number, number],
  countInBars: number,
): { to: string; more: string; from: string; full: string } {
  const { tracks, silent, loop } = plan;
  let from: string;
  let where: string;
  if (loop) {
    const first = barNumber(loop.start, timeSig);
    const last = Math.max(first, Math.ceil(loop.end / beatsPerBar(timeSig) - 1e-6));
    const bars = first === last ? `bar ${first}` : `${first}–${last}`;
    from = first === last ? `Loop bar ${first}` : `Loop ${bars}`;
    where = `in the loop, ${first === last ? bars : `bars ${bars}`}`;
  } else {
    const at = place(plan.from, timeSig);
    from = `From ${at}`;
    where = `from ${at}`;
  }
  const deaf = silent.length
    ? `${list(silent)} ${silent.length > 1 ? 'are' : 'is'} armed with no input`
    : '';
  if (tracks.length === 0) {
    return {
      to: 'Nothing to record',
      more: '',
      from,
      full: `Nothing will record: ${deaf || 'arm a track with ● first'}`,
    };
  }
  const count = countInBars > 0 ? `after a ${countInBars}-bar count-in` : 'with no count-in';
  return {
    ...toTracks(tracks),
    from,
    full: `F9 records ${list(tracks)} ${where}, ${count}${deaf ? `; ${deaf}` : ''}`,
  };
}

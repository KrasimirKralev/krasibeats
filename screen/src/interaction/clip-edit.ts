// A clip's own values, as the right-click menu and the handles on the clip change them: its name,
// gain, fades and takes.
import type { AudioClip, Clip } from '../../../core/src/model/types.ts';
import { beatsToSeconds, formatDb } from './format.ts';
import type { ClipRef } from './selection.ts';

/** The core's limits of `clip.setGain`. */
export const GAIN_MIN = -60;
export const GAIN_MAX = 12;

/** What the clip's part of the menu shows for the clips it acts on. */
export interface ClipRows {
  /** The clip the name, the gain, the fades and the takes are about; null: several are selected. */
  clip: Clip | null;
  /** A recording is among them: a drum clip has no gain and no fades. */
  sound: boolean;
  /** The clips NORMALIZE acts on. */
  audioIds: string[];
  /** How many takes there are to choose from; 0 when there is no choice. */
  takes: number;
  /** Why the rows for one clip are off. */
  why: string | null;
}

/** Null with no clip selected: the menu then has no such part. */
export function clipRows(refs: readonly ClipRef[]): ClipRows | null {
  const first = refs[0]?.clip;
  if (!first) return null;
  const audio = refs.flatMap((r) => (r.clip.kind === 'audio' ? [r.clip] : []));
  const sound = audio.length > 0;
  const audioIds = audio.map((c) => c.id);
  if (refs.length > 1) {
    const why = sound ? 'Name, gain and fades: one clip at a time' : 'One clip at a time';
    return { clip: null, sound, audioIds, takes: 0, why };
  }
  const takes = first.kind === 'audio' && first.takes.length > 1 ? first.takes.length : 0;
  return { clip: first, sound, audioIds, takes, why: null };
}

export type FadeEdge = 'in' | 'out';

const hundredths = (seconds: number) => Math.round(seconds * 100) / 100;

/**
 * The longest a fade can be, in seconds: up to the clip's other fade. The core would let a longer
 * one push that other fade back; a hand on one end must not change the other.
 */
export function maxFade(
  clip: Pick<AudioClip, 'length' | 'fadeIn' | 'fadeOut'>,
  edge: FadeEdge,
  tempo: number,
): number {
  const other = edge === 'in' ? clip.fadeOut : clip.fadeIn;
  return Math.max(0, beatsToSeconds(clip.length, tempo) - other);
}

/** A fade while its handle is dragged: it follows the pointer's travel from where it was. */
export function draggedFade(d: {
  edge: FadeEdge;
  from: number;
  dx: number;
  pxPerSecond: number;
  max: number;
}): number {
  const travel = (d.edge === 'in' ? d.dx : -d.dx) / d.pxPerSecond;
  return Math.min(d.max, Math.max(0, hundredths(d.from + travel)));
}

/** The level the fades leave at a point of the clip, 0..1: straight lines, as the engine fades. */
export function fadeLevel(
  fades: { fadeIn: number; fadeOut: number },
  clipSeconds: number,
  at: number,
): number {
  const rise = fades.fadeIn > 0 ? at / fades.fadeIn : 1;
  const fall = fades.fadeOut > 0 ? (clipSeconds - at) / fades.fadeOut : 1;
  return Math.max(0, Math.min(1, rise, fall));
}

/** The number typed into a field: a comma or a point, a sign, and the unit if it was typed too. */
export function parseTyped(text: string): number | null {
  const m = /^([+\-−]?)\s*(\d*(?:[.,]\d*)?)\s*[a-z]*$/i.exec(text.trim());
  const digits = m?.[2]?.replace(',', '.') ?? '';
  if (!m || !/\d/.test(digits)) return null;
  const v = Number(digits);
  return m[1] === '-' || m[1] === '−' ? -v : v;
}

export function formatSeconds(seconds: number): string {
  return String(hundredths(seconds));
}

/** A level with its sign: a gain is a change, so +2.0 reads as one. */
export function signedDb(db: number): string {
  const text = formatDb(db);
  return db > 0 && text !== '0.0' ? `+${text}` : text === '-0.0' ? '0.0' : text;
}

/**
 * The toast after NORMALIZE. The core leaves silent clips out of its answer, and says in `note`
 * what kept it from the level asked for: a very quiet recording, or no sound at all.
 */
export function normalizeText(
  done: readonly { clipId: string; db: number }[],
  asked: number,
  nameOf: (clipId: string) => string,
  note?: string,
): string {
  const [first] = done;
  if (!first) return note ?? 'Nothing was changed';
  const undo = 'CTRL+Z undoes it';
  if (note) return `${note} · ${undo}`;
  if (asked === 1) return `${nameOf(first.clipId)}: gain ${signedDb(first.db)} dB · ${undo}`;
  if (done.length === asked) return `${asked} clips normalized · ${undo}`;
  return `${done.length} of ${asked} clips normalized, the rest is silent · ${undo}`;
}

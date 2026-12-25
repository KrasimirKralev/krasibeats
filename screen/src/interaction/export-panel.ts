// The EXPORT panel's choices and words: what goes out, how much of the song, how loud, and what
// came out.
import type { Beats, Song } from '../../../core/src/model/types.ts';
import { barSpan } from './format.ts';
import { clipRefs, isRange, spanOf, type TimeSelection } from './selection.ts';

export type ExportFormat = 'mp3' | 'wav' | 'stems';
export type Loudness = 'mix' | 'streaming';
export type RangeKey = 'song' | 'selection' | 'loop';

/** One row of a group: its word, one short line on it, and whether it can be chosen now. */
export interface Choice<K extends string> {
  key: K;
  name: string;
  line: string;
  on: boolean;
}

export interface RangeChoice extends Choice<RangeKey> {
  args: { start?: Beats; end?: Beats };
  /** The same range in a sentence: "the loop (bars 31–32)". */
  label: string;
}

/** What is chosen in the window: a stretch of time, or clips. */
export interface Chosen {
  selection: TimeSelection | null;
  selectedClips: readonly string[];
}

export const FORMATS: readonly Choice<ExportFormat>[] = [
  { key: 'mp3', name: 'MP3', line: 'A small file that plays everywhere.', on: true },
  { key: 'wav', name: 'WAV', line: 'Full quality, a much bigger file.', on: true },
  {
    key: 'stems',
    name: 'STEMS',
    line: 'One WAV for each track with clips, to mix in another program.',
    on: true,
  },
];

export function loudnessChoices(format: ExportFormat): Choice<Loudness>[] {
  const on = format !== 'stems';
  return [
    {
      key: 'mix',
      name: 'AS MIXED',
      line: on ? 'As loud as you hear it now.' : 'Stems keep the loudness of your mix.',
      on,
    },
    {
      key: 'streaming',
      name: 'STREAMING',
      line: on ? '−14 LUFS, the level streaming services play at.' : 'Not for stems.',
      on,
    },
  ];
}

const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** WHOLE SONG, SELECTION, LOOP: always the three, greyed with what to do when one is not there. */
export function exportRanges(
  song: Pick<Song, 'timeSig' | 'tracks' | 'session'>,
  { selection, selectedClips }: Chosen,
): RangeChoice[] {
  const { loop } = song.session;
  const bars = (start: Beats, end: Beats) => barSpan(start, end, song.timeSig);
  const end = Math.max(0, ...song.tracks.flatMap((t) => t.clips.map((c) => c.start + c.length)));
  const chosen = isRange(selection)
    ? selection
    : spanOf(clipRefs(song as Song, [...selectedClips]));
  const part = (
    key: RangeKey,
    name: string,
    span: { start: Beats; end: Beats } | null,
    none: string,
  ): RangeChoice =>
    span && span.end > span.start
      ? {
          key,
          name,
          on: true,
          line: `${upperFirst(bars(span.start, span.end))}.`,
          args: { start: span.start, end: span.end },
          label: `the ${key} (${bars(span.start, span.end)})`,
        }
      : { key, name, on: false, line: none, args: {}, label: `the ${key}` };
  return [
    {
      key: 'song',
      name: 'WHOLE SONG',
      on: end > 0,
      line:
        end > 0
          ? `${upperFirst(bars(0, end))}, to the end of the last clip.`
          : 'No clips yet, so there is nothing to export.',
      args: {},
      label: 'the whole song',
    },
    part('selection', 'SELECTION', chosen, 'Nothing selected. Drag across the song to select.'),
    part('loop', 'LOOP', loop, 'No loop yet. Select something and press L.'),
  ];
}

/** Where the panel starts: what the menu's one-click MP3 would take (`exportRange`). */
export function quickRange(song: Pick<Song, 'session'>, { selection }: Chosen): RangeKey {
  if (isRange(selection)) return 'selection';
  const { loop } = song.session;
  return loop.on && loop.end > loop.start ? 'loop' : 'song';
}

/** AS MIXED is the core's own default, so it is left out: the same request as the one-click MP3. */
export function exportArgs(
  format: ExportFormat,
  range: { args: { start?: Beats; end?: Beats } },
  loudness: Loudness,
): { start?: Beats; end?: Beats; loudness?: 'streaming' } {
  return format !== 'stems' && loudness === 'streaming'
    ? { ...range.args, loudness }
    : { ...range.args };
}

/** One decimal, a real minus, and no "−0.0". */
function signed(value: number): string {
  const n = Math.round(value * 10) / 10 || 0;
  return n.toFixed(1).replace('-', '−');
}

const isNumber = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** Where measuring loudness starts: what the core answers for a file with nothing in it. */
const SILENT_LUFS = -70;

/** The written file as the core measured it; nothing when it sent no loudness. */
export function loudnessLine(lufs?: number | null, peakDb?: number | null): string {
  if (!isNumber(lufs)) return '';
  if (lufs <= SILENT_LUFS) return 'There is no sound in it.';
  const peak = isNumber(peakDb) ? ` · peak ${signed(peakDb)} dB` : '';
  return `Loudness ${signed(lufs)} LUFS${peak}`;
}

export function fileName(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() || path;
}

/** The toast of an export that ended with nothing on screen to show it. */
export function savedToast(job: {
  format: ExportFormat;
  file: string;
  files?: readonly string[];
}): string {
  if (job.format !== 'stems') return `${job.format.toUpperCase()} saved: ${job.file}`;
  const n = job.files?.length ?? 0;
  return `${n} ${n === 1 ? 'stem' : 'stems'} saved: ${job.file}`;
}

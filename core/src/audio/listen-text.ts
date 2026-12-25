// What the agent reads: the facts of ListenData as compact, literal text. A header (key, tuning,
// how it sits on the grid), one line per bar (runs of equal bars folded, repeats of an earlier bar
// named), then the pauses and sections in bars. Under 6 000 characters for 100 bars.
import type { Beats } from '../model/types.ts';
import type { ListenBar, ListenData, ListenGrid } from './listen-types.ts';

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function noteName(midi: number): string {
  return `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

const num = (v: number) => String(Math.round(v * 100) / 100);

function barsLabel(from: number, to: number): string {
  return from === to ? `bar ${from}` : `bars ${from}-${to}`;
}

/** "bar 8 beat 3" for a song beat (beats count from 1 inside the bar, halves as .5). */
function place(beat: Beats, bpb: number): { bar: number; inBar: number } {
  const q = Math.round(beat * 8) / 8;
  const bar = Math.floor(q / bpb + 1e-6) + 1;
  return { bar, inBar: q - (bar - 1) * bpb + 1 };
}

function span(start: Beats, end: Beats, bpb: number): string {
  const a = place(start, bpb);
  const b = place(end, bpb);
  const onLines = Math.abs(a.inBar - 1) < 0.07 && Math.abs(b.inBar - 1) < 0.07;
  if (onLines) return barsLabel(a.bar, b.bar - 1);
  const from = `bar ${a.bar} beat ${num(a.inBar)}`;
  const to = b.bar === a.bar ? `beat ${num(b.inBar)}` : `bar ${b.bar} beat ${num(b.inBar)}`;
  return `${from} to ${to}`;
}

/**
 * Under this many onsets a stretch cannot show a pulse even when it has one (2-bar clips of real
 * riffs hold 8-10): the text says so rather than "no steady pulse".
 */
const FEW_ONSETS = 12;
/** A fit under this on the song grid is loose playing: keep written parts simple there. */
const LOOSE_FIT = 0.5;

function gridWords(g: ListenGrid, onsetCount: number): string {
  if (g.verdict === 'free') {
    if (g.heardTempo !== null) {
      return `free: its own pulse at ${num(g.heardTempo)} bpm (parts follow the heard beats)`;
    }
    const why = onsetCount < FEW_ONSETS ? 'too few onsets to tell a pulse' : 'no steady pulse';
    return `free, ${why} (keep parts sparse, on its strong onsets)`;
  }
  const loose = g.fit < LOOSE_FIT ? ', loose' : '';
  const tempo = g.heardTempo !== null ? `, ${num(g.heardTempo)} bpm` : '';
  if (g.verdict === 'on-grid') return `on the grid (fit ${num(g.fit)}${loose}${tempo})`;
  const way = g.offsetMs > 0 ? 'late' : 'early';
  return (
    `on the song tempo but ${num(Math.abs(g.offsetMs))} ms ${way} ` +
    `(fit ${num(g.fit)}${loose}${tempo})`
  );
}

/** The grid per stretch; touching stretches that read the same are said once. */
function gridLine(data: ListenData, bpb: number): string {
  const parts: { start: Beats; end: Beats; words: string }[] = [];
  for (const r of data.regions) {
    const count = data.onsets.filter((o) => o.beat >= r.start && o.beat < r.end).length;
    const words = gridWords(r.grid, count);
    const last = parts[parts.length - 1];
    if (last && last.words === words && Math.abs(last.end - r.start) < 1e-6) last.end = r.end;
    else parts.push({ start: r.start, end: r.end, words });
  }
  if (parts.length === 0) return gridWords(data.grid, data.onsets.length);
  return parts.map((p) => `${span(p.start, p.end, bpb)} ${p.words}`).join('; ');
}

/** Onsets on the bar's sixteenths: X strong, x weak, . none. */
function pattern(bar: ListenBar, bpb: number, strength: Map<number, number>): string {
  const n = Math.round(bpb * 4);
  const cells = new Array<string>(n).fill('.');
  for (const o of bar.onsets) {
    const i = Math.round((o - bar.start) * 4);
    if (i < 0 || i >= n) continue;
    const s = strength.get(o) ?? 0;
    cells[i] = s >= 0.6 || cells[i] === 'X' ? 'X' : 'x';
  }
  return cells.join('');
}

function rootWords(bar: ListenBar, bpb: number): string {
  if (bar.level === 'silent') return '';
  if (bar.root === null) return ' no clear root';
  if (bar.roots.length === 0) return ` ${noteName(bar.root)}`;
  return (
    ' ' +
    bar.roots
      .map((r, i) =>
        i === 0 ? noteName(r.midi) : `${noteName(r.midi)}@${num(place(r.beat, bpb).inBar)}`,
      )
      .join('>')
  );
}

export function listenText(data: ListenData, label: string): string {
  const bpb = (data.timeSig[0] * 4) / data.timeSig[1];
  const lines: string[] = [];
  const firstBar = data.bars[0]?.bar ?? 1;
  const lastBar = data.bars[data.bars.length - 1]?.bar ?? 1;
  lines.push(
    `Heard ${label}: ${barsLabel(firstBar, lastBar)} (beats ${num(data.start)}-${num(data.end)}), ` +
      `${num(data.tempo)} bpm ${data.timeSig[0]}/${data.timeSig[1]}.`,
  );
  const k = data.key;
  const played = k.pitchClasses.map((pc) => NAMES[pc]).join(' ');
  if (k.pitchClasses.length === 0) lines.push('Key: no pitched notes heard.');
  else if (k.scale === 'unclear') {
    lines.push(`Key: unclear (centre ${NAMES[k.tonic]}?); played ${played}.`);
  } else {
    lines.push(
      `Key: ${NAMES[k.tonic]} ${k.scale} (confidence ${num(k.confidence)}); played ${played}.`,
    );
  }
  if (data.notes.length > 0) {
    const sign = data.tuningCents >= 0 ? '+' : '';
    lines.push(`Tuning: ${sign}${num(data.tuningCents)} cents from A440 (note names corrected).`);
  }
  lines.push(`Grid: ${gridLine(data, bpb)}.`);
  const playing = data.bars.filter((b) => b.level !== 'silent');
  if (playing.length > 0) {
    const loudest = Math.max(...playing.map((b) => b.levelDb));
    lines.push(
      loudest - data.noiseFloorDb >= 20
        ? `Noise floor ${num(data.noiseFloorDb)} dB, playing up to ${num(loudest)} dB.`
        : `It never goes quiet (quietest ${num(data.noiseFloorDb)} dB, playing up to ${num(loudest)} dB).`,
    );
  }
  lines.push('Bars (level, root, onsets on 16ths: X strong, x weak; "as N" = same as bar N):');
  const strength = new Map(data.onsets.map((o) => [o.beat, o.strength]));
  const keyOf = (b: ListenBar) =>
    b.level === 'silent' ? 'silent' : `${b.level}${rootWords(b, bpb)} ${pattern(b, bpb, strength)}`;
  const seen = new Map<string, number>();
  let i = 0;
  while (i < data.bars.length) {
    const bar = data.bars[i]!;
    const key = keyOf(bar);
    let j = i;
    while (j + 1 < data.bars.length && keyOf(data.bars[j + 1]!) === key) j++;
    const range = j > i ? `${bar.bar}-${data.bars[j]!.bar}` : `${bar.bar}`;
    const earlier = seen.get(key);
    lines.push(
      earlier !== undefined && key !== 'silent' ? `${range} as ${earlier}` : `${range} ${key}`,
    );
    if (!seen.has(key)) seen.set(key, bar.bar);
    i = j + 1;
  }
  if (data.pauses.length > 0) {
    lines.push(
      `Pauses: ${data.pauses.map((p) => `${span(p.start, p.end, bpb)} (beats ${num(p.start)}-${num(p.end)})`).join('; ')}.`,
    );
  } else lines.push('Pauses: none.');
  if (data.sections.length > 0) {
    lines.push(
      `Sections: ${data.sections.map((s) => `${span(s.start, s.end, bpb)} ${s.level}`).join('; ')}.`,
    );
  }
  return lines.join('\n');
}

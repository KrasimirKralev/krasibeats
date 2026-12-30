// The agent's view of the song (`song_summary` in `kb mcp`): compact text with every id the tools
// take, positions as 1-based bars (how humans count) next to the beats the tools use.
import { groupLevel, tracksOf } from '../model/groups.ts';
import { clipEnd } from '../model/lookup.ts';
import { beatsPerBar, beatToBar, EPS } from '../model/time.ts';
import { DRUM_IDS } from '../model/types.ts';
import type { Clip, DrumClip, Effect, Song } from '../model/types.ts';
import { isWrittenBassFile } from '../music/bass-name.ts';

/** Up to this many hits a drum clip lists each hit with its id; above, its hits per bar. */
const LISTED_HITS = 32;

const fmt = (value: number): string => String(Math.round(value * 1000) / 1000 || 0);

/**
 * A word of the song on one line, without quotes of its own and not longer than a name may be: a
 * song file from elsewhere may hold anything, and what it says must not pass for a line of ours.
 */
function plain(word: string): string {
  const line = word
    .replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ')
    .replaceAll('"', "'")
    .trim();
  return line.length > 100 ? `${line.slice(0, 100)}…` : line;
}

/** What the player called something, as the agent reads it everywhere: in quotes. */
export const quoted = (name: string): string => `"${plain(name)}"`;

/** "bar 3" on a bar line, else "bar 3 beat 2.5" (beat in the time signature's unit, from 1). */
export function barLabel(beat: number, timeSig: [number, number]): string {
  const pos = beatToBar(beat, timeSig);
  return Math.abs(pos.beat - 1) < EPS ? `bar ${pos.bar}` : `bar ${pos.bar} beat ${fmt(pos.beat)}`;
}

export function pointLabel(beat: number, timeSig: [number, number]): string {
  return `${barLabel(beat, timeSig)} (beat ${fmt(beat)})`;
}

/** "bars 1-4 (beats 0-16)" when it starts and ends on bar lines, else "bar 1 beat 3 to bar 2". */
export function spanLabel(start: number, end: number, timeSig: [number, number]): string {
  const beats = `beats ${fmt(start)}-${fmt(end)}`;
  const a = beatToBar(start, timeSig);
  const b = beatToBar(end, timeSig);
  if (Math.abs(a.beat - 1) < EPS && Math.abs(b.beat - 1) < EPS) {
    const last = b.bar - 1;
    return last <= a.bar ? `bar ${a.bar} (${beats})` : `bars ${a.bar}-${last} (${beats})`;
  }
  return `${barLabel(start, timeSig)} to ${barLabel(end, timeSig)} (${beats})`;
}

function effectsLine(effects: Effect[]): string {
  if (effects.length === 0) return 'none';
  return effects
    .map((e) => {
      const params = Object.entries(e.params)
        .map(([k, v]) => `${plain(k)} ${fmt(v)}`)
        .join(', ');
      return `${e.type} [${e.id}] ${e.on ? 'on' : 'off'} (${params})`;
    })
    .join('; ');
}

/**
 * A long drum clip as its hits per bar: a written part is hundreds of hits, and one line per hit
 * with its id was most of a real song's summary. Beats are quarter notes from 1 in
 * the song's bar, as the tools count them; a bar equal to an earlier one only names it. Bars are
 * compared on drums and beats only, so bars that differ only in velocity fold (a written part's
 * kick velocity follows each accent's strength); each drum's velocity range is given once for the
 * whole clip.
 */
function drumBars(clip: DrumClip, song: Song): string[] {
  const perBar = beatsPerBar(song.timeSig);
  const bars = new Map<number, Map<string, number[]>>();
  const velocities = new Map<string, { low: number; high: number }>();
  for (const note of clip.notes) {
    const bar = beatToBar(clip.start + note.beat, song.timeSig).bar;
    const drums = bars.get(bar) ?? new Map<string, number[]>();
    bars.set(bar, drums);
    const beats = drums.get(note.drum) ?? [];
    drums.set(note.drum, beats);
    beats.push(clip.start + note.beat - (bar - 1) * perBar + 1);
    const range = velocities.get(note.drum) ?? { low: note.velocity, high: note.velocity };
    velocities.set(note.drum, {
      low: Math.min(range.low, note.velocity),
      high: Math.max(range.high, note.velocity),
    });
  }
  const ranges = DRUM_IDS.filter((d) => velocities.has(d)).map((drum) => {
    const { low, high } = velocities.get(drum)!;
    return `${drum} ${low === high ? low : `${low}-${high}`}`;
  });
  const lines: string[] = [`  velocities: ${ranges.join(', ')}`];
  const firstWith = new Map<string, number>();
  let run: { from: number; to: number; as: number } | null = null;
  const flush = () => {
    if (!run) return;
    const which = run.from === run.to ? `bar ${run.from}` : `bars ${run.from}-${run.to}`;
    lines.push(`  ${which} as bar ${run.as}`);
    run = null;
  };
  for (const bar of [...bars.keys()].sort((a, b) => a - b)) {
    const drums = bars.get(bar)!;
    const text = DRUM_IDS.filter((d) => drums.has(d))
      .map(
        (drum) =>
          `${drum} ${drums
            .get(drum)!
            .sort((a, b) => a - b)
            .map(fmt)
            .join(' ')}`,
      )
      .join(', ');
    const same = firstWith.get(text);
    if (same === undefined) {
      flush();
      firstWith.set(text, bar);
      lines.push(`  bar ${bar}: ${text}`);
    } else if (run && run.as === same && run.to === bar - 1) {
      run.to = bar;
    } else {
      flush();
      run = { from: bar, to: bar, as: same };
    }
  }
  flush();
  return lines;
}

function clipLines(clip: Clip, song: Song): string[] {
  const where = spanLabel(clip.start, clipEnd(clip), song.timeSig);
  if (clip.kind === 'drums') {
    if (clip.notes.length > LISTED_HITS) {
      return [
        `- drum clip ${quoted(clip.name)} [${clip.id}] ${where}, ${clip.notes.length} hits, per bar ` +
          '(beats in the bar from 1; ids: drums_notes):',
        ...drumBars(clip, song),
      ];
    }
    const notes = clip.notes.map(
      (n) => `${plain(n.drum)} @${fmt(n.beat)} v${n.velocity} [${n.id}]`,
    );
    return [
      `- drum clip ${quoted(clip.name)} [${clip.id}] ${where}, ${clip.notes.length} notes` +
        (notes.length ? ` (beats from the clip start): ${notes.join(', ')}` : ''),
    ];
  }
  const active = clip.takes[clip.activeTake];
  const written = active && isWrittenBassFile(active.file);
  const takes = clip.takes.map((t, i) => {
    const active = i === clip.activeTake ? ' (active)' : '';
    return `${i}: ${plain(t.file)} offset ${fmt(t.offset)} s${active}`;
  });
  return [
    `- audio clip ${quoted(clip.name)} [${clip.id}] ${where}, ` +
      (written ? 'written bass: read its notes with bass_notes, ' : '') +
      `gain ${fmt(clip.gain)} dB, fades in ${fmt(clip.fadeIn)} s / out ${fmt(clip.fadeOut)} s`,
    `  takes (index: file): ${takes.join('; ')}`,
  ];
}

/** The groups with their tracks as the list under them counts these; nothing without a group. */
function groupLines(song: Song): string[] {
  const groups = song.groups.map((group) => {
    const tracks = tracksOf(song, group.id);
    const first = song.tracks.indexOf(tracks[0]!) + 1;
    const s = song.session.groups[group.id];
    const flags = [s?.mute ? ', muted' : '', s?.solo ? ', solo' : ''].join('');
    return (
      `${quoted(group.name)} [${group.id}] ` +
      `${tracks.length === 1 ? `track ${first}` : `tracks ${first}-${first + tracks.length - 1}`}, ` +
      `volume ${fmt(groupLevel(tracks))} dB (its loudest fader)${flags}`
    );
  });
  return groups.length > 0 ? [`Groups: ${groups.join('; ')}`] : [];
}

export function songSummary(song: Song): string {
  const [num, den] = song.timeSig;
  const { loop, click, countInBars } = song.session;
  const lines = [
    `Song ${quoted(song.name)}: ${fmt(song.tempo)} BPM, ${num}/${den}, ` +
      `${fmt(beatsPerBar(song.timeSig))} beats per bar. Tools take beats (quarter notes from the ` +
      `song start); bar 1 starts at beat 0.`,
    `Loop ${loop.on ? 'on' : 'off'}: ${spanLabel(loop.start, loop.end, song.timeSig)}. ` +
      `Click ${click ? 'on' : 'off'}. Count-in ${countInBars} bar${countInBars === 1 ? '' : 's'}.`,
    song.markers.length
      ? `Markers: ${song.markers
          .map((m) => `${quoted(m.name)} [${m.id}] at ${pointLabel(m.beat, song.timeSig)}`)
          .join('; ')}`
      : 'Markers: none',
    ...groupLines(song),
    'Tracks (top to bottom):',
  ];
  song.tracks.forEach((track, index) => {
    const s = song.session.tracks[track.id];
    const flags = [
      s?.armed ? 'armed' : '',
      s?.monitor ? 'monitor on' : '',
      s?.mute ? 'muted' : '',
      s?.solo ? 'solo' : '',
    ].filter(Boolean);
    lines.push(
      `${index + 1}. ${quoted(track.name)} [${track.id}] ${track.kind}, ${track.color}, ` +
        `input ${s?.input ?? 'none'}, volume ${fmt(track.volume)} dB, pan ${fmt(track.pan)}, ` +
        `reverb send ${fmt(track.reverbSend)} dB${flags.length ? `, ${flags.join(', ')}` : ''}`,
      `   effects: ${effectsLine(track.effects)}`,
    );
    if (track.clips.length === 0) lines.push('   clips: none');
    for (const clip of track.clips) lines.push(...clipLines(clip, song).map((l) => `   ${l}`));
  });
  lines.push(
    `Reverb bus: volume ${fmt(song.reverb.volume)} dB; ` +
      `effects: ${effectsLine(song.reverb.effects)}`,
    `Master: volume ${fmt(song.master.volume)} dB; effects: ${effectsLine(song.master.effects)}`,
  );
  return lines.join('\n');
}

// What is selected in the song, as the agent pop-up's chip shows it and `agent.send` sends it: the
// agent cannot see the window, so "make this louder" needs it said along.
import type { Beats, Song } from '../../../core/src/model/types.ts';
import { barSpan, counted } from './format.ts';
import { clipRefs, isRange, spanOf, type TimeSelection } from './selection.ts';

/** `focus` of `agent.send`. */
export interface AgentFocus {
  trackIds: string[];
  clipIds?: string[];
  start: Beats;
  end: Beats;
}

export interface AboutChip {
  /** "GUITAR", "2 TRACKS", "GUITAR · 2 CLIPS". */
  who: string;
  /** "bars 5–9". */
  bars: string;
  focus: AgentFocus;
  /** The same while the same things are selected, also when a selected clip moves. */
  key: string;
}

/** Null when nothing is selected. A track that is only chosen is no selection: a click does that. */
export function agentFocus(
  song: Pick<Song, 'timeSig' | 'tracks'>,
  chosen: { selection: TimeSelection | null; selectedClips: readonly string[] },
): AboutChip | null {
  const bars = (start: Beats, end: Beats) => barSpan(start, end, song.timeSig);
  if (isRange(chosen.selection)) {
    const { start, end, trackIds } = chosen.selection;
    const tracks = song.tracks.filter((t) => trackIds.includes(t.id));
    if (tracks.length === 0) return null;
    const all = tracks.length === song.tracks.length ? 'ALL' : tracks.length;
    const focus = { trackIds: tracks.map((t) => t.id), start, end };
    return {
      who: tracks.length === 1 ? tracks[0]!.name.toUpperCase() : `${all} TRACKS`,
      bars: bars(start, end),
      focus,
      key: JSON.stringify(focus),
    };
  }
  const refs = clipRefs(song as Song, chosen.selectedClips);
  const span = spanOf(refs);
  if (!span) return null;
  const tracks = song.tracks.filter((t) => refs.some((r) => r.track === t));
  const clipIds = refs.map((r) => r.clip.id);
  const several = refs.length > 1 ? counted(refs.length, 'clip').toUpperCase() : '';
  const name = tracks.length === 1 ? tracks[0]!.name.toUpperCase() : '';
  return {
    who: [name, several].filter(Boolean).join(' · '),
    bars: bars(span.start, span.end),
    focus: { trackIds: tracks.map((t) => t.id), clipIds, ...span },
    key: clipIds.join(),
  };
}

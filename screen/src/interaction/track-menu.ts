// The right-click menu on a track: which actions it offers and which are on, and the question
// it asks before a step that would drop takes.
export type TrackAction =
  'rename' | 'moveUp' | 'moveDown' | 'group' | 'takeOut' | 'duplicate' | 'double' | 'remove';

export interface TrackMenuItem {
  action: TrackAction;
  label: string;
  keys: string;
  enabled: boolean;
  /** Words on a line of their own under the row: what it does, or why it is greyed. */
  line?: string;
}

/** A name in a menu's row: a long one would make the menu as wide as the window. */
const short = (name: string) => (name.length > 20 ? `${name.slice(0, 20).trimEnd()}…` : name);

/**
 * Always the same in the same places, like the lanes' menu; a track in a group has one more, the
 * way out of it. DELETE TRACK is the last one, as far from RENAME as the menu allows. A track at an
 * end cannot move further that way, and a drum track has no part to be played a second time.
 */
export function trackMenuItems(at: {
  /** There is a place for it further up, or down. */
  up: boolean;
  down: boolean;
  kind: 'audio' | 'drums';
  /** The name of the group it is in. */
  group: string | null;
}): TrackMenuItem[] {
  const audio = at.kind === 'audio';
  const group = at.group === null ? null : short(at.group);
  return [
    { action: 'rename', label: 'RENAME', keys: 'F2', enabled: true },
    { action: 'moveUp', label: 'MOVE UP', keys: 'ALT+↑', enabled: at.up },
    { action: 'moveDown', label: 'MOVE DOWN', keys: 'ALT+↓', enabled: at.down },
    {
      action: 'group',
      label: group === null ? 'GROUP TRACKS…' : `TRACKS OF ${group}…`,
      keys: '',
      enabled: true,
    },
    ...(group === null
      ? []
      : [{ action: 'takeOut' as const, label: `TAKE OUT OF ${group}`, keys: '', enabled: true }]),
    { action: 'duplicate', label: 'DUPLICATE TRACK', keys: '', enabled: true },
    {
      action: 'double',
      label: 'DOUBLE TRACK',
      keys: '',
      enabled: audio,
      line: audio
        ? 'Same sound on a new track, panned apart, armed for your second take'
        : 'Only an audio track can be doubled',
    },
    { action: 'remove', label: 'DELETE TRACK', keys: '', enabled: true },
  ];
}

/**
 * The rows under DELETE TRACK: on an audio track what can be made from its recording, on a drum
 * track the drums of a record.
 */
export type MusicAction = 'drums' | 'bass' | 'consolidate' | 'sync' | 'record';

export interface MusicItem {
  action: MusicAction;
  label: string;
  enabled: boolean;
  /** Why the row is greyed, said on a line of its own under it (a greyed row reads too faint). */
  why?: string;
}

const MUSIC: { action: MusicAction; label: string; working: string }[] = [
  { action: 'drums', label: 'MAKE DRUMS FROM THIS', working: 'MAKING DRUMS…' },
  { action: 'bass', label: 'MAKE BASS FROM THIS', working: 'MAKING BASS…' },
  { action: 'consolidate', label: 'CONSOLIDATE CLIPS', working: 'CONSOLIDATING…' },
  // Only measures: it opens the sync panel, never runs as a job of the track.
  { action: 'sync', label: 'CHECK SYNC…', working: 'CHECK SYNC…' },
];

/**
 * A drum track gets one: drums and bass follow a recording, and joining drum clips is Ctrl+J.
 * A row whose command is still working says so and cannot start it a second time; the others
 * stay usable. With nothing recorded every row is greyed and one line says why.
 */
export function musicItems(
  track: { kind: 'audio' | 'drums'; clips: number },
  working: readonly TrackJob['action'][],
): { items: MusicItem[]; note: string | null } {
  if (track.kind !== 'audio')
    return {
      items: [{ action: 'record', label: 'DRUMS FROM A LINK…', enabled: true }],
      note: null,
    };
  const empty = track.clips === 0;
  const items = MUSIC.map(({ action, label, working: busy }): MusicItem => {
    if (working.includes(action)) return { action, label: busy, enabled: false };
    if (empty) return { action, label, enabled: false };
    if (action === 'consolidate' && track.clips < 2)
      return { action, label, enabled: false, why: 'One clip only: nothing to join' };
    return { action, label, enabled: true };
  });
  return { items, note: empty ? 'Nothing recorded on this track yet' : null };
}

/** A command at work on a track (it outlives the menu that started it). */
export interface TrackJob {
  id: number;
  trackId: string;
  action: MusicAction | 'oneTrack';
}

/**
 * What a track's header says while a command works on it: LISTENING… while the core hears it to
 * write drums or bass (that is the long part), JOINING… while its clips are consolidated or it
 * becomes one track with others. A plain word, never a blink.
 */
export function jobBadge(
  jobs: readonly TrackJob[],
  trackId: string,
  name: string,
): { text: string; label: string } | null {
  const mine = new Set(jobs.filter((j) => j.trackId === trackId).map((j) => j.action));
  const parts = (['drums', 'bass'] as const).filter((a) => mine.has(a));
  if (parts.length > 0)
    return { text: 'LISTENING…', label: `${name}: listening to it to make ${parts.join(' and ')}` };
  if (mine.has('consolidate'))
    return { text: 'JOINING…', label: `${name}: consolidating its clips` };
  if (mine.has('oneTrack'))
    return { text: 'JOINING…', label: `${name}: being made one track with others` };
  return null;
}

/** The small question the window asks before a step that drops something. */
export interface AskText {
  title: string;
  text: string;
  yes: string;
  no: string;
}

/** Seconds of the gaps between clips (beats in, the song's tempo): what a join fills with silence. */
function gapSeconds(clips: readonly { start: number; length: number }[], tempo: number): number {
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  let gap = 0;
  let end = sorted[0]?.start ?? 0;
  for (const c of sorted) {
    if (c.start > end) gap += c.start - end;
    end = Math.max(end, c.start + c.length);
  }
  return (gap * 60) / tempo;
}

const seconds = (s: number) => `${s < 10 ? s.toFixed(1).replace(/\.0$/, '') : Math.round(s)} s`;
const takes = (n: number) => (n === 1 ? '1 other take is' : `${n} other takes are`);

/**
 * Joining renders the clips' audio into one new clip from the first start to the last end: only
 * the take each clip plays goes in (a clip with N takes leaves N − 1 out; the core's
 * `takesLostByJoin` says the same, and `clip.join` answers `droppedTakes`), and the gaps between
 * the clips become silence in it. Asked before, never after; null when neither happens.
 */
interface JoinClip {
  kind: string;
  name: string;
  start: number;
  length: number;
  takes?: readonly { file?: string; offset?: number }[];
  activeTake?: number;
  gain?: number;
  fadeIn?: number;
  fadeOut?: number;
}

/**
 * Pieces of one split multi-take clip, end to end, that merge back whole: the core keeps every
 * take then (core/src/model/clip-ops.ts `takesLostByJoin`: mergeable and keepsEveryTake).
 */
export function keepsEveryTake(clips: readonly JoinClip[], tempo: number): boolean {
  const list = [...clips].sort((a, b) => a.start - b.start);
  const head = list[0];
  if (!head || list.some((c) => c.kind !== 'audio' || !c.takes?.length)) return false;
  const seconds = (c: JoinClip) => (c.length * 60) / tempo;
  return list.every((b, k) => {
    if (b.takes!.length !== head.takes!.length || b.activeTake !== head.activeTake) return false;
    if (k === 0) return true;
    const a = list[k - 1]!;
    if (Math.abs(b.start - (a.start + a.length)) > 1e-6) return false;
    if (a.gain !== b.gain || (a.fadeOut ?? 0) > 0 || (b.fadeIn ?? 0) > 0) return false;
    return head.takes!.every((_, i) => {
      const ta = a.takes![i];
      const tb = b.takes![i];
      if (!ta || !tb || ta.file !== tb.file) return false;
      return Math.abs((ta.offset ?? 0) + seconds(a) - (tb.offset ?? 0)) < 1e-6;
    });
  });
}

export function consolidateAsk(
  trackName: string,
  clips: readonly JoinClip[],
  tempo: number,
): AskText | null {
  const said: string[] = [];
  // Pieces of one split clip join back with every take: nothing is left out.
  const whole = keepsEveryTake(clips, tempo);
  const several = whole
    ? []
    : clips.filter((c) => c.kind === 'audio' && (c.takes?.length ?? 0) > 1);
  const lost = several.reduce((n, c) => n + (c.takes?.length ?? 1) - 1, 0);
  if (several.length === 1) {
    const one = several[0]!;
    said.push(
      `${one.name} has ${one.takes?.length} takes: only the one that plays goes into the ` +
        `joined clip, ${takes(lost)} left out.`,
    );
  } else if (several.length > 1) {
    said.push(
      `${several.length} of its ${clips.length} clips have more than one take: only the take ` +
        `each clip plays goes into the joined clip, ${takes(lost)} left out.`,
    );
  }
  const gap = gapSeconds(clips, tempo);
  // A twentieth of a second: rounding between clips laid end to end, not a pause.
  if (gap >= 0.05) {
    said.push(
      `The gaps between its clips (${seconds(gap)} in all) become silence in the joined clip.`,
    );
  }
  if (said.length === 0) return null;
  return {
    title: `CONSOLIDATE CLIPS ON ${trackName}?`,
    text: `${said.join(' ')} CTRL+Z undoes it.`,
    yes: 'CONSOLIDATE',
    no: 'CANCEL',
  };
}

/**
 * Where a menu asked for at (x, y) opens: at the pointer when the pointer is on the thing that
 * was right-clicked, else on that thing itself. The menu key and Shift+F10 come with no pointer
 * (or one from anywhere on the screen); the menu must still open on its track.
 */
export function menuPlace(
  x: number,
  y: number,
  box: { left: number; top: number; right: number; bottom: number },
): { x: number; y: number } {
  const inside = x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  if (inside && (x !== 0 || y !== 0)) return { x, y };
  return {
    x: Math.round(Math.min(box.left + 24, box.right)),
    y: Math.round(Math.min(box.top + 24, box.bottom)),
  };
}

/** The styles a part gets when none is asked for: the toast does not name them. */
const DEFAULT_STYLE_WORDS = new Set(['follow', 'bassist', 'both']);

/**
 * The toast after MAKE DRUMS / MAKE BASS: the core's summary without its closing stop (". ·" read
 * twice) and without the default style words ("(bassist, both)"), then the undo key when there is
 * something to undo.
 */
export function partToast(summary: string): string {
  const words = summary
    .trim()
    .replace(/\.+$/, '')
    .replace(/ \(([a-z-]+(?:, [a-z-]+)*)\):/, (_, inner: string) => {
      const kept = inner.split(', ').filter((w) => !DEFAULT_STYLE_WORDS.has(w));
      return kept.length ? ` (${kept.join(', ')}):` : ':';
    });
  return words.startsWith('Nothing new in ') ? words : `${words} · CTRL+Z undoes it`;
}

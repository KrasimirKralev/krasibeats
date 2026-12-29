import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import type { BassNote, BassSound } from '../../../core/src/audio/parts-types.ts';
import type { AudioClip, Song, Track } from '../../../core/src/model/types.ts';
import { readAgain, writeBass, type BassHow } from '../actions-bass.ts';
import { ApiError, call } from '../api/client.ts';
import { notify, server, setUi, toast, toastDone, ui, useStore } from '../api/store.ts';
import type { BassNotes } from '../api/types.ts';
import {
  FEELS,
  WAYS,
  chosenBy,
  firstScroll,
  hasRecording,
  heardLength,
  isSharp,
  leftBehind,
  moved,
  octave,
  nextChosen,
  noteName,
  rowsOf,
  sameNotes,
  soundChoices,
  without,
} from '../interaction/bass-roll.ts';
import { passedThreshold } from '../interaction/drag.ts';
import { columnCount } from '../interaction/drum-grid.ts';
import { beatsPerBar, counted, formatBarBeat } from '../interaction/format.ts';
import { findClip } from '../interaction/selection.ts';
import { GridPlayLine } from './GridPlayLine.tsx';
import { useEscape } from './use-held.ts';

const LABEL_W = 52;
const MIN_ROW_H = 11;
const MAX_ROW_H = 20;
const PX_PER_BEAT = 48;
/** A sixteenth: how far a note goes with one key, or from line to line under the mouse. */
const STEP = 0.25;

/** Changes that are not written yet, and how to step back and forward through them. */
interface Draft {
  notes: BassNote[];
  past: BassNote[][];
  next: BassNote[][];
}

/**
 * By `Loaded.key`, so closing the panel, another take and another song lose nothing that was
 * moved: it is there again, not written yet, when the same notes are open again.
 */
const drafts = new Map<string, Draft>();
const draftOf = (bass: Loaded): Draft =>
  drafts.get(bass.key) ?? { notes: bass.notes, past: [], next: [] };

interface Drag {
  id: number;
  x0: number;
  y0: number;
  /** The notes and the choice the drag started from. */
  chosen: number[];
  /** Set by a press on one of several chosen notes: let go without a move, it alone is chosen. */
  alone: number | null;
  on: boolean;
}

interface Loaded extends BassNotes {
  clipId: string;
  /** The take these are the notes of. */
  file: string;
  /**
   * Everything that decides what `bass.notes` answers: two clips can be cut from one file, and a
   * cut or another tempo gives the notes other beats.
   */
  key: string;
}

const bassRef = (song: Song, clipId: string | null) => {
  const ref = clipId ? findClip(song, clipId) : null;
  return ref?.clip.kind === 'audio' ? { clip: ref.clip as AudioClip, track: ref.track } : null;
};

/** The notes of a written bass: move them, take some out, and have it made another way. */
export function BassRoll({ song }: { song: Song }) {
  const clipId = useStore(ui, (s) => s.bassClipId);
  const wait = useStore(ui, (s) => s.clipWait);
  const rev = useStore(server, (s) => s.rev);
  const songDir = useStore(server, (s) => s.songDir);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const ref = bassRef(song, clipId);
  const take = ref?.clip.takes[ref.clip.activeTake];
  const file = take?.file;
  const key = [songDir, clipId, file, take?.offset, ref?.clip.length, song.tempo].join('|');

  // As in the drum grid: a clip the core just made may reach the song after the reply that opened
  // it. Gone after that (undo, delete), or never a bass: the mixer is back.
  const waiting = !ref && wait?.clipId === clipId && rev < wait.rev;
  useEffect(() => {
    if (clipId && !ref && !waiting) setUi({ bassClipId: null });
  }, [clipId, ref, waiting]);

  useEffect(() => {
    if (!clipId || !file) return;
    let gone = false;
    call<BassNotes>('bass.notes', { clipId }).then(
      ({ result }) => {
        if (!gone) setLoaded({ ...result, clipId, file, key });
      },
      (err: unknown) => {
        if (gone) return;
        if (!(err instanceof ApiError)) console.error('bass.notes', err);
        toast(err instanceof ApiError ? err.message : 'The notes of this bass could not be read.');
        setUi({ bassClipId: null });
      },
    );
    return () => {
      gone = true;
    };
  }, [clipId, file, key]);

  if (!ref || !clipId) return null;
  if (loaded?.clipId !== clipId)
    return (
      <section className="drums box" aria-label={`Notes of ${ref.clip.name}`} aria-busy="true" />
    );
  // One panel for as long as the clip is open: after WRITE the keys, the choice and the place that
  // is seen stay where they are.
  return (
    <Notes
      key={clipId}
      song={song}
      clip={ref.clip}
      track={ref.track}
      bass={loaded}
      stale={loaded.key !== key}
    />
  );
}

interface NotesProps {
  song: Song;
  clip: AudioClip;
  track: Track;
  bass: Loaded;
  /** The clip plays something else than `bass` by now, and its notes are on the way. */
  stale: boolean;
}

function Notes({ song, clip, track, bass, stale }: NotesProps) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(bass));
  const [chosen, setChosen] = useState<number[]>([]);
  const [shift, setShift] = useState({ beats: 0, semitones: 0 });
  const [writing, setWriting] = useState(false);
  /** The song has what was sent from here from this rev on. */
  const [until, setUntil] = useState(0);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const scroll = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);

  const [of, setOf] = useState(bass.key);
  if (of !== bass.key) {
    const there = draftOf(bass);
    setOf(bass.key);
    setDraft(there);
    if (!sameNotes(there.notes, draft.notes)) setChosen([]);
  }

  const { notes, past, next } = draft;
  const changed = !sameNotes(notes, bass.notes);
  const goTo = (d: Draft, picked: number[]) => {
    if (d.past.length || d.next.length) drafts.set(bass.key, d);
    else drafts.delete(bass.key);
    setDraft(d);
    setChosen(picked);
  };
  const change = (to: BassNote[], picked: number[]) => {
    if (!sameNotes(to, notes)) goTo({ notes: to, past: [...past, notes], next: [] }, picked);
  };
  const stepBack = () => {
    const last = past.at(-1);
    if (last) goTo({ notes: last, past: past.slice(0, -1), next: [notes, ...next] }, []);
  };
  const stepOn = () => {
    const first = next[0];
    if (first) goTo({ notes: first, past: [...past, notes], next: next.slice(1) }, []);
  };

  // Opened with the keyboard, from a track's button: the keys go on in the notes, and back there
  // when the panel closes.
  useLayoutEffect(() => {
    const button = document.activeElement;
    if (!(button instanceof HTMLElement) || !button.matches('[data-bass]:focus-visible')) return;
    const own = list.current;
    own?.focus({ preventScroll: true });
    return () => {
      if (document.activeElement === own) button.focus({ preventScroll: true });
    };
  }, []);

  /** The notes that WRITE sent: they are out of sight because they are in the new take. */
  const sent = useRef<string | null>(null);
  const seen = useRef({ key: bass.key, file: bass.file, changed });
  useEffect(() => {
    const was = seen.current;
    seen.current = { key: bass.key, file: bass.file, changed };
    if (was.key === bass.key) return;
    if (was.changed && was.key !== sent.current) toast(leftBehind(track.name, clip, was.file));
    sent.current = null;
  });

  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const measure = () => setBox({ width: el.clientWidth, height: el.clientHeight });
    // Now, before anything is drawn: the observer comes a frame later, and the notes would jump.
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** The notes go back to where they were taken from. */
  const cancel = () => {
    drag.current = null;
    esc.end();
    setShift({ beats: 0, semitones: 0 });
  };
  const esc = useEscape(cancel);
  // Another take came under the hand: what it held is not there any more.
  useEffect(() => {
    if (stale && drag.current) cancel();
  }, [stale]);

  // ---- where things are ------------------------------------------------------------------

  const { width, height } = box;
  const cols = columnCount(clip.length, 1);
  const px = Math.max(PX_PER_BEAT, (width - LABEL_W) / cols);
  // The rows stay as they are while a note is in the hand.
  const rows = rowsOf(notes, Math.ceil(height / MAX_ROW_H));
  const rowH = Math.min(MAX_ROW_H, Math.max(MIN_ROW_H, Math.floor(height / rows.length)));
  const highest = rows[0]!;
  const above = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || height === 0) return;
    if (above.current === null) el.scrollTop = firstScroll(notes, highest, rowH, height);
    // A note went higher than any before: more rows over it, and what is seen stays where it is.
    else el.scrollTop += (highest - above.current) * rowH;
    above.current = highest;
    // Only when the rows are first there and when they begin elsewhere, not at every note.
  }, [height === 0, highest]);
  const perBar = beatsPerBar(song.timeSig);
  const dragged = drag.current?.on
    ? moved(notes, drag.current.chosen, shift.beats, shift.semitones, clip.length)
    : null;
  const shown = dragged?.notes ?? notes;
  const picked = new Set(dragged?.chosen ?? chosen);

  /** Keyboard only: the note the keys are on is brought into sight. */
  const show = (i: number, from = notes) => {
    const el = scroll.current;
    const n = from[i];
    if (!el || !n) return;
    const x = n.beat * px;
    const seen = el.clientWidth - LABEL_W;
    if (x < el.scrollLeft || x > el.scrollLeft + seen - 40)
      el.scrollLeft = Math.max(0, x - seen / 3);
    const y = (highest - n.midi) * rowH;
    if (y < el.scrollTop || y > el.scrollTop + el.clientHeight - rowH)
      el.scrollTop = Math.max(0, y - el.clientHeight / 2);
  };

  // ---- the mouse ---------------------------------------------------------------------------

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || busy) return;
    const el = (e.target as Element).closest<HTMLElement>('[data-note]');
    if (!el) {
      setChosen([]);
      // A press between the notes puts the play line there, as in the song: SPACE plays from it.
      const { playing, recording, countIn } = server.get().transport;
      const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
      if (!playing && !recording && !countIn)
        setUi({ cursor: clip.start + Math.min(clip.length, Math.max(0, x / px)) });
      return;
    }
    const at = Number(el.dataset.note);
    const add = e.ctrlKey || e.metaKey;
    const now = chosenBy(chosen, at, { add, range: e.shiftKey });
    setChosen(now);
    if (!now.includes(at)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const alone = !add && !e.shiftKey && now.length > 1 ? at : null;
    drag.current = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      chosen: now,
      alone,
      on: false,
    };
    esc.begin();
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const [dx, dy] = [e.clientX - d.x0, e.clientY - d.y0];
    if (!d.on && !passedThreshold(dx, dy)) return;
    d.on = true;
    // In sixteenths from where it was played, so a note keeps its own early or late; Alt: freely.
    const beats = e.altKey ? dx / px : Math.round(dx / px / STEP) * STEP;
    setShift({ beats, semitones: -Math.round(dy / rowH) });
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const to = d.on ? moved(notes, d.chosen, shift.beats, shift.semitones, clip.length) : null;
    cancel();
    if (to) change(to.notes, to.chosen);
    else if (d.alone !== null) setChosen([d.alone]);
  };

  // ---- the keys ----------------------------------------------------------------------------

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const act = keyAct(e, ctrl);
    if (!act) return;
    // Also while it writes: ALT+→ in here must never go on to the song and move the whole clip.
    e.preventDefault();
    e.stopPropagation();
    // A note that is in the hand stays in it.
    if (!busy && !drag.current) act();
  };
  const keyAct = (e: KeyboardEvent, ctrl: boolean): (() => void) | null => {
    const side = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const rise = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
    const go = (to: ReturnType<typeof moved>) => {
      change(to.notes, to.chosen);
      show(to.chosen[0] ?? 0, to.notes);
    };
    // Nothing to step through in here: they are the song's.
    if (ctrl && e.code === 'KeyZ' && !e.shiftKey && past.length > 0) return stepBack;
    if (ctrl && (e.code === 'KeyY' || e.code === 'KeyZ') && next.length > 0) return stepOn;
    if (ctrl && e.code === 'KeyA') return () => setChosen(notes.map((_, i) => i));
    // The song would take the whole clip, and put it over a recording.
    if (ctrl && chosen.length > 0 && ['KeyC', 'KeyX', 'KeyV', 'KeyD'].includes(e.code))
      return () => notify('Notes cannot be copied yet');
    if (ctrl) return null;
    if (rise)
      return () =>
        go(
          e.shiftKey
            ? octave(notes, chosen, rise, clip.length)
            : moved(notes, chosen, 0, rise, clip.length),
        );
    if (side && e.altKey) return () => go(moved(notes, chosen, side * STEP, 0, clip.length));
    if (side)
      return () => {
        const from = side > 0 ? chosen.at(-1) : chosen[0];
        const first = notes.findIndex((n) => n.beat * px >= (scroll.current?.scrollLeft ?? 0));
        const to = from === undefined ? Math.max(0, first) : from + side;
        const at = Math.min(notes.length - 1, Math.max(0, to));
        setChosen([at]);
        show(at);
      };
    if (e.key === 'Delete' || e.key === 'Backspace')
      // In here they are about the notes, never about the whole clip.
      return () => {
        if (chosen.length === 0) return;
        const left = without(notes, chosen);
        change(left, nextChosen(chosen, left.length));
      };
    if (e.key === 'Enter' && changed) return () => void write();
    return null;
  };

  // ---- what goes to the core -----------------------------------------------------------------

  const jobs = useStore(ui, (s) => s.jobs);
  const rev = useStore(server, (s) => s.rev);
  const from = bass.source;
  const source = from && song.tracks.find((t) => t.id === from.trackId);
  const reading = !!source && jobs.some((j) => j.trackId === source.id && j.action === 'bass');
  // Until the notes on the page are the clip's own again: what is moved before that is lost.
  const busy = writing || reading || stale || rev < until;

  const send = async (to: BassNote[], sound: BassSound) => {
    if (busy) return;
    setWriting(true);
    sent.current = bass.key;
    const written = drafts.get(bass.key);
    const done = await writeBass(clip.id, clip.takes[clip.activeTake]?.id, to, sound);
    if (done) {
      // Written: they are the new take's own notes now. Closed and opened again meanwhile, the panel
      // may have newer changes, which are not.
      if (drafts.get(bass.key) === written) drafts.delete(bass.key);
      setUntil(done.rev);
    } else sent.current = null;
    setWriting(false);
  };
  const write = () => send(notes, bass.sound);
  /** WRITE and STEP BACK are gone once nothing is left to write: the keys stay with the notes. */
  const toNotes = () => list.current?.focus({ preventScroll: true });

  const whyNot = !from
    ? 'This bass was not read from a guitar. Press BASS on a guitar track to make one'
    : !source
      ? 'The guitar it was read from is gone: the notes and the sound can still change'
      : !hasRecording(source)
        ? `${source.name} has no recording any more: the notes and the sound can still change`
        : changed
          ? 'WRITE or undo the notes you moved first'
          : null;
  const again = async (how: Partial<BassHow>) => {
    if (busy) return;
    if (!from || !source || whyNot) {
      toast(whyNot!);
      return;
    }
    const { style, transpose, feel } = from;
    const now = {
      style,
      sound: bass.sound,
      ...(transpose === undefined ? {} : { transpose }),
      ...(feel === undefined ? {} : { feel }),
    };
    const made = await readAgain({ clip, trackId: track.id }, source, { ...now, ...how });
    if (made !== null) setUntil(made);
  };

  const one = chosen.length === 1 ? notes[chosen[0]!] : undefined;
  const hint = reading
    ? `Listening to ${source!.name}…`
    : writing
      ? 'Writing the bass…'
      : one
        ? `${noteName(one.midi)} at ${formatBarBeat(clip.start + one.beat, song.timeSig)} · ↑ ↓ pitch · ALT+← → time · DEL removes it`
        : chosen.length > 1
          ? `${counted(chosen.length, 'note')} · ↑ ↓ pitch · ALT+← → time · DEL removes them`
          : changed
            ? 'You hear your changes after WRITE'
            : 'Drag a note to another pitch or time · click one and use the arrow keys';

  const pick = (on: boolean) => `mini${on ? ' on' : ''}`;

  return (
    <section className="drums bass box" aria-label={`Notes of ${clip.name}`} aria-busy={busy}>
      <div className="ptitle">
        <span className="disp">
          {track.name === clip.name ? track.name : `${track.name} · ${clip.name}`}
        </span>
        <span className="lbl hint" role="status">
          {hint}
        </span>
        <span className="bgroup" role="group" aria-label="How it follows the guitar">
          {WAYS.map((w) => (
            <button
              key={w.style}
              type="button"
              className={pick(from?.style === w.style)}
              aria-pressed={from?.style === w.style}
              aria-disabled={busy || whyNot !== null}
              title={whyNot ?? w.title}
              onClick={() => void again({ style: w.style })}
            >
              {w.label}
            </button>
          ))}
        </span>
        <span className="bgroup" role="group" aria-label="Its timing">
          {FEELS.map((f) => (
            <button
              key={f.feel}
              type="button"
              className={pick(from?.feel === f.feel)}
              aria-pressed={from?.feel === f.feel}
              aria-disabled={busy || whyNot !== null}
              title={whyNot ?? f.title}
              onClick={() => void again({ feel: f.feel })}
            >
              {f.label}
            </button>
          ))}
        </span>
        <span className="bgroup" role="group" aria-label="Its sound">
          {soundChoices(bass.sound).map(({ sound, label }) => (
            <button
              key={sound}
              type="button"
              className={pick(bass.sound === sound)}
              aria-pressed={bass.sound === sound}
              aria-disabled={busy}
              onClick={() => sound !== bass.sound && void send(notes, sound)}
            >
              {label}
            </button>
          ))}
        </span>
        {changed && (
          <>
            <button
              type="button"
              className="mini"
              aria-disabled={busy}
              title="CTRL+Z in the notes: one step back"
              onClick={() => {
                if (busy) return;
                if (past.length === 1) toNotes();
                stepBack();
              }}
            >
              Step back
            </button>
            <button
              type="button"
              className="mini go"
              aria-disabled={busy}
              title="ENTER in the notes: a new take of the bass, with the notes as they are here"
              onClick={() => {
                toNotes();
                void write();
              }}
            >
              Write
            </button>
          </>
        )}
        <button type="button" className="mini" onClick={() => setUi({ bassClipId: null })}>
          Close
        </button>
      </div>
      <div ref={scroll} className="dscroll">
        <div
          className="broll"
          style={
            {
              width: LABEL_W + cols * px,
              '--row-h': `${rowH}px`,
              '--beat-w': `${px}px`,
              '--bar-w': `${perBar * px}px`,
              '--from-bar': `${-(clip.start % perBar) * px}px`,
              '--from-beat': `${-(clip.start % 1) * px}px`,
            } as CSSProperties
          }
        >
          {rows.map((midi) => (
            <div
              key={midi}
              className={`brow${isSharp(midi) ? ' sharp' : ''}${midi % 12 === 0 ? ' c' : ''}`}
              aria-hidden="true"
            >
              <span className="dlabel">{noteName(midi)}</span>
            </div>
          ))}
          <div
            ref={list}
            className="bnotes"
            style={{ left: LABEL_W }}
            role="listbox"
            aria-multiselectable="true"
            tabIndex={0}
            aria-label="Bass notes: left and right choose a note, up and down change its pitch, Alt with left and right moves it, Delete takes it out"
            aria-activedescendant={chosen.length ? `bass-note-${chosen[0]}` : undefined}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={cancel}
            onKeyDown={keys}
          >
            {shown.map((n, i) => (
              <div
                key={i}
                id={`bass-note-${i}`}
                role="option"
                aria-selected={picked.has(i)}
                aria-label={`${noteName(n.midi)} at ${formatBarBeat(clip.start + n.beat, song.timeSig)}`}
                className={`bnote${picked.has(i) ? ' on' : ''}`}
                data-note={i}
                data-midi={n.midi}
                style={{
                  left: n.beat * px,
                  top: (highest - n.midi) * rowH,
                  width: Math.max(5, heardLength(shown, i) * px - 1),
                }}
              />
            ))}
          </div>
          <GridPlayLine
            clip={clip}
            step={1}
            cellW={px}
            labelW={LABEL_W}
            box={scroll}
            width={width}
            held={drag}
          />
        </div>
      </div>
    </section>
  );
}

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import type { ReadingState } from '../../../core/src/import/record-reader.ts';
import type { Song } from '../../../core/src/model/types.ts';
import {
  countAgain,
  offerRecord,
  readRecord,
  setRecordText,
  stopRecord,
  takeItsMeter,
} from '../actions-record.ts';
import { openSongPanel } from '../actions-song.ts';
import { copyText } from '../api/clipboard.ts';
import { shell } from '../api/shell.ts';
import { server, toast, toastDone, ui, useStore } from '../api/store.ts';
import { changedByHand, readingOf, shownReading, type Reading } from '../interaction/record-job.ts';
import {
  commandIn,
  emptyTrack,
  isUnsure,
  meterWords,
  NOT_A_SOURCE,
  otherTempos,
  placeWords,
  readingWords,
  shifted,
  sourceOf,
  workWords,
  writtenLine,
} from '../interaction/record-panel.ts';
import { SongPanel } from './SongPanels.tsx';

const FIELD = 'record-link';

/**
 * What goes from the panel with the focus on it leaves it to ✕. On the page it would be out of the
 * panel, and the next Tab at the top of the window.
 */
function useFocusLeft(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    const close = el?.closest('.recordp')?.querySelector<HTMLElement>('.close');
    return () => {
      if (el?.contains(document.activeElement)) close?.focus();
    };
  }, [ref]);
}

/** How far the reading is. The panel's own line reads the words out; the bar has the number. */
function Progress({ reading }: { reading: ReadingState }) {
  const { text, percent } = readingWords(reading);
  const row = useRef<HTMLDivElement>(null);
  useFocusLeft(row);
  return (
    <div ref={row} className="rp-work">
      <span aria-hidden="true">{text}…</span>
      <span
        className="rp-bar"
        role="progressbar"
        aria-label={text}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <i style={{ width: `${percent}%` }} />
      </span>
      <span className="rp-num" aria-hidden="true">
        {percent} %
      </span>
      <button type="button" className="mini stop" onClick={stopRecord}>
        Stop
      </button>
    </div>
  );
}

interface FixProps {
  /** Greyed, but never `disabled`: that would take the focus out of the hand of who presses it. */
  off: boolean;
  /** Which one of a few it is; left out for a button that only does something. */
  on?: boolean;
  onPress: () => void;
  children: ReactNode;
}

function Fix({ off, on, onPress, children }: FixProps) {
  return (
    <button
      type="button"
      className={`mini${on ? ' on' : ''}`}
      aria-pressed={on}
      aria-disabled={off}
      onClick={() => {
        if (!off) onPress();
      }}
    >
      {children}
    </button>
  );
}

interface WrittenProps {
  reading: Reading;
  song: Song;
  busy: boolean;
}

/** The record is in another time signature than the song had, and one press that puts it right. */
function Meter({ reading, song, busy }: WrittenProps) {
  const row = useRef<HTMLDivElement>(null);
  useFocusLeft(row);
  const meter = reading.written.seemsIn?.join('/');
  return (
    <div ref={row} className="rp-meter">
      <p>{meterWords(reading)}</p>
      <Fix off={busy} onPress={() => void takeItsMeter()}>
        {song.timeSig.join('/') === meter ? 'Write it in' : 'Set the song to'} {meter}
      </Fix>
    </div>
  );
}

/** What was written, and the few things that are most often wrong with it, each one press away. */
function Written({ reading, song, busy }: WrittenProps) {
  const { written, counting } = reading;
  const block = useRef<HTMLElement>(null);
  useFocusLeft(block);
  const changed = useMemo(() => changedByHand(reading, song), [reading, song]);
  const { half, double } = otherTempos(written.bpm);
  const shift = (by: 1 | -1) =>
    void countAgain({ shift: shifted(counting.shift, by, song.timeSig) });
  // Another tempo finds the start of the bar anew.
  const tempo = (bpm: number | null) => {
    if (bpm !== null) void countAgain({ bpm, shift: 0 });
  };
  return (
    <section ref={block} className="rp-written" aria-label="What was written">
      <div className="rp-what">
        <b>{written.title || 'The record'}</b>
        <p>{writtenLine(written, song)}</p>
        {isUnsure(written) && !written.seemsIn && (
          <p className="rp-unsure">
            Not sure about the tempo or where the bar starts. Listen, then put it right here.
          </p>
        )}
      </div>
      {written.seemsIn && <Meter reading={reading} song={song} busy={busy} />}
      <div className="rp-fix" role="group" aria-label="Tempo">
        <span className="lbl">Tempo</span>
        <Fix off={busy || half === null} onPress={() => tempo(half)}>
          Half{half === null ? '' : ` · ${half}`}
        </Fix>
        <Fix off={busy || double === null} onPress={() => tempo(double)}>
          Double{double === null ? '' : ` · ${double}`}
        </Fix>
      </div>
      <div className="rp-fix" role="group" aria-label="Start of the bar">
        <span className="lbl">Bar starts</span>
        <Fix off={busy} onPress={() => shift(-1)}>
          A beat earlier
        </Fix>
        <Fix off={busy} onPress={() => shift(1)}>
          A beat later
        </Fix>
      </div>
      <div className="rp-fix" role="group" aria-label="Timing">
        <span className="lbl">Timing</span>
        {(['record', 'grid'] as const).map((feel) => (
          <Fix
            key={feel}
            off={busy}
            on={counting.feel === feel}
            onPress={() => {
              if (counting.feel !== feel) void countAgain({ feel });
            }}
          >
            {feel === 'record' ? 'As on the record' : 'On the grid'}
          </Fix>
        ))}
      </div>
      <p className={`rp-hand${changed ? ' changed' : ''}`}>
        {changed
          ? 'This clip was changed by hand: a button here writes it anew, without that.'
          : 'Put it right first, then change hits: a button here writes the clip anew.'}
      </p>
    </section>
  );
}

/** Why nothing was written. What has to be installed can be taken from here to a terminal. */
function Refused({ why }: { why: string }) {
  const command = commandIn(why);
  const box = useRef<HTMLDivElement>(null);
  useFocusLeft(box);
  const copy = () => {
    if (!command) return;
    if (copyText(command)) toastDone(`Copied: ${command}`);
    else toast('It could not be copied: type it as it stands here');
  };
  return (
    <div ref={box} className="rp-err">
      <p role="alert">{why}</p>
      {command && (
        <button type="button" className="mini" onClick={copy}>
          Copy the command
        </button>
      )}
    </div>
  );
}

/**
 * DRUMS FROM A LINK…: a YouTube link or a sound file, and its drums are written as hits on a drum
 * track. A reading that was counted wrong is put right here without reading again. Closed, it goes
 * on working; the status bar says so.
 */
export function RecordPanel({ song }: { song: Song }) {
  const text = useStore(ui, (s) => s.recordText);
  const track = useStore(ui, (s) => s.recordTrack);
  const asked = useStore(ui, (s) => s.recordAsked);
  const records = useStore(ui, (s) => s.records);
  const reading = useStore(server, (s) => s.reading);
  const rev = useStore(server, (s) => s.rev);
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const source = sourceOf(text);
  const busy = records.job !== null || reading !== null;
  const work = workWords(reading, records.job);
  const shown = shownReading(records, song, rev);
  const wrong = text.trim() !== '' && !source;
  const done = shown && !records.refused ? `${writtenLine(shown.written, song)}.` : null;
  const doubt =
    shown &&
    (meterWords(shown) ??
      (isUnsure(shown.written) ? 'Not sure about the tempo or the bar start.' : ''));
  const said = work ?? (done && [done, doubt].join(' ').trim());
  const toWrite = () => form.current?.querySelector<HTMLElement>('button.yes')?.focus();

  // One that is written already is there to be put right, and its link to be replaced: Enter on
  // WRITE DRUMS would write it once more.
  const fresh = source !== null && !readingOf(records, source, song, rev);
  // A record that is written already gets its drums where they are, unless this track is empty.
  const place = !source || fresh || emptyTrack(song, track) ? placeWords(song, track) : null;
  useLayoutEffect(() => {
    if (document.activeElement === field.current) field.current?.select();
  }, []);

  // Asked for again while it is open: the menu that it was asked for in took the focus away.
  const start = reading ? 'button.stop' : fresh ? 'button.yes' : `#${FIELD}`;
  const answered = useRef(asked);
  useEffect(() => {
    if (answered.current === asked) return;
    answered.current = asked;
    form.current?.closest('.recordp')?.querySelector<HTMLElement>(start)?.focus();
  }, [asked]);

  // A link pasted or dropped on the window, or a file that was picked, is ready to go: Enter reads it.
  const before = useRef(text);
  useEffect(() => {
    if (before.current === text) return;
    before.current = text;
    if (source && document.activeElement !== field.current) toWrite();
  }, [text]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (source && !busy) void readRecord(source);
  };
  const pick = shell()?.pickAudio;
  const choose = async () => {
    if (busy) return;
    try {
      const [path] = await pick!(true);
      if (!path) return;
      offerRecord(path);
      toWrite();
    } catch (err) {
      console.error('drums from a record: the file picker failed', err);
      toast('The file picker did not open. Type the full path of the file instead');
    }
  };

  return (
    <SongPanel title="DRUMS FROM A LINK" name="Drums from a link" className="recordp" focus={start}>
      {/* One place for all that is read out: a line that comes and goes is often not. */}
      <p className="sr-only" role="status">
        {said}
      </p>
      <form ref={form} onSubmit={submit}>
        <label className="lbl" htmlFor={FIELD}>
          YouTube link or sound file
        </label>
        <div className="rp-line">
          <input
            ref={field}
            id={FIELD}
            type="text"
            spellCheck={false}
            autoComplete="off"
            placeholder="https://youtu.be/…"
            value={text}
            readOnly={busy}
            aria-disabled={busy}
            aria-invalid={wrong}
            aria-describedby={wrong ? `${FIELD}-why` : place ? `${FIELD}-place` : undefined}
            onChange={(e) => setRecordText(e.target.value)}
          />
          {pick && (
            <button
              type="button"
              className="mini"
              aria-disabled={busy}
              onClick={() => void choose()}
            >
              File…
            </button>
          )}
          <button type="submit" className="mini yes" aria-disabled={busy || !source}>
            Write drums
          </button>
        </div>
        {wrong && (
          <p className="rp-why" id={`${FIELD}-why`}>
            {NOT_A_SOURCE}
          </p>
        )}
        {place && (
          <p className="rp-place" id={`${FIELD}-place`}>
            {place}
          </p>
        )}
      </form>
      {reading && <Progress reading={reading} />}
      {work && !reading && (
        <p className="rp-work" aria-hidden="true">
          {work}
        </p>
      )}
      {records.refused && !busy && <Refused why={records.refused} />}
      {shown && <Written reading={shown} song={song} busy={busy} />}
      <p className="rp-note">
        It hears kick, snare, toms, hats and cymbals in the finished mix, and it makes mistakes.
        Four minutes of music take about ten seconds, and 20 minutes are the most at once. The first
        time it fetches two files: the ADTOF drum reader (3.6 MB), which its authors let you use for
        non-commercial work only (CC BY-NC-SA 4.0), and Beat This! (8.5 MB, MIT licence), which
        helps to find the first beat of the bar.
      </p>
    </SongPanel>
  );
}

/** While a record is read and its panel is not in sight: a press brings the panel back. */
export function ReadingPill() {
  const reading = useStore(server, (s) => s.reading);
  const open = useStore(ui, (s) => s.songPanel === 'record');
  if (!reading || open) return null;
  const { text, percent } = readingWords(reading);
  const words = `${text}: open the panel`;
  return (
    <button
      type="button"
      className="solopill readpill"
      aria-label={words}
      title={words}
      onClick={() => openSongPanel('record')}
    >
      {/* Its first word: the undo buttons at the end of the bar need the room. */}
      {text.split(' ')[0]} {percent} %
    </button>
  );
}

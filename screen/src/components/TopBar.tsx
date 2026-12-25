import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { Song } from '../../../core/src/model/types.ts';
import { addPainter, interpolateBeat, live, shownBeat } from '../api/live.ts';
import { useKeyBurst } from '../api/key-burst.ts';
import { countAt, liveTake } from '../api/take.ts';
import { run, server, ui, useStore } from '../api/store.ts';
import { goHome, loopSelection, perform, toggleAgent } from '../actions.ts';
import { dropTaps, tapState } from '../actions-arrange.ts';
import { passedThreshold } from '../interaction/drag.ts';
import { beatsToSeconds, formatBarBeat, formatTime } from '../interaction/format.ts';
import { recPlan, recPlanText, toTracks } from '../interaction/rec-plan.ts';
import { SIGNS } from '../interaction/signs.ts';
import { SETTLE_MS } from './Fader.tsx';
import { Meter } from './Meter.tsx';
import { ClipLight } from './ClipLight.tsx';
import { TapButton } from './TapButton.tsx';
import { useEscape } from './use-held.ts';

/**
 * Bar.beat and time of the play position (or the cursor), written straight into the DOM. During a
 * count-in it shows the count instead, big, on the record red: the beat of the count bar the click
 * is on (and which bar of two), readable from across the room with both hands on the guitar.
 */
function Position({ song }: { song: Song }) {
  const box = useRef<HTMLDivElement>(null);
  const big = useRef<HTMLElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let a = '';
    let b = '';
    let l = '';
    let counting = false;
    return addPainter((now) => {
      const t = live.transport;
      const take = liveTake.state;
      const count = t.countIn && take.active && take.from !== null;
      let bb: string;
      let lt: string;
      let tt = '';
      if (count) {
        const beat = interpolateBeat(t, live.tempo, live.loop, now);
        const c = countAt(beat, take.from as number, take.bars, song.timeSig);
        bb = c.beat === null ? '–' : String(c.beat);
        lt = c.bars > 1 ? `Count-in · bar ${c.bar} of ${c.bars}` : 'Count-in';
      } else {
        const beat = shownBeat(t, live.tempo, live.loop, now, ui.get().cursor);
        bb = formatBarBeat(beat, song.timeSig);
        lt = 'Bar . beat · ';
        tt = formatTime(beatsToSeconds(beat, live.tempo));
      }
      if (count !== counting && box.current) {
        box.current.classList.toggle('counting', count);
        counting = count;
      }
      if (bb !== a && big.current) big.current.textContent = a = bb;
      if (lt !== l && label.current) label.current.textContent = l = lt;
      if (tt !== b && time.current) time.current.textContent = b = tt;
    });
  }, [song.timeSig]);
  return (
    <div ref={box} className="read t-pos" aria-label="Position" title={SIGNS.position}>
      <span className="lbl">
        <span ref={label}>Bar . beat · </span>
        <span ref={time}>00:00.000</span>
      </span>
      <b ref={big} className="disp">
        1.1.1
      </b>
    </div>
  );
}

/** Tempo: drag up/down to change it, or click and type. One command when done. */
function Tempo({ song }: { song: Song }) {
  const [typing, setTyping] = useState(false);
  const [local, setLocal] = useState<number | null>(null);
  const drag = useRef<{ y: number; bpm: number; id: number; moved: boolean } | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const burst = useKeyBurst();
  // Not while it is held, as on a fader.
  useEffect(() => {
    if (!drag.current) setLocal(null);
  }, [song.tempo]);
  useEffect(
    () => () => {
      if (settle.current) clearTimeout(settle.current);
    },
    [],
  );
  const tapped = useStore(tapState, (s) => s.bpm);
  const shown = local ?? tapped ?? song.tempo;
  const digits = String(Math.round(shown * 100) / 100);
  /** A key burst that was not sent yet goes, and so do taps: the box goes on from their tempo. */
  const dropBurst = () => {
    burst.take();
    if (dropTaps()) setLocal(shown);
  };
  // A refused tempo must not stay on screen as if it were the song's: it goes at once, and one the
  // core took but left as it was goes after SETTLE_MS, as on a fader. A new drag keeps its value.
  const commit = (bpm: number) => {
    const v = Math.round(Math.min(300, Math.max(40, bpm)) * 100) / 100;
    if (v === song.tempo) {
      setLocal(null);
      return;
    }
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      if (!drag.current) setLocal(null);
    }, SETTLE_MS);
    void run('song.setTempo', { bpm: v }).then((res) => {
      if (!res && !drag.current) setLocal(null);
    });
  };
  /** The song's own tempo is back, and nothing is sent. */
  const cancel = () => {
    drag.current = null;
    esc.end();
    setLocal(null);
  };
  const esc = useEscape(cancel);
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (typing || e.button !== 0) return;
    if (settle.current) clearTimeout(settle.current);
    settle.current = null;
    // The drag goes on from the tempo shown, a burst's included.
    dropBurst();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, bpm: shown, id: e.pointerId, moved: false };
    esc.begin();
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dy = d.y - e.clientY;
    if (!d.moved && !passedThreshold(0, dy)) return;
    d.moved = true;
    setLocal(Math.round(Math.min(300, Math.max(40, d.bpm + dy / 4))));
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    esc.end();
    if (!d.moved) setTyping(true);
    else if (local !== null) commit(local);
  };
  // The release never came (the pointer was taken away): the drag ends and sends nothing. Left
  // open, it swallowed every later arrow. After a normal release nothing is open.
  const lost = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) cancel();
  };
  return (
    <div
      className="read t-tempo"
      role="spinbutton"
      tabIndex={typing ? -1 : 0}
      aria-label="Tempo in BPM: drag up or down, or click to type"
      aria-valuenow={shown}
      aria-valuemin={40}
      aria-valuemax={300}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={lost}
      onLostPointerCapture={lost}
      onKeyDown={(e) => {
        if (typing) return;
        if (e.key === 'Enter') {
          // The box holds the burst from here on: Esc in it sends nothing.
          dropBurst();
          setTyping(true);
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          // A drag that is running keeps its value: an arrow must not send a tempo mid-drag, as
          // on the header's dB readout.
          if (drag.current) return;
          // From the tempo shown, not the song's: presses before the core's answer were lost
          // (three made +1 BPM). One command once the keys settle, as on a fader.
          const next = Math.min(300, Math.max(40, shown + (e.key === 'ArrowUp' ? 1 : -1)));
          dropBurst();
          setLocal(next);
          if (settle.current) clearTimeout(settle.current);
          settle.current = null;
          burst.press(e.currentTarget, () => commit(next), cancel);
        }
      }}
    >
      <span className="lbl">Tempo</span>
      {typing ? (
        <input
          aria-label="Tempo"
          // The tempo shown, not the song's: a click during a key burst drops the burst's timer,
          // and the box is then the only place its presses live on.
          defaultValue={digits}
          autoFocus
          inputMode="decimal"
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => {
            setTyping(false);
            const v = Number(e.currentTarget.value.replace(',', '.'));
            if (Number.isFinite(v) && v > 0) commit(v);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              e.currentTarget.value = String(song.tempo);
              e.currentTarget.blur();
            }
          }}
        />
      ) : (
        <b className={`disp len${digits.length}`}>{digits}</b>
      )}
    </div>
  );
}

const NOTE_VALUES = [2, 4, 8, 16];

/**
 * Time signature: the box shows it; a click or Enter opens a small editor under it (beats per
 * bar, note value). Enter sets it, Esc or a click elsewhere leaves it as it was.
 */
function TimeSig({ song }: { song: Song }) {
  const [editing, setEditing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const numField = useRef<HTMLInputElement>(null);
  const denField = useRef<HTMLSelectElement>(null);
  const [num, den] = song.timeSig;
  // A song may hold 1 or 32 (the core takes them); keep it listed rather than change it.
  const values = NOTE_VALUES.includes(den)
    ? NOTE_VALUES
    : [...NOTE_VALUES, den].sort((a, b) => a - b);
  const text = `${num}/${den}`;

  useEffect(() => {
    if (editing) numField.current?.focus();
  }, [editing]);

  const close = () => {
    setEditing(false);
    box.current?.focus();
  };
  // The box shows the song's value: a refused change simply leaves it as it was.
  const apply = () => {
    const n = Math.round(Number(numField.current?.value));
    const d = Number(denField.current?.value);
    close();
    if (!Number.isFinite(n) || !values.includes(d)) return;
    const beats = Math.min(32, Math.max(1, n));
    if (beats !== num || d !== den) void run('song.setTimeSig', { num: beats, den: d });
  };

  return (
    <div className="t-sigwrap">
      <div
        ref={box}
        className="read t-sig"
        role="button"
        tabIndex={0}
        aria-expanded={editing}
        aria-label={`Time signature ${text}: click to change`}
        title={SIGNS.timeSig}
        onClick={() => setEditing((on) => !on)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          e.stopPropagation();
          setEditing(true);
        }}
      >
        <span className="lbl">Time</span>
        <b className={`disp${text.length > 3 ? ` len${Math.min(5, text.length)}` : ''}`}>{text}</b>
      </div>
      {editing && (
        <div
          className="menu box pop-in sigpop"
          role="group"
          aria-label="Time signature"
          onKeyDown={(e) => {
            // Esc must not also reach the song (it would clear the selection).
            if (e.key !== 'Enter' && e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Enter') apply();
            else close();
          }}
          onBlur={(e) => {
            const to = e.relatedTarget as Node | null;
            if (!e.currentTarget.contains(to) && to !== box.current) setEditing(false);
          }}
        >
          <label className="lbl">
            Beats per bar
            <input
              ref={numField}
              type="number"
              min={1}
              max={32}
              aria-label="Beats per bar"
              defaultValue={num}
              onFocus={(e) => e.currentTarget.select()}
            />
          </label>
          <label className="lbl">
            Note value
            <select ref={denField} aria-label="Beat note value" defaultValue={den}>
              {values.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <span className="lbl hint">Enter sets · Esc cancels</span>
        </div>
      )}
    </div>
  );
}

/** A line of the REC button: a long track name gives way, the "+1" after it never does. */
function RecLine({ id, text, more }: { id: string; text: string; more?: string }) {
  return (
    <span id={id} className="lbl rline">
      <span className="rtext">{text}</span>
      {more ? <span className="rmore"> {more}</span> : null}
    </span>
  );
}

function inputName(song: Song, input: 'in1' | 'in2'): string {
  const fallback = input === 'in1' ? 'Guitar' : 'Vocal';
  const track = song.tracks.find((t) => {
    const s = song.session.tracks[t.id];
    // An old `in12` track records IN 1.
    return s && (s.input === input || (input === 'in1' && s.input === 'in12')) && s.armed;
  });
  return track ? track.name : fallback;
}

export function TopBar({ song }: { song: Song }) {
  const songDir = useStore(server, (s) => s.songDir);
  const transport = useStore(server, (s) => s.transport);
  const recording = useStore(server, (s) => s.recording);
  const lastTake = useStore(server, (s) => s.lastTake);
  const saved = useStore(server, (s) => s.saved);
  const agentOpen = useStore(ui, (s) => s.agentOpen);
  const cursor = useStore(ui, (s) => s.cursor);
  const rolling = transport.playing || transport.recording || transport.countIn;
  const countIn = song.session.countInBars;
  // Shown during a take only; before it REC shows what F9 will record (`plan` below).
  const recLabel = transport.countIn
    ? 'Count-in…'
    : `Take ${recording?.takeNumber ?? lastTake ?? ''} · recording`.replace('  ', ' ');
  const savedText =
    saved.status === 'saved' ? 'SAVED' : saved.status === 'saving' ? 'SAVING…' : 'NOT SAVED';
  const savedClass =
    saved.status === 'saving' ? ' saving' : saved.status === 'failed' ? ' failed' : '';
  const taking = transport.recording || transport.countIn;
  // Before a take REC says what F9 will do: which tracks record and from where. During the take
  // its second line keeps the take's own words and the third names the tracks in it.
  const plan = recPlanText(recPlan(song, cursor), song.timeSig, countIn);
  const inTake = recording
    ? song.tracks.filter((t) => recording.tracks.includes(t.id)).map((t) => t.name)
    : [];
  const takeTo = inTake.length ? toTracks(inTake) : plan;

  return (
    <header className="topbar">
      <div className="logo disp">KRASIBEATS</div>
      <button
        type="button"
        className="btn ib t-home"
        aria-label="Go to bar 1 (Home)"
        onClick={goHome}
      >
        ⏮
      </button>
      <button
        type="button"
        className={`btn fill t-play${transport.playing && !transport.recording ? ' pressed' : ''}`}
        aria-label={rolling ? 'Stop (Space)' : 'Play (Space)'}
        onClick={() => perform('playStop')}
      >
        {rolling ? '■ STOP' : '▶ PLAY'}
      </button>
      <button
        type="button"
        className={`btn fill t-rec${taking ? ' rolling pressed' : ''}`}
        aria-label={transport.recording ? 'Stop recording (F9)' : 'Record (F9)'}
        aria-describedby="rec-to rec-from"
        title={taking ? undefined : plan.full}
        onClick={() => perform('record')}
      >
        <span className="disp">● REC</span>
        {taking ? (
          <>
            <RecLine id="rec-to" text={recLabel} />
            <RecLine id="rec-from" text={takeTo.to} more={takeTo.more} />
          </>
        ) : (
          <>
            <RecLine id="rec-to" text={plan.to} more={plan.more} />
            <RecLine id="rec-from" text={plan.from} />
          </>
        )}
      </button>
      <Position song={song} />
      {/* Keyed by the song's folder: a key burst never lands on another song opened within
          350 ms, nor on a copy, which keeps the song's id. */}
      <div className="t-tempowrap">
        <Tempo key={songDir} song={song} />
        <TapButton />
      </div>
      {/* Keyed like the tempo: a number being typed is about the song it was typed for. */}
      <TimeSig key={songDir} song={song} />
      <div className="t-click">
        <button
          type="button"
          className={`btn${song.session.click ? ' on' : ''}`}
          aria-pressed={song.session.click}
          title={SIGNS.click}
          onClick={() => void run('click.set', { on: !song.session.click })}
        >
          Click
        </button>
        <button
          type="button"
          className={`btn${countIn > 0 ? ' on' : ''}`}
          aria-label={`Count-in: ${countIn} bars, click to change`}
          title={SIGNS.countIn}
          onClick={() => void run('countIn.set', { bars: (countIn + 1) % 3 })}
        >
          Count-in {countIn}
        </button>
        <button
          type="button"
          className={`btn${song.session.loop.on ? ' on' : ''}`}
          aria-pressed={song.session.loop.on}
          aria-label="Loop (L)"
          title="Loop the selection (again: stop), or turn the loop on and off (L)"
          onClick={loopSelection}
        >
          Loop
        </button>
      </div>
      <div className="read t-meters">
        <span className="lbl inrow">
          <span className="inname">IN 1 · {inputName(song, 'in1')}</span>
          <ClipLight input={0} />
        </span>
        <Meter className="hmeter" segments={16} read={(m) => m.inputs[0]} />
        <span className="lbl inrow">
          <span className="inname">IN 2 · {inputName(song, 'in2')}</span>
          <ClipLight input={1} />
        </span>
        <Meter className="hmeter" segments={16} read={(m) => m.inputs[1]} />
      </div>
      <button
        type="button"
        className={`btn fill t-agent${agentOpen ? ' open' : ''}`}
        aria-pressed={agentOpen}
        aria-label="Agent (Ctrl+K)"
        title={SIGNS.agent}
        onClick={toggleAgent}
      >
        <span>✦ AGENT</span>
        <span className="lbl">CTRL+K</span>
      </button>
      <div className={`btn fill push t-saved${savedClass}`} role="status" title={saved.error ?? ''}>
        {savedText}
      </div>
    </header>
  );
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Song, Track } from '../../../core/src/model/types.ts';
import { ApiError, call } from '../api/client.ts';
import { server, setUi, ui, useStore } from '../api/store.ts';
import type { SyncCheckResult, SyncFixResult, SyncReading } from '../api/types.ts';
import { formatBarBeat } from '../interaction/format.ts';
import {
  defaultReference,
  fixLine,
  needsFix,
  referenceLine,
  referenceOptions,
  type RefKind,
  syncNote,
  syncWords,
} from '../interaction/sync-panel.ts';

const close = () => setUi({ syncPanel: null });

/** A clip's place to the nearest sixteenth: a clip moved a few ms by FIX keeps its place. */
const placeOf = (start: number, timeSig: Song['timeSig']) =>
  formatBarBeat(Math.round(start * 4) / 4, timeSig);

/** What a reading depends on: where the track's clips sit, which take plays and from where. */
function clipsKey(track: Track | undefined): string {
  if (!track) return '';
  return track.clips
    .map((c) =>
      c.kind === 'audio'
        ? `${c.id}:${c.start}:${c.length}:${c.activeTake}:${c.takes.map((t) => t.offset).join(',')}`
        : `${c.id}:${c.start}:${c.length}:${c.notes.map((n) => n.beat).join(',')}`,
    )
    .join('|');
}

function why(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  console.error('sync', err);
  return 'the core did not answer';
}

/**
 * CHECK SYNC… from an audio track's menu: how early or late each of its recordings plays against
 * THE GRID or another track (`sync.check`, which changes nothing), in words, and FIX for the late
 * and early ones (`sync.fix`, one undo step). It measures again after a FIX, when the reference
 * changes, and when the clips it measured move (a drag, Ctrl+Z). Not modal: the window goes on.
 */
export function SyncPanel() {
  const at = useStore(ui, (s) => s.syncPanel);
  const song = useStore(server, (s) => s.song);
  const track = at && song ? song.tracks.find((t) => t.id === at.trackId) : undefined;
  const gone = !!at && !!song && !track;

  // Its track went (an undo, the agent): nothing left to measure.
  useEffect(() => {
    if (gone) close();
  }, [gone]);

  if (!at || !song || !track) return null;
  return <SyncBody key={track.id} at={at} song={song} track={track} />;
}

interface Done {
  line: string;
  /** The rev of the FIX's reply. */
  rev: number;
  /** The clips as the FIX left them: the line goes once they change (Ctrl+Z, a drag). */
  key: string | null;
}

function SyncBody({ at, song, track }: { at: { x: number; y: number }; song: Song; track: Track }) {
  const rev = useStore(server, (s) => s.rev);
  const [reference, setReference] = useState(() => defaultReference(song.tracks, track.id));
  const [readings, setReadings] = useState<SyncReading[] | null>(null);
  const [measuring, setMeasuring] = useState(true);
  const [fixing, setFixing] = useState(false);
  const [error, setError] = useState<{ text: string; measure: boolean } | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [again, setAgain] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const seq = useRef(0);
  const ref = useRef<HTMLDivElement>(null);

  const refTrack = reference === 'grid' ? undefined : song.tracks.find((t) => t.id === reference);
  const refName = refTrack ? refTrack.name : 'THE GRID';
  const clips = `${clipsKey(track)}#${clipsKey(refTrack)}`;
  const key = `${reference}#${clips}#${again}`;

  // The reference track went, or has nothing left to measure against: back to the first offer.
  useEffect(() => {
    if (!referenceOptions(song.tracks, track.id).some((o) => o.value === reference))
      setReference(defaultReference(song.tracks, track.id));
  }, [reference, song.tracks, track.id]);

  // One reading at a time on screen: a slower, older answer never replaces a newer one. A burst
  // of changes (arrows on AGAINST, a FIX and its song event) reads once, a moment later.
  useEffect(() => {
    const n = ++seq.current;
    setMeasuring(true);
    const timer = setTimeout(
      async () => {
        try {
          const { result } = await call<SyncCheckResult>('sync.check', {
            trackIds: [track.id],
            reference,
          });
          if (n !== seq.current) return;
          setReadings(result.clips);
          setError(null);
        } catch (err) {
          if (n !== seq.current) return;
          setReadings(null);
          setError({ text: `Could not measure: ${why(err)}`, measure: true });
        } finally {
          if (n === seq.current) setMeasuring(false);
        }
      },
      n === 1 ? 0 : 200,
    );
    return () => clearTimeout(timer);
    // `key` holds everything the reading depends on (the track, the reference, their clips).
  }, [key]);

  // The line after a FIX belongs to the clips as it left them.
  useEffect(() => {
    if (done && done.key === null && rev >= done.rev) setDone({ ...done, key: clips });
  }, [done, rev, clips]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const { width, height } = el.getBoundingClientRect();
      const left = Math.max(8, Math.min(at.x, window.innerWidth - width - 16));
      const top = Math.max(8, Math.min(at.y, window.innerHeight - height - 16));
      setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    window.addEventListener('resize', place);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [at.x, at.y]);

  // The safe control has the focus: an Enter by habit closes it and moves nothing. Closed, the
  // focus goes back to the track's name when it was in the panel.
  useLayoutEffect(() => {
    const el = ref.current;
    el?.querySelector<HTMLButtonElement>('button.close')?.focus();
    const trackId = track.id;
    return () => {
      const active = document.activeElement;
      if (active && active !== document.body && !el?.contains(active)) return;
      document.querySelector<HTMLElement>(`[data-track-name="${trackId}"]`)?.focus();
    };
  }, [track.id]);

  const byId = new Map(track.clips.map((c) => [c.id, c]));
  const rows = (readings ?? [])
    .flatMap((r) => {
      const clip = byId.get(r.clipId);
      return clip ? [{ r, clip }] : [];
    })
    .sort((a, b) => a.clip.start - b.clip.start);
  const busy = measuring || fixing;
  const options = referenceOptions(song.tracks, track.id);
  const against: RefKind = reference === 'grid' ? 'grid' : (refTrack?.kind ?? 'grid');
  const canFix = options.some((o) => o.kind === 'audio');
  const fixable = rows.filter(({ r }) => needsFix(r, against)).map(({ r }) => r.clipId);
  const nameOf = (clipId: string) => {
    const clip = byId.get(clipId);
    return clip ? `${clip.name} at ${placeOf(clip.start, song.timeSig)}` : clipId;
  };

  const fix = async (clipIds: string[]) => {
    // Named as the rows name them now: a clip FIX moves may round to another sixteenth.
    const names = new Map(clipIds.map((id) => [id, nameOf(id)]));
    const inPanel = !!ref.current?.contains(document.activeElement);
    setFixing(true);
    setDone(null);
    setError(null);
    try {
      const { result, rev: fixRev } = await call<SyncFixResult>('sync.fix', { clipIds, reference });
      setDone({
        line: fixLine(result, (id) => names.get(id) ?? nameOf(id)),
        rev: fixRev,
        key: null,
      });
      setAgain((a) => a + 1);
    } catch (err) {
      setError({ text: `Could not fix: ${why(err)}`, measure: false });
    } finally {
      setFixing(false);
      // The pressed FIX was greyed while it worked and goes once its row reads IN SYNC: the focus
      // fell to the page, where Delete would take the selected clips. Back to the safe control.
      const active = document.activeElement;
      if (inPanel && (!active || active === document.body))
        ref.current?.querySelector<HTMLButtonElement>('button.close')?.focus();
    }
  };

  const shown = done && (done.key === null || done.key === clips) ? done.line : '';
  const status = fixing ? 'MOVING…' : measuring ? `MEASURING AGAINST ${refName}…` : shown;

  return (
    <div
      ref={ref}
      className="pop syncp card box"
      role="dialog"
      aria-label={`Check sync: ${track.name}`}
      style={pos ?? { left: at.x, top: at.y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="chead">
        <span>CHECK SYNC · {track.name}</span>
        <button type="button" className="onoff close" aria-label="Close (Esc)" onClick={close}>
          ✕
        </button>
      </div>
      <p className="sy-intro">Nothing moves until you press FIX.</p>
      <div className="sy-bar">
        <label className="lbl">
          <span aria-hidden="true">AGAINST</span>
          <select
            aria-label="Measure against"
            value={reference}
            onChange={(e) => {
              setReference(e.target.value);
              setReadings(null);
              setDone(null);
            }}
          >
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        {against === 'audio' && (
          <button
            type="button"
            className="mini yes"
            disabled={busy || fixable.length === 0}
            onClick={() => void fix(fixable)}
          >
            FIX ALL
          </button>
        )}
      </div>
      <p className="sy-ref">{referenceLine(refTrack, canFix)}</p>
      <div className="sy-status" role="status">
        {status}
      </div>
      {error && (
        <div className="sy-err">
          <span role="alert">{error.text}</span>
          {error.measure && (
            <button type="button" className="mini" onClick={() => setAgain((a) => a + 1)}>
              MEASURE AGAIN
            </button>
          )}
        </div>
      )}
      {readings && rows.length === 0 && (
        <p className="sy-empty">No recording on {track.name} to measure.</p>
      )}
      {rows.length > 0 && (
        <ul className="sy-rows" aria-label={`Recordings on ${track.name}`}>
          {rows.map(({ r, clip }) => {
            const place = placeOf(clip.start, song.timeSig);
            const note = syncNote(r);
            const plain = r.verdict === 'unsure' || r.verdict === 'drifts';
            return (
              <li key={r.clipId} className={`sy-row v-${r.verdict}`} data-clip={r.clipId}>
                <span className="sy-name">{r.name}</span>
                <span className="sy-at">{place}</span>
                <span className="sy-tag">{syncWords(r)}</span>
                <span className="sy-act">
                  {needsFix(r, against) ? (
                    <button
                      type="button"
                      className="mini"
                      aria-label={`Fix ${r.name} at ${place}`}
                      disabled={busy}
                      onClick={() => void fix([r.clipId])}
                    >
                      FIX
                    </button>
                  ) : plain ? null : (
                    note
                  )}
                </span>
                {plain && <span className="sy-note">{note}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

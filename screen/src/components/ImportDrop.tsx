import { useEffect, useState } from 'react';
import type { Beats, Song } from '../../../core/src/model/types.ts';
import { arrivals, importDropped } from '../actions-arrange.ts';
import { shell } from '../api/shell.ts';
import { server, ui, useStore } from '../api/store.ts';
import { beatToX, xToBeat, type View } from '../interaction/coords.ts';
import { formatBarBeat } from '../interaction/format.ts';
import { dropPlace, landsText } from '../interaction/import-drop.ts';
import { LANE_H, rowAt, rowOf, songRows } from '../interaction/rows.ts';
import { gridStep, snapBeat } from '../interaction/snap.ts';

interface Hover {
  /** The track or the group it is over; null: under them all. */
  over: string | null;
  at: Beats;
  files: number;
}

/** What lane and beat are under the pointer; null beside them: a header, a menu, the mixer. */
function under(e: DragEvent): Omit<Hover, 'files'> | null {
  const { song } = server.get();
  const lanes = document.getElementById('song-lanes');
  const seen = lanes?.closest('.tracks')?.getBoundingClientRect();
  const el = e.target instanceof Element ? e.target : null;
  if (!song || !lanes || !seen || !el?.closest('.arr') || el.closest('.menu')) return null;
  const r = lanes.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right) return null;
  if (e.clientY < seen.top || e.clientY > seen.bottom) return null;
  const u = ui.get();
  const beat = xToBeat(u.view, e.clientX - r.left);
  const rows = songRows(song);
  const y = e.clientY - r.top;
  const row = y < rows.height ? rows.list[rowAt(rows, y)] : undefined;
  return {
    over: row?.groupId ?? row?.trackIds[0] ?? null,
    at: Math.max(0, snapBeat(beat, gridStep(u.grid, song.timeSig), u.snap)),
  };
}

const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;

/**
 * Where the files held over the window would land. The whole window answers for them: one that
 * nobody took would open in place of the program.
 */
function useHover(): Hover | null {
  const [hover, setHover] = useState<Hover | null>(null);
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!e.dataTransfer || !hasFiles(e)) return;
      e.preventDefault();
      const place = under(e);
      e.dataTransfer.dropEffect = place ? 'copy' : 'none';
      // Without the program's own window the drop can only say so: no shade promises more.
      const files = [...e.dataTransfer.items].filter((i) => i.kind === 'file').length;
      setHover(place && shell()?.pathForFile ? { ...place, files } : null);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setHover(null);
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer || !hasFiles(e)) return;
      e.preventDefault();
      setHover(null);
      const place = under(e);
      if (place) importDropped([...e.dataTransfer.files], place.over, place.at);
    };
    window.addEventListener('dragenter', over);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', over);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);
  // A drag that ends without a word to the page (cancelled in the file manager): the pointer is
  // only the page's again once it is over.
  const held = hover !== null;
  useEffect(() => {
    if (!held) return;
    const over = () => setHover(null);
    window.addEventListener('pointermove', over);
    return () => window.removeEventListener('pointermove', over);
  }, [held]);
  return hover;
}

/** A line at the beat and a tag that says in words what happens there. */
function Landing({
  row,
  at,
  text,
  look,
  view,
  width,
}: {
  row: { top: number; height: number };
  at: Beats;
  text: string;
  /** Held over the song, or being read. */
  look: string;
  view: View;
  width: number;
}) {
  const x = beatToX(view, at);
  // The tag stands on the side with more room, and never leaves the lanes with its beat.
  const side = x > width / 2 ? { right: Math.max(8, width - x + 8) } : { left: Math.max(8, x + 8) };
  return (
    <div className={`dropin ${look}`} style={{ top: row.top, height: row.height }}>
      <div className="dropin-line" style={{ left: x }} />
      <span className="dropin-tag" style={side}>
        {text}
      </span>
    </div>
  );
}

/**
 * Sound files on their way into the song: the shade under files held over the lanes says where
 * they would land, and the same line and tag stay at that place while the core reads them.
 */
export function ImportDrop({ song, view, width }: { song: Song; view: View; width: number }) {
  const songDir = useStore(server, (s) => s.songDir);
  const coming = useStore(arrivals, (a) => a);
  const hover = useHover();
  const rows = songRows(song);
  const place = hover && dropPlace(song, hover.over, hover.at, hover.files);
  const name = [...song.tracks, ...song.groups].find(({ id }) => id === hover?.over)?.name;
  const rowFor = (trackId: string | null) =>
    rowOf(rows, trackId) ?? { top: rows.height, height: LANE_H };
  return (
    <>
      {hover && place && (
        <div aria-hidden="true">
          <Landing
            row={rowFor(place.trackId)}
            at={place.at}
            look={`over${place.newTracks ? (place.trackId ? ' under' : ' last') : ''}`}
            text={landsText(
              place,
              hover.files,
              name ?? null,
              formatBarBeat(place.at, song.timeSig),
            )}
            view={view}
            width={width}
          />
        </div>
      )}
      <div role="status">
        {coming
          .filter((a) => a.songDir === songDir)
          .map((a) => (
            <Landing
              key={a.id}
              row={rowFor(a.trackId)}
              at={a.at}
              look="coming"
              text={a.text}
              view={view}
              width={width}
            />
          ))}
      </div>
    </>
  );
}

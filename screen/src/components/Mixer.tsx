import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { Song, TrackSession } from '../../../core/src/model/types.ts';
import { server, ui, useStore } from '../api/store.ts';
import { BusStrip, TrackStrip } from './ChannelStrip.tsx';

const NO_SESSION: TrackSession = {
  input: 'none',
  armed: false,
  monitor: false,
  mute: false,
  solo: false,
};

const px = (el: Element, name: string): number =>
  parseFloat(getComputedStyle(el).getPropertyValue(name)) || 0;

/**
 * Under the song: a strip per track, then REVERB and MASTER. While they all fit they stand evenly
 * across the mixer. With more than fit (`crowded`), the track strips scroll in an area of their
 * own that ends at a line, and the two buses stand beside it: a strip is never drawn under a bus.
 * That area shows whole strips only: as many as fit stand evenly across it (`gap`) and the scroll
 * rests on a strip's edge, so no sliver of the next one shows at the line. The scrollbar under
 * the strips takes real room in the app's window (`bar`); the buses leave the same room free, so
 * every strip stands on one line.
 */
export function Mixer({ song }: { song: Song }) {
  const box = useRef<HTMLElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const [crowded, setCrowded] = useState(false);
  const [gap, setGap] = useState<number | null>(null);
  const [bar, setBar] = useState(0);
  const selTrackId = useStore(ui, (s) => s.selTrackId);
  const songDir = useStore(server, (s) => s.songDir);
  const strips = song.tracks.length + 2;

  // Counted, not measured from the layout it decides: the strips' width and the gaps come from
  // the style sheet (`--strip-gap`, `--mixer-pad`), the room from the mixer's own width.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const strip = el.querySelector<HTMLElement>('.strip');
      if (!strip) return;
      const gap = px(el, '--strip-gap');
      const need = strips * strip.offsetWidth + (strips - 1) * gap + 2 * px(el, '--mixer-pad');
      setCrowded(need > el.clientWidth);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [strips]);

  // Crowded: the gap that stands as many whole strips as fit evenly across the strips' area.
  useLayoutEffect(() => {
    const el = box.current;
    const view = area.current;
    if (!el || !view || !crowded) {
      setGap(null);
      setBar(0);
      return;
    }
    const fit = () => {
      setBar(view.offsetHeight - view.clientHeight);
      const strip = view.querySelector<HTMLElement>('.strip');
      if (!strip) return;
      const least = px(el, '--strip-gap');
      const room = view.clientWidth - 2 * px(el, '--mixer-pad');
      const whole = Math.max(1, Math.floor((room + least) / (strip.offsetWidth + least)));
      const spread = whole > 1 ? (room - whole * strip.offsetWidth) / (whole - 1) : least;
      setGap(Math.max(least, Math.floor(spread)));
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(view);
    return () => watch.disconnect();
  }, [crowded, strips]);

  // The chosen track's strip comes into view. By hand: scrollIntoView may move the page too.
  useEffect(() => {
    const view = area.current;
    if (!crowded || !selTrackId || !view) return;
    const strip = view.querySelector<HTMLElement>(`[data-strip="${CSS.escape(selTrackId)}"]`);
    if (!strip) return;
    const pad = px(view, '--mixer-pad');
    const s = strip.getBoundingClientRect();
    const v = view.getBoundingClientRect();
    if (s.left < v.left + pad) view.scrollLeft -= v.left + pad - s.left;
    else if (s.right > v.right - pad) view.scrollLeft += s.right - (v.right - pad);
  }, [crowded, selTrackId, strips, gap]);
  const spread = gap === null ? undefined : ({ '--strip-gap': `${gap}px` } as CSSProperties);
  const room = bar ? ({ '--strips-bar': `${bar}px` } as CSSProperties) : undefined;

  return (
    <section
      ref={box}
      className={`mixer box${crowded ? ' crowded' : ''}`}
      style={room}
      aria-label="Mixer"
    >
      <div ref={area} className="strips" style={spread}>
        {song.tracks.map((track) => (
          <TrackStrip
            // By the song's folder too, as the track headers: a key burst on a fader ends with
            // its song; a copied folder keeps the song's id and the tracks' ids.
            key={`${songDir}:${track.id}`}
            track={track}
            session={song.session.tracks[track.id] ?? NO_SESSION}
          />
        ))}
      </div>
      {/* The same two buses in every song: by the folder as well. */}
      <div className="buses" key={songDir}>
        <BusStrip bus="reverb" volume={song.reverb.volume} effects={song.reverb.effects} />
        <BusStrip bus="master" volume={song.master.volume} effects={song.master.effects} />
      </div>
    </section>
  );
}

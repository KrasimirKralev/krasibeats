import { useState, type WheelEvent } from 'react';
import type { Song } from '../../../core/src/model/types.ts';
import { importAudio } from '../actions-arrange.ts';
import { openAudioPanel } from '../actions-devices.ts';
import { openRecord } from '../actions-record.ts';
import { openDemo } from '../actions-song.ts';
import { server, useStore } from '../api/store.ts';

/** The song's own list of tracks scrolls under the card as it does beside it. */
const scrollTracks = (e: WheelEvent) => {
  if (!e.ctrlKey && !e.metaKey && !e.shiftKey)
    document.querySelector('.tracks')?.scrollBy(0, e.deltaY);
};

/**
 * A song without a single clip says how to begin: one sentence, the demo song, a file, the sound
 * settings. It stands on the lanes, never on a track header, takes no focus and no key, and goes
 * with the first clip and while a take runs.
 */
export function EmptySong({ song }: { song: Song }) {
  const taking = useStore(
    server,
    (s) => s.transport.recording || s.transport.countIn || s.takeView !== null,
  );
  const [opening, setOpening] = useState(false);
  if (taking || song.tracks.some((t) => t.clips.length > 0)) return null;

  const demo = async () => {
    setOpening(true);
    await openDemo();
    setOpening(false);
  };
  // The two marks are the buttons as they look in a track header and in the top bar.
  const arm = <span className="sq">●</span>;
  const rec = <span className="es-rec">● REC</span>;
  return (
    <div className="emptysong">
      <section className="es-card box" aria-label="Empty song" onWheel={scrollTracks}>
        <p className="disp">
          {song.tracks.length > 0 ? (
            <>Arm a track {arm}, </>
          ) : (
            <>Add a track with + AUDIO, then arm it {arm}, </>
          )}
          press {rec}, play.
        </p>
        <div className="es-acts">
          <button type="button" className="mini yes" disabled={opening} onClick={() => void demo()}>
            {opening ? 'Opening the demo song…' : 'Open the demo song'}
          </button>
          <button type="button" className="mini" onClick={importAudio}>
            Import audio…
          </button>
          <button type="button" className="mini" onClick={() => openRecord()}>
            Drums from a link…
          </button>
          <button type="button" className="mini" onClick={openAudioPanel}>
            Audio settings
          </button>
        </div>
      </section>
    </div>
  );
}

import type { Clip } from '../../../core/src/model/types.ts';
import {
  chooseTake,
  normalizeClips,
  removeTake,
  setClipFades,
  setClipGain,
} from '../actions-arrange.ts';
import { setUi } from '../api/store.ts';
import {
  formatSeconds,
  GAIN_MAX,
  GAIN_MIN,
  maxFade,
  signedDb,
  type ClipRows,
} from '../interaction/clip-edit.ts';
import { NumberField } from './NumberField.tsx';

const NONE = () => Promise.resolve(null);

/**
 * The clip's own part of the right-click menu, among the six rows that act on any selection: its
 * name, gain, fades and takes. Those are one clip's; with several selected they stay in their
 * places, off, and NORMALIZE takes them all.
 */
export function ClipPart({
  rows,
  tempo,
  onClose,
}: {
  rows: ClipRows;
  tempo: number;
  onClose: () => void;
}) {
  const { clip, audioIds } = rows;
  const audio = clip?.kind === 'audio' ? clip : null;
  const then = (act: () => void) => () => {
    onClose();
    act();
  };
  return (
    <div
      className="clippart"
      role="group"
      aria-label={clip ? `Clip ${clip.name}` : 'The selected clips'}
    >
      <div className="msep" role="separator" />
      <button
        type="button"
        role="menuitem"
        className="item"
        disabled={!clip}
        aria-describedby={rows.why ? 'why-clip' : undefined}
        onClick={then(() => setUi({ renameClip: (clip as Clip).id }))}
      >
        <span>RENAME</span>
      </button>
      {rows.sound && (
        <>
          <NumberField
            label="Gain"
            value={audio?.gain ?? null}
            min={GAIN_MIN}
            max={GAIN_MAX}
            step={1}
            fine={0.1}
            unit="dB"
            format={signedDb}
            onCommit={audio ? (db) => setClipGain(audio.id, db) : NONE}
          />
          <NumberField
            label="Fade in"
            value={audio?.fadeIn ?? null}
            min={0}
            max={audio ? maxFade(audio, 'in', tempo) : 0}
            step={0.1}
            fine={0.01}
            unit="s"
            format={formatSeconds}
            onCommit={audio ? (fadeIn) => setClipFades(audio.id, { fadeIn }) : NONE}
          />
          <NumberField
            label="Fade out"
            value={audio?.fadeOut ?? null}
            min={0}
            max={audio ? maxFade(audio, 'out', tempo) : 0}
            step={0.1}
            fine={0.01}
            unit="s"
            format={formatSeconds}
            onCommit={audio ? (fadeOut) => setClipFades(audio.id, { fadeOut }) : NONE}
          />
        </>
      )}
      {rows.why && (
        <div className="why" id="why-clip">
          {rows.why}
        </div>
      )}
      {rows.sound && (
        <button
          type="button"
          role="menuitem"
          className="item"
          onClick={then(() => void normalizeClips(audioIds))}
        >
          <span>NORMALIZE</span>
          <span className="keys">TO −1 DB</span>
        </button>
      )}
      {audio && rows.takes > 0 && (
        <>
          <div className="takes" role="group" aria-label="Takes">
            <span aria-hidden="true">TAKE</span>
            <span className="takelist">
              {audio.takes.map((take, i) => (
                <button
                  key={take.id}
                  type="button"
                  role="menuitemradio"
                  className="sw"
                  aria-checked={i === audio.activeTake}
                  aria-label={`Take ${i + 1}`}
                  onClick={then(() => chooseTake(audio, i))}
                >
                  {i + 1}
                </button>
              ))}
            </span>
          </div>
          <button
            type="button"
            role="menuitem"
            className="item"
            onClick={then(() => void removeTake(audio))}
          >
            <span>REMOVE TAKE {audio.activeTake + 1}</span>
          </button>
        </>
      )}
    </div>
  );
}

import { useEffect, useState, type PointerEvent } from 'react';
import type { Beats, Clip, Track } from '../../../core/src/model/types.ts';
import { run, setUi, ui, useStore } from '../api/store.ts';
import { beatToX, type View } from '../interaction/coords.ts';
import { LANE_H } from '../interaction/rows.ts';
import { ClipFades, FADES_MIN_W, useFades } from './ClipFades.tsx';
import { ClipName } from './ClipName.tsx';
import { Waveform } from './Waveform.tsx';

interface Props {
  clip: Clip;
  track: Track;
  start: Beats;
  length: Beats;
  anchor: Beats;
  view: View;
  laneWidth: number;
  selected: boolean;
  /** The repeat grip: shown on the selected clip a repeat grows from. */
  grip: boolean;
  tempo: number;
  styleKey: string;
}

/** "GUITAR take 3" → front "GUITAR", word "take", number "3"; null when it ends in no take. */
export function splitTake(name: string): { front: string; word: string; num: string } | null {
  const m = /^(.*?)\s*\b(take)\s+(\d+)$/i.exec(name);
  return m ? { front: m[1] ?? '', word: m[2] ?? 'take', num: m[3] ?? '' } : null;
}

/**
 * A label that keeps its take number when cut: the front ("SELECTED · GUITAR", "● REC ·") gives
 * way first, then the word TAKE, never the number (it is what tells takes apart).
 */
export function TakeLabel({
  className,
  front,
  take,
}: {
  className: string;
  front: string;
  take: { word: string; num: string } | null;
}) {
  return (
    <span className={`${className} tl`}>
      <span className="tl-front">{front}</span>
      {take && (
        <span className="tl-take">
          <span className="tl-word">{`${front ? ' ' : ''}${take.word}`}</span>
          <span className="tl-num">{` ${take.num}`}</span>
        </span>
      )}
    </span>
  );
}

const BORDER = 3;
const BAR_H = 18;
const CLIP_H = LANE_H - 16;
const GRIP_MIN_W = 36;

export function ClipView({
  clip,
  track,
  start,
  length,
  anchor,
  view,
  laneWidth,
  selected,
  grip,
  tempo,
  styleKey,
}: Props) {
  const x0 = beatToX(view, start);
  const w = length * view.pxPerBeat;
  const innerL = x0 + BORDER;
  const innerR = x0 + w - BORDER;
  const left = Math.max(innerL, -2);
  const right = Math.min(innerR, laneWidth + 2);
  // Keep the name readable when the clip starts left of the window.
  const labelShift = Math.max(0, -x0 - BORDER);
  const takes = clip.kind === 'audio' ? clip.takes.length : 0;
  const hasSwitch = clip.kind === 'audio' && takes > 1 && w > 70;
  // With a take switch the switch says which take plays (the name keeps the take the clip was
  // born with), so only a clip without one keeps the name's take number when cut.
  const take = hasSwitch ? null : splitTake(clip.name);
  // Narrower than this the grip would cover the trim edges and the name.
  const showGrip = grip && w >= GRIP_MIN_W;
  const fades = useFades(clip, length, tempo, view.pxPerBeat);
  // RENAME in the clip's menu opens the name here, over the bar.
  const [naming, setNaming] = useState(false);
  const renameAsked = useStore(ui, (s) => s.renameClip === clip.id);
  useEffect(() => {
    if (!renameAsked) return;
    setNaming(true);
    setUi({ renameClip: null });
  }, [renameAsked]);

  const cycleTake = (e: PointerEvent<HTMLButtonElement> | React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (clip.kind !== 'audio' || takes < 2) return;
    void run('clip.setTake', { clipId: clip.id, take: (clip.activeTake + 1) % takes });
  };

  const box = (
    <div
      className={`clip${selected ? ' sel' : ''}`}
      data-clip-id={clip.id}
      data-track-id={track.id}
      style={{ left: x0, width: Math.max(2, w), background: `var(--c-${track.color})` }}
      aria-label={`${clip.name}${selected ? ', selected' : ''}`}
    >
      <div
        className="cbar"
        style={{ paddingLeft: 6 + labelShift, ...(showGrip ? { paddingRight: 20 } : {}) }}
      >
        {w > 46 && (
          <TakeLabel
            className="cname"
            front={(selected ? 'SELECTED · ' : '') + (take ? take.front : clip.name)}
            take={take}
          />
        )}
        {hasSwitch && (
          <button
            type="button"
            className="takebadge"
            title="Next take"
            aria-label={`Take ${clip.activeTake + 1} of ${takes}, switch to the next take`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={cycleTake}
          >
            TAKE {clip.activeTake + 1}/{takes}
          </button>
        )}
      </div>
      {right - left > 1 && (
        <Waveform
          clip={clip}
          start={start}
          length={length}
          anchor={anchor}
          fadeIn={fades.fades.fadeIn}
          fadeOut={fades.fades.fadeOut}
          view={view}
          left={left}
          width={right - left}
          height={CLIP_H - 2 * BORDER - BAR_H}
          offsetX={left - innerL}
          tempo={tempo}
          styleKey={styleKey}
        />
      )}
      {clip.kind === 'audio' && w >= FADES_MIN_W && !naming && (
        <ClipFades shown={fades} tempo={tempo} pxPerBeat={view.pxPerBeat} width={w - 2 * BORDER} />
      )}
      {showGrip && (
        <div
          className="repeatgrip"
          data-repeat-grip=""
          aria-hidden="true"
          title="Drag right: repeat"
        >
          »
        </div>
      )}
    </div>
  );
  if (!naming) return box;
  return (
    <>
      {box}
      <ClipName
        clip={clip}
        left={x0}
        width={w}
        laneWidth={laneWidth}
        onDone={() => setNaming(false)}
      />
    </>
  );
}

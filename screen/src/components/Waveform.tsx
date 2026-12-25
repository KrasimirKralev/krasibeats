import { useLayoutEffect, useRef } from 'react';
import type { Beats, Clip, DrumId } from '../../../core/src/model/types.ts';
import { getPeaks, peakColumn } from '../api/peaks.ts';
import { createStore, useStore } from '../api/store.ts';
import { onPeaks } from '../api/peaks.ts';
import { fadeLevel } from '../interaction/clip-edit.ts';
import { beatToX, type View } from '../interaction/coords.ts';

/** Bumps whenever a peaks file finishes loading, so every clip canvas redraws. */
export const peaksTick = createStore(0);
onPeaks(() => peaksTick.set((n) => n + 1));

interface Props {
  clip: Clip;
  /** The clip's span as shown, and its fades in seconds: a preview has its own. */
  start: Beats;
  length: Beats;
  fadeIn: number;
  fadeOut: number;
  /** Song beat the audio is anchored to: the clip start, moved along during a move preview. */
  anchor: Beats;
  view: View;
  /** Lane x of the canvas's left edge, and its size in CSS px. */
  left: number;
  width: number;
  height: number;
  /** Where the canvas sits inside the clip box. */
  offsetX: number;
  tempo: number;
  styleKey: string;
}

/** Row in the mockup's three-row drum drawing: cymbals on top, snare and toms, kick below. */
const DRUM_ROW: Record<DrumId, number> = {
  hatClosed: 0,
  hatOpen: 0,
  ride: 0,
  crash: 0,
  snare: 1,
  tomHigh: 1,
  tomMid: 1,
  tomFloor: 1,
  kick: 2,
};

export function Waveform({
  clip,
  start,
  length,
  fadeIn,
  fadeOut,
  anchor,
  view,
  left,
  width,
  height,
  offsetX,
  tempo,
  styleKey,
}: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const tick = useStore(peaksTick, (n) => n);

  useLayoutEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.max(1, Math.round(width));
    const ch = Math.max(4, Math.round(height));
    cv.width = Math.round(cw * dpr);
    cv.height = Math.round(ch * dpr);
    const g = cv.getContext('2d');
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);
    g.fillStyle = getComputedStyle(cv).getPropertyValue('--wave').trim() || '#111';

    if (clip.kind === 'drums') {
      for (const note of clip.notes) {
        const nx = beatToX(view, anchor + note.beat) - left;
        if (nx < -8 || nx > cw + 8) continue;
        const row = DRUM_ROW[note.drum];
        const ny = 7 + (row * (ch - 14)) / 2;
        if (note.drum === 'crash') {
          g.fillRect(nx - 3, ny - 6, 6, 12);
          continue;
        }
        const nw = row === 0 ? 2 : 4;
        const nh = row === 0 ? 6 : Math.min(12, ch / 4);
        g.fillRect(nx - nw / 2, ny - nh / 2, nw, nh);
      }
      return;
    }

    const take = clip.takes[clip.activeTake] ?? clip.takes[0];
    const peaks = take ? getPeaks(take.file) : null;
    const mid = ch / 2;
    const amp = ch / 2 - 3;
    const gain = Math.pow(10, clip.gain / 20);
    const secPerBeat = 60 / tempo;
    const clipSeconds = length * secPerBeat;
    const fades = { fadeIn, fadeOut };
    g.beginPath();
    for (let k = 0; k < cw; k++) {
      let lo = 0;
      let hi = 0;
      if (peaks && take) {
        const b0 = view.start + (left + k) / view.pxPerBeat;
        const b1 = view.start + (left + k + 1) / view.pxPerBeat;
        const col = peakColumn(
          peaks,
          take.offset + (b0 - anchor) * secPerBeat,
          take.offset + (b1 - anchor) * secPerBeat,
        );
        if (col) {
          const level = gain * fadeLevel(fades, clipSeconds, (b0 - start) * secPerBeat);
          lo = Math.max(-1, col[0] * level);
          hi = Math.min(1, col[1] * level);
        }
      }
      const top = mid - Math.max(hi * amp, 0.6);
      const bottom = mid - Math.min(lo * amp, -0.6);
      g.rect(k, top, 1, bottom - top);
    }
    g.fill();
    // Each fade as a slope over the drawing, with what it takes away shaded: a fade over a quiet
    // part would not show in the wave alone.
    const slope = (from: Beats, to: Beats) => {
      const x0 = beatToX(view, from) - left;
      const x1 = beatToX(view, to) - left;
      g.beginPath();
      g.moveTo(x0, ch);
      g.lineTo(x1, 0);
      g.lineWidth = 2;
      g.strokeStyle = g.fillStyle;
      g.stroke();
      g.lineTo(x0, 0);
      g.globalAlpha = 0.25;
      g.fill();
      g.globalAlpha = 1;
    };
    if (fadeIn > 0) slope(start, start + fadeIn / secPerBeat);
    if (fadeOut > 0) slope(start + length, start + length - fadeOut / secPerBeat);
  }, [
    clip,
    start,
    length,
    fadeIn,
    fadeOut,
    anchor,
    view,
    left,
    width,
    height,
    tempo,
    styleKey,
    tick,
  ]);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      style={{
        left: offsetX,
        width: Math.max(1, Math.round(width)),
        height: Math.max(4, Math.round(height)),
      }}
    />
  );
}

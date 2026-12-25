import { describe, expect, it } from 'vitest';
import { decodePeaks, peakColumn } from './peaks.ts';

const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n] ?? null });

describe('peaks', () => {
  it('decodes Int8 min/max pairs and the headers', () => {
    const buf = new Int8Array([-10, 20, -127, 127, 0, 5, 9]).buffer;
    const p = decodePeaks(
      buf,
      headers({ 'X-Frames-Per-Peak': '256', 'X-Sample-Rate': '44100', 'X-Frames': '768' }),
    );
    expect(p.data.length).toBe(6);
    expect(p.framesPerPeak).toBe(256);
    expect(p.sampleRate).toBe(44100);
    expect(p.frames).toBe(768);
  });

  it('falls back to defaults when headers are missing', () => {
    const p = decodePeaks(new Int8Array([1, 2]).buffer, headers({}));
    expect(p).toMatchObject({ framesPerPeak: 256, sampleRate: 48000, frames: 256 });
  });

  it('reduces the buckets under a pixel to min and max', () => {
    // 48 kHz, 256 frames a bucket: 187.5 buckets a second.
    const p = decodePeaks(new Int8Array([-10, 20, -127, 127, 0, 5]).buffer, headers({}));
    const sec = 256 / 48000;
    expect(peakColumn(p, 0, sec)).toEqual([-10 / 127, 20 / 127]);
    expect(peakColumn(p, 0, 3 * sec)).toEqual([-1, 1]);
    expect(peakColumn(p, 2 * sec, 2.5 * sec)).toEqual([0, 5 / 127]);
    expect(peakColumn(p, -2, -1)).toBeNull();
    expect(peakColumn(p, 10, 11)).toBeNull();
  });
});

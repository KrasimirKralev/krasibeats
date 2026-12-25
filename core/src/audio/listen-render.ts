// The audio a track or clip plays over the span, as the hearing analyses it: mono at 16 kHz, plus
// the full-band level in 10 ms blocks (taken at the file's own rate, so the noise floor is not
// lowered by the resampler's band limit). Runs inside the hearing's worker thread.
import { Resampler } from './dsp/resample.ts';
import { readWavFrames, readWavInfo } from './wav.ts';

export const ANALYSIS_RATE = 16000;
/** Level blocks per second (10 ms each). */
export const BLOCKS_PER_SECOND = 100;

export interface RenderSource {
  clipId: string;
  clipName: string;
  /** Relative take file, for messages. */
  takeFile: string;
  /** Absolute path of the take file. */
  file: string;
  /** Seconds into the file at the source start (negative = silence first). */
  fileStartSec: number;
  /** Seconds from the span start where the source starts. */
  outStartSec: number;
  durationSec: number;
  gainDb: number;
  fadeInSec: number;
  fadeOutSec: number;
  /** Seconds into the clip at the source start, and the clip's whole length (for its fades). */
  clipTimeStartSec: number;
  clipDurationSec: number;
}

export interface Rendered {
  /** Mono samples at ANALYSIS_RATE over the span. */
  x: Float32Array;
  /** Mean square of the full-band mono sound per 10 ms block (0 where nothing plays). */
  blockPower: Float64Array;
  /** 1 where a clip plays in the block. */
  covered: Uint8Array;
}

const CHUNK_FRAMES = 1 << 20;

function fadeGain(src: RenderSource, clipTime: number): number {
  let g = 1;
  if (src.fadeInSec > 0 && clipTime < src.fadeInSec) g *= Math.max(0, clipTime / src.fadeInSec);
  const toEnd = src.clipDurationSec - clipTime;
  if (src.fadeOutSec > 0 && toEnd < src.fadeOutSec) g *= Math.max(0, toEnd / src.fadeOutSec);
  return g;
}

export async function renderSpan(sources: RenderSource[], spanSec: number): Promise<Rendered> {
  const x = new Float32Array(Math.max(1, Math.ceil(spanSec * ANALYSIS_RATE)));
  const blocks = Math.max(1, Math.ceil(spanSec * BLOCKS_PER_SECOND));
  const blockSum = new Float64Array(blocks);
  const blockCount = new Float64Array(blocks);
  const covered = new Uint8Array(blocks);
  for (const src of sources) {
    const info = await readWavInfo(src.file);
    const rate = info.sampleRate;
    const gain = 10 ** (src.gainDb / 20);
    const fades = src.fadeInSec > 0 || src.fadeOutSec > 0;
    const resampler = new Resampler(rate, ANALYSIS_RATE);
    const ratio = rate / ANALYSIS_RATE;
    const o0 = Math.ceil(src.outStartSec * ANALYSIS_RATE - 1e-9);
    const o1 = Math.min(
      x.length,
      Math.ceil((src.outStartSec + src.durationSec) * ANALYSIS_RATE - 1e-9),
    );
    const posOf = (o: number) => (src.fileStartSec + o / ANALYSIS_RATE - src.outStartSec) * rate;
    const regionStart = src.fileStartSec * rate;
    const regionEnd = (src.fileStartSec + src.durationSec) * rate;
    const b0 = Math.max(0, Math.floor(src.outStartSec * BLOCKS_PER_SECOND));
    const b1 = Math.min(blocks, Math.ceil((src.outStartSec + src.durationSec) * BLOCKS_PER_SECOND));
    for (let b = b0; b < b1; b++) covered[b] = 1;
    const first = Math.floor(regionStart);
    const last = Math.ceil(regionEnd);
    for (let cs = first; cs < last; cs += CHUNK_FRAMES) {
      const ce = Math.min(last, cs + CHUNK_FRAMES);
      const origin = cs - resampler.half;
      const channels = await readWavFrames(src.file, info, origin, ce - cs + 2 * resampler.half);
      const mono = new Float32Array(ce - cs + 2 * resampler.half);
      const scale = 1 / channels.length;
      for (const ch of channels) for (let i = 0; i < mono.length; i++) mono[i] = mono[i]! + ch[i]!;
      if (channels.length > 1) for (let i = 0; i < mono.length; i++) mono[i] = mono[i]! * scale;
      // Full-band level of the frames this chunk owns.
      const kFrom = Math.max(cs, Math.ceil(regionStart));
      const kTo = Math.min(ce, Math.floor(regionEnd));
      for (let k = kFrom; k < kTo; k++) {
        const t = src.outStartSec + (k / rate - src.fileStartSec);
        const b = Math.floor(t * BLOCKS_PER_SECOND);
        if (b < 0 || b >= blocks) continue;
        const g = fades ? gain * fadeGain(src, src.clipTimeStartSec + t - src.outStartSec) : gain;
        const v = mono[k - origin]! * g;
        blockSum[b] = blockSum[b]! + v * v;
        blockCount[b] = blockCount[b]! + 1;
      }
      // Output samples whose input position falls in [cs, ce).
      const firstPos = posOf(o0);
      const oStart = Math.max(o0, o0 + Math.ceil((cs - firstPos) / ratio - 1e-9));
      const oEnd = Math.min(o1, o0 + Math.ceil((ce - firstPos) / ratio - 1e-9));
      if (oEnd <= oStart) continue;
      resampler.addInto(mono, origin, posOf(oStart), x, oStart, oEnd - oStart, (i) => {
        if (!fades) return gain;
        const t = (oStart + i) / ANALYSIS_RATE;
        return gain * fadeGain(src, src.clipTimeStartSec + t - src.outStartSec);
      });
    }
  }
  const blockPower = new Float64Array(blocks);
  for (let b = 0; b < blocks; b++) {
    blockPower[b] = blockCount[b]! > 0 ? blockSum[b]! / blockCount[b]! : 0;
  }
  return { x, blockPower, covered };
}

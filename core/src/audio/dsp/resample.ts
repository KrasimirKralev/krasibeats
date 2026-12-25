// Band-limited resampling to the hearing's analysis rate: a Blackman-windowed sinc, symmetric, so
// it adds no delay (onset times keep their place to the sample).

const PHASES = 512;

export class Resampler {
  readonly from: number;
  readonly to: number;
  /** Half-width of the kernel in input samples. */
  readonly half: number;
  private readonly table: Float32Array;
  private readonly taps: number;

  constructor(from: number, to: number, zeroCrossings = 8) {
    this.from = from;
    this.to = to;
    // Cut a little below the lower Nyquist so the transition band does not alias.
    const cutoff = (0.45 * Math.min(from, to)) / from; // cycles per input sample
    this.half = Math.ceil(zeroCrossings / (2 * cutoff));
    this.taps = 2 * this.half;
    this.table = new Float32Array((PHASES + 1) * this.taps);
    for (let p = 0; p <= PHASES; p++) {
      const frac = p / PHASES;
      for (let t = 0; t < this.taps; t++) {
        // Tap t sits at input index floor(pos) - half + 1 + t; distance from pos:
        const d = t - this.half + 1 - frac;
        const x = 2 * cutoff * d;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        const u = (d + this.half) / (2 * this.half); // 0..1 across the window
        const w =
          u <= 0 || u >= 1
            ? 0
            : 0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u);
        this.table[p * this.taps + t] = 2 * cutoff * sinc * w;
      }
    }
  }

  /**
   * Adds `gain(i) * resampled input` into `out[outStart ..]`. `input[0]` is the sample at input
   * position `inputOrigin` (so a block can carry `half` samples of context on each side); output
   * sample i is taken at input position `firstPos + i * from / to`.
   */
  addInto(
    input: Float32Array,
    inputOrigin: number,
    firstPos: number,
    out: Float32Array,
    outStart: number,
    count: number,
    gain: (i: number) => number,
  ): void {
    const ratio = this.from / this.to;
    const { taps, table, half } = this;
    for (let i = 0; i < count; i++) {
      const o = outStart + i;
      if (o < 0 || o >= out.length) continue;
      const pos = firstPos + i * ratio - inputOrigin;
      const base = Math.floor(pos);
      const frac = pos - base;
      const row = Math.round(frac * PHASES) * taps;
      let acc = 0;
      const first = base - half + 1;
      for (let t = 0; t < taps; t++) {
        const k = first + t;
        if (k >= 0 && k < input.length) acc += input[k]! * table[row + t]!;
      }
      out[o] = out[o]! + acc * gain(i);
    }
  }
}

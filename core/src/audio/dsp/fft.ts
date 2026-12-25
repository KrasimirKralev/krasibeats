// Real FFT (radix-2, size a power of two) and the Hann window: the hearing's only spectral tools.
// Written here because the core takes no dependency for it.

export function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/** Magnitude spectrum of real frames: a complex FFT of half the size plus the usual split. */
export class RealFFT {
  readonly n: number;
  private readonly m: number;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rev: Uint32Array;
  private readonly wr: Float64Array;
  private readonly wi: Float64Array;

  constructor(n: number) {
    if (n < 4 || (n & (n - 1)) !== 0) throw new Error(`FFT size ${n} is not a power of two`);
    this.n = n;
    const m = n / 2;
    this.m = m;
    this.re = new Float64Array(m);
    this.im = new Float64Array(m);
    this.cos = new Float64Array(m / 2);
    this.sin = new Float64Array(m / 2);
    for (let k = 0; k < m / 2; k++) {
      this.cos[k] = Math.cos((2 * Math.PI * k) / m);
      this.sin[k] = Math.sin((2 * Math.PI * k) / m);
    }
    this.rev = new Uint32Array(m);
    const bits = Math.log2(m);
    for (let i = 0; i < m; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.wr = new Float64Array(m + 1);
    this.wi = new Float64Array(m + 1);
    for (let k = 0; k <= m; k++) {
      this.wr[k] = Math.cos((2 * Math.PI * k) / n);
      this.wi[k] = -Math.sin((2 * Math.PI * k) / n);
    }
  }

  /**
   * |X[k]| for k = 0..n/2 of `x[offset .. offset+len)` times `window` (length `len` ≤ n), the
   * rest zero-padded. Samples outside `x` read as silence.
   */
  magnitude(x: Float32Array, offset: number, window: Float32Array, out: Float32Array): void {
    const { m, re, im, rev } = this;
    const len = window.length;
    for (let k = 0; k < m; k++) {
      const a = 2 * k;
      const i0 = offset + a;
      const i1 = i0 + 1;
      const v0 = a < len && i0 >= 0 && i0 < x.length ? x[i0]! * window[a]! : 0;
      const v1 = a + 1 < len && i1 >= 0 && i1 < x.length ? x[i1]! * window[a + 1]! : 0;
      const r = rev[k]!;
      re[r] = v0;
      im[r] = v1;
    }
    this.transform();
    const { wr, wi } = this;
    for (let k = 0; k <= m; k++) {
      const k1 = k % m;
      const k2 = (m - k) % m;
      const zr = re[k1]!;
      const zi = im[k1]!;
      const cr = re[k2]!;
      const ci = -im[k2]!;
      const er = (zr + cr) / 2;
      const ei = (zi + ci) / 2;
      const dr = zr - cr;
      const di = zi - ci;
      // O = (Z[k] - conj Z[m-k]) / 2i
      const or = di / 2;
      const oi = -dr / 2;
      const xr = er + wr[k]! * or - wi[k]! * oi;
      const xi = ei + wr[k]! * oi + wi[k]! * or;
      out[k] = Math.sqrt(xr * xr + xi * xi);
    }
  }

  private transform(): void {
    const { m, re, im, cos, sin } = this;
    for (let size = 2; size <= m; size *= 2) {
      const half = size / 2;
      const step = m / size;
      for (let i = 0; i < m; i += size) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const c = cos[k]!;
          const s = sin[k]!;
          const a = i + j;
          const b = a + half;
          const tr = re[b]! * c + im[b]! * s;
          const ti = im[b]! * c - re[b]! * s;
          re[b] = re[a]! - tr;
          im[b] = im[a]! - ti;
          re[a] = re[a]! + tr;
          im[a] = im[a]! + ti;
        }
      }
    }
  }
}

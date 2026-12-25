// Key: tonic and scale from the pitch classes played (fundamentals only, never raw spectral
// peaks: the 5th harmonic of the tonic is its major third and would fake a major or phrygian
// dominant scale). Modes beyond major and minor are offered on purpose (folk and metal often sit
// in them: phrygian dominant / hijaz, harmonic minor); when no scale clearly fits better
// than the others, the answer is "unclear" with a low confidence, not a guess.

export const SCALES: { name: string; steps: number[] }[] = [
  { name: 'major', steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'minor', steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'dorian', steps: [0, 2, 3, 5, 7, 9, 10] },
  { name: 'phrygian', steps: [0, 1, 3, 5, 7, 8, 10] },
  { name: 'lydian', steps: [0, 2, 4, 6, 7, 9, 11] },
  { name: 'mixolydian', steps: [0, 2, 4, 5, 7, 9, 10] },
  { name: 'harmonic minor', steps: [0, 2, 3, 5, 7, 8, 11] },
  { name: 'phrygian dominant', steps: [0, 1, 4, 5, 7, 8, 10] },
  { name: 'double harmonic', steps: [0, 1, 4, 5, 7, 8, 11] },
];

export interface KeyReading {
  tonic: number;
  scale: string;
  confidence: number;
  pitchClasses: number[];
}

/** A pitch class counts as played when it holds this share of the strongest one's weight. */
const PLAYED = 0.1;
/**
 * A second bass note with at least this share of the first one's weight leaves home unclear: the
 * same notes read as a mode of either (D# dorian is F phrygian is C# major). The weight is the bass
 * line's pitch frames inside held notes, each counted by its salience, so a note that is both
 * held and strong weighs most.
 */
const RIVAL_TONIC = 0.8;

/**
 * `profile`: weight per pitch class (what was played); `rootWeight`: weight per pitch class of the
 * bass line (the lowest notes), which decides the tonic.
 */
export function estimateKey(profile: number[], rootWeight: number[]): KeyReading {
  const max = Math.max(...profile);
  const total = profile.reduce((a, b) => a + b, 0);
  const pitchClasses = profile
    .map((w, pc) => ({ w, pc }))
    .filter((p) => max > 0 && p.w >= PLAYED * max)
    .sort((a, b) => b.w - a.w)
    .map((p) => p.pc);
  if (max <= 0 || total <= 0)
    return { tonic: 0, scale: 'unclear', confidence: 0, pitchClasses: [] };
  const played = new Set(pitchClasses);
  // Tonic: the bass line's most held pitch class, the profile's as a tie-break.
  const rootMax = Math.max(...rootWeight);
  const tonic = [...Array(12).keys()].sort(
    (a, b) =>
      (rootMax > 0 ? rootWeight[b]! / rootMax - rootWeight[a]! / rootMax : 0) +
      0.3 * (profile[b]! / max - profile[a]! / max),
  )[0]!;
  const fits = SCALES.map((sc) => {
    const set = new Set(sc.steps.map((s) => (tonic + s) % 12));
    let inside = 0;
    let outside = 0;
    for (let pc = 0; pc < 12; pc++) {
      if (set.has(pc)) inside += profile[pc]!;
      else outside += profile[pc]!;
    }
    // Played classes the scale has: a scale that holds every note played beats one that
    // merely avoids the notes not played.
    let covered = 0;
    for (const pc of played) if (set.has(pc)) covered++;
    return { name: sc.name, set, fit: (inside - 2 * outside) / total, covered };
  }).sort((a, b) => b.fit - a.fit || b.covered - a.covered);
  const best = fits[0]!;
  // The runner-up with a different set of notes; a tie means the notes that tell them apart
  // were not played.
  const rival = fits.find((f) => [...f.set].some((pc) => !best.set.has(pc)) && f !== best);
  const margin = rival ? best.fit - rival.fit : best.fit;
  // Fewer than five played classes cannot tell seven-note scales apart.
  const enough = played.size >= 5;
  const sortedRoots = [...rootWeight].sort((a, b) => b - a);
  const homeClear = rootMax <= 0 || sortedRoots[1]! < RIVAL_TONIC * rootMax;
  if (best.fit < 0.6 || margin < 0.04 || !enough || !homeClear) {
    return {
      tonic,
      scale: 'unclear',
      confidence: Math.round(Math.max(0, Math.min(0.3, best.fit * 0.3)) * 100) / 100,
      pitchClasses,
    };
  }
  const confidence = Math.max(0, Math.min(1, best.fit * Math.min(1, margin / 0.15)));
  return { tonic, scale: best.name, confidence: Math.round(confidence * 100) / 100, pitchClasses };
}

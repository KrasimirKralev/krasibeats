// The agent pop-up's chips: one press sends a ready sentence. DRUMS FOR THE GUITAR and BASS FOR
// THE GUITAR name the chosen audio track; with none chosen they ask the agent to pick the guitar
// recording itself.
import type { Track } from '../../../core/src/model/types.ts';

export type ChipKind = 'plain' | 'drums' | 'bass';

export interface Chip {
  label: string;
  kind: ChipKind;
}

export const CHIPS: readonly Chip[] = [
  { label: 'LOOP CHORUS', kind: 'plain' },
  { label: 'CLEAN NOISE', kind: 'plain' },
  { label: 'BOUNCE MIX', kind: 'plain' },
  { label: 'DRUMS FOR THE GUITAR', kind: 'drums' },
  { label: 'BASS FOR THE GUITAR', kind: 'bass' },
];

// What the parts need (as in the agent's prompt): hear the recording first,
// follow its beats or its riff, and leave its breaks and pauses alone.
const DRUMS = 'listen to it first, play on its beats and leave its breaks and pauses silent.';
const BASS =
  'play its riff an octave lower, like a bass player, and rest in its breaks and pauses.';

/** The sentence a chip sends, given the track chosen in the song (if any). */
export function chipText(chip: Chip, track: Pick<Track, 'name' | 'kind'> | undefined): string {
  if (chip.kind === 'plain') return chip.label.toLowerCase();
  const named = track?.kind === 'audio' ? track.name : null;
  if (chip.kind === 'drums') {
    return named
      ? `Write drums that follow the track "${named}": ${DRUMS}`
      : `Write drums that follow my guitar: pick the guitar recording, ${DRUMS}`;
  }
  return named
    ? `Write a bass line that follows the track "${named}": ${BASS}`
    : `Write a bass line that follows my guitar: pick the guitar recording, ${BASS}`;
}

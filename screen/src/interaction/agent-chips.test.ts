import { describe, expect, it } from 'vitest';
import { chipText, CHIPS } from './agent-chips.ts';

describe('the agent chips', () => {
  it('keeps the three chips and adds DRUMS and BASS FOR THE GUITAR', () => {
    expect(CHIPS.map((c) => c.label)).toEqual([
      'LOOP CHORUS',
      'CLEAN NOISE',
      'BOUNCE MIX',
      'DRUMS FOR THE GUITAR',
      'BASS FOR THE GUITAR',
    ]);
  });

  it('the first three still send their words in lower case', () => {
    expect(chipText(CHIPS[0]!, undefined)).toBe('loop chorus');
    expect(chipText(CHIPS[2]!, { name: 'RHYTHM', kind: 'audio' })).toBe('bounce mix');
  });

  it('DRUMS and BASS name the selected audio track', () => {
    const katana = { name: 'RHYTHM', kind: 'audio' as const };
    expect(chipText(CHIPS[3]!, katana)).toBe(
      'Write drums that follow the track "RHYTHM": listen to it first, play on its beats and ' +
        'leave its breaks and pauses silent.',
    );
    expect(chipText(CHIPS[4]!, katana)).toBe(
      'Write a bass line that follows the track "RHYTHM": play its riff an octave lower, like a ' +
        'bass player, and rest in its breaks and pauses.',
    );
  });

  it('with no track chosen, or a drum track, they ask the agent to pick the guitar recording', () => {
    const drums = { name: 'DRUMS', kind: 'drums' as const };
    for (const track of [undefined, drums]) {
      expect(chipText(CHIPS[3]!, track)).toBe(
        'Write drums that follow my guitar: pick the guitar recording, listen to it first, ' +
          'play on its beats and leave its breaks and pauses silent.',
      );
      expect(chipText(CHIPS[4]!, track)).toBe(
        'Write a bass line that follows my guitar: pick the guitar recording, play its riff an ' +
          'octave lower, like a bass player, and rest in its breaks and pauses.',
      );
    }
  });
});

import { describe, expect, it } from 'vitest';
import type { Marker } from '../../../core/src/model/types.ts';
import { markerAt, markerBeat, markerRooms, nextMarkerName } from './markers.ts';

const at = (beat: number, name = 'X', id = `m${beat}`): Marker => ({ id, beat, name });

describe('nextMarkerName', () => {
  it('counts up from 1 and fills the gaps', () => {
    expect(nextMarkerName([])).toBe('MARKER 1');
    expect(nextMarkerName([at(0, 'MARKER 1'), at(8, 'CHORUS')])).toBe('MARKER 2');
    expect(nextMarkerName([at(0, 'MARKER 1'), at(8, 'MARKER 3')])).toBe('MARKER 2');
  });

  it('knows a number that was typed in small letters', () => {
    expect(nextMarkerName([at(0, 'Marker 1')])).toBe('MARKER 2');
  });
});

describe('markerAt', () => {
  it('finds the marker on a beat, float noise or not', () => {
    const markers = [at(4), at(8)];
    expect(markerAt(markers, 8)?.id).toBe('m8');
    expect(markerAt(markers, 8 + 1e-9)?.id).toBe('m8');
    expect(markerAt(markers, 8.01)).toBeNull();
  });
});

describe('markerBeat', () => {
  it('is the cursor itself when the song stands still: it was put there', () => {
    expect(markerBeat(95.3, false, 1, true)).toBe(95.3);
  });

  it('is the grid line nearest to the play line while the song plays: a hand is never exact', () => {
    expect(markerBeat(95.8, true, 1, true)).toBe(96);
    expect(markerBeat(96.3, true, 1, true)).toBe(96);
    // SNAP off means exactly there.
    expect(markerBeat(96.3, true, 1, false)).toBe(96.3);
  });

  it('never lands before bar 1', () => {
    expect(markerBeat(-2, true, 1, true)).toBe(0);
  });
});

describe('markerRooms', () => {
  it('gives each name the room up to the next marker, so none covers another', () => {
    expect(markerRooms([0, 50, 400])).toEqual([48, 348, Infinity]);
  });

  it('leaves enough of a crowded one to take hold of', () => {
    expect(markerRooms([0, 3, 100])).toEqual([12, 95, Infinity]);
  });
});

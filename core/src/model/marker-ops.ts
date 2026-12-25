import { UserError } from '../errors.ts';
import { newId } from './ids.ts';
import type { Marker, Song } from './types.ts';

function findMarker(song: Song, markerId: string): Marker {
  const marker = song.markers.find((m) => m.id === markerId);
  if (!marker) throw new UserError(`No marker ${markerId}`);
  return marker;
}

export function addMarker(song: Song, beat: number, name: string): string {
  const marker = { id: newId('mark'), beat, name };
  song.markers.push(marker);
  song.markers.sort((a, b) => a.beat - b.beat);
  return marker.id;
}

export function removeMarker(song: Song, markerId: string): void {
  const marker = findMarker(song, markerId);
  song.markers = song.markers.filter((m) => m !== marker);
}

export function renameMarker(song: Song, markerId: string, name: string): void {
  findMarker(song, markerId).name = name;
}

export function moveMarker(song: Song, markerId: string, beat: number): void {
  findMarker(song, markerId).beat = beat;
  song.markers.sort((a, b) => a.beat - b.beat);
}

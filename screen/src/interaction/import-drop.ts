// Sound files on their way into the song: where a drop lands and what the window says about it.
import type { Beats, Song } from '../../../core/src/model/types.ts';
import type { ImportedAudio } from '../api/types.ts';

/** The most files one `audio.import` takes. */
export const MAX_FILES = 32;

export interface DropPlace {
  /** The track under the pointer, of a group its last one; null under them all. */
  trackId: string | null;
  /** Set over the row of a group: they go into it. */
  groupId?: string;
  at: Beats;
  /** Each file gets a track of its own, under that one or at the bottom. */
  newTracks: boolean;
}

/**
 * Where the core will put `files` files dropped at a beat on the row of a track or a group. How long
 * a file is shows only once it is read: one that runs into the next clip gets a new track after all,
 * and the answer says so.
 */
export function dropPlace(
  { tracks, groups }: Pick<Song, 'tracks' | 'groups'>,
  over: string | null,
  at: Beats,
  files: number,
): DropPlace {
  const group = groups.find((g) => g.id === over);
  const last = group && tracks.findLast((t) => t.groupId === group.id);
  if (last) return { trackId: last.id, groupId: group.id, at, newTracks: true };
  const track = tracks.find((t) => t.id === over);
  if (!track) return { trackId: null, at, newTracks: true };
  const taken = track.clips.some((c) => c.start <= at + 1e-6 && c.start + c.length > at + 1e-6);
  return { trackId: track.id, at, newTracks: files > 1 || track.kind !== 'audio' || taken };
}

/** The word on the drop shade. `name`: of the track or the group it is over. */
export function landsText(
  place: DropPlace,
  files: number,
  name: string | null,
  position: string,
): string {
  if (!place.newTracks) return `ON ${name} AT ${position}`;
  const what = files > 1 ? `${files} NEW TRACKS` : 'NEW TRACK';
  const where = place.groupId === undefined ? 'UNDER' : 'IN';
  return `${what}${name === null ? '' : ` ${where} ${name}`} AT ${position}`;
}

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** What stands at the place until the song has the clips. */
export function onTheWay(paths: readonly string[]): string {
  return paths.length === 1
    ? `IMPORTING ${fileName(paths[0] ?? '')}…`
    : `IMPORTING ${paths.length} FILES…`;
}

/** The full paths of dropped files; `lost`: what is no file on this disk (a picture of a page). */
export function pathsOf(
  files: readonly File[],
  pathForFile: (file: File) => string,
): { paths: string[]; lost: string[] } {
  const paths: string[] = [];
  const lost: string[] = [];
  for (const file of files) {
    const path = pathForFile(file);
    if (path) paths.push(path);
    else lost.push(file.name);
  }
  return { paths, lost };
}

/** So many failures are told by name; a dropped folder of pictures would fill the window. */
const NAMED = 3;

const some = (texts: readonly string[]) => {
  const more = texts.length - NAMED;
  return `${texts.slice(0, NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

/** The toast for what was dragged out of a web page or another program's window. */
export function lostText(names: readonly string[]): string {
  const [what, it] = names.length === 1 ? ['is not a file', 'it'] : ['are not files', 'them'];
  return `${some(names)} ${what} on this computer: save ${it} first, then drop ${it} here`;
}

/** The toasts after an import: what came in, then what could not be read and why. */
export function importTexts(
  { clips, skipped, note }: ImportedAudio,
  target: { id: string; name: string } | null,
): string[] {
  const texts: string[] = [];
  const [first] = clips;
  if (first) {
    const one = clips.length === 1;
    const where = target && first.trackId === target.id ? target.name : 'a new track';
    const what = one ? `${first.name} is on ${where}` : `${clips.length} files are on new tracks`;
    texts.push(`${note ?? what} · CTRL+Z takes ${one ? 'it' : 'them'} out`);
  }
  if (skipped.length > 0) {
    texts.push(`Not imported: ${some(skipped.map((s) => `${fileName(s.path)} (${s.why})`))}`);
  }
  return texts;
}

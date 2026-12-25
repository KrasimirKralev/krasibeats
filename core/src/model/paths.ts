// Every value that becomes a file path passes here: take files are plain names inside the song's
// audio/ folder, and every disk access resolves the path and checks it stays inside its folder.
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { UserError } from '../errors.ts';

const TAKE_FILE = /^audio\/([^/\\\u0000]{1,255})$/;

export function isSafeTakeFile(file: unknown): file is string {
  if (typeof file !== 'string') return false;
  const name = TAKE_FILE.exec(file)?.[1];
  return name !== undefined && name !== '.' && name !== '..';
}

export function checkTakeFile(file: unknown): string {
  if (!isSafeTakeFile(file)) {
    const shown = JSON.stringify(String(file)).slice(0, 80);
    throw new UserError(`Take file ${shown} is not a plain file name inside audio/`);
  }
  return file;
}

/** As much of a name as fits into `max` bytes, which is what a file system counts, not letters. */
export function cutToBytes(name: string, max: number): string {
  // Stops in front of a character that has no room any more, so none is cut in two.
  const { read } = new TextEncoder().encodeInto(name, new Uint8Array(max));
  return name.slice(0, read);
}

/** `base/rel` resolved; throws when it would land outside `base` (or holds a NUL). */
export function resolveInside(base: string, rel: string): string {
  if (rel.includes('\u0000')) throw new UserError('That path is outside the song folder');
  const root = resolve(base);
  const full = resolve(root, rel);
  const r = relative(root, full);
  if (r === '..' || r.startsWith(`..${sep}`) || isAbsolute(r)) {
    throw new UserError('That path is outside the song folder');
  }
  return full;
}

/** Absolute path of a take file, checked. */
export function takePath(songDir: string, file: string): string {
  const name = checkTakeFile(file).slice('audio/'.length);
  return resolveInside(join(songDir, 'audio'), name);
}

import { randomBytes } from 'node:crypto';

/** Short random id with a readable prefix, e.g. `clip-3f9a1c2b7d`. */
export function newId(prefix: string): string {
  return `${prefix}-${randomBytes(5).toString('hex')}`;
}

/**
 * An id a song file may hold: one plain word, whoever wrote it. Not a word every object knows
 * (`constructor`, `__proto__`): the session has an entry by the id of each track.
 */
export const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]{1,64}$/.test(value) && !(value in {});

// Where the API token comes from: in the KrasiBeats window the shell hands it over IPC; in a
// browser, in dev mode and in the screen tests it is the page's #t= hash.
import { parseHash } from './hash.ts';
import type { KbShell } from './shell.ts';

export type TokenSource = 'shell' | 'hash';

export interface StartToken {
  token: string;
  source: TokenSource;
}

/** A shell that never answers must not leave the window blank. */
export const SHELL_TOKEN_TIMEOUT_MS = 5000;

/**
 * The shell's token wins over the hash. When the shell refuses ('' — the core no longer owns the
 * port), fails or does not answer, the result is '' and the hash is not used instead.
 */
export async function resolveToken(
  sh: Pick<KbShell, 'getToken'> | undefined,
  hash: string,
  timeoutMs = SHELL_TOKEN_TIMEOUT_MS,
): Promise<StartToken> {
  if (typeof sh?.getToken !== 'function') return { token: parseHash(hash).token, source: 'hash' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(''), timeoutMs);
  });
  try {
    const token: unknown = await Promise.race([sh.getToken(), late]);
    return { token: typeof token === 'string' ? token.trim() : '', source: 'shell' };
  } catch (err) {
    console.error('kbShell.getToken failed', err);
    return { token: '', source: 'shell' };
  } finally {
    clearTimeout(timer);
  }
}

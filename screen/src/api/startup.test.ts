import { describe, expect, it, vi } from 'vitest';
import { resolveToken } from './startup.ts';

describe('resolveToken', () => {
  it('takes the shell token over the hash', async () => {
    const shell = { getToken: vi.fn(async () => 'shell-token') };
    expect(await resolveToken(shell, '#t=hash-token')).toEqual({
      token: 'shell-token',
      source: 'shell',
    });
    expect(shell.getToken).toHaveBeenCalledOnce();
  });

  it('takes the hash when there is no shell', async () => {
    expect(await resolveToken(undefined, '#t=hash-token')).toEqual({
      token: 'hash-token',
      source: 'hash',
    });
    expect(await resolveToken(undefined, '#view=agent&t=abc')).toEqual({
      token: 'abc',
      source: 'hash',
    });
  });

  it('takes the hash when the shell has no getToken', async () => {
    expect(await resolveToken({}, '#t=hash-token')).toEqual({
      token: 'hash-token',
      source: 'hash',
    });
  });

  it('gives an empty token when the shell refuses, without falling back to the hash', async () => {
    expect(await resolveToken({ getToken: async () => '' }, '#t=stale')).toEqual({
      token: '',
      source: 'shell',
    });
  });

  it('gives an empty token when the shell throws or never answers', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = { getToken: () => Promise.reject(new Error('ipc closed')) };
    expect(await resolveToken(failing, '')).toEqual({ token: '', source: 'shell' });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    const silent = { getToken: () => new Promise<string>(() => {}) };
    expect(await resolveToken(silent, '#t=x', 20)).toEqual({ token: '', source: 'shell' });
  });

  it('trims the token and ignores a non-string answer', async () => {
    expect((await resolveToken({ getToken: async () => ' abc\n' }, '')).token).toBe('abc');
    expect((await resolveToken({ getToken: async () => 42 as unknown as string }, '')).token).toBe(
      '',
    );
  });
});

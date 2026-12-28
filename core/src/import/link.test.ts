import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UserError } from '../errors.ts';
import { fetchSound } from './link.ts';
import { linkIn, videoIn } from './video-in.ts';

const ID = 'aBc-_123456';

describe('linkIn', () => {
  it('gives the link alone out of what a phone shares', () => {
    const link = 'https://youtu.be/aBc-_123456?si=x';
    expect(linkIn(`Some Band – Loud Song\n«${link}».`)).toBe(link);
    expect(linkIn(`**${link}**, ‘${link}’`)).toBe(link);
    expect(linkIn('Some Band – Loud Song')).toBeNull();
  });
});

describe('videoIn', () => {
  it.each([
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?list=PL1&v=${ID}&t=83s`,
    `http://m.youtube.com/watch?v=${ID}&feature=share`,
    `https://music.youtube.com/watch?v=${ID}&si=x`,
    `https://youtu.be/${ID}?si=AbCd`,
    `youtu.be/${ID}`,
    `www.youtube.com/shorts/${ID}?feature=share`,
    `https://www.youtube.com/live/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `  Listen to this one: https://youtu.be/${ID} please `,
    `I like https://youtu.be/${ID}, and you?`,
    `(https://youtu.be/${ID}).`,
    `<https://youtu.be/${ID}>`,
    `"https://www.youtube.com/watch?v=${ID}"`,
    `[A Song](https://youtu.be/${ID})`,
    `**https://youtu.be/${ID}**`,
    `\`https://youtu.be/${ID}\``,
    `Song:https://youtu.be/${ID}`,
    `https://youtu.be/${ID}&feature=share`,
    `https://youtu.be/${ID}。`,
    `https://youtu.be/${ID}|live`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://www.youtube.com/watch?feature=share&amp;v=${ID}`,
    `HTTPS://WWW.YOUTUBE.COM/watch?v=${ID}`,
    `https://example.org/a https://youtu.be/${ID}`,
  ])('finds the video in %s', (text) => {
    expect(videoIn(text)).toBe(ID);
  });

  it('leaves the marks alone that belong to the video', () => {
    expect(videoIn('https://youtu.be/aBc-_12345-.')).toBe('aBc-_12345-');
    expect(videoIn('(https://youtu.be/_Bc-_12345_)')).toBe('_Bc-_12345_');
  });

  it.each([
    '',
    'just words',
    ID,
    'https://www.youtube.com/@channel',
    'https://www.youtube.com/playlist?list=PL123',
    `https://youtu.be/${ID}x`,
    'https://youtu.be/--exec=true',
    `https://www.youtube.com.example.org/watch?v=${ID}`,
    `https://example.org/watch?v=${ID}`,
    `https://notyoutube.com/watch?v=${ID}`,
    `https://example.org/youtu.be/${ID}`,
    `file:///watch?v=${ID}`,
    `https://user@example.org/?u=https://youtu.be/${ID}`,
  ])('finds none in %s', (text) => {
    expect(videoIn(text)).toBeNull();
  });
});

describe('fetchSound', () => {
  let base = '';
  let dir = '';
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'kb-link-'));
    dir = join(base, 'work');
    await mkdir(dir);
  });
  afterEach(() => rm(base, { recursive: true, force: true }));

  /** A program that says what yt-dlp would say. */
  async function program(script: string): Promise<string> {
    const path = join(base, 'yt-dlp');
    await writeFile(path, `#!/bin/sh\n${script}\n`);
    await chmod(path, 0o755);
    return path;
  }
  const info = (more: object) =>
    `echo '${JSON.stringify({ title: 'A "Song" – live', duration: 200, live_status: 'not_live', ...more })}'`;
  const get = async (script: string, more: object = {}) =>
    fetchSound(ID, { ytdlp: await program(script), dir, longest: 1200, ...more });

  it('returns the file, the title and the length, and tells how much is here', async () => {
    const parts: number[] = [];
    const sound = await get(
      [
        'printf "%s\\n" "$@" > ../args',
        info({}),
        'echo "part 12.5"; echo "part NA"; printf "part 10"; sleep 0.05; echo "0.0"',
        'echo sound > sound.webm',
        'echo "\\"$PWD/sound.webm\\""',
      ].join('\n'),
      { onProgress: (part: number) => parts.push(part) },
    );
    expect(sound).toEqual({
      path: join(dir, 'sound.webm'),
      title: 'A "Song" – live',
      seconds: 200,
    });
    expect(parts).toEqual([0.125, 1]);
    expect(await readdir(dir)).toEqual(['sound.webm']);
    const args = (await readFile(join(base, 'args'), 'utf8')).trim().split('\n');
    // The address is the last word, behind the end of the options.
    expect(args.slice(-2)).toEqual(['--', `https://www.youtube.com/watch?v=${ID}`]);
    expect(args[0]).toBe('--ignore-config');
  });

  it('looks at the length from where the reading starts', async () => {
    const script = `${info({ duration: 1800 })}; echo sound > sound.webm; echo "\\"$PWD/sound.webm\\""`;
    await expect(get(script, { start: 900 })).resolves.toMatchObject({ seconds: 1800 });
    await expect(get(script, { start: 500 })).rejects.toThrow(
      'it is 30 minutes long, and at most 20 minutes are read at once',
    );
  });

  it.each([
    ['ERROR: [youtube] x: Private video. Sign in if you have access', 'the video is private'],
    ['ERROR: [youtube] x: Video unavailable. It was removed', 'there is no such video'],
    [
      'ERROR: [youtube] x: Video unavailable. This content isn’t available, try again later. The ' +
        'current session has been rate-limited by YouTube for up to an hour.',
      'try again in an hour',
    ],
    ['ERROR: [youtube] x: This live event has ended.', 'the broadcast is over'],
    ['ERROR: [youtube] x: This live event will begin in 3 hours.', 'it has not started yet'],
    ['ERROR: [youtube] x: Sign in to confirm you’re not a bot', 'wants a sign-in'],
    ['ERROR: [youtube] x: Sign in to confirm your age', 'only to people who are signed in'],
    [
      'ERROR: [youtube] x: The uploader has not made this video available in your country',
      'blocked in this country',
    ],
    ['ERROR: Unable to download: Temporary failure in name resolution', 'could not be reached'],
    ['ERROR: [youtube] x: Requested format is not available', 'update yt-dlp'],
    ['ERROR: something nobody has seen yet', 'update yt-dlp'],
  ])('says in plain words why not: %s', async (said, why) => {
    const failed = get(`echo "WARNING: javascript is missing" >&2; echo "${said}" >&2; exit 1`);
    await expect(failed).rejects.toBeInstanceOf(UserError);
    await expect(failed).rejects.toThrow(why);
    await expect(failed).rejects.not.toThrow(/ERROR|\[youtube\]/);
  });

  /** Counts its runs in ../runs; the first `n` of them end with `said`. */
  const turnedDown = (n: number, said: string) =>
    `echo x >> ../runs\nif [ "$(wc -l < ../runs)" -le ${n} ]; then echo "ERROR: ${said}" >&2; exit 1; fi`;
  const runs = async () => (await readFile(join(base, 'runs'), 'utf8')).trim().split('\n').length;

  it.each(['unable to download video data: HTTP Error 403: Forbidden', 'x: you’re not a bot'])(
    'tries again when YouTube turns it down by chance: %s',
    async (said) => {
      const there = `${info({})}\necho sound > s.webm\necho "\\"$PWD/s.webm\\""`;
      const sound = await get(`${turnedDown(3, said)}\n${there}`);
      expect(sound.path).toBe(join(dir, 's.webm'));
      expect(await runs()).toBe(4);
    },
  );

  it('gives up in words when it is turned down every time, and at once for any other reason', async () => {
    await expect(get(turnedDown(99, 'HTTP Error 403: Forbidden'))).rejects.toThrow(
      'Could not read this link: YouTube does not hand out its sound right now',
    );
    expect(await runs()).toBe(6);
    await rm(join(base, 'runs'));
    await expect(get(turnedDown(99, 'Private video'))).rejects.toThrow('the video is private');
    expect(await runs()).toBe(1);
  });

  it('does not try again once it is no longer wanted', async () => {
    const stop = new AbortController();
    const why = turnedDown(99, 'HTTP Error 403: Forbidden');
    const reading = get(`sleep 0.2\n${why}`, { signal: stop.signal });
    setTimeout(() => stop.abort(new UserError('Stopped')), 300);
    await expect(reading).rejects.toThrow('Stopped');
    expect(await runs()).toBeLessThan(3);
  });

  it('stops at once when the video is too long or live', async () => {
    const started = Date.now();
    await expect(get(`${info({ duration: 5400 })}\nsleep 30`)).rejects.toThrow(
      'it is 90 minutes long, and at most 20 minutes are read',
    );
    await expect(get(`${info({ live_status: 'is_live' })}\nsleep 30`)).rejects.toThrow(
      'it is a live broadcast',
    );
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('says so when nothing came because the file is too large', async () => {
    await expect(get(`${info({})}\nexit 0`)).rejects.toThrow('its sound is too large');
  });

  it('ends the program when it is no longer wanted', async () => {
    const stop = new AbortController();
    const reading = get(`${info({})}\nsleep 30`, { signal: stop.signal });
    setTimeout(() => stop.abort(new UserError('Stopped')), 100);
    await expect(reading).rejects.toThrow('Stopped');
    await expect(get('exit 0', { signal: stop.signal })).rejects.toThrow('Stopped');
  });

  it('says what is missing when the program does not start', async () => {
    const gone = fetchSound(ID, { ytdlp: join(base, 'none'), dir, longest: 1200 });
    await expect(gone).rejects.toThrow('needs yt-dlp');
  });
});

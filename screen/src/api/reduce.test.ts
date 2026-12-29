import { describe, expect, it } from 'vitest';
import type { Song } from '../../../core/src/model/types.ts';
import { initialServerState, reduce, type ServerState } from './reduce.ts';

const song = (id = 's1') => ({ id, name: 'S' }) as unknown as Song;
const songEvent = (rev: number, id = 's1', songDir = '/x') => ({
  type: 'song' as const,
  data: { rev, song: song(id), songDir, canUndo: true, canRedo: false },
});

function run(...msgs: Parameters<typeof reduce>[1][]): ServerState {
  return msgs.reduce(reduce, initialServerState);
}

describe('server state', () => {
  it('opens on hello and takes the engine state', () => {
    const s = run({
      type: 'hello',
      data: {
        rev: 3,
        engine: { connected: true, deviceOk: false, driver: 'jack', sampleRate: 48000 },
      },
    });
    expect(s.conn).toBe('open');
    expect(s.engine).toMatchObject({
      connected: true,
      deviceOk: false,
      driver: 'jack',
      sampleRate: 48000,
    });
    expect(reduce(s, { type: 'conn', conn: 'lost' }).conn).toBe('lost');
  });

  it('knows the input device from hello and from every word of the engine', () => {
    const engine = { connected: true, deviceOk: true };
    let s = run({ type: 'hello', data: { rev: 1, engine: { ...engine, device: 'Acme Box' } } });
    expect(s.engine.device).toBe('Acme Box');
    s = reduce(s, { type: 'engine', data: { ...engine, deviceOk: false, device: 'Webcam' } });
    expect(s.engine).toMatchObject({ deviceOk: false, device: 'Webcam' });
    // None named: this computer has no input any more.
    s = reduce(s, { type: 'engine', data: { ...engine, deviceOk: false } });
    expect(s.engine.device).toBeUndefined();
  });

  it('knows where the sound goes, and that nobody knows it before the engine says so', () => {
    const engine = { connected: true, deviceOk: true };
    const tv = { ...engine, output: 'Living room TV' };
    let s = run({ type: 'hello', data: { rev: 1, engine: { ...tv, outputOk: true } } });
    expect(s.engine).toMatchObject({ output: 'Living room TV', outputOk: true });
    s = reduce(s, { type: 'engine', data: { ...tv, outputOk: false } });
    expect(s.engine).toMatchObject({ output: 'Living room TV', outputOk: false });
    s = reduce(s, { type: 'engine', data: tv });
    expect(s.engine.outputOk).toBeUndefined();
    s = reduce(s, { type: 'engine', data: { ...engine, outputOk: false } });
    expect(s.engine.output).toBeUndefined();
    s = reduce(s, { type: 'hello', data: { rev: 1, engine } });
    expect(s.engine.outputOk).toBeUndefined();
  });

  it('knows whether a take ended with the interface, until that is back', () => {
    const engine = { connected: true, deviceOk: true, device: 'Acme Box' };
    const gone = { type: 'engine', data: { ...engine, deviceOk: false } } as const;
    const still = { playing: false, recording: false, countIn: false, looping: false, beat: 3 };
    const quiet = run({ type: 'hello', data: { rev: 1, engine } }, gone);
    expect(quiet.engine.endedTake).toBe(false);

    const taking = run(
      { type: 'hello', data: { rev: 1, engine } },
      { type: 'recording', data: { takeNumber: 1, tracks: ['trk1'] } },
      { type: 'transport', data: { ...still, playing: true, recording: true } },
    );
    // Either word of the engine can come first.
    const stopped = reduce(taking, { type: 'transport', data: still });
    for (const s of [reduce(taking, gone), reduce(stopped, gone)]) {
      expect(s.engine.endedTake).toBe(true);
      // The take is in the song, and the engine goes on looking for the interface.
      const landed = reduce(reduce(s, { type: 'recorded' }), gone);
      expect(landed.engine.endedTake).toBe(true);
      expect(reduce(landed, { type: 'engine', data: engine }).engine.endedTake).toBe(false);
    }
  });

  it('keeps the start notice of hello until another song opens', () => {
    const notice = 'Could not open "My Song": song.json is damaged.';
    const engine = { connected: true, deviceOk: true };
    let s = run({ type: 'hello', data: { rev: 1, engine, notice } }, songEvent(1));
    expect(s.notice).toBe(notice);
    s = reduce(s, songEvent(2));
    expect(s.notice).toBe(notice);
    s = reduce(s, songEvent(3, 's2'));
    expect(s.notice).toBeNull();
    expect(run({ type: 'hello', data: { rev: 1, engine } }).notice).toBeNull();
  });

  it('shows SAVING after a change and SAVED or NOT SAVED after the autosave', () => {
    let s = run(songEvent(1));
    expect(s.saved.status).toBe('saved');
    s = reduce(s, songEvent(2));
    expect(s.saved.status).toBe('saving');
    expect(s.canUndo).toBe(true);
    s = reduce(s, { type: 'saved', data: { at: 1000, ok: true } });
    expect(s.saved).toEqual({ status: 'saved', at: 1000 });
    s = reduce(s, { type: 'saved', data: { at: 2000, ok: false, error: 'disk full' } });
    expect(s.saved).toMatchObject({ status: 'failed', error: 'disk full', at: 1000 });
    s = reduce(s, songEvent(3));
    expect(s.saved.status).toBe('failed');
  });

  it('does not wait for a save after another song is opened or made', () => {
    let s = run(songEvent(4), songEvent(5));
    expect(s.saved.status).toBe('saving');
    s = reduce(s, songEvent(6, 's2'));
    expect(s.saved).toEqual({ status: 'saved', at: null });
    s = reduce(s, songEvent(2, 's2'));
    expect(s.saved.status).toBe('saved');
  });

  // A song folder copied in the file manager keeps the song's id.
  it('takes a copy of the song in another folder for another song', () => {
    const engine = { connected: true, deviceOk: true };
    let s = run({ type: 'hello', data: { rev: 1, engine, notice: 'n' } }, songEvent(1));
    s = reduce(s, songEvent(2));
    expect(s).toMatchObject({ notice: 'n', saved: { status: 'saving' } });
    s = reduce(s, songEvent(3, 's1', '/x copy'));
    expect(s.saved).toEqual({ status: 'saved', at: null });
    expect(s.notice).toBeNull();
    s = reduce(s, songEvent(4, 's1', '/x copy'));
    expect(s.saved).toMatchObject({ status: 'saving', pendingRev: 4 });
  });

  it('drops a SAVING that no save follows, but only for the newest edit', () => {
    let s = run(songEvent(1), songEvent(2));
    expect(s.saved).toMatchObject({ status: 'saving', pendingRev: 2 });
    s = reduce(s, songEvent(3));
    expect(reduce(s, { type: 'savingStale', rev: 2 }).saved.status).toBe('saving');
    expect(reduce(s, { type: 'savingStale', rev: 3 }).saved.status).toBe('saved');
    const failed = reduce(s, { type: 'saved', data: { at: 9, ok: false } });
    expect(reduce(failed, { type: 'savingStale', rev: 3 }).saved.status).toBe('failed');
  });

  it('ignores a song.get answer older than a song event, but not for another song', () => {
    let s = run(songEvent(5));
    s = reduce(s, { type: 'songGet', data: { song: song(), songDir: '/old' }, rev: 4 });
    expect(s.songDir).toBe('/x');
    s = reduce(s, { type: 'songGet', data: { song: song('s2'), songDir: '/new' }, rev: 1 });
    expect(s.song?.id).toBe('s2');
    expect(s.rev).toBe(1);
  });

  it('derives undo flags from history', () => {
    const s = run({ type: 'history', data: { undo: [], redo: [{ label: 'x' }] } });
    expect(s.canUndo).toBe(false);
    expect(s.canRedo).toBe(true);
  });

  it('knows how far a record is read, and when that is over', () => {
    expect(initialServerState.reading).toBeNull();
    let s = run({ type: 'reading', data: { step: 'fetch', part: 0.4 } });
    expect(s.reading).toEqual({ step: 'fetch', part: 0.4 });
    s = reduce(s, { type: 'reading', data: { step: 'hear', part: 0 } });
    expect(s.reading).toEqual({ step: 'hear', part: 0 });
    expect(reduce(s, { type: 'reading', data: null }).reading).toBeNull();
  });

  it('tracks recording takes and clears them when the transport stops', () => {
    let s = run({ type: 'recording', data: { takeNumber: 4, tracks: ['t1'] } });
    expect(s.lastTake).toBe(4);
    s = reduce(s, {
      type: 'transport',
      data: { playing: true, recording: true, countIn: false, looping: false, beat: 1 },
    });
    expect(s.recording?.takeNumber).toBe(4);
    s = reduce(s, {
      type: 'transport',
      data: { playing: false, recording: false, countIn: false, looping: false, beat: 1 },
    });
    expect(s.recording).toBeNull();
    expect(s.lastTake).toBe(4);
  });

  describe('the take blocks in the lanes', () => {
    const rolling = (recording: boolean, countIn = false) => ({
      type: 'transport' as const,
      data: { playing: recording, recording, countIn, looping: false, beat: 1 },
    });
    const withTake = (file: string) => ({
      type: 'song' as const,
      data: {
        rev: 9,
        songDir: '/x',
        canUndo: true,
        canRedo: false,
        song: {
          id: 's1',
          tracks: [
            { id: 't1', clips: [{ kind: 'audio', takes: [{ file }] }] },
            { id: 't2', clips: [] },
          ],
        } as unknown as Song,
      },
    });
    const start = { type: 'recording' as const, data: { takeNumber: 3, tracks: ['t1', 't2'] } };

    it('show from the recording event until the take is in the song (the order the core sends)', () => {
      let s = run(start, rolling(true, true), rolling(true));
      expect(s.takeView).toEqual({ takeNumber: 3, tracks: ['t1', 't2'], landed: [], over: false });
      // The landing song event comes before `recorded` and before the transport stops.
      s = reduce(s, withTake('audio/guitar-take-3-20261220-185500.wav'));
      expect(s.takeView?.landed).toEqual(['t1']);
      s = reduce(s, { type: 'recorded' });
      expect(s.takeView).toBeNull();
      expect(reduce(s, rolling(false)).takeView).toBeNull();
    });

    it('stay after the transport stops until the take shows: no gap before the clip', () => {
      let s = run(start, rolling(true), rolling(false));
      expect(s.recording).toBeNull();
      expect(s.takeView).toMatchObject({ over: true, landed: [] });
      // Another take's file (take 13, or take 1) is not this one.
      s = reduce(s, withTake('audio/guitar-take-13-x.wav'));
      expect(s.takeView?.landed).toEqual([]);
      s = reduce(s, withTake('audio/guitar-take-3-x.wav'));
      expect(s.takeView?.landed).toEqual(['t1']);
      expect(reduce(s, { type: 'takeStale', takeNumber: 3 }).takeView).toBeNull();
    });

    it('a stale timer of an older take, or one that is still recording, changes nothing', () => {
      const s = run(start, rolling(true));
      expect(reduce(s, { type: 'takeStale', takeNumber: 3 })).toBe(s);
      const stopped = reduce(s, rolling(false));
      expect(reduce(stopped, { type: 'takeStale', takeNumber: 2 })).toBe(stopped);
    });
  });
});

describe('agent conversation', () => {
  const ev = (kind: 'text' | 'tool' | 'done' | 'error', extra = {}) => ({
    type: 'agent' as const,
    data: { conversationId: 'c1', turnId: 'T1', kind, ...extra },
  });

  it('follows a turn from send to done', () => {
    let s = run({ type: 'agentUser', turnId: 'local-1', text: 'louder' });
    expect(s.agent.turns[0]).toMatchObject({ status: 'sending', user: 'louder' });
    s = reduce(s, {
      type: 'agentAccepted',
      localId: 'local-1',
      turnId: 'T1',
      conversationId: 'c1',
    });
    expect(s.agent.conversationId).toBe('c1');
    s = reduce(s, ev('text', { text: 'VOCALS +3 dB.' }));
    s = reduce(s, ev('tool', { tool: 'mcp__krasibeats__track_setVolume' }));
    s = reduce(s, ev('done', { summary: 'One undo step.', groupId: 'g1', focus: { start: 96 } }));
    const t = s.agent.turns[0];
    expect(t).toMatchObject({
      turnId: 'T1',
      status: 'done',
      summary: 'One undo step.',
      groupId: 'g1',
      focus: { start: 96 },
    });
    expect(t?.items).toEqual([
      { kind: 'text', text: 'VOCALS +3 dB.' },
      { kind: 'tool', tool: 'mcp__krasibeats__track_setVolume' },
    ]);
  });

  it('copes with events that arrive before the agent.send reply', () => {
    let s = run(
      { type: 'agentUser', turnId: 'local-1', text: 'tighten' },
      ev('text', { text: 'Done.' }),
    );
    expect(s.agent.turns).toHaveLength(1);
    expect(s.agent.turns[0]).toMatchObject({ turnId: 'T1', user: 'tighten', status: 'running' });
    s = reduce(s, {
      type: 'agentAccepted',
      localId: 'local-1',
      turnId: 'T1',
      conversationId: 'c1',
    });
    expect(s.agent.turns).toHaveLength(1);
    expect(s.agent.turns[0]?.user).toBe('tighten');
  });

  it('shows turns started elsewhere and fills in their words when told', () => {
    let s = run(ev('text', { text: 'Hi' }));
    expect(s.agent.turns[0]?.user).toBe('');
    s = reduce(s, {
      type: 'agentUser',
      turnId: 'T1',
      text: 'from the pop-out',
      conversationId: 'c1',
    });
    expect(s.agent.turns[0]?.user).toBe('from the pop-out');
  });

  const running = () =>
    run(
      { type: 'agentUser', turnId: 'local-1', text: 'tighten' },
      { type: 'agentAccepted', localId: 'local-1', turnId: 'T1', conversationId: 'c1' },
      ev('text', { text: 'On it.' }),
    );
  const hello = {
    type: 'hello' as const,
    data: { rev: 1, engine: { connected: true, deviceOk: true } },
  };

  it('closes a turn left running across a lost connection; its later events reopen it', () => {
    let s = reduce(running(), hello);
    expect(s.agent.turns[0]?.status).toBe('running');
    s = reduce(reduce(s, { type: 'conn', conn: 'lost' }), hello);
    expect(s.agent.turns[0]).toMatchObject({ status: 'error', interrupted: true });
    expect(s.agent.turns[0]?.error).toMatch(/connection/i);
    // Only the stream dropped and the core went on with the turn.
    s = reduce(s, ev('text', { text: 'Moved 14 hits.' }));
    expect(s.agent.turns[0]).toMatchObject({ status: 'running' });
    expect(s.agent.turns[0]?.error).toBeUndefined();
    expect(s.agent.turns[0]?.interrupted).toBeUndefined();
    s = reduce(s, ev('done', { groupId: 'g1' }));
    expect(s.agent.turns[0]).toMatchObject({ status: 'done', groupId: 'g1' });
    expect(s.agent.turns[0]?.error).toBeUndefined();
  });

  it('STOP ends the turn when agent.cancel returns, even if no done follows', () => {
    let s = reduce(running(), { type: 'agentStopped', conversationId: 'c1' });
    expect(s.agent.turns[0]).toMatchObject({ status: 'running', stopped: true });
    s = reduce(s, { type: 'agentCancelled', conversationId: 'c1' });
    expect(s.agent.turns[0]).toMatchObject({ status: 'done', stopped: true });
    // Words already on their way do not make it busy again; the core's done is harmless.
    s = reduce(s, ev('text', { text: 'late' }));
    expect(s.agent.turns[0]?.status).toBe('done');
    s = reduce(s, ev('done'));
    expect(s.agent.turns[0]).toMatchObject({ status: 'done', stopped: true });
  });

  it('marks failures and adopts a conversation only when empty', () => {
    let s = run(
      { type: 'agentUser', turnId: 'local-1', text: 'x' },
      { type: 'agentFailed', turnId: 'local-1', error: 'offline' },
    );
    expect(s.agent.turns[0]).toMatchObject({ status: 'error', error: 'offline' });
    s = reduce(s, ev('error', { text: 'boom' }));
    expect(s.agent.turns[1]).toMatchObject({ status: 'error', error: 'boom' });
    // The core ends every turn with done, also after an error: the error stays.
    s = reduce(s, ev('done', { groupId: 'g9' }));
    expect(s.agent.turns[1]).toMatchObject({ status: 'done', error: 'boom', groupId: 'g9' });
    const other = { conversationId: 'c9', turns: [] };
    expect(reduce(s, { type: 'agentAdopt', agent: other }).agent).toBe(s.agent);
    expect(run({ type: 'agentAdopt', agent: other }).agent).toBe(other);
  });
});

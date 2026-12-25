// Reliability: proofs of recording defects.
// A proof still marked `it.fails` fails today for the reason in its title, so the suite stays
// green and the proof stays runnable; a proof without the marker has its fix in (the `.fails`
// went with the fix).
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startHarness } from '../test/core-harness.ts';
import type { Harness } from '../test/core-harness.ts';
import { waitFor } from '../test/helpers.ts';
import type { AudioClip, DrumClip } from './model/types.ts';
import { readJournal } from './store/journal.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('a record.start whose answer comes too late', () => {
  it(
    'the core asks the engine, adopts the running take: pre-roll hidden, its own number, pad ' +
      'hits kept',
    async () => {
      h = await startHarness();
      const engine = h.engine;
      const [guitar, , drums] = h.core.song.tracks.map((t) => t.id);
      // 300 BPM: a one-bar count-in (4.5 beats of pre-roll) is 0.9 s.
      await h.run('song.setTempo', { bpm: 300 });
      await h.run('countIn.set', { bars: 1 });
      await h.run('track.arm', { trackId: guitar, on: true });
      await h.run('track.arm', { trackId: drums, on: true });
      // The engine starts the take, but its answer arrives after the core's 5 s request timeout
      // (EngineClient rejects with exactly this text; a busy message thread or a lost reply).
      const real = engine.request.bind(engine);
      engine.request = (async (req, timeoutMs) => {
        if (req.type === 'record.start') {
          await real(req, timeoutMs);
          throw new Error('Engine did not answer record.start in time');
        }
        return real(req, timeoutMs);
      }) as typeof engine.request;

      await h.run('transport.record', { from: 8 }).catch(() => {});
      const status = await real<{ recording: boolean }>({ type: 'status' });
      expect(status.recording).toBe(true); // the engine records, the window shows it rolling
      const coreKnew = h.core.recorder.isRecording;
      // One pad hit 1.0 s into the file: beat 3.5 + 5 = 8.5, after `from`.
      await real({ type: 'virtual.midi', events: [{ at: 1.0, note: 36, velocity: 100 }] });
      await sleep(1250);
      // The player presses Space: the window sees the engine rolling and sends transport.stop.
      await h.run('transport.stop');
      await waitFor(() => (h!.core.song.tracks[0]!.clips as AudioClip[]).length === 1, {
        what: 'the take to land',
      });
      await sleep(50);
      const clip = h.core.song.tracks[0]!.clips[0] as AudioClip;
      const hits = (h.core.song.tracks[2]!.clips as DrumClip[]).flatMap((c) => c.notes);
      expect({
        coreKnewItWasRecording: coreKnew,
        clipStart: clip.start,
        undoLabel: h.core.undo.undoLabel,
        padHits: hits.length,
      }).toEqual({
        coreKnewItWasRecording: true,
        clipStart: 8,
        undoLabel: 'Record take 1',
        padHits: 1,
      });
    },
  );

  it('when the engine is not recording after all, the journal goes as before', async () => {
    h = await startHarness();
    const engine = h.engine;
    await h.run('track.arm', { trackId: h.core.song.tracks[0]!.id, on: true });
    const real = engine.request.bind(engine);
    // The request never reached the engine (lost on the way): status answers "not recording".
    engine.request = (async (req, timeoutMs) => {
      if (req.type === 'record.start') {
        throw new Error('Engine did not answer record.start in time');
      }
      return real(req, timeoutMs);
    }) as typeof engine.request;
    await expect(h.run('transport.record', { from: 0 })).rejects.toThrow(
      'Could not start recording: Engine did not answer record.start in time',
    );
    expect({
      journal: await readJournal(h.core.songDir),
      recording: h.core.recorder.isRecording,
    }).toEqual({ journal: null, recording: false });
  });

  it('when status does not answer either, the take stays guarded until it does', async () => {
    h = await startHarness({ recoveryWaitMs: 300 });
    const engine = h.engine;
    await h.run('song.setTempo', { bpm: 300 });
    await h.run('countIn.set', { bars: 1 });
    await h.run('track.arm', { trackId: h.core.song.tracks[0]!.id, on: true });
    const real = engine.request.bind(engine);
    let statusAnswers = false;
    engine.request = (async (req, timeoutMs) => {
      if (req.type === 'record.start') {
        await real(req, timeoutMs);
        throw new Error('Engine did not answer record.start in time');
      }
      if (req.type === 'status' && !statusAnswers) {
        throw new Error('Engine did not answer status in time');
      }
      return real(req, timeoutMs);
    }) as typeof engine.request;
    const first = await h.run('transport.record', { from: 8 }).then(
      () => 'ok',
      (e: Error) => e.message,
    );
    // The player presses REC again: that must not replace the journal of a take that may be
    // running.
    const again = await h.run('transport.record', { from: 8 }).then(
      () => 'ok',
      (e: Error) => e.message,
    );
    const journal = await readJournal(h.core.songDir);
    statusAnswers = true;
    // The fallback asks again after the wait and adopts; then past the 0.9 s pre-roll.
    await sleep(1300);
    const adopted = h.core.recorder.isRecording;
    await h.run('transport.stop');
    await waitFor(() => (h!.core.song.tracks[0]!.clips as AudioClip[]).length === 1, {
      what: 'the take to land',
    });
    const clip = h.core.song.tracks[0]!.clips[0] as AudioClip;
    expect({
      first,
      again,
      journalTake: journal?.takeNumber ?? null,
      adopted,
      clipStart: clip.start,
      undoLabel: h.core.undo.undoLabel,
    }).toEqual({
      first: 'ok',
      again: 'Already recording',
      journalTake: 1,
      adopted: true,
      clipStart: 8,
      undoLabel: 'Record take 1',
    });
  });

  it('a connection that drops during record.start keeps the take: it lands from disk', async () => {
    h = await startHarness({ recoveryWaitMs: 300 });
    const engine = h.engine;
    await h.run('track.arm', { trackId: h.core.song.tracks[0]!.id, on: true });
    await h.run('countIn.set', { bars: 0 });
    const real = engine.request.bind(engine);
    engine.request = (async (req, timeoutMs) => {
      if (req.type === 'record.start') {
        await real(req, timeoutMs);
        await sleep(300);
        // Killed while the answer was on its way, and it stays down.
        await engine.crash();
        throw new Error('Sound engine disconnected');
      }
      return real(req, timeoutMs);
    }) as typeof engine.request;
    const answer = await h.run('transport.record', { from: 2 }).then(
      () => 'ok',
      (e: Error) => e.message,
    );
    await sleep(1200);
    expect({
      answer,
      clips: h.core.song.tracks[0]!.clips.length,
      recording: h.core.recorder.isRecording,
      journal: await readJournal(h.core.songDir),
      undoLabel: h.core.undo.undoLabel,
    }).toEqual({
      answer: 'ok',
      clips: 1,
      recording: false,
      journal: null,
      undoLabel: 'Record take 1',
    });
  });
});

describe('a take that lands with no journal (another core started it)', () => {
  it('takes its number from its file name, not one more than it', async () => {
    h = await startHarness();
    const guitar = h.core.song.tracks[0]!.id;
    const songDir = h.core.songDir;
    // Takes 1 to 3 exist; the engine records take 2 again for a core that is gone.
    for (const n of [1, 3]) await h.wav(`guitar-take-${n}-20261220-180000.wav`, 0.5);
    await h.engine.request({
      type: 'record.start',
      from: 4,
      countInBars: 0,
      tracks: [
        {
          trackId: guitar,
          input: 'in1',
          file: join(songDir, 'audio/guitar-take-2-20261220-180100.wav'),
        },
      ],
    });
    await sleep(200);
    await h.engine.request({ type: 'record.stop' });
    await waitFor(() => h!.core.song.tracks[0]!.clips.length === 1, { what: 'the take to land' });
    expect(h.core.undo.undoLabel).toBe('Record take 2');
  });
});

describe('the engine dies mid-take and does not come back', () => {
  it('the take lands from disk after the wait, and undo and song switches work again', async () => {
    // The core start's wait of up to 10 s for journal recovery, cut short.
    h = await startHarness({ recoveryWaitMs: 300 });
    const guitar = h.core.song.tracks[0]!.id;
    await h.run('track.arm', { trackId: guitar, on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 2 });
    await sleep(300);
    // Killed; the unit gives up restarting it (start limit) or JACK stays away.
    await h.engine.crash();
    await sleep(1500);
    // Read before probing undo: after a fix the probe undoes the landed take.
    const takeClips = (h.core.song.tracks[0]!.clips as AudioClip[]).length;
    const coreStillRecording = h.core.recorder.isRecording;
    const windowSeesRecording = h.core.transport.recording;
    const undo = await h.run('undo').then(
      () => 'ok',
      (e: Error) => e.message,
    );
    expect({ takeClips, coreStillRecording, windowSeesRecording, undo }).toEqual({
      takeClips: 1,
      coreStillRecording: false,
      windowSeesRecording: false,
      undo: 'ok',
    });
  });

  it('a connection that comes back within the wait keeps the take running', async () => {
    h = await startHarness({ recoveryWaitMs: 300 });
    const guitar = h.core.song.tracks[0]!.id;
    await h.run('track.arm', { trackId: guitar, on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 2 });
    await sleep(200);
    // Only the socket dropped: the engine itself goes on recording and is back at once.
    h.engine.emit('disconnected', 'socket closed');
    h.engine.emit('connected', h.engine.info!);
    await sleep(600);
    const midTake = {
      coreRecording: h.core.recorder.isRecording,
      clips: (h.core.song.tracks[0]!.clips as AudioClip[]).length,
    };
    await h.run('transport.stop');
    const [clip] = h.core.song.tracks[0]!.clips as AudioClip[];
    // 0.8 s at 120 bpm is 1.6 beats: the whole take, not the part before the drop.
    expect({ midTake, clips: h.core.song.tracks[0]!.clips.length }).toEqual({
      midTake: { coreRecording: true, clips: 0 },
      clips: 1,
    });
    expect(clip!.length).toBeGreaterThan(1.5);
  });
});

describe('the agent and a take being recorded', () => {
  it('an agent turn cannot stop the take (its transport_stop is refused mid-take)', async () => {
    h = await startHarness();
    const { AGENT_TOOLS } = await import('./mcp/tools.ts');
    const guitar = h.core.song.tracks[0]!.id;
    await h.run('track.arm', { trackId: guitar, on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 0 });
    // The player asks the agent something mid-take ("loop the chorus"). Its loop.set and locate
    // answer "Stop recording before …"; the model may well comply with the tool it has.
    h.core.beginGroup('agent-turn-x', 'Agent: loop the chorus');
    const loop = await h.run('loop.set', { on: true, start: 16, end: 32 }, 'agent-turn-x').then(
      () => 'ok',
      (e: Error) => e.message,
    );
    expect(loop).toBe('Stop recording before changing the loop');
    await sleep(200);
    const stop = await h.run('transport.stop', {}, 'agent-turn-x').then(
      () => 'ok',
      (e: Error) => e.message,
    );
    h.core.endGroup('agent-turn-x');
    expect({
      offeredToTheAgent: AGENT_TOOLS.some((t) => t.name === 'transport_stop'),
      agentStop: stop === 'ok' ? 'stopped the take' : 'refused',
      stillRecording: h.core.recorder.isRecording,
    }).toEqual({
      offeredToTheAgent: true,
      agentStop: 'refused',
      stillRecording: true,
    });
    await h.run('transport.stop');
    expect((h.core.song.tracks[0]!.clips as AudioClip[]).length).toBe(1);
  });

  it('a stop from an agent turn that has already ended is refused too', async () => {
    h = await startHarness();
    const guitar = h.core.song.tracks[0]!.id;
    await h.run('track.arm', { trackId: guitar, on: true });
    await h.run('countIn.set', { bars: 0 });
    await h.run('transport.record', { from: 0 });
    // A tool call that arrives after its turn closed (cancel, the 10 min limit) still carries
    // the turn's X-KB-Group: it comes from the agent, not from the player's hand.
    const stop = await h.run('transport.stop', {}, 'agent-turn-gone').then(
      () => 'stopped the take',
      (e: Error) => e.message,
    );
    expect({ stop, stillRecording: h.core.recorder.isRecording }).toEqual({
      stop: 'The player is recording a take: only they can stop it. Wait until they stop, then try again',
      stillRecording: true,
    });
  });

  it('outside a take the agent still stops playback', async () => {
    h = await startHarness();
    await h.run('transport.play', { from: 0 });
    expect(h.core.transport.playing).toBe(true);
    await h.run('transport.stop', {}, 'agent-turn-y');
    expect(h.core.transport.playing).toBe(false);
  });
});

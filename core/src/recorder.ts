// Recording flow: journal → record.start → result (reply, `recorded` event or crash
// recovery) → takes land once as one undo step → journal removed. Adopts a recording that is
// still running after a core restart.
import { mkdir, readdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { repairWavHeader } from './audio/wav.ts';
import type { Core } from './core.ts';
import type { NothingRecorded } from './core-types.ts';
import { EngineRefused } from './engine/engine.ts';
import type { RecordedTake, RecordStopReply, StatusReply } from './engine/protocol.ts';
import { UserError } from './errors.ts';
import { log } from './log.ts';
import { mergeRecordedMidi } from './model/drum-ops.ts';
import { cutEnds, isBeat, MAX_BEAT } from './model/limits.ts';
import { isSafeTakeFile, takePath } from './model/paths.ts';
import {
  applyRecordedTake,
  highestTakeNumber,
  nextTakeNumber,
  takeFileName,
} from './model/recording.ts';
import type { LandingTake } from './model/recording.ts';
import { defaultTrackSession, makeTrack, takeContent } from './model/song-factory.ts';
import { beatsPerBar, fileStamp, MIN_CLIP_BEATS, secondsPerBeat } from './model/time.ts';
import type { Song, Track } from './model/types.ts';
import { deleteJournal, readJournal, writeJournal } from './store/journal.ts';
import type { Journal, JournalTrack } from './store/journal.ts';
import { playedFrom } from './take-start.ts';

/**
 * Pre-roll (quarter beats) the engine records before `from` with a count-in: the count-in bars
 * plus half a time-signature beat, as Tracktion pre-rolls (0.5 in x/4, 0.25 in x/8, 1 in x/2).
 */
export function prerollBeats(countInBars: number, timeSig: [number, number]): number {
  return countInBars > 0 ? countInBars * beatsPerBar(timeSig) + (0.5 * 4) / timeSig[1] : 0;
}

export class Recorder {
  private active: Journal | null = null;
  /** The take the engine was asked for: it may end it before its answer was read here. */
  private asked: Journal | null = null;
  /** The take that ran last, for `again`, and the undo step it made. */
  private last: { songDir: string; journal: Journal; step?: number } | null = null;
  /** REC was pressed and the engine has not answered yet: this may take seconds. */
  private starting = false;
  /** Every take file landed by this core, so a late duplicate never lands twice. */
  private readonly landed = new Set<string>();
  private fallback: ReturnType<typeof setTimeout> | null = null;
  /** Song folder whose journal outlives its landed take because song.json could not be saved. */
  private unsavedJournal: string | null = null;
  private readonly core: Core;
  private readonly waitMs: number;

  constructor(core: Core, waitMs: number) {
    this.core = core;
    this.waitMs = waitMs;
  }

  /** A take counts from the start of `transport.record` until it is in the song. */
  get isRecording(): boolean {
    return this.starting || this.active !== null;
  }

  /** The journal of the take that a result from the engine is about now. */
  get running(): Journal | null {
    return this.active ?? this.asked;
  }

  /** The running take as the `recording` event names it (for clients that connect mid-take). */
  get current(): { takeNumber: number; tracks: string[] } | null {
    const a = this.active;
    return a ? { takeNumber: a.takeNumber, tracks: a.tracks.map((t) => t.trackId) } : null;
  }

  isRecordingTrack(trackId: string): boolean {
    return this.active?.tracks.some((t) => t.trackId === trackId) ?? false;
  }

  /** transport.record (inside the queue). */
  async start(fromArg?: number): Promise<{ takeNumber: number }> {
    this.core.requireFreeEngine('Already recording');
    this.core.audio.refuseWhileMoving();
    // Before anything is waited for: exports and a change of the audio device do not wait in the
    // queue, and would take the engine away under this take.
    this.starting = true;
    try {
      return await this.begin(fromArg);
    } finally {
      this.starting = false;
    }
  }

  /**
   * transport.retake (inside the queue): the running take, or the one recorded last, was no good.
   * It goes, as a step of its own so that undo has it, and the same place is recorded again. A
   * take the player went on from stays: a later edit, other tracks armed, a loop somewhere else.
   */
  async again(): Promise<{ takeNumber: number; from: number; thrownAway?: number }> {
    const { core } = this;
    if (!this.active) core.requireFreeEngine();
    core.audio.refuseWhileMoving();
    // Nothing beside the queue may take the engine between the two takes.
    this.starting = true;
    let thrown = false;
    try {
      if (this.active) {
        await this.stop('again');
        if (this.active) {
          throw new UserError('The take did not stop: wait a moment, then try again');
        }
        core.transportStopped();
      }
      if (this.last?.songDir !== core.songDir) {
        throw new UserError('Nothing to try again yet: record a take first');
      }
      const { step } = this.last;
      const { takeNumber, start, tracks } = this.last.journal;
      // Whatever is refused is refused here, while the take is still there.
      const { armed, from } = await this.plan(core.song.session.loop.on ? undefined : start);
      const samePlace =
        Math.abs(from - start) < 1e-9 &&
        armed.length === tracks.length &&
        armed.every((t) => tracks.some((k) => k.trackId === t.id));
      const before = samePlace && step !== undefined ? core.undo.before(step) : undefined;
      if (before) {
        core.applyInternalEdit(`Throw take ${takeNumber} away`, (draft) =>
          takeContent(draft, before),
        );
        thrown = true;
      }
      const next = await this.begin(from);
      return { ...next, from, ...(thrown ? { thrownAway: takeNumber } : {}) };
    } catch (error) {
      this.starting = false;
      // Nothing records in its place, so it comes back.
      if (thrown) core.undoStep();
      throw error;
    } finally {
      this.starting = false;
    }
  }

  /** The tracks a take from here would record, and its start; refuses what cannot be recorded. */
  private async plan(fromArg?: number): Promise<{ armed: Track[]; from: number }> {
    const { core } = this;
    // A new journal would replace the one that still protects the last, unsaved take.
    if (this.unsavedJournal) await core.saveNow().catch(() => {});
    if (this.unsavedJournal) {
      throw new UserError('The last take is not saved yet. Free disk space, then record again');
    }
    const song = core.song;
    const loop = song.session.loop;
    // Loop takes are cut per pass from the loop start. From outside the loop the engine never
    // leaves the count-in; from inside it the passes would land in the wrong places.
    if (loop.on && fromArg !== undefined && Math.abs(fromArg - loop.start) > 1e-9) {
      throw new UserError(
        `The loop is on: recording starts at the loop start (beat ${loop.start}). ` +
          'Turn the loop off to record from another place',
      );
    }
    const armed = song.tracks.filter((t) => {
      const s = song.session.tracks[t.id];
      return s?.armed && s.input !== 'none';
    });
    if (armed.length === 0) throw new UserError('Arm a track first');
    // A stop inside the count-in leaves the play line before the start of the song.
    const from = fromArg ?? (loop.on ? loop.start : Math.max(0, core.transport.beat));
    if (!isBeat(from)) {
      throw new UserError(
        `The play line is past beat ${MAX_BEAT}, where a song ends. Move it back, then record`,
      );
    }
    return { armed, from };
  }

  private async begin(fromArg?: number): Promise<{ takeNumber: number }> {
    const { core } = this;
    const { armed, from } = await this.plan(fromArg);
    const { song, songDir } = core;
    const loop = song.session.loop;
    await mkdir(join(songDir, 'audio'), { recursive: true });
    const existing = await readdir(join(songDir, 'audio')).catch(() => [] as string[]);
    const takeNumber = nextTakeNumber(existing);
    const stamp = fileStamp(new Date(core.now()));
    const taken = new Set(existing.map((f) => `audio/${f}`));
    const tracks: JournalTrack[] = armed.map((t) => {
      const input = song.session.tracks[t.id]!.input as JournalTrack['input'];
      const ext = input === 'midi' ? 'mid' : 'wav';
      return {
        trackId: t.id,
        name: t.name,
        kind: t.kind,
        input,
        file: takeFileName(t.name, takeNumber, stamp, taken, ext),
      };
    });
    const countInBars = song.session.countInBars;
    const journal: Journal = {
      version: 1,
      takeNumber,
      start: from,
      fileStart: from - prerollBeats(countInBars, song.timeSig),
      tempo: song.tempo,
      countInBars,
      ...(loop.on ? { loop: { start: loop.start, end: loop.end } } : {}),
      startedAt: new Date(core.now()).toISOString(),
      files: tracks.map((t) => t.file),
      tracks,
    };
    await writeJournal(songDir, journal);
    await core.engine.songSynced();
    this.asked = journal;
    try {
      await core.engine.request({
        type: 'record.start',
        from,
        countInBars,
        tracks: tracks.map((t) => ({
          trackId: t.trackId,
          input: t.input,
          file: takePath(songDir, t.file),
        })),
      });
    } catch (error) {
      if (!(await this.mayBeRecording(journal, error))) {
        this.asked = null;
        await deleteJournal(songDir);
        throw new UserError(`Could not start recording: ${(error as Error).message}`);
      }
      log.warn(`record.start got no answer; take ${takeNumber} is kept as running`, error);
    }
    this.asked = null;
    this.active = journal;
    this.last = { songDir, journal };
    core.emit('recording', { takeNumber, tracks: tracks.map((t) => t.trackId) });
    log.info(`Recording take ${takeNumber} on ${tracks.length} track(s) from beat ${from}`);
    return { takeNumber };
  }

  /**
   * record.start failed. A refusal means nothing records. No answer (timeout, connection lost)
   * means unknown: the engine may be recording our files, so it is asked. When it cannot be asked
   * either, the take is kept as running and the disk fallback asks again after the wait (adopt,
   * or land what is on disk), as after a core restart. True = keep the take.
   */
  private async mayBeRecording(journal: Journal, error: unknown): Promise<boolean> {
    if (error instanceof EngineRefused) return false;
    let status: StatusReply;
    try {
      status = await this.core.engine.request<StatusReply>({ type: 'status' });
    } catch (statusError) {
      log.warn('The engine does not answer status either; the take waits for it', statusError);
      this.armFallback(this.waitMs);
      return true;
    }
    return this.recordsOurs(journal, status);
  }

  /** The engine's status names at least one of the journal's files as recording now. */
  private recordsOurs(journal: Journal, status: StatusReply): boolean {
    const songDir = this.core.songDir;
    const ours = new Set(
      journal.tracks
        .filter((t) => isSafeTakeFile(t.file) || t.input === 'midi')
        .map((t) => resolve(songDir, t.file)),
    );
    return (
      status.recording && (status.recordingTracks ?? []).some((t) => ours.has(resolve(t.file)))
    );
  }

  /** transport.stop while recording (inside the queue): finalise and land right here. */
  async stop(why: 'stopped' | 'again' = 'stopped'): Promise<void> {
    const { engine } = this.core;
    let result: RecordStopReply;
    try {
      result = await engine.request<RecordStopReply>({ type: 'record.stop' });
    } catch (error) {
      log.warn('record.stop failed; the take will land from the engine event or recovery', error);
      // Whatever happened, the journal still knows the files: recovery lands them.
      this.armFallback(1000);
      return;
    }
    await this.land(result, why);
    await engine.request({ type: 'transport.stop' }).catch(() => {});
  }

  /**
   * Applies a recording result once (inside the queue). Returns the clip ids that got audio.
   * `of`: the take that ran when the engine sent it by itself. After a take that ended with the
   * stop's answer it comes once more, and must not end the one that runs by then.
   */
  async land(result: RecordStopReply, reason: string, of = this.active): Promise<string[]> {
    const { core } = this;
    const songDir = core.songDir;
    const journal = of === this.active ? (of ?? (await readJournal(songDir))) : null;
    const song = core.song;
    const referenced = new Set(
      song.tracks.flatMap((t) =>
        t.clips.flatMap((c) => (c.kind === 'audio' ? c.takes.map((k) => k.file) : [])),
      ),
    );
    const takes: (RecordedTake & { rel: string })[] = [];
    for (const take of result.takes) {
      const abs = resolve(songDir, take.file);
      const rel = relative(songDir, abs).split(sep).join('/');
      if (!isSafeTakeFile(rel)) {
        log.warn(`Ignoring a take outside this song's audio folder: ${take.file}`);
        continue;
      }
      if (this.landed.has(abs) || referenced.has(rel)) continue;
      takes.push({ ...take, rel });
    }
    // MIDI has no file to recognise a duplicate by: only the live recording's result counts.
    const midi = journal ? result.midi.filter((m) => m.notes.length > 0) : [];
    // Without a journal the file names say which take this is (1 when they do not).
    const takeNumber = journal?.takeNumber ?? (highestTakeNumber(takes.map((t) => t.rel)) || 1);
    const from = journal?.start;
    const landing: LandingTake[] = [];
    for (const take of takes) {
      const next: LandingTake = {
        trackId: take.trackId,
        file: take.rel,
        start: take.start,
        seconds: take.seconds,
        from: from ?? take.start,
        takeNumber,
        ...(take.loop ? { loop: take.loop } : {}),
      };
      landing.push({ ...next, playedFrom: await playedFrom(songDir, song, next) });
    }
    let clipIds: string[] = [];
    if (takes.length > 0 || midi.length > 0) {
      const newest = core.undo.newest;
      clipIds = core.applyInternalEdit(`Record take ${takeNumber}`, (draft) => {
        const ids: string[] = [];
        for (const take of landing) {
          ensureTrack(draft, take.trackId, 'audio', journal);
          const id = applyRecordedTake(draft, take);
          if (id) ids.push(id);
        }
        for (const m of midi) {
          ensureTrack(draft, m.trackId, 'drums', journal);
          ids.push(...mergeRecordedMidi(draft, m.trackId, m.notes, from ?? 0));
        }
        cutEnds(draft);
        return [...new Set(ids)];
      });
      const step = core.undo.newest;
      if (journal && journal === this.last?.journal && step !== newest) this.last.step = step;
    }
    for (const take of takes) this.landed.add(resolve(songDir, take.rel));
    if (journal) {
      // song.json first: a crash before the journal is gone re-lands nothing (files are deduped),
      // a crash after it finds the take already in the song. A failed save keeps the journal.
      try {
        await core.saveNow();
        await deleteJournal(songDir);
      } catch (error) {
        log.error('Could not save the landed take; its journal stays until a save works', error);
        this.unsavedJournal = songDir;
      }
      this.active = null;
      this.clearFallback();
    }
    if (journal || clipIds.length > 0) {
      // A take started again in its count-in needs no word: the player is at the next one.
      const nothing =
        journal && clipIds.length === 0 && reason !== 'again'
          ? nothingRecorded(journal, result, takes, song)
          : null;
      core.emit('recorded', { clipIds, ...(nothing ? { takeNumber, nothing } : {}) });
      log.info(
        `Take ${takeNumber} landed (${reason}): ${clipIds.length} clip(s)` +
          (nothing ? `, nothing recorded (${nothing})` : ''),
      );
    }
    return clipIds;
  }

  /**
   * Finds an unfinished recording (journal): adopts it if the engine still records those files,
   * otherwise repairs the WAV headers and lands what is on disk.
   */
  async recover(why: 'open' | 'connected' | 'timeout'): Promise<void> {
    const { core } = this;
    if (this.active && why === 'open') return;
    const songDir = core.songDir;
    const journal = this.active ?? (await readJournal(songDir));
    if (!journal) return;
    if (!core.engine.connected) {
      if (why === 'timeout') await this.recoverFromDisk(journal, why);
      else this.armFallback(this.waitMs);
      return;
    }
    let status: StatusReply;
    try {
      status = await core.engine.request<StatusReply>({ type: 'status' });
    } catch (error) {
      log.warn('Could not ask the engine about the recording', error);
      this.armFallback(this.waitMs);
      return;
    }
    if (this.recordsOurs(journal, status)) {
      if (!this.active) {
        this.active = journal;
        this.last = { songDir, journal };
        core.emit('recording', {
          takeNumber: journal.takeNumber,
          tracks: journal.tracks.map((t) => t.trackId),
        });
        log.info(`Adopted the running recording of take ${journal.takeNumber}`);
      }
      this.clearFallback();
      return;
    }
    await this.recoverFromDisk(journal, why);
  }

  /**
   * The engine connection dropped. A running take gets the same wait as at core start: a
   * reconnect within it adopts or recovers the take as usual, after it the files on disk land.
   */
  engineLost(): void {
    if (this.active) this.armFallback(this.waitMs);
  }

  /** song.json of `songDir` was just written: a journal kept after a failed save can go. */
  async songSaved(songDir: string): Promise<void> {
    if (this.unsavedJournal !== songDir) return;
    this.unsavedJournal = null;
    await deleteJournal(songDir);
  }

  private async recoverFromDisk(journal: Journal, why: string): Promise<void> {
    const songDir = this.core.songDir;
    const takes: RecordedTake[] = [];
    const { loop } = journal;
    // One that ended in the first round is a take like any other, as the engine has it: the rest
    // of the loop was not played over.
    const firstRound = loop
      ? (loop.end - journal.fileStart) * secondsPerBeat(this.core.song.tempo)
      : 0;
    for (const t of journal.tracks) {
      if (t.input === 'midi' || !isSafeTakeFile(t.file)) continue;
      const file = takePath(songDir, t.file);
      try {
        const repaired = await repairWavHeader(file);
        const seconds = repaired.frames / repaired.sampleRate;
        takes.push({
          trackId: t.trackId,
          file,
          start: journal.fileStart,
          seconds,
          channels: repaired.channels,
          ...(loop && seconds > firstRound ? { loop } : {}),
        });
        if (repaired.repaired) log.info(`Repaired the header of ${t.file}`);
      } catch (error) {
        log.warn(`Take ${t.file} could not be recovered`, error);
      }
    }
    this.active = journal;
    await this.land({ takes, midi: [] }, `recovered after ${why}`);
  }

  private armFallback(ms: number): void {
    if (this.fallback) return;
    this.fallback = setTimeout(() => {
      this.fallback = null;
      this.core.queue
        .run(() => this.recover('timeout'))
        .catch((error) => {
          log.error('Recording recovery failed', error);
        });
    }, ms);
    this.fallback.unref?.();
  }

  private clearFallback(): void {
    if (this.fallback) clearTimeout(this.fallback);
    this.fallback = null;
  }

  close(): void {
    this.clearFallback();
  }
}

/**
 * Why a take of this journal added no clip, or null when it is only a late duplicate of a take
 * that already landed (its files are known, nothing new came). `fresh` = the files not landed yet.
 */
function nothingRecorded(
  journal: Journal,
  result: RecordStopReply,
  fresh: RecordedTake[],
  song: Song,
): NothingRecorded | null {
  if (fresh.length === 0 && result.takes.length > 0) return null;
  const spb = secondsPerBeat(song.tempo);
  const endedBeforeFrom = (t: RecordedTake) =>
    t.start + t.seconds / spb < journal.start + MIN_CLIP_BEATS;
  if (journal.countInBars > 0 && fresh.length > 0 && fresh.every(endedBeforeFrom)) {
    return 'count-in';
  }
  return 'empty';
}

/** A take for a track that is gone (undo removed it) brings the track back: nothing is lost. */
function ensureTrack(
  song: Song,
  trackId: string,
  kind: 'audio' | 'drums',
  journal: Journal | null,
): void {
  if (song.tracks.some((t) => t.id === trackId)) return;
  const info = journal?.tracks.find((t) => t.trackId === trackId);
  const track = makeTrack(info?.kind ?? kind, info?.name ?? 'RECOVERED', 'pink');
  track.id = trackId;
  song.tracks.push(track);
  song.session.tracks[trackId] = defaultTrackSession(
    info?.input ?? (kind === 'drums' ? 'midi' : 'in1'),
  );
}

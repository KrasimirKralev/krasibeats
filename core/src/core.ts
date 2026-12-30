// The core: owns the song (source of truth), runs every command through one queue, keeps undo,
// autosave and the engine mirror in step, and emits the events the HTTP layer streams.
import { EventEmitter } from 'node:events';
import { basename } from 'node:path';
import { noiseFloorDb } from './audio/analysis.ts';
import { AudioDevices } from './audio/device-service.ts';
import { stopFfmpeg } from './audio/ffmpeg.ts';
import { listen, stopHearing } from './audio/listen.ts';
import type { ListenRequest } from './audio/listen.ts';
import type { ListenResult } from './audio/listen-types.ts';
import { COMMANDS, labelFor } from './commands/registry.ts';
import type { CommandDef } from './commands/registry.ts';
import { UndoManager } from './commands/undo.ts';
import { check } from './commands/validate.ts';
import { SerialQueue } from './core-types.ts';
import type {
  Activity,
  AgentModel,
  AgentService,
  AppInfo,
  CoreEvents,
  CoreOptions,
  ExecuteResult,
  SongEvent,
  TransportState,
} from './core-types.ts';
import { writeDemoSong } from './demo/demo-song.ts';
import type { Engine } from './engine/engine.ts';
import type { EngineEvent, HelloReply } from './engine/protocol.ts';
import { UserError } from './errors.ts';
import type { ExportJob } from './export/render.ts';
import { readMagdaProject, writeImportedSong } from './import/magda-files.ts';
import { RecordReader } from './import/record-reader.ts';
import { findExecutable, isProgram, programVersion } from './locations.ts';
import { log } from './log.ts';
import { MIX_PREVIEW_TTL_MS, MixPreview } from './mix-preview.ts';
import type { PreviewValues } from './mix-preview.ts';
import { goneClip, mergeSpans, touchedSpan } from './model/diff.ts';
import type { Span } from './model/diff.ts';
import { checkEnds } from './model/limits.ts';
import { withGroupSwitches } from './model/groups.ts';
import { findTrack } from './model/lookup.ts';
import { takePath } from './model/paths.ts';
import { cloneSong, createSong, tidySong, undoableJson } from './model/song-factory.ts';
import { secondsPerBeat } from './model/time.ts';
import type { Song } from './model/types.ts';
import { Recorder } from './recorder.ts';
import { Autosave } from './store/autosave.ts';
import { removeLeftovers } from './store/leftovers.ts';
import {
  createSongFolder,
  ensureSongDirs,
  listSongs,
  readSong,
  removeNewSongFolder,
  songDirFromPath,
  writeSong,
} from './store/song-store.ts';
import type { SongListing } from './store/song-store.ts';
import { readSettings, writeSettings } from './store/settings.ts';
import type { Settings } from './store/settings.ts';
import { maybeSaveVersion, rescueSong } from './store/versions.ts';

export { SerialQueue } from './core-types.ts';
export type {
  AgentEvent,
  AgentService,
  CoreEvents,
  CoreOptions,
  ExecuteResult,
  MetersEvent,
  SongEvent,
  TransportState,
} from './core-types.ts';

export interface ImportResult {
  songDir: string;
  tracks: number;
  clips: number;
  /** Recordings copied into the new song. */
  files: number;
  /** What did not come over, in plain words. */
  warnings: string[];
}

export class Core extends EventEmitter<CoreEvents> {
  song: Song = createSong('New Song');
  songDir = '';
  rev = 0;
  deviceOk = false;
  transport: TransportState = {
    playing: false,
    recording: false,
    countIn: false,
    looping: false,
    beat: 0,
  };
  readonly undo = new UndoManager();
  readonly queue = new SerialQueue();
  readonly engine: Engine;
  readonly recorder: Recorder;
  readonly configDir: string;
  readonly songsDir: string;
  readonly settings: Settings;
  /** Read at the start: files replaced by an update are not what runs. */
  version = 'unknown';
  /** By the clock of the files, which `now` need not be. */
  private readonly startedAt = Date.now();
  readonly now: () => number;
  readonly audio: AudioDevices;
  readonly records: RecordReader;
  /** A file did not open as saved: told in every `hello` until another song opens. */
  startNotice: string | null = null;
  private songJson = '';
  private autosave: Autosave | null = null;
  /**
   * What to wait for while the engine renders on its own transport, as a sentence: playing or
   * recording now would mix in. Null when it does not.
   */
  rendering: string | null = null;
  /** PLAY was pressed and the engine has not answered yet: first it gets the whole song. */
  private startingPlay = false;
  /** The engine holds songs of an export (`lendEngine`): the open one waits. */
  private engineLent = false;
  /** Settles when no song is being made beside the queue (`openMade`): `close` waits for it. */
  private making: Promise<void> = Promise.resolve();
  /** Calls that may not run twice at once (`alreadyRunning`), waiting ones included. */
  private readonly runningCalls = new Set<string>();
  /** Writes of settings.json, one at a time, so that the newest settings are the ones that stay. */
  readonly settingsWrites = new SerialQueue();
  private readonly agent: AgentService | null;
  private readonly groupFocus = new Map<string, Span>();
  private readonly opts: CoreOptions;
  /** Controls a hand still holds: heard by the engine, not yet part of the song. */
  private readonly preview: MixPreview;

  private constructor(opts: CoreOptions) {
    super();
    this.opts = opts;
    this.engine = opts.engine;
    this.configDir = opts.configDir;
    this.songsDir = opts.songsDir;
    this.settings = { ...(opts.settings ?? {}) };
    this.now = opts.now ?? (() => Date.now());
    this.recorder = new Recorder(this, opts.recoveryWaitMs ?? 10_000);
    this.preview = new MixPreview(opts.mixPreviewTtlMs ?? MIX_PREVIEW_TTL_MS, () => this.mirror());
    this.audio = new AudioDevices(this, opts.audio, opts.audioTimes);
    this.records = new RecordReader(
      opts.configDir,
      (state) => this.emit('reading', state),
      opts.recordReader,
    );
    this.agent = opts.agent ? opts.agent(this) : null;
  }

  /** Opens the last song (or makes "New Song"), then connects the engine. */
  static async start(opts: CoreOptions): Promise<Core> {
    const settings = opts.settings ?? (await readSettings(opts.configDir));
    const core = new Core({ ...opts, settings });
    core.version = await programVersion();
    await core.queue.run(() => core.openInitialSong());
    core.startNotice ??= opts.notice ?? null;
    core.wireEngine();
    core.engine.start();
    return core;
  }

  private async openInitialSong(): Promise<void> {
    const last = this.settings.lastSong;
    let notice: string | null = null;
    if (last) {
      const dir = songDirFromPath(last);
      try {
        await this.switchTo(dir, await readSong(dir));
        return;
      } catch (error) {
        log.warn(`Could not open the last song ${dir}`, error);
        notice = await this.openRescued(dir, error);
        if (notice === null) return;
      }
    }
    const dir = await createSongFolder(this.songsDir, 'New Song');
    const song = createSong('New Song');
    await writeSong(dir, song);
    await this.switchTo(dir, song);
    this.startNotice = notice;
  }

  /**
   * The last song cannot be opened as saved: opens its newest good version (the damaged
   * song.json kept beside it) and returns null, or returns what to tell the player when a new song
   * has to be started instead. Either way the player is told (`startNotice`, sent in `hello`).
   */
  private async openRescued(dir: string, error: unknown): Promise<string | null> {
    const message = (error as Error).message;
    const reason = message.startsWith('No song in')
      ? 'song.json is missing'
      : message.replace(` in ${dir}`, '');
    try {
      const rescued = await rescueSong(dir, this.now());
      if (rescued) {
        await this.switchTo(dir, rescued.song);
        this.startNotice =
          `Could not open "${rescued.song.name}": ${reason}. Opened its last saved version ` +
          `(${rescued.version})` +
          (rescued.damagedCopy ? `; the damaged file is kept as ${rescued.damagedCopy}` : '') +
          '. Changes made after that version are not in it; takes recorded after it stay in ' +
          'audio/ but are not in the song.';
        log.warn(this.startNotice);
        return null;
      }
    } catch (rescueError) {
      log.error(`Could not open a saved version of ${dir}`, rescueError);
    }
    return (
      `Could not open the last song "${basename(dir)}" (${reason}) and no saved version of it ` +
      `opens, so a new song was started. Its folder is left as it is: ${dir}`
    );
  }

  // ---- commands ---------------------------------------------------------------------------

  async execute(
    name: string,
    rawArgs: unknown,
    opts: { group?: string } = {},
  ): Promise<ExecuteResult> {
    const def = COMMANDS.get(name);
    if (!def) throw new UserError(`Unknown command ${name}`);
    const args = check(def.args, rawArgs ?? {});
    if (def.alreadyRunning === undefined) return this.runCommand(def, args, opts);
    // `check` writes the arguments in the table's order, so equal calls give equal text.
    const call = `${name} ${JSON.stringify(args)}`;
    if (this.runningCalls.has(call)) throw new UserError(def.alreadyRunning);
    this.runningCalls.add(call);
    try {
      return await this.runCommand(def, args, opts);
    } finally {
      this.runningCalls.delete(call);
    }
  }

  private async runCommand(
    def: CommandDef,
    args: unknown,
    opts: { group?: string },
  ): Promise<ExecuteResult> {
    if (def.undo === 'none') {
      const run = async (): Promise<ExecuteResult> => {
        const group = this.turnOf(opts.group);
        const ctx = {
          song: this.song,
          songDir: this.songDir,
          core: this,
          ...(group ? { group } : {}),
          ...(opts.group ? { agent: true } : {}),
        };
        const result = (await def.run(ctx, args as never)) ?? {};
        return { result, rev: this.rev };
      };
      return def.unqueued ? run() : this.queue.run(run);
    }
    return this.queue.run(() => this.runEdit(def, args, this.turnOf(opts.group)));
  }

  /**
   * The open agent turn that a call belongs to: none for a call of the player or of an agent that
   * the studio did not start. To be asked when the call really runs: a turn that ended while it
   * waited changes nothing more, least of all another song.
   */
  private turnOf(group: string | undefined): string | undefined {
    if (group === undefined || this.undo.isGroupActive(group)) return group;
    if (this.undo.hasGroupEnded(group)) {
      throw new UserError('This agent turn is over, so nothing was changed');
    }
    return undefined;
  }

  private async runEdit(def: CommandDef, args: unknown, group?: string): Promise<ExecuteResult> {
    const before = this.song;
    const draft = cloneSong(before);
    const ctx = { song: draft, songDir: this.songDir, core: this, ...(group ? { group } : {}) };
    const result = (await def.run(ctx, args as never)) ?? {};
    // The take will be the newest step: undo could bring a clip back only by taking the take first.
    const gone = this.recorder.isRecording ? goneClip(before, draft) : undefined;
    if (gone) {
      throw new UserError(`Stop recording first: this would take the clip ${gone.name} away`);
    }
    tidySong(draft);
    checkEnds(draft);
    if (def.undo === 'yes') this.commitStep(before, draft, labelFor(def, args), group);
    else if (JSON.stringify(draft.session) !== JSON.stringify(before.session)) this.commit(draft);
    return { result, rev: this.rev };
  }

  /**
   * An edit made by the core itself (a landing take, imported files): one undo step, or part of
   * the agent turn it came from. Call inside the queue.
   */
  applyInternalEdit<T>(label: string, edit: (draft: Song) => T, group?: string): T {
    const turn = this.turnOf(group);
    const before = this.song;
    const draft = cloneSong(before);
    const result = edit(draft);
    tidySong(draft);
    this.commitStep(before, draft, label, turn);
    return result;
  }

  /** Commits an undoable edit; one that changed nothing makes no step, revision or event. */
  private commitStep(before: Song, draft: Song, label: string, group?: string): void {
    if (undoableJson(draft) === this.songJson) return;
    this.undo.record(before, label, group);
    if (group) {
      const focus = mergeSpans(this.groupFocus.get(group), touchedSpan(before, draft));
      this.groupFocus.set(group, focus!);
    }
    this.commit(draft);
  }

  /** Makes `song` current: rev, `song` event, autosave, engine mirror. */
  commit(song: Song, { save = true } = {}): void {
    this.preview.dropChanged(this.song, song);
    this.song = song;
    this.songJson = undoableJson(song);
    this.rev += 1;
    this.emit('song', this.songEvent());
    if (save) this.autosave?.markDirty();
    this.mirror();
  }

  /** The engine plays the song, with the controls a hand still holds on top. */
  private mirror(): void {
    if (this.engineLent) return;
    this.engine.setSong(withGroupSwitches(this.preview.apply(this.song)), this.songDir);
  }

  /**
   * `mix.preview`: the engine plays `values` for a track or a bus while its control is held;
   * null lets go. Nothing of the song changes: no rev, no event, no history, no autosave.
   */
  previewMix(target: string, values: PreviewValues | null): void {
    if (values === null) {
      if (this.preview.release(target)) this.mirror();
      return;
    }
    this.preview.hold(this.song, target, values);
    this.mirror();
  }

  songEvent(): SongEvent {
    return {
      rev: this.rev,
      song: this.song,
      songDir: this.songDir,
      canUndo: this.undo.canUndo,
      canRedo: this.undo.canRedo,
      ...(this.undo.undoLabel ? { undoLabel: this.undo.undoLabel } : {}),
      ...(this.undo.redoLabel ? { redoLabel: this.undo.redoLabel } : {}),
    };
  }

  undoStep(): { label: string } {
    // A step may change the tempo or drop the recording track under the running take.
    if (this.recorder.isRecording) throw new UserError('Stop recording first, then undo');
    const step = this.undo.undo(this.song);
    if (!step) throw new UserError('Nothing to undo');
    this.commit(step.song);
    return { label: step.label };
  }

  redoStep(): { label: string } {
    if (this.recorder.isRecording) throw new UserError('Stop recording first, then redo');
    const step = this.undo.redo(this.song);
    if (!step) throw new UserError('Nothing to redo');
    this.commit(step.song);
    return { label: step.label };
  }

  /** Agent turns: everything the turn's commands change is one undo step. */
  beginGroup(groupId: string, label: string): void {
    this.undo.beginGroup(groupId, label);
    this.groupFocus.delete(groupId);
  }

  endGroup(groupId: string): { changed: boolean; focus?: Span } {
    const changed = this.undo.endGroup(groupId);
    const focus = this.groupFocus.get(groupId);
    this.groupFocus.delete(groupId);
    return { changed, ...(focus ? { focus } : {}) };
  }

  // ---- songs ------------------------------------------------------------------------------

  async newSong(name: string): Promise<{ songDir: string }> {
    if (this.recorder.isRecording) throw new UserError('Stop recording before starting a new song');
    await this.saveBeforeSwitch();
    const dir = await createSongFolder(this.songsDir, name);
    const song = createSong(name.trim() || 'New Song');
    await writeSong(dir, song);
    await this.switchTo(dir, song);
    return { songDir: dir };
  }

  async openSong(path: string): Promise<{ songDir: string }> {
    if (this.recorder.isRecording) throw new UserError('Stop recording before opening a song');
    await this.saveBeforeSwitch();
    const dir = songDirFromPath(path);
    const song = await readSong(dir);
    await ensureSongDirs(dir);
    await this.switchTo(dir, song);
    return { songDir: dir };
  }

  /**
   * A MAGDA project (.mgd) as a new song. Its recordings are copied, the project
   * itself is only read. Everything is read and checked before the open song is touched.
   */
  async importMagda(path: string): Promise<ImportResult> {
    return this.openMade('importing a project', 'nothing was imported', async () => {
      const plan = await readMagdaProject(path);
      if (plan.counts.clips === 0) {
        const why = plan.warnings.slice(0, 3).map((w) => `. ${w}`);
        throw new UserError(
          `Nothing to import: no clip of that project can be brought over${why.join('')}`,
        );
      }
      const songDir = await writeImportedSong(this.songsDir, plan);
      return { song: plan.song, reply: { songDir, ...plan.counts, warnings: plan.warnings } };
    });
  }

  async openDemoSong(): Promise<{ songDir: string }> {
    return this.openMade('opening the demo song', 'the demo song was not opened', async () => {
      const { dir, song } = await writeDemoSong(this.songsDir, new Date(this.now()));
      return { song, reply: { songDir: dir } };
    });
  }

  /**
   * Opens a song that takes its time to make. It is made beside the queue, or stop would wait for
   * it in there; only the opening has its turn. What the player did meanwhile goes first: in a
   * take, or with another song open by now, the new folder goes again.
   */
  private async openMade<T extends { songDir: string }>(
    doing: string,
    dropped: string,
    make: () => Promise<{ song: Song; reply: T }>,
  ): Promise<T> {
    const { songDir } = this;
    const refuse = () => {
      if (this.recorder.isRecording) throw new UserError(`Stop recording before ${doing}`);
      if (this.songDir !== songDir) {
        throw new UserError(`Another song was opened meanwhile, so ${dropped}`);
      }
    };
    refuse();
    const made = make();
    // Without the results: this would keep every song ever made in memory.
    this.making = Promise.allSettled([this.making, made]).then(() => {});
    const { song, reply } = await made;
    await this.queue.run(async () => {
      // It was in the list of songs a moment before its turn here: somebody may be in it already.
      if (this.songDir === reply.songDir) return;
      try {
        refuse();
        await this.saveBeforeSwitch();
      } catch (error) {
        await removeNewSongFolder(reply.songDir);
        throw error;
      }
      await this.switchTo(reply.songDir, song);
    });
    return reply;
  }

  listSongs(): Promise<SongListing[]> {
    return listSongs(this.songsDir);
  }

  /** Switching away from a song that cannot be saved would drop its unsaved changes. */
  private async saveBeforeSwitch(): Promise<void> {
    try {
      await this.autosave?.flush();
    } catch (error) {
      log.error('Could not save the open song before switching', error);
      throw new UserError(
        'Could not save the open song, so it stays open. Free disk space and try again',
      );
    }
  }

  private async switchTo(dir: string, song: Song): Promise<void> {
    this.startNotice = null;
    await this.autosave?.flush();
    this.autosave?.cancel();
    tidySong(song);
    this.settings.lastSong = dir;
    await this.settingsWrites
      .run(() => writeSettings(this.configDir, this.settings))
      .catch((error) => log.warn('Could not save settings', error));
    // The agent was asked about the song before: bars, names and ids mean something else in this one.
    this.agent?.interrupt(
      'Another song was opened, so the agent stopped. What it had changed by then is in the song ' +
        'before.',
    );
    // song.get, history and export.mp3 run beside the queue: the folder, the history and the
    // song change together, with no await between them.
    this.undo.clear();
    this.groupFocus.clear();
    this.songDir = dir;
    this.autosave = this.makeAutosave(dir);
    // A control held on the song before is not a control of this one.
    this.preview.clear();
    // Just opened or just written: nothing unsaved yet.
    this.commit(song, { save: false });
    // Beside the queue: hundreds of MB may take the disk a moment, and stop would wait for it.
    void removeLeftovers(dir, this.startedAt);
    await this.recorder.recover('open');
  }

  private makeAutosave(dir: string): Autosave {
    return new Autosave({
      ...this.opts.autosave,
      now: this.now,
      save: async () => {
        if (this.songDir !== dir) return;
        await writeSong(dir, this.song);
        await this.recorder.songSaved(dir);
        await maybeSaveVersion(dir, this.now()).catch((error) =>
          log.warn('Could not copy a version', error),
        );
      },
      onSaved: (ok, error) => {
        if (!ok) log.error('Autosave failed', error);
        const at = new Date(this.now()).toISOString();
        this.emit('saved', ok ? { at, ok } : { at, ok, error: 'Could not save the song' });
      },
    });
  }

  /** Writes unsaved changes now; rejects when that fails. Call inside the queue. */
  async saveNow(): Promise<void> {
    await this.autosave?.flush();
  }

  /** Writes unsaved changes now (shutdown); rejects when that fails. */
  async flush(): Promise<void> {
    await this.queue.run(async () => {
      await this.autosave?.flush();
    });
  }

  // ---- engine ------------------------------------------------------------------------------

  private readonly onEvent = (event: EngineEvent) => this.onEngineEvent(event);
  private readonly onConnected = (hello: HelloReply) => this.engineConnected(hello);
  private readonly onDisconnected = (reason: string) => this.engineDisconnected(reason);

  private wireEngine(): void {
    this.engine.on('event', this.onEvent);
    this.engine.on('connected', this.onConnected);
    this.engine.on('disconnected', this.onDisconnected);
  }

  private unwireEngine(): void {
    this.engine.off('event', this.onEvent);
    this.engine.off('connected', this.onConnected);
    this.engine.off('disconnected', this.onDisconnected);
  }

  /** Tells the window about the engine, its input and its output. */
  engineChanged(message: string): void {
    this.emit('engine', {
      connected: this.engine.connected,
      deviceOk: this.deviceOk,
      message,
      ...this.audio.shown,
    });
  }

  private engineConnected(hello: HelloReply): void {
    this.deviceOk = hello.deviceOk;
    this.audio.engineStarted(hello);
    this.engineChanged('Sound engine connected');
    this.queue
      .run(() => this.recorder.recover('connected'))
      .catch((error) => {
        log.error('Recording recovery failed', error);
      });
  }

  /** Tells the window that nothing rolls, before the engine says so. */
  transportStopped(): void {
    this.transport = { ...this.transport, playing: false, recording: false, countIn: false };
    this.emit('transport', this.transport);
  }

  private engineDisconnected(reason: string): void {
    this.deviceOk = false;
    this.audio.engineStopped();
    this.transportStopped();
    this.engineChanged(`Sound engine lost (${reason})`);
    // Without this a take stays "recording" until the engine is back, and nothing can land it.
    this.recorder.engineLost();
  }

  private onEngineEvent(event: EngineEvent): void {
    switch (event.event) {
      case 'state': {
        const { event: _e, ...state } = event;
        this.transport = state;
        this.emit('transport', state);
        break;
      }
      case 'meters': {
        const { event: _e, ...meters } = event;
        this.emit('meters', meters);
        break;
      }
      case 'device':
        this.deviceOk = event.ok;
        this.engineChanged(event.message);
        void this.audio.deviceChanged(event.ok);
        break;
      case 'output': {
        const { event: _e, ...now } = event;
        this.audio.outputChanged(now);
        this.engineChanged(now.ok ? 'Audio output connected' : 'Audio output not connected');
        break;
      }
      case 'recorded': {
        // By the time this has its turn, the next take may run.
        const { running } = this.recorder;
        this.queue
          .run(() => this.recorder.land(event.result, event.reason, running))
          .catch((error) => log.error('Could not land the recording', error));
        break;
      }
      case 'log':
        log[event.level](`engine: ${event.message}`);
        break;
    }
  }

  /**
   * For commands that must not meet a running take: they change what it lands on, take away what
   * undo could bring back only after the take, or hold the queue that stop and the landing wait in.
   */
  refuseWhileRecording(): void {
    if (this.recorder.isRecording) throw new UserError('Stop recording first');
  }

  /**
   * What the sound engine is busy with, or null: the one answer for everything that would take the
   * engine away. Each counts from its command on, not only from the engine's answer: a take until
   * it is in the song, a change of the audio device until the engine is back.
   */
  get activity(): Activity | null {
    const { recorder, transport } = this;
    // The engine may also hold a take that this core knows nothing of.
    if (recorder.isRecording || transport.recording) return 'recording';
    if (this.exporting) return 'exporting';
    if (this.audio.restarting) return 'restarting';
    return this.startingPlay || transport.playing ? 'playing' : null;
  }

  /** For everything that begins something on the engine: refuses while something else has it. */
  requireFreeEngine(duringTake = 'Stop recording first'): void {
    if (this.recorder.isRecording) throw new UserError(duringTake);
    if (this.rendering !== null) throw new UserError(this.rendering);
    this.requireEngine();
  }

  requireEngine(): void {
    if (this.audio.restarting)
      throw new UserError('The audio device is changing: try again in a moment');
    if (!this.engine.connected) throw new UserError('The sound engine is not running');
  }

  /** Engine errors become plain 400s. */
  async engineCall<T>(req: Parameters<Engine['request']>[0]): Promise<T> {
    this.requireEngine();
    try {
      return await this.engine.request<T>(req);
    } catch (error) {
      throw new UserError(`Sound engine: ${(error as Error).message}`);
    }
  }

  async play(from?: number): Promise<void> {
    if (this.recorder.isRecording) return;
    this.requireFreeEngine();
    this.startingPlay = true;
    try {
      await this.engine.songSynced();
      await this.engineCall({ type: 'transport.play', from: from ?? this.transport.beat });
    } finally {
      this.startingPlay = false;
    }
  }

  /**
   * STOP ends the sound at once, also behind a command that takes long (drums being written). It
   * has its turn in the queue all the same: a PLAY or a take that waits there before it ends too.
   */
  stopNow(by: { agent?: boolean }): Promise<void> {
    if (this.activity === 'playing' && this.transport.playing && this.engine.connected) {
      // If this fails, the turn below says so.
      this.engineCall({ type: 'transport.stop' }).catch(() => {});
    }
    return this.queue.run(() => this.stop(by));
  }

  private async stop({ agent = false }: { agent?: boolean } = {}): Promise<void> {
    if (this.recorder.isRecording) {
      // Only the player's hand ends a take: an agent stop would cut the rest of the performance.
      if (agent) {
        throw new UserError(
          'The player is recording a take: only they can stop it. Wait until they stop, then try again',
        );
      }
      await this.recorder.stop();
      return;
    }
    await this.engineCall({ type: 'transport.stop' });
  }

  async locate(beat: number): Promise<void> {
    if (this.recorder.isRecording)
      throw new UserError('Stop recording before moving the play line');
    await this.engineCall({ type: 'transport.locate', beat });
    this.transport = { ...this.transport, beat };
  }

  // ---- the program -------------------------------------------------------------------------

  /** ffmpeg, looked up at each call: one installed while the core runs is found. */
  private async ffmpeg(): Promise<string | undefined> {
    const given = this.opts.ffmpegPath;
    if (given === undefined) return findExecutable('ffmpeg');
    return (await isProgram(given)) ? given : undefined;
  }

  /** ffmpeg's path, or a plain refusal that names what needs it. */
  async requireFfmpeg(what: string): Promise<string> {
    const ffmpeg = await this.ffmpeg();
    if (ffmpeg !== undefined) return ffmpeg;
    throw new UserError(
      `${what} needs ffmpeg, which is not on this computer: install it and try again`,
    );
  }

  async appInfo(): Promise<AppInfo> {
    const status = (await this.agent?.status()) ?? {
      available: false,
      why: 'The agent is not part of this run of the program.',
    };
    // A full model name written by hand into settings.json stays in use (README).
    const model = /opus/i.test(this.settings.agent?.model ?? '') ? 'opus' : 'sonnet';
    return {
      version: this.version,
      songsDir: this.songsDir,
      ffmpeg: (await this.ffmpeg()) !== undefined,
      exporting: this.exporting,
      busy: this.activity,
      agent: { ...status, model },
    };
  }

  /** The model of the agent's next turns, kept in settings.json. */
  setAgentModel(model: AgentModel): Promise<void> {
    return this.settingsWrites.run(async () => {
      const before = this.settings.agent;
      this.settings.agent = { ...before, model };
      try {
        await writeSettings(this.configDir, this.settings);
      } catch (error) {
        if (before) this.settings.agent = before;
        else delete this.settings.agent;
        log.error('Could not save the agent model', error);
        throw new UserError(
          'Could not save the choice, so the agent keeps its model (details are in the core log)',
        );
      }
    });
  }

  // ---- export, analysis, agent -------------------------------------------------------------

  get exporting(): boolean {
    return this.rendering !== null;
  }

  /**
   * Runs an export, one at a time, of the song as it is at the click. `duringTake` refuses it then,
   * and `meanwhile` all else that needs the engine.
   */
  async runExport<T>(
    work: (job: ExportJob) => Promise<T>,
    {
      duringTake = 'Stop recording before exporting',
      meanwhile = 'Wait for the export to finish',
    } = {},
  ): Promise<T> {
    this.requireFreeEngine(duringTake);
    const { engine, song, songDir } = this;
    this.rendering = meanwhile;
    try {
      return await work({ engine, song, songDir, now: this.now() });
    } finally {
      this.rendering = null;
    }
  }

  /**
   * Lets `work` give the engine songs of its own to render. Edits do not reach the engine
   * meanwhile; whatever happens, it gets the open song back at the end.
   */
  async lendEngine<T>(work: (give: (song: Song) => void) => Promise<T>): Promise<T> {
    const { songDir } = this;
    this.engineLent = true;
    try {
      return await work((song) => this.engine.setSong(withGroupSwitches(song), songDir));
    } finally {
      this.engineLent = false;
      this.mirror();
    }
  }

  async noiseFloor(trackId: string): Promise<number> {
    const song = this.song;
    const track = findTrack(song, trackId);
    const sources = track.clips.flatMap((clip) => {
      if (clip.kind !== 'audio') return [];
      const take = clip.takes[clip.activeTake];
      if (!take) return [];
      return [
        {
          file: takePath(this.songDir, take.file),
          offsetSeconds: take.offset,
          durationSeconds: clip.length * secondsPerBeat(song.tempo),
        },
      ];
    });
    if (sources.length === 0) throw new UserError(`Track ${track.name} has no audio clips`);
    const db = await noiseFloorDb(sources);
    if (db === null) throw new UserError(`Track ${track.name} has no recorded audio to measure`);
    return Math.round(db * 10) / 10;
  }

  agentSend(...message: Parameters<AgentService['send']>): ReturnType<AgentService['send']> {
    if (!this.agent) throw new UserError('The agent is not available');
    return this.agent.send(...message);
  }

  agentCancel(conversationId: string): void {
    if (!this.agent) throw new UserError('The agent is not available');
    this.agent.cancel(conversationId);
  }

  /** Stops listening and saves; a recording in the engine keeps going (a new core adopts it). */
  async close(): Promise<void> {
    // A hearing worker could otherwise run on for up to two minutes after the core.
    stopHearing();
    this.audio.close();
    stopFfmpeg();
    await this.records.close();
    this.preview.clear();
    this.unwireEngine();
    await this.agent?.close();
    this.recorder.close();
    try {
      // A failed save rejects here, so main exits non-zero instead of "Saved and stopped".
      await this.flush();
      // A song that is being made is still opened, or half of it would stay in the songs folder.
      await this.making;
      await this.flush();
    } finally {
      this.autosave?.cancel();
    }
  }

  /** analysis.listen: the number work runs in a worker thread, never on this loop. */
  async listen(args: Omit<ListenRequest, 'song' | 'songDir'>): Promise<ListenResult> {
    this.refuseWhileRecording();
    return listen({ ...args, song: this.song, songDir: this.songDir });
  }
}

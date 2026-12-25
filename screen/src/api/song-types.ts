// Results of the commands behind the song menu and the agent pop-up (docs/api.md).

/** `export.mp3`, `export.wav`: the file, and its loudness as the core measured it. */
export interface ExportResult {
  file: string;
  /** Integrated loudness and true peak of the written file; a core from before them sends none. */
  lufs?: number;
  peakDb?: number;
}

/** `export.stems`: a folder with one WAV for each track that has clips. */
export interface StemsResult {
  folder: string;
  files: { trackId: string; name: string; file: string }[];
}

/** `song.versions`: a copy the core kept while the user worked, newest first. */
export interface SongVersion {
  id: string;
  /** ISO time. */
  at: string;
  tracks: number;
  clips: number;
  /** Up to the end of the last clip. */
  seconds: number;
}

export interface VersionsResult {
  versions: SongVersion[];
}

export type AgentModel = 'sonnet' | 'opus';

/** `app.info`: the running program, and what it can count on right now. */
export interface AppInfo {
  version: string;
  songsDir: string;
  ffmpeg: boolean;
  /** `why`: a plain sentence with what to do, when the agent cannot run on this computer. */
  agent: { available: boolean; model: AgentModel; why?: string };
}

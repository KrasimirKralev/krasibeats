// Kept apart from bass-files.ts so the song summary (in the light `kb mcp` process) can tell a
// written bass without loading the synth or the file system.

/** Take files the bass writer made (a recorded `bass-take-…` or joined `bass-joined-…` is not). */
const WRITTEN_BASS = /^audio\/bass-\d{8}-\d{6}(-\d+)?\.wav$/;

export function isWrittenBassFile(file: string): boolean {
  return WRITTEN_BASS.test(file);
}

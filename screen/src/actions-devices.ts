// What the AUDIO panel does.
import type { DeviceChange } from '../../core/src/audio/device-service.ts';
import { openSongPanel, toggleSongPanel } from './actions-song.ts';
import { run, setUi, toast, toastDone, ui } from './api/store.ts';

/** Opens the panel where the input, the output and the block size are chosen. */
export function openAudioPanel(): void {
  openSongPanel('audio');
}

export function toggleAudioPanel(): void {
  toggleSongPanel('audio');
}

/**
 * Saves the choice and lets the engine start again with it. Resolves when the sound is back, with
 * what to say about it, or null when the core refused (its sentence is a toast by then).
 */
export async function applyDevices(change: DeviceChange): Promise<string | null> {
  setUi({ audioChanging: true });
  const res = await run<{ restarted: boolean; note?: string }>('audio.setDevices', change);
  setUi({ audioChanging: false });
  if (!res) return null;
  const said = res.result.note ?? 'Done: the sound is back.';
  if (ui.get().songPanel !== 'audio') (res.result.note ? toast : toastDone)(said);
  return said;
}

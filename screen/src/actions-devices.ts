// What the AUDIO panel and the menu over the output do.
import type {
  DeviceChange,
  DeviceReply,
  DevicesReply,
} from '../../core/src/audio/device-service.ts';
import { closeSongPanel, openSongPanel, toggleSongPanel } from './actions-song.ts';
import { run, setUi, toast, toastDone, ui } from './api/store.ts';
import type { OutputRow } from './interaction/audio-panel.ts';

/** Opens the panel where the input, the output and the block size are chosen. */
export function openAudioPanel(): void {
  openSongPanel('audio');
}

export function toggleAudioPanel(): void {
  toggleSongPanel('audio');
}

/** Changes on their way. The core does them one by one: the first answer does not end the last. */
let changing = 0;

async function change(devices: DeviceChange): Promise<DeviceReply | null> {
  changing += 1;
  setUi({ audioChanging: true });
  const res = await run<DeviceReply>('audio.setDevices', devices);
  changing -= 1;
  setUi({ audioChanging: changing > 0 });
  return res?.result ?? null;
}

/**
 * Saves the choice and lets the engine take it, for which it may have to start again. Resolves
 * when the sound is back, with what to say about it, or null when the core refused (its sentence
 * is a toast by then).
 */
export async function applyDevices(devices: DeviceChange): Promise<string | null> {
  const reply = await change(devices);
  if (!reply) return null;
  const done = reply.moved ? 'Done: the sound comes from there now.' : 'Done: the sound is back.';
  const said = reply.note ?? done;
  if (ui.get().songPanel !== 'audio') (reply.note ? toast : toastDone)(said);
  return said;
}

let looks = 0;

/** What there is now, or null: a later look was asked for meanwhile, and that one counts. */
async function look(): Promise<DevicesReply | null> {
  const mine = ++looks;
  const res = await run<DevicesReply>('audio.devices');
  return mine === looks ? (res?.result ?? null) : null;
}

/** Looks which outputs there are, then opens the menu over the one in use. */
export async function openOutputMenu(): Promise<void> {
  const devices = await look();
  const button = document.querySelector('.outbtn')?.getBoundingClientRect();
  if (!devices || !button) return;
  // It would lie over the lists of the panel, which stands on the same corner.
  if (ui.get().songPanel === 'audio') closeSongPanel();
  setUi({ outputMenu: { at: { x: button.left, y: button.top - 6 }, devices } });
}

/** One came or went while the menu is open. */
export async function lookAtOutputs(): Promise<void> {
  const devices = await look();
  if (devices) setUi(({ outputMenu: m }) => ({ outputMenu: m && { ...m, devices } }));
}

/** Two rows clicked one after the other: only the last one still has something to say. */
let clicks = 0;

/** A row of that menu: the sound goes there at once, and the song plays on. */
export async function sendSoundTo({ id, name }: OutputRow, desktop?: string): Promise<void> {
  const to = id === null ? (desktop ?? name) : name;
  const click = ++clicks;
  setUi({ outputGoing: to });
  const reply = await change({ output: id });
  if (click !== clicks) return;
  setUi({ outputGoing: null });
  if (!reply) return;
  // Automatic may have taken another one than the menu named: only the core knows.
  if (reply.note) toast(reply.note);
  else toastDone(`The sound comes from ${reply.output ?? (id === null ? 'there' : name)} now.`);
}

// What the AUDIO panel and the menu over the output do.
import type {
  DeviceChange,
  DeviceReply,
  DevicesReply,
} from '../../core/src/audio/device-service.ts';
import { closeSongPanel, openSongPanel, toggleSongPanel } from './actions-song.ts';
import type { ServerState } from './api/reduce.ts';
import { run, server, setUi, toast, toastDone, ui } from './api/store.ts';
import type { OutputRow } from './interaction/audio-panel.ts';

/** Opens the panel where the input, the output and the block size are chosen. */
export function openAudioPanel(): void {
  openSongPanel('audio');
}

export function toggleAudioPanel(): void {
  toggleSongPanel('audio');
}

/** An answer never waits longer than this for the word that belongs to it. */
const WORD_MS = 1000;

/**
 * Resolves once the window has the engine that an answer speaks of. The engine's own word comes
 * another way and may be the later one: an alarm or the old name would flash up in between.
 */
function engineIs(there: (engine: ServerState['engine']) => boolean): Promise<void> {
  return new Promise((done) => {
    const end = () => {
      clearTimeout(late);
      off();
      done();
    };
    const look = () => {
      if (there(server.get().engine)) end();
    };
    const late = setTimeout(end, WORD_MS);
    const off = server.subscribe(look);
    look();
  });
}

/** How often the window has seen the engine come back. */
let returns = 0;
let wasThere = server.get().engine.connected;
server.subscribe(() => {
  const { connected } = server.get().engine;
  if (connected && !wasThere) returns += 1;
  wasThere = connected;
});

/** Changes on their way. The core does them one by one: the first answer does not end the last. */
let changing = 0;
/** How often the engine has come back by the answers to them. The window may not know it yet. */
let answered = 0;

async function change(devices: DeviceChange): Promise<DeviceReply | null> {
  if (changing === 0) answered = returns;
  changing += 1;
  setUi({ audioChanging: true });
  const res = await run<DeviceReply>('audio.setDevices', devices);
  const { restarted, output } = res?.result ?? {};
  if (restarted) {
    const mine = ++answered;
    await engineIs(() => returns >= mine);
  } else if (output) {
    await engineIs((engine) => engine.output === output);
  }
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

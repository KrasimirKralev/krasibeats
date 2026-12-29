// `krasibeats doctor` in words: what this computer has, what it lacks, and the one thing to do about
// it. All it goes by is in `Facts`, which facts.ts collects.
import {
  audioSettings,
  automaticInput,
  findDevice,
  hasSoundCards,
  pipewireVersion,
  readAudioGraph,
} from '../audio/devices.ts';
import type { AudioGraph, FoundDevice, SavedDevice } from '../audio/devices.ts';
import { INSTALL_YTDLP } from '../import/video-in.ts';
import { howToInstall, packagesWith } from './packages.ts';
import type { Family } from './packages.ts';

export interface Check {
  id:
    | 'pipewire'
    | 'jack'
    | 'engine'
    | 'services'
    | 'core'
    | 'input'
    | 'output'
    | 'ffmpeg'
    | 'ytdlp'
    | 'songs'
    | 'settings'
    | 'agent'
    | 'window';
  /** `fix`: KrasiBeats needs it. `note`: worth knowing, but it works like this too. */
  state: 'ok' | 'note' | 'fix';
  /** What is there, or what is wrong. */
  text: string;
  /** The one thing to do about it. */
  todo?: string;
}

export type ServiceState = 'active' | 'stopped' | 'failed' | 'absent';

export interface Facts {
  version: string;
  /** Where this copy of the program is; a checkout is not `packaged` and builds its own engine. */
  root: string;
  packaged: boolean;
  home: string;
  system: { name: string; family: Family };
  /** No `dump`: pw-dump is not installed, or PipeWire did not answer it. */
  pipewire: { dump?: unknown; toolMissing?: true };
  /** Linux itself knows a sound card. */
  soundCards: boolean;
  pwJack: boolean;
  engine: {
    exists: boolean;
    /** What ldd says; null when there is no ldd. */
    libraries: {
      missing: string[];
      /** The version of a system library it asks for in vain. */
      tooNew: string | null;
      /** Whose libjack it gets. */
      jack: 'pipewire' | 'other' | null;
    } | null;
  };
  /** Null: no systemd for users. `elsewhere`: they run a copy in another folder. */
  services: { engine: ServiceState; core: ServiceState; elsewhere?: string } | null;
  /** Null: does not answer. One without a version is older than the question for it. */
  core: { version?: string; engineConnected: boolean; agentAvailable: boolean } | null;
  /** `settings.audio` as it was read. */
  audio: unknown;
  ffmpeg: boolean;
  ytdlp: boolean;
  songs: { dir: string; problem?: 'not writable'; freeMb?: number };
  settingsFile: string;
  /** Why it cannot be read. */
  settingsProblem?: string;
  /** `broken`: settings.json names something that is no program. */
  agent: { program?: string; version?: string; broken?: true };
  /** `sandbox`: on, or what stands in its way. */
  window: { electron: boolean; built: boolean; sandbox: 'on' | 'apparmor' | 'namespaces' };
}

type Words = Omit<Check, 'id'>;
const ok = (text: string): Words => ({ state: 'ok', text });
const note = (text: string, todo?: string): Words => ({
  state: 'note',
  text,
  ...(todo ? { todo } : {}),
});
const fix = (text: string, todo: string): Words => ({ state: 'fix', text, todo });

const RESTART = 'systemctl --user restart';
const UNPACK_AGAIN = 'Unpack KrasiBeats again and run its install.sh';
/** Below this a take or two fills the disk. */
const LOW_MB = 500;

const list = (names: string[]): string =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

function pipewire({ pipewire: { dump, toolMissing }, ...facts }: Facts): Words {
  const { family } = facts.system;
  if (toolMissing) {
    return fix(
      'PipeWire: its program pw-dump is missing, so your sound devices cannot be listed',
      howToInstall(family, 'pw-dump'),
    );
  }
  if (dump === undefined) {
    return fix(
      'PipeWire: does not answer, and all sound goes through it',
      facts.services ? `Start it: ${RESTART} pipewire wireplumber` : 'Log out and in again',
    );
  }
  const answers = `PipeWire: ${pipewireVersion(dump) ?? 'it'} answers`;
  if (cardsMissing(dump, facts.soundCards)) {
    return fix(
      `${answers}, but it has none of the sound cards of this computer: its session manager does ` +
        'not run, or another sound server (PulseAudio) holds them',
      howToInstall(family, 'sound cards'),
    );
  }
  return ok(answers);
}

/** The session manager lists every card, also one that is switched off. */
const cardsMissing = (dump: unknown, soundCards: boolean): boolean =>
  soundCards && !hasSoundCards(dump);

function jack({ pwJack, engine: { libraries }, system }: Facts): Words {
  if (pwJack || libraries?.jack === 'pipewire') return ok("JACK: PipeWire's library is there");
  if (libraries?.jack === 'other') {
    return note(
      "JACK: the library here is not PipeWire's, so the sound engine needs a JACK server that runs",
      howToInstall(system.family, 'jack'),
    );
  }
  return fix(
    "JACK: PipeWire's library for it is missing, and the sound engine cannot start without",
    howToInstall(system.family, 'jack'),
  );
}

function engine({ engine: { exists, libraries }, packaged, root, system }: Facts): Words {
  if (!exists) {
    return packaged
      ? fix('Sound engine: its file is missing', UNPACK_AGAIN)
      : fix('Sound engine: not built yet', `Build it: ${root}/scripts/build-engine.sh`);
  }
  if (!libraries)
    return ok('Sound engine: there (ldd is missing, so its libraries are not checked)');
  if (libraries.tooNew) {
    return fix(
      `Sound engine: made for a newer Linux than this one (${libraries.tooNew})`,
      'KrasiBeats runs on Ubuntu 24.04, Debian 13, or as new a version of another Linux',
    );
  }
  // Without JACK's library the line above says it all.
  const missing = libraries.missing.filter((name) => !name.startsWith('libjack.'));
  if (missing.length === 0) return ok('Sound engine: there, with all its libraries');
  return fix(
    `Sound engine: cannot start without ${list(missing)}`,
    packagesWith(system.family, missing),
  );
}

function services({ services: found, root, home }: Facts): Words {
  if (!found) {
    return note(
      'Services: this computer has no systemd for users, so the window cannot start the sound',
      `Start these two yourself: ${root}/bin/krasibeats-engine-start and ` +
        `${root}/bin/krasibeats-core-start`,
    );
  }
  const { elsewhere, ...states } = found;
  const named = Object.entries(states).map(([name, state]) => ({
    name: `krasibeats-${name}`,
    state,
  }));
  const inState = (state: ServiceState) =>
    named.filter((s) => s.state === state).map((s) => s.name);
  const [failed, stopped, absent] = [inState('failed'), inState('stopped'), inState('absent')];
  if (absent.length > 0) {
    return note(
      'Services: not installed, so the window cannot start the sound',
      `Install them: ${root}/scripts/install.sh`,
    );
  }
  if (failed.length > 0) {
    const units = failed.map((name) => `-u ${name}`).join(' ');
    return fix(`Services: ${list(failed)} failed`, `See why: journalctl --user ${units} -n 20`);
  }
  if (elsewhere) {
    // The user's own services come before those of an installed package.
    const own = elsewhere.startsWith(`${home}/.local/lib/krasibeats/`);
    const script = own ? `${elsewhere}/scripts/uninstall.sh` : `${root}/scripts/install.sh`;
    return note(
      `Services: they run another copy of KrasiBeats, the one in ${elsewhere}`,
      `To use this one: ${script}`,
    );
  }
  if (stopped.length === 2) {
    return note('Services: not started yet; they start when you open KrasiBeats');
  }
  if (stopped.length === 1) {
    return fix(
      `Services: ${stopped[0]} does not run`,
      `Start it: systemctl --user start ${stopped[0]}`,
    );
  }
  return ok('Services: the sound engine and the core run');
}

function core({ core: found, services: units, root, version }: Facts): Words {
  if (!found) {
    if (units?.core === 'active') {
      return fix(
        'Core: runs, but it does not answer',
        `Start it again: ${RESTART} krasibeats-core`,
      );
    }
    const comes = units && units.core !== 'absent';
    return note(`Core: does not run${comes ? ' yet; it starts when you open KrasiBeats' : ''}`);
  }
  if (!found.engineConnected) {
    return fix(
      'Core: answers, but the sound engine does not',
      units
        ? `Start it again: ${RESTART} krasibeats-engine`
        : `Start it: ${root}/bin/krasibeats-engine-start`,
    );
  }
  if (found.version !== version) {
    return note(
      `Core: answers, but it is still ${found.version ? `version ${found.version}` : 'an older version'}`,
      `Start it again: ${RESTART} krasibeats-engine krasibeats-core`,
    );
  }
  return ok('Core: answers, and so does the sound engine');
}

interface Side {
  name: 'Input' | 'Output';
  devices: FoundDevice[];
  chosen: SavedDevice | undefined;
  /** What the engine takes when nothing is chosen. */
  automatic: string | undefined;
  plugIn: string;
  /** What to do when the chosen one is away. */
  away: string;
}

function device({ name, devices, chosen, automatic, plugIn, away }: Side): Words {
  const found = chosen ? findDevice(devices, chosen) : devices.find((d) => d.name === automatic);
  if (chosen && !found) {
    return fix(`${name}: ${chosen.name} is your choice, but it is not connected`, away);
  }
  const used = found?.name ?? automatic;
  if (used === undefined) return fix(`${name}: none`, plugIn);
  if (found?.twin) {
    return note(
      `${name}: there are two called ${used}, and the sound engine cannot tell them apart`,
      'Unplug the one you do not need',
    );
  }
  return ok(`${name}: ${used} (${chosen ? 'your choice' : 'automatic'})`);
}

function inputAndOutput(facts: Facts): { input: Words; output: Words } {
  const { dump } = facts.pipewire;
  if (dump === undefined || cardsMissing(dump, facts.soundCards)) {
    const unknown = (name: string) => note(`${name}: not known without PipeWire`);
    return { input: unknown('Input'), output: unknown('Output') };
  }
  const graph: AudioGraph = readAudioGraph(dump);
  const chosen = audioSettings(facts.audio);
  return {
    input: device({
      name: 'Input',
      devices: graph.inputs,
      chosen: chosen.input,
      automatic: automaticInput(graph)?.name,
      plugIn: 'Plug in an audio interface or a microphone',
      away: 'Plug it in, or choose another one in the AUDIO panel',
    }),
    output: device({
      name: 'Output',
      devices: graph.outputs,
      chosen: chosen.output,
      automatic: graph.defaultOutputName,
      plugIn: 'Plug in headphones, speakers or an audio interface',
      away: 'Connect it, or choose another one: click OUT at the bottom of the window',
    }),
  };
}

function ffmpeg({ ffmpeg: found, system }: Facts): Words {
  if (found) return ok('ffmpeg: there');
  return fix(
    'ffmpeg: missing, so sound files cannot be imported and songs not exported as MP3',
    howToInstall(system.family, 'ffmpeg'),
  );
}

function ytdlp({ ytdlp: found }: Facts): Words {
  if (found) return ok('yt-dlp: there');
  return note(
    'yt-dlp: not here, so drums cannot be read from a YouTube link',
    `Install it: ${INSTALL_YTDLP}`,
  );
}

function songs({ songs: { dir, problem, freeMb }, settingsFile }: Facts): Words {
  if (problem) {
    return fix(
      `Songs: nothing can be saved in ${dir}`,
      'Give yourself the right to write there, or name another folder as "songsDir" in ' +
        settingsFile,
    );
  }
  if (freeMb === undefined) return ok(`Songs: ${dir}`);
  if (freeMb < LOW_MB) {
    return fix(
      `Songs: only ${freeMb} MB are free in ${dir}, and a minute of one track takes 12 MB`,
      'Make room on that disk',
    );
  }
  const gb = freeMb / 1024;
  return ok(`Songs: ${dir}, ${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB free`);
}

function settings(problem: string, file: string): Words {
  return fix(
    `Settings: settings.json cannot be read: ${problem}`,
    `Correct ${file}. Until then KrasiBeats starts with the usual settings and keeps that file ` +
      'under another name',
  );
}

function agent({ agent: { program, version, broken }, core: running, settingsFile }: Facts): Words {
  if (!program) {
    return note(
      'Agent: Claude Code is not here; everything but the agent works without it',
      'Get it: https://code.claude.com',
    );
  }
  if (broken) {
    return note(
      `Agent: "claudePath" in settings.json names ${program}, which is no program`,
      `Correct it or take it out: ${settingsFile}`,
    );
  }
  if (!version) {
    return note(
      `Agent: Claude Code is there, but it does not start`,
      `Try it in a terminal: ${program} --version`,
    );
  }
  if (running && !running.agentAvailable) {
    return note(
      `Agent: Claude Code is ${program}, where the core does not look`,
      `Write its whole path as "claudePath" under "agent" in ${settingsFile}`,
    );
  }
  return ok(`Agent: Claude Code ${version}`);
}

function window({ window: { electron, built, sandbox }, packaged, root }: Facts): Words {
  if (!electron || !built) {
    const step = electron ? 'npm run screen:build' : 'node node_modules/electron/install.js';
    return fix(
      `Window: ${electron ? 'not built yet' : 'its Electron is missing'}`,
      packaged ? UNPACK_AGAIN : `In ${root} run: ${step}`,
    );
  }
  const without = "Window: opens without the browser's own sandbox, ";
  if (sandbox === 'apparmor') {
    return note(
      `${without}because this system wants an AppArmor profile for it`,
      `Add it: ${root}/scripts/install-sandbox-profile.sh`,
    );
  }
  if (sandbox === 'namespaces') {
    return note(`${without}because this system has switched off user namespaces`);
  }
  return ok("Window: runs in the browser's sandbox");
}

/**
 * One per thing KrasiBeats counts on, in the order they depend on each other. The settings are among
 * them only when they cannot be read.
 */
export function checksFor(facts: Facts): Check[] {
  // So that the report can be pasted anywhere as it is.
  const plain = (text: string) => text.replaceAll(`${facts.home}/`, '~/');
  const { settingsProblem, settingsFile } = facts;
  const named = {
    pipewire: pipewire(facts),
    jack: jack(facts),
    engine: engine(facts),
    services: services(facts),
    core: core(facts),
    ...inputAndOutput(facts),
    ffmpeg: ffmpeg(facts),
    ytdlp: ytdlp(facts),
    songs: songs(facts),
    ...(settingsProblem ? { settings: settings(settingsProblem, settingsFile) } : {}),
    agent: agent(facts),
    window: window(facts),
  } satisfies Omit<Record<Check['id'], Words>, 'settings'>;
  return Object.entries(named).map(([id, { state, text, todo }]) => ({
    id: id as Check['id'],
    state,
    text: plain(text),
    ...(todo ? { todo: plain(todo) } : {}),
  }));
}

const MARKS = { ok: 'ok  ', note: 'note', fix: 'FIX ' };

/** One line for a check, with what to do about it. */
export function lineFor({ state, text, todo }: Check): string {
  return `${MARKS[state]}  ${text}${todo ? `. ${todo}` : ''}`;
}

export function report(facts: Facts, checks: Check[]): string {
  const count = checks.filter((check) => check.state === 'fix').length;
  const end =
    count === 0
      ? 'Nothing is missing.'
      : count === 1
        ? '1 thing to fix: see the line that starts with FIX.'
        : `${count} things to fix: see the lines that start with FIX.`;
  return [
    `KrasiBeats ${facts.version} on ${facts.system.name}`,
    ...checks.map(lineFor),
    '',
    end,
  ].join('\n');
}

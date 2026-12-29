// The sentences of `krasibeats doctor`, tried on made-up computers.
import { describe, expect, it } from 'vitest';
import { DumpBuilder } from '../../test/pw-dump-builder.ts';
import { savedDevice, readAudioGraph } from '../audio/devices.ts';
import { checksFor, report } from './checks.ts';
import type { Check, Facts } from './checks.ts';

const BOX = 'alsa_input.usb-Acme_Box-00.analog-stereo';
const BOX_OUT = 'alsa_output.usb-Acme_Box-00.analog-stereo';

function desk({ version = '1.4.2' } = {}): unknown[] {
  const dump = new DumpBuilder();
  const card = dump.card('Acme Box', 'alsa_card.usb-Acme_Box-00');
  const node = { description: 'Acme Box Analog Stereo', card, channels: ['FL', 'FR'] };
  dump.node({ ...node, mediaClass: 'Audio/Source', name: BOX });
  dump.node({ ...node, mediaClass: 'Audio/Sink', name: BOX_OUT });
  const list = dump.defaults({ source: BOX, sink: BOX_OUT }).build();
  return [{ id: 0, type: 'PipeWire:Interface:Core', info: { version } }, ...list];
}

/** A computer that has everything, with KrasiBeats running on it. */
function healthy(): Facts {
  return {
    version: '1.0.0',
    root: '/home/ada/.local/lib/krasibeats/versions/1.0.0',
    packaged: true,
    home: '/home/ada',
    system: { name: 'Ubuntu 24.04 LTS', family: 'debian' },
    pipewire: { dump: desk() },
    soundCards: true,
    pwJack: true,
    engine: {
      exists: true,
      libraries: { missing: [], tooNew: null, jack: 'pipewire' },
    },
    services: { engine: 'active', core: 'active' },
    core: { version: '1.0.0', engineConnected: true, agentAvailable: true },
    audio: {},
    ffmpeg: true,
    ytdlp: true,
    songs: { dir: '/home/ada/Music/KrasiBeats', freeMb: 217_000 },
    settingsFile: '/home/ada/.config/krasibeats/settings.json',
    agent: { program: '/home/ada/.local/bin/claude', version: '2.1.3' },
    window: { electron: true, built: true, sandbox: 'on' },
  };
}

const other = (change: Partial<Facts>): Facts => ({ ...healthy(), ...change });

function check(id: Check['id'], change: Partial<Facts> = {}): Check {
  const found = checksFor(other(change)).filter((c) => c.id === id);
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe('a computer that has everything', () => {
  it('gets one ok line per check and nothing to do', () => {
    const checks = checksFor(healthy());
    expect(checks.map((c) => c.id)).toEqual([
      'pipewire',
      'jack',
      'engine',
      'services',
      'core',
      'input',
      'output',
      'ffmpeg',
      'ytdlp',
      'songs',
      'agent',
      'window',
    ]);
    expect(checks.filter((c) => c.state !== 'ok' || c.todo)).toEqual([]);
    expect(report(healthy(), checks)).toBe(
      `KrasiBeats 1.0.0 on Ubuntu 24.04 LTS
ok    PipeWire: 1.4.2 answers
ok    JACK: PipeWire's library is there
ok    Sound engine: there, with all its libraries
ok    Services: the sound engine and the core run
ok    Core: answers, and so does the sound engine
ok    Input: Acme Box (automatic)
ok    Output: Acme Box (automatic)
ok    ffmpeg: there
ok    yt-dlp: there
ok    Songs: ~/Music/KrasiBeats, 212 GB free
ok    Agent: Claude Code 2.1.3
ok    Window: runs in the browser's sandbox

Nothing is missing.`,
    );
  });

  it('is a fresh one just as well: nothing runs before the window was opened', () => {
    const fresh = other({ services: { engine: 'stopped', core: 'stopped' }, core: null });
    const checks = checksFor(fresh);
    expect(checks.filter((c) => c.state === 'fix')).toEqual([]);
    expect(checks.find((c) => c.id === 'services')).toEqual({
      id: 'services',
      state: 'note',
      text: 'Services: not started yet; they start when you open KrasiBeats',
    });
    expect(checks.find((c) => c.id === 'core')!.state).toBe('note');
    expect(report(fresh, checks)).toMatch(/\nNothing is missing\.$/);
  });
});

describe('the report', () => {
  it('puts what to do behind what is wrong, on the same line, and counts it at the end', () => {
    const facts = other({ ffmpeg: false });
    const text = report(facts, checksFor(facts));
    expect(text).toContain(
      '\nFIX   ffmpeg: missing, so sound files cannot be imported and songs not exported as MP3. ' +
        'Install it: sudo apt install ffmpeg\n',
    );
    expect(text).toMatch(/\n\n1 thing to fix: see the line that starts with FIX\.$/);
    const two = other({ ffmpeg: false, pwJack: false, engine: { ...facts.engine, exists: false } });
    expect(report(two, checksFor(two))).toMatch(/\n\d things to fix: see the lines/);
  });

  it('shows no home folder, so it can be pasted into a report as it is', () => {
    const facts = other({
      services: { engine: 'active', core: 'active', elsewhere: '/home/ada/dev/krasibeats' },
      songs: { dir: '/home/ada/Music/KrasiBeats', problem: 'not writable' },
      agent: { program: '/home/ada/bin/claude', broken: true },
      window: { electron: true, built: true, sandbox: 'apparmor' },
      pwJack: false,
      engine: { ...healthy().engine, exists: false },
    });
    expect(report(facts, checksFor(facts))).not.toContain('/home/ada');
  });
});

describe('yt-dlp', () => {
  it('missing is a note: everything but links works without it', () => {
    const facts = other({ ytdlp: false });
    expect(check('ytdlp', { ytdlp: false })).toEqual({
      id: 'ytdlp',
      state: 'note',
      text: 'yt-dlp: not here, so drums cannot be read from a YouTube link',
      todo: 'Install it: pipx install "yt-dlp[default]"',
    });
    expect(report(facts, checksFor(facts))).toMatch(/\nNothing is missing\.$/);
  });
});

describe('PipeWire', () => {
  it('names the package with pw-dump as this system calls it', () => {
    const lines = (['debian', 'fedora', 'arch', 'other'] as const).map(
      (family) =>
        check('pipewire', { pipewire: { toolMissing: true }, system: { name: 'X', family } }).todo,
    );
    expect(lines).toEqual([
      'Install it: sudo apt install pipewire-bin',
      'Install it: sudo dnf install pipewire-utils',
      'Install it: sudo pacman -S pipewire',
      'Install the PipeWire tools with your package manager',
    ]);
  });

  it('that does not answer: how to start it', () => {
    const silent = { pipewire: {} };
    expect(check('pipewire', silent)).toMatchObject({
      state: 'fix',
      text: 'PipeWire: does not answer, and all sound goes through it',
      todo: 'Start it: systemctl --user restart pipewire wireplumber',
    });
    expect(check('pipewire', { ...silent, services: null }).todo).toBe('Log out and in again');
  });

  it('that has none of the sound cards: another sound server holds them', () => {
    const empty = { pipewire: { dump: [desk()[0]] } };
    expect(check('pipewire', empty)).toMatchObject({
      state: 'fix',
      text: expect.stringMatching(/^PipeWire: 1\.4\.2 answers, but it has none of the sound cards/),
      todo: 'Install what is missing: sudo apt install pipewire-audio, then log out and in',
    });
    // The two devices are not what is wrong then.
    expect(check('input', empty)).toMatchObject({ state: 'note' });
    expect(check('output', empty)).toMatchObject({ state: 'note' });
    // A computer without any card: nothing is wrong with PipeWire.
    const bare = { ...empty, soundCards: false };
    expect(check('pipewire', bare).state).toBe('ok');
    expect(check('input', bare)).toMatchObject({ state: 'fix' });
  });
});

describe('JACK', () => {
  const engineWith = (jack: 'pipewire' | 'other' | null) => ({
    pwJack: false,
    engine: { ...healthy().engine, libraries: { missing: [], tooNew: null, jack } },
  });

  it('is fine without pw-jack where the library of the system is PipeWire’s own', () => {
    expect(check('jack', engineWith('pipewire')).state).toBe('ok');
  });

  it('missing: names the package, and the engine is not blamed for it', () => {
    const facts = {
      ...engineWith(null),
      engine: {
        ...healthy().engine,
        libraries: { missing: ['libjack.so.0'], tooNew: null, jack: null },
      },
    };
    expect(check('jack', facts)).toMatchObject({
      state: 'fix',
      todo: 'Install it: sudo apt install pipewire-jack',
    });
    expect(check('engine', facts).state).toBe('ok');
    const fedora = { ...facts, system: { name: 'Fedora', family: 'fedora' as const } };
    expect(check('jack', fedora).todo).toContain('pipewire-jack-audio-connection-kit');
  });

  it('of another JACK works only with that JACK’s server: a note', () => {
    expect(check('jack', engineWith('other'))).toMatchObject({
      state: 'note',
      text: expect.stringContaining('JACK server') as string,
    });
  });
});

describe('the sound engine', () => {
  const engine = healthy().engine;

  it('missing: unpack again, or build it in a checkout', () => {
    expect(check('engine', { engine: { ...engine, exists: false } })).toMatchObject({
      state: 'fix',
      todo: 'Unpack KrasiBeats again and run its install.sh',
    });
    const checkout = {
      packaged: false,
      root: '/home/ada/kb',
      engine: { ...engine, exists: false },
    };
    expect(check('engine', checkout).todo).toBe('Build it: ~/kb/scripts/build-engine.sh');
  });

  it('without a library: the package it comes from', () => {
    const libraries = {
      missing: ['libasound.so.2', 'libfontconfig.so.1'],
      tooNew: null,
      jack: null,
    };
    expect(check('engine', { engine: { ...engine, libraries } })).toEqual({
      id: 'engine',
      state: 'fix',
      text: 'Sound engine: cannot start without libasound.so.2 and libfontconfig.so.1',
      todo: 'Install them: sudo apt install libasound2t64 libfontconfig1',
    });
    // Arch has each in a package of its own, and since December 2026 a fresh one lacks libatomic.
    const runtime = { ...libraries, missing: ['libatomic.so.1', 'libstdc++.so.6'] };
    const onArch = {
      engine: { ...engine, libraries: runtime },
      system: { name: 'Arch Linux', family: 'arch' as const },
    };
    expect(check('engine', onArch).todo).toBe('Install them: sudo pacman -S libatomic libstdc++');
    const odd = { ...libraries, missing: ['libodd.so.7'] };
    expect(check('engine', { engine: { ...engine, libraries: odd } }).todo).toBe(
      'Install the package that has libodd.so.7',
    );
  });

  it('on a Linux that is too old says which one it takes', () => {
    const libraries = { missing: [], tooNew: 'GLIBC_2.38', jack: null };
    expect(check('engine', { engine: { ...engine, libraries } })).toMatchObject({
      state: 'fix',
      text: 'Sound engine: made for a newer Linux than this one (GLIBC_2.38)',
      todo: expect.stringContaining('Ubuntu 24.04') as string,
    });
  });

  it('where ldd is missing says that its libraries were not looked at', () => {
    expect(check('engine', { engine: { ...engine, libraries: null } })).toMatchObject({
      state: 'ok',
      text: expect.stringContaining('ldd') as string,
    });
  });
});

describe('services and core', () => {
  it('a service that failed: where its last words are', () => {
    expect(check('services', { services: { engine: 'failed', core: 'active' } })).toEqual({
      id: 'services',
      state: 'fix',
      text: 'Services: krasibeats-engine failed',
      todo: 'See why: journalctl --user -u krasibeats-engine -n 20',
    });
  });

  it('one of the two stopped: start it', () => {
    expect(check('services', { services: { engine: 'stopped', core: 'active' } })).toMatchObject({
      state: 'fix',
      todo: 'Start it: systemctl --user start krasibeats-engine',
    });
  });

  it('not installed, as in a checkout: a note with the installer', () => {
    const services = { engine: 'absent', core: 'absent' } as const;
    expect(check('services', { services, root: '/home/ada/kb' })).toMatchObject({
      state: 'note',
      todo: 'Install them: ~/kb/scripts/install.sh',
    });
  });

  it('without systemd: the two programs to start', () => {
    expect(check('services', { services: null, root: '/opt/krasibeats' })).toMatchObject({
      state: 'note',
      todo:
        'Start these two yourself: /opt/krasibeats/bin/krasibeats-engine-start and ' +
        '/opt/krasibeats/bin/krasibeats-core-start',
    });
  });

  it('of another copy: an update of this one would change nothing', () => {
    const services = { engine: 'active', core: 'active' } as const;
    const user = '/home/ada/.local/lib/krasibeats/versions/0.9.0';
    expect(
      check('services', { root: '/opt/krasibeats', services: { ...services, elsewhere: user } }),
    ).toMatchObject({
      state: 'note',
      text: expect.stringContaining('~/.local/lib/krasibeats/versions/0.9.0') as string,
      todo: `To use this one: ~/.local/lib/krasibeats/versions/0.9.0/scripts/uninstall.sh`,
    });
    const elsewhere = '/home/ada/dev/kb';
    expect(check('services', { services: { ...services, elsewhere } }).todo).toBe(
      'To use this one: ~/.local/lib/krasibeats/versions/1.0.0/scripts/install.sh',
    );
  });

  it('a core that nothing here starts is not promised to start', () => {
    const fresh = { engine: 'stopped', core: 'stopped' } as const;
    expect(check('core', { core: null, services: fresh }).text).toMatch(
      /when you open KrasiBeats$/,
    );
    for (const services of [null, { engine: 'absent', core: 'absent' } as const]) {
      expect(check('core', { core: null, services })).toEqual({
        id: 'core',
        state: 'note',
        text: 'Core: does not run',
      });
    }
  });

  it('the core: silent though it runs, without its engine, of another version', () => {
    expect(check('core', { core: null })).toMatchObject({
      state: 'fix',
      todo: 'Start it again: systemctl --user restart krasibeats-core',
    });
    const core = healthy().core!;
    expect(check('core', { core: { ...core, engineConnected: false } })).toMatchObject({
      state: 'fix',
      todo: 'Start it again: systemctl --user restart krasibeats-engine',
    });
    expect(
      check('core', { core: { ...core, engineConnected: false }, services: null }).todo,
    ).toContain('bin/krasibeats-engine-start');
    expect(check('core', { core: { ...core, version: '0.9.0' } })).toMatchObject({
      state: 'note',
      text: 'Core: answers, but it is still version 0.9.0',
      todo: 'Start it again: systemctl --user restart krasibeats-engine krasibeats-core',
    });
    const { version: _, ...older } = core;
    expect(check('core', { core: older }).text).toMatch(/an older version$/);
  });
});

describe('input and output', () => {
  const box = savedDevice(readAudioGraph(desk()).inputs[0]!);
  const gone = { id: 'alsa_input.usb-Duo', name: 'Duo USB', match: 'Duo USB:' };

  it('says when a device was chosen', () => {
    expect(check('input', { audio: { input: box } }).text).toBe('Input: Acme Box (your choice)');
  });

  it('a chosen one that is not there', () => {
    expect(check('input', { audio: { input: gone } })).toEqual({
      id: 'input',
      state: 'fix',
      text: 'Input: Duo USB is your choice, but it is not connected',
      todo: 'Plug it in, or choose another one in the AUDIO panel',
    });
    expect(check('output', { audio: { output: gone } })).toMatchObject({
      state: 'fix',
      text: 'Output: Duo USB is your choice, but it is not connected',
      todo: 'Connect it, or choose another one: click OUT at the bottom of the window',
    });
  });

  it('none at all: plug one in', () => {
    const dump = new DumpBuilder();
    dump.card('Acme Box', 'alsa_card.usb-Acme_Box-00');
    const pipewire = { dump: dump.build() };
    expect(check('input', { pipewire })).toMatchObject({
      state: 'fix',
      text: 'Input: none',
      todo: 'Plug in an audio interface or a microphone',
    });
    expect(check('output', { pipewire })).toMatchObject({ state: 'fix', text: 'Output: none' });
  });

  it('is not known while PipeWire does not answer', () => {
    expect(check('input', { pipewire: {} })).toEqual({
      id: 'input',
      state: 'note',
      text: 'Input: not known without PipeWire',
    });
  });

  it('two with one name: the engine cannot tell them apart', () => {
    const dump = new DumpBuilder();
    for (const n of [0, 1]) {
      const card = dump.card('Acme Box', `alsa_card.usb-Acme_Box-0${n}`);
      dump.node({
        mediaClass: 'Audio/Source',
        name: `alsa_input.usb-Acme_Box-0${n}.analog-stereo`,
        description: 'Acme Box Analog Stereo',
        card,
        channels: ['FL', 'FR'],
      });
    }
    expect(check('input', { pipewire: { dump: dump.build() } })).toMatchObject({
      state: 'note',
      todo: 'Unplug the one you do not need',
    });
  });
});

describe('songs', () => {
  it('that cannot be saved', () => {
    const songs = { dir: '/mnt/songs', problem: 'not writable' as const };
    expect(check('songs', { songs })).toEqual({
      id: 'songs',
      state: 'fix',
      text: 'Songs: nothing can be saved in /mnt/songs',
      todo:
        'Give yourself the right to write there, or name another folder as "songsDir" in ' +
        '~/.config/krasibeats/settings.json',
    });
  });

  it('with little room left, in the unit that fits', () => {
    const at = (freeMb: number) => check('songs', { songs: { dir: '/s', freeMb } });
    expect(at(320)).toMatchObject({
      state: 'fix',
      text: 'Songs: only 320 MB are free in /s, and a minute of one track takes 12 MB',
    });
    expect(at(1500)).toMatchObject({ state: 'ok', text: 'Songs: /s, 1.5 GB free' });
  });
});

describe('settings', () => {
  it('get a line only when the file cannot be read', () => {
    expect(checksFor(healthy()).some((c) => c.id === 'settings')).toBe(false);
    const settingsProblem = 'Unexpected end of JSON input';
    expect(check('settings', { settingsProblem })).toEqual({
      id: 'settings',
      state: 'fix',
      text: 'Settings: settings.json cannot be read: Unexpected end of JSON input',
      todo:
        'Correct ~/.config/krasibeats/settings.json. Until then KrasiBeats starts with the usual ' +
        'settings and keeps that file under another name',
    });
  });
});

describe('the agent is extra: never something to fix', () => {
  it('missing, not a program, or silent', () => {
    expect(check('agent', { agent: {} })).toMatchObject({
      state: 'note',
      text: 'Agent: Claude Code is not here; everything but the agent works without it',
      todo: 'Get it: https://code.claude.com',
    });
    expect(check('agent', { agent: { program: '/x/claude', broken: true } })).toMatchObject({
      state: 'note',
      text: 'Agent: "claudePath" in settings.json names /x/claude, which is no program',
    });
    expect(check('agent', { agent: { program: '/x/claude' } })).toMatchObject({
      state: 'note',
      todo: 'Try it in a terminal: /x/claude --version',
    });
  });

  it('found here but not by the core, whose PATH is another one', () => {
    const core = { ...healthy().core!, agentAvailable: false };
    const agent = { program: '/home/ada/.npm/bin/claude', version: '2.1.3' };
    expect(check('agent', { core, agent })).toEqual({
      id: 'agent',
      state: 'note',
      text: 'Agent: Claude Code is ~/.npm/bin/claude, where the core does not look',
      todo: 'Write its whole path as "claudePath" under "agent" in ~/.config/krasibeats/settings.json',
    });
  });
});

describe('the window', () => {
  const window = healthy().window;

  it('opens without the sandbox too: a note with the way to get it', () => {
    expect(check('window', { window: { ...window, sandbox: 'apparmor' } })).toMatchObject({
      state: 'note',
      todo: 'Add it: ~/.local/lib/krasibeats/versions/1.0.0/scripts/install-sandbox-profile.sh',
    });
    expect(check('window', { window: { ...window, sandbox: 'namespaces' } }).state).toBe('note');
  });

  it('of a checkout says which step is still to do', () => {
    const root = '/home/ada/kb';
    const todo = (part: object, packaged = false) =>
      check('window', { root, packaged, window: { ...window, ...part } }).todo;
    expect(todo({ electron: false })).toBe('In ~/kb run: node node_modules/electron/install.js');
    expect(todo({ built: false })).toBe('In ~/kb run: npm run screen:build');
    expect(todo({ built: false }, true)).toBe('Unpack KrasiBeats again and run its install.sh');
  });
});

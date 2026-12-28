// `krasibeats doctor` as a person runs it, on computers made of a few fake programs.
import { chmod, mkdir, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Check } from '../core/src/doctor/checks.ts';
import { ProgramBench } from '../core/test/program-bench.ts';
import { DumpBuilder } from '../core/test/pw-dump-builder.ts';

const BOX = 'alsa_input.usb-Acme_Box-00.analog-stereo';
const ENGINE_LIBRARIES = `	linux-vdso.so.1 (0x00007b758e4000)
	libasound.so.2 => /usr/lib/libasound.so.2 (0x00007b73ee0000)
	libjack.so.0 => /usr/lib/pipewire-0.3/jack/libjack.so.0 (0x00007b7582b000)
	libpipewire-0.3.so.0 => /usr/lib/libpipewire-0.3.so.0 (0x00007b738e3000)`;
const STOPPED = 'ActiveState=inactive\nSubState=dead';
const RUNNING = 'ActiveState=active\nSubState=running';
const FAILED = 'ActiveState=failed\nSubState=failed';

let b: ProgramBench;
let root: string;

beforeEach(async () => {
  b = await ProgramBench.create('doctor', ['cat', 'dirname', 'readlink', 'sed', 'stat']);
  root = await b.packagedCopy();
});

afterEach(() => b.cleanup());

const doctor = (...args: string[]) => b.run(join(root, 'bin', 'krasibeats'), ['doctor', ...args]);

async function checks(): Promise<Record<Check['id'], Check>> {
  const { stdout } = await doctor('--json');
  const reply = JSON.parse(stdout) as { checks: Check[] };
  return Object.fromEntries(reply.checks.map((c) => [c.id, c])) as Record<Check['id'], Check>;
}

async function system(files: Record<string, string>): Promise<void> {
  for (const [file, text] of Object.entries(files)) {
    const full = join(b.t.root, 'sysroot', file);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, `${text}\n`);
  }
}

/** What ldd says of the engine and of Electron. */
async function libraries(engine: string, electron = ''): Promise<void> {
  await writeFile(b.file('ldd-engine'), `${engine}\n`);
  await writeFile(b.file('ldd-electron'), `${electron}\n`);
  await b.fake(
    'ldd',
    `case "$1" in */electron) cat '${b.file('ldd-electron')}' ;; *) cat '${b.file('ldd-engine')}' ;; esac`,
  );
}

/** What `systemctl --user show` says of the two units, started from the copy in `from`. */
async function units(engine: string, core: string, from = root): Promise<void> {
  const unit = (name: string, state: string) => {
    const program = `${from}/bin/krasibeats-${name}-start`;
    const start = `{ path=${program} ; argv[]=${program} ; ignore_errors=no ; pid=0 }`;
    return `Id=krasibeats-${name}.service\nLoadState=loaded\n${state}\nExecStart=${start}\n`;
  };
  await writeFile(b.file('units'), `${unit('engine', engine)}\n${unit('core', core)}`);
  await b.fake('systemctl', `[ "$2" = show ] || exit 1; cat '${b.file('units')}'`);
}

/** Everything KrasiBeats needs, on a Fedora. Nothing of it runs yet. */
async function equip(): Promise<void> {
  const dump = new DumpBuilder();
  const card = dump.card('Acme Box', 'alsa_card.usb-Acme_Box-00');
  const node = { description: 'Acme Box Analog Stereo', card, channels: ['FL', 'FR'] };
  dump.node({ ...node, mediaClass: 'Audio/Source', name: BOX });
  dump.node({ ...node, mediaClass: 'Audio/Sink', name: 'alsa_output.box' });
  const list = dump.defaults({ source: BOX, sink: 'alsa_output.box' }).build();
  await writeFile(b.file('dump.json'), JSON.stringify(list));
  await b.fake('pw-dump', `cat '${b.file('dump.json')}'`);
  await b.fake('pw-jack', 'exec "$@"');
  await b.fake('ffmpeg', 'exit 1');
  await b.fake('claude', `${b.notes('claude')}\necho '2.1.3 (Claude Code)'`);
  await libraries(ENGINE_LIBRARIES);
  await units(STOPPED, STOPPED);
  await system({
    'etc/os-release': 'PRETTY_NAME="Fedora Linux 43"\nID=fedora',
    'proc/asound/cards': ' 0 [Box  ]: USB-Audio - Acme Box',
  });
}

describe('krasibeats doctor', () => {
  it('on a computer with nothing says so line by line, and breaks nowhere', async () => {
    const { code, stdout, stderr } = await doctor();
    expect(code).toBe(1);
    expect(stderr).toBe('');
    const lines = stdout.trimEnd().split('\n');
    expect(lines[0]).toMatch(/^KrasiBeats \d+\.\d+\.\d+ on Linux$/);
    const names = lines.slice(1, 13).map((line) => /^(?:ok|note|FIX) +([^:]+):/.exec(line)?.[1]);
    expect(names).toEqual([
      'PipeWire',
      'JACK',
      'Sound engine',
      'Services',
      'Core',
      'Input',
      'Output',
      'ffmpeg',
      'yt-dlp',
      'Songs',
      'Agent',
      'Window',
    ]);
    expect(lines[1]).toMatch(/^FIX {3}PipeWire: its program pw-dump is missing/);
    expect(lines.at(-1)).toMatch(/^3 things to fix/);
    // It only looks: nothing was started.
    expect(b.called('engine-args')).toBe(false);
  });

  it('on one with everything finds the sound card and exits 0, before anything runs', async () => {
    await equip();
    const { code, stdout } = await doctor();
    expect(stdout).toContain('on Fedora Linux 43\n');
    expect(stdout).toContain('ok    Input: Acme Box (automatic)\n');
    expect(stdout).toContain('ok    Agent: Claude Code 2.1.3\n');
    expect(stdout).toContain('note  Services: not started yet');
    expect(stdout).toMatch(/Nothing is missing\.\n$/);
    expect(code).toBe(0);
    // The agent program is only asked for its version.
    expect(b.noted('claude')).toEqual(['--version']);
  });

  it('--json for machines: the same lines, taken apart', async () => {
    await equip();
    await rm(join(b.path, 'ffmpeg'));
    const { code, stdout } = await doctor('--json');
    expect(code).toBe(1);
    const reply = JSON.parse(stdout) as { version: string; checks: Check[] };
    expect(reply).toMatchObject({ system: 'Fedora Linux 43', ok: false });
    expect(reply.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(reply.checks).toHaveLength(12);
    expect(reply.checks.find((c) => c.id === 'ffmpeg')).toEqual({
      id: 'ffmpeg',
      state: 'fix',
      text: expect.stringContaining('ffmpeg: missing') as string,
      todo: 'Install it: sudo dnf install ffmpeg-free',
    });
  });

  it('--lacking for the installer: what the computer lacks, or not a word', async () => {
    await equip();
    // A service that failed is not something to install.
    await units(FAILED, RUNNING);
    expect(await doctor('--lacking')).toEqual({ code: 0, stdout: '', stderr: '' });
    await rm(join(b.path, 'ffmpeg'));
    const { code, stdout } = await doctor('--lacking');
    expect(code).toBe(1);
    expect(stdout).toMatch(/^FIX {3}ffmpeg: .*sudo dnf install ffmpeg-free\n$/);
  });

  it('refuses an option it does not know', async () => {
    const { code, stderr } = await doctor('--fix');
    expect(code).toBe(2);
    expect(stderr).toContain('krasibeats doctor [--json]');
  });

  it('reads which libraries are missing, and that a system is too old', async () => {
    await equip();
    const without = 'libasound.so.2 => not found';
    await libraries(ENGINE_LIBRARIES.replace(/libasound.so.2 =>.*/, without));
    expect((await checks()).engine).toMatchObject({
      state: 'fix',
      todo: 'Install it: sudo dnf install alsa-lib',
    });
    const old = "engine: /lib/libc.so.6: version `GLIBC_2.38' not found (required by engine)";
    await libraries(`${old}\n${ENGINE_LIBRARIES}`);
    expect((await checks()).engine.text).toContain('GLIBC_2.38');
  });

  it('without pw-jack goes by whose JACK library the engine gets', async () => {
    await equip();
    await rm(join(b.path, 'pw-jack'));
    expect((await checks()).jack.state).toBe('ok');
    const others = ENGINE_LIBRARIES.replace(/\n.*libpipewire.*/, '');
    await libraries(others);
    expect((await checks()).jack.state).toBe('note');
    await libraries(others.replace(/libjack.so.0 =>.*/, 'libjack.so.0 => not found'));
    const found = await checks();
    expect(found.jack.state).toBe('fix');
    expect(found.engine.state).toBe('ok');
  });

  it('sees units that failed, or that start again and again', async () => {
    await equip();
    await units(FAILED, RUNNING);
    expect((await checks()).services.text).toContain('krasibeats-engine failed');
    await units('ActiveState=activating\nSubState=auto-restart', RUNNING);
    expect((await checks()).services.text).toContain('krasibeats-engine failed');
    await units(RUNNING, RUNNING);
    const { services, core } = await checks();
    expect(services.state).toBe('ok');
    // Its unit runs, but nobody answers.
    expect(core.state).toBe('fix');
    expect(core.todo).toContain('restart krasibeats-core');
  });

  it('sees units that run another copy, by the folder that copy really is in', async () => {
    await equip();
    expect(await realpath(root)).toBe(root);
    // The installer's units go through a link.
    await units(RUNNING, RUNNING, `${root}/app/..`);
    expect((await checks()).services.state).toBe('ok');
    const other = join(b.t.home, 'other copy');
    await mkdir(join(other, 'bin'), { recursive: true });
    await units(RUNNING, RUNNING, other);
    const { services } = await checks();
    expect(services.state).toBe('note');
    expect(services.text).toContain('~/other copy');
  });

  it('names an installed copy by the path that stays the same after an update', async () => {
    const lib = join(b.t.home, '.local', 'lib', 'krasibeats');
    root = await b.packagedCopy(join(lib, 'versions', '1.0.0'));
    await symlink('versions/1.0.0', join(lib, 'current'));
    await equip();
    await b.fake('systemctl', 'exit 1');
    const starts = '~/.local/lib/krasibeats/current/bin/krasibeats';
    expect((await checks()).services.todo).toBe(
      `Start these two yourself: ${starts}-engine-start and ${starts}-core-start`,
    );
    // Going back to an older version leaves this one out of use: then only its own path is right.
    await rm(join(lib, 'current'));
    await symlink('versions/0.9.0', join(lib, 'current'));
    expect((await checks()).services.todo).toContain('/versions/1.0.0/bin/krasibeats-engine-start');
  });

  it('knows the device that was chosen, also when it is not there', async () => {
    await equip();
    const input = { id: 'alsa_input.usb-Duo', name: 'Duo USB', match: 'Duo USB:' };
    await mkdir(b.t.configDir, { recursive: true });
    await writeFile(join(b.t.configDir, 'settings.json'), JSON.stringify({ audio: { input } }));
    const found = await checks();
    expect(found.input.state).toBe('fix');
    expect(found.input.text).toContain('Duo USB');
    expect(found.output.state).toBe('ok');
  });

  it('says that settings.json cannot be read, and leaves it as it is', async () => {
    await equip();
    await mkdir(b.t.configDir, { recursive: true });
    await writeFile(join(b.t.configDir, 'settings.json'), '{ "songsDir": "/songs", }');
    const { settings } = await checks();
    expect(settings.state).toBe('fix');
    expect(settings.text).toMatch(/^Settings: settings\.json cannot be read: .+line 1 column \d+/);
    expect(await readdir(b.t.configDir)).toEqual(['settings.json']);
    // Nothing that has to be installed.
    expect(await doctor('--lacking')).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('a songs folder that is not made yet is fine; one it cannot write to is not', async () => {
    await equip();
    b.env.KB_SONGS_DIR = join(b.t.home, 'Music', 'new');
    const { songs } = await checks();
    expect(songs.text).toMatch(/^Songs: ~\/Music\/new, [\d.]+ GB free$/);
    const locked = join(b.t.home, 'locked');
    await mkdir(locked);
    await chmod(locked, 0o500);
    b.env.KB_SONGS_DIR = join(locked, 'songs');
    expect((await checks()).songs.state).toBe('fix');
    // A file where the folder should be.
    b.env.KB_SONGS_DIR = b.file('dump.json');
    expect((await checks()).songs.state).toBe('fix');
  });

  it('an agent program that does not work is a note, not a failure', async () => {
    await equip();
    await b.fake('claude', 'exit 1');
    expect((await checks()).agent.todo).toContain('--version');
    await mkdir(b.t.configDir, { recursive: true });
    const agent = { claudePath: join(b.t.home, 'nowhere') };
    await writeFile(join(b.t.configDir, 'settings.json'), JSON.stringify({ agent }));
    expect((await checks()).agent.text).toContain('"claudePath" in settings.json names ~/nowhere');
  });

  it('says it when Electron itself cannot start here, although it runs on it', async () => {
    await equip();
    const missing = '\tlibnss3.so => not found\n\tlibgtk-3.so.0 => not found\n\tlibm.so.6 => /x';
    await libraries(ENGINE_LIBRARIES, missing);
    await b.program(
      join(root, 'electron', 'electron'),
      'echo "libnss3.so: no such file" >&2; exit 127',
    );
    const { code, stdout, stderr } = await doctor();
    expect({ code, stderr }).toEqual({ code: 1, stderr: '' });
    expect(stdout).toMatch(/^FIX {3}Window: cannot open without libnss3\.so libgtk-3\.so\.0\. /);
    expect(stdout).toContain('sudo dnf install gtk3 nss');
    // The window says the same, instead of dying unseen in a unit of its own.
    const window = await b.run(join(root, 'bin', 'krasibeats'));
    expect(window.code).toBe(1);
    expect(window.stderr).toContain('sudo dnf install gtk3 nss');
  });
});

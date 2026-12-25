// The programs in bin/ as systemd, a desktop entry or a person starts them.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { waitFor } from '../core/test/helpers.ts';
import { ProgramBench } from '../core/test/program-bench.ts';
import { DumpBuilder } from '../core/test/pw-dump-builder.ts';
import { REPO_DIR } from '../core/test/spawn.ts';

const BOX = 'alsa_input.usb-Acme_Box-00.analog-stereo';

let b: ProgramBench;
const bin = (name: string) => join(REPO_DIR, 'bin', name);

beforeEach(async () => {
  b = await ProgramBench.create('start', ['cat', 'dirname', 'readlink', 'sed', 'stat']);
});

afterEach(() => b.cleanup());

describe('krasibeats-engine-start', () => {
  beforeEach(async () => {
    const dump = new DumpBuilder();
    dump.node({
      mediaClass: 'Audio/Source',
      name: BOX,
      description: 'Acme Box Analog Stereo',
      channels: ['FL', 'FR'],
    });
    await writeFile(
      b.file('dump.json'),
      JSON.stringify(dump.defaults({ source: BOX, sink: 'alsa_output.x' }).build()),
    );
    await b.fake('pw-dump', `cat '${b.file('dump.json')}'; echo asked >> '${b.file('pw-dump')}'`);
    await b.program(b.file('engine'), b.notes('engine-args'));
    b.env.KB_ENGINE_BIN = b.file('engine');
  });

  it('starts the engine through pw-jack with the devices of this PC', async () => {
    await b.fake('pw-jack', `echo "$1" > '${b.file('pw-jack')}'; exec "$@"`);
    await mkdir(b.t.configDir, { recursive: true });
    await writeFile(join(b.t.configDir, 'settings.json'), '{"audio":{"bufferSize":128}}');
    const { code, stderr } = await b.run(bin('krasibeats-engine-start'));
    expect({ code, stderr }).toEqual({ code: 0, stderr: expect.stringContaining('Acme Box') });
    expect(b.noted('pw-jack')).toEqual([b.env.KB_ENGINE_BIN]);
    expect(b.noted('engine-args')).toEqual([
      '--socket',
      join(b.t.runtimeDir, 'krasibeats', 'engine.sock'),
      '--config-dir',
      join(b.t.configDir, 'engine'),
      '--input-match',
      'Acme Box Analog Stereo:',
      '--block-size',
      '128',
    ]);
  });

  it('starts it directly where there is no pw-jack', async () => {
    expect((await b.run(bin('krasibeats-engine-start'))).code).toBe(0);
    expect(b.noted('engine-args')).toContain('Acme Box Analog Stereo:');
  });

  it('puts your own options last, so they win; the test driver needs no PipeWire', async () => {
    const own = ['--driver', 'virtual', '--socket', '/some where/x.sock'];
    expect((await b.run(bin('krasibeats-engine-start'), own)).code).toBe(0);
    expect(b.noted('engine-args').slice(-4)).toEqual(own);
    expect(b.noted('engine-args')).toContain('--block-size');
    expect(b.called('pw-dump')).toBe(false);
  });

  it('does not start the engine when its options could not be worked out', async () => {
    await b.fake(
      'node',
      '[ "$1" = -p ] && { echo true; exit; }; echo "No sound today" >&2; exit 3',
    );
    const { code, stderr } = await b.run(bin('krasibeats-engine-start'));
    expect({ code, stderr }).toEqual({ code: 3, stderr: 'No sound today\n' });
    expect(b.called('engine-args')).toBe(false);
  });

  it('says how to get the engine when a checkout has not built it', async () => {
    const root = await b.packagedCopy();
    await rm(join(root, 'engine'), { recursive: true });
    delete b.env.KB_ENGINE_BIN;
    const { code, stderr } = await b.run(join(root, 'bin', 'krasibeats-engine-start'));
    expect(code).toBe(1);
    expect(stderr).toMatch(/engine is missing.*scripts\/build-engine\.sh/s);
  });
});

describe('krasibeats-core-start', () => {
  it('becomes the core, hands your options on, and stops cleanly', async () => {
    const child = spawn(bin('krasibeats-core-start'), ['--engine', 'fake', '--port', '0'], {
      cwd: b.t.home,
      env: b.env,
      stdio: 'ignore',
    });
    const ended = new Promise((resolve) => child.on('close', resolve));
    try {
      const file = join(b.t.configDir, 'core.json');
      const text = await waitFor(() => (existsSync(file) ? readFile(file, 'utf8') : ''), {
        timeout: 15_000,
        what: 'core.json',
      });
      // The unit's main process is the core itself: systemd stops and watches the right one.
      expect(JSON.parse(text)).toMatchObject({ pid: child.pid });
    } finally {
      child.kill('SIGTERM');
    }
    expect(await ended).toBe(0);
  });
});

describe('the command line', () => {
  it('krasibeats with a word is kb, also through a link in another folder', async () => {
    const link = join(b.t.home, 'krasibeats');
    await symlink(bin('krasibeats'), link);
    const viaLink = await b.run(link, ['help']);
    expect(viaLink.code).toBe(0);
    expect(viaLink.stdout).toContain('krasibeats call <command>');
    expect(await b.run(bin('kb'), ['help'])).toEqual(viaLink);
    expect((await b.run(link, ['status'])).stderr).toMatch(/core is not running/);
    const { version } = JSON.parse(await readFile(join(REPO_DIR, 'package.json'), 'utf8'));
    expect((await b.run(link, ['--version'])).stdout).toBe(`${version}\n`);
  });

  it('a packaged copy needs no Node: its Electron does that', async () => {
    const root = await b.packagedCopy();
    const { code, stdout } = await b.run(join(root, 'bin', 'krasibeats'), ['help']);
    expect(code).toBe(0);
    expect(stdout).toContain('krasibeats call <command>');
    expect(b.noted('electron-env')).toEqual(['as node: 1']);
  });

  it('a checkout with an old Node and no Electron says what to run', async () => {
    const root = await b.packagedCopy();
    await rm(join(root, 'electron'), { recursive: true });
    await b.fake('node', 'echo false');
    const { code, stderr } = await b.run(join(root, 'bin', 'kb'), ['help']);
    expect(code).toBe(1);
    expect(stderr).toMatch(/npm ci/);
  });
});

describe('krasibeats opens the window', () => {
  let krasibeats: string;
  let root: string;

  beforeEach(async () => {
    root = await b.packagedCopy();
    krasibeats = join(root, 'bin', 'krasibeats');
    await b.fake(
      'systemctl',
      `echo "$*" >> '${b.file('systemctl')}'
[ "$2" != is-active ] || [ -e '${b.file('window-open')}' ]`,
    );
    await b.fake('systemd-run', b.notes('systemd-run'));
  });

  it('in a unit of its own, after the sound, so closing it stops no take', async () => {
    b.env.DISPLAY = ':7';
    b.env.XAUTHORITY = '/some where/auth';
    const { code, stderr } = await b.run(krasibeats);
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(b.noted('systemctl')).toContain(
      '--user start krasibeats-engine.service krasibeats-core.service',
    );
    const args = b.noted('systemd-run');
    expect(args.slice(0, 2)).toEqual(['--user', '--unit=krasibeats-screen']);
    expect(args).toContain('--setenv=DISPLAY=:7');
    expect(args).toContain('--setenv=XAUTHORITY=/some where/auth');
    // What this desktop does not have is not handed on as an empty text.
    expect(args.join('\n')).not.toMatch(/WAYLAND_DISPLAY/);
    expect(args.at(-1)).toBe(join(root, 'app', 'main.cjs'));
    expect(args).toContain(join(root, 'electron', 'electron'));
  });

  it('brings an open window forward instead of a second unit', async () => {
    await writeFile(b.file('window-open'), '');
    expect((await b.run(krasibeats, [], { ELECTRON_RUN_AS_NODE: '1' })).code).toBe(0);
    expect(b.called('systemd-run')).toBe(false);
    expect(b.noted('electron').at(-1)).toBe(join(root, 'app', 'main.cjs'));
    // Started from a terminal of an Electron program: still a window, not a Node.
    expect(b.noted('electron-env')).toEqual(['as node: no']);
  });

  it('opens although the sound did not start, and names the doctor', async () => {
    await b.fake('systemctl', '[ "$2" = show-environment ]');
    const { code, stderr } = await b.run(krasibeats);
    expect(code).toBe(0);
    expect(stderr).toMatch(/krasibeats doctor/);
    expect(b.called('systemd-run')).toBe(true);
  });

  it('without systemd it says how to start the sound and opens the window itself', async () => {
    await b.fake('systemctl', 'exit 1');
    const { code, stderr } = await b.run(krasibeats);
    expect(code).toBe(0);
    expect(stderr).toContain(join(root, 'bin', 'krasibeats-engine-start'));
    expect(stderr).toContain(join(root, 'bin', 'krasibeats-core-start'));
    expect(b.noted('electron').at(-1)).toBe(join(root, 'app', 'main.cjs'));
  });

  describe("the browser's own sandbox", () => {
    async function system(files: Record<string, string>): Promise<void> {
      for (const [file, text] of Object.entries(files)) {
        const full = join(b.t.root, 'sysroot', file);
        await mkdir(join(full, '..'), { recursive: true });
        await writeFile(full, `${text}\n`);
      }
    }
    const sandboxed = async () => {
      expect((await b.run(krasibeats)).code).toBe(0);
      return !b.noted('systemd-run').includes('--no-sandbox');
    };
    const RESTRICTED = { 'proc/sys/kernel/apparmor_restrict_unprivileged_userns': '1' };
    const profile = (allowed: string) => ({
      'etc/apparmor.d/krasibeats-app': `# made up\nprofile krasibeats-app ${allowed} flags=(unconfined) {\n  userns,\n}`,
    });

    it('is on where the system allows it', async () => {
      expect(await sandboxed()).toBe(true);
      await system({
        'proc/sys/kernel/apparmor_restrict_unprivileged_userns': '0',
        'proc/sys/kernel/unprivileged_userns_clone': '1',
        'proc/sys/user/max_user_namespaces': '47538',
      });
      expect(await sandboxed()).toBe(true);
    });

    it('is off on Ubuntu until a profile allows this very copy', async () => {
      await system(RESTRICTED);
      expect(await sandboxed()).toBe(false);
      await system(profile('/somewhere/else/electron/electron'));
      expect(await sandboxed()).toBe(false);
      await system(profile(`"${b.file('opt')}/*/electron/electron"`));
      expect(await sandboxed()).toBe(true);
      await system(profile(join(root, 'electron', 'electron')));
      expect(await sandboxed()).toBe(true);
    });

    it('is off where user namespaces are switched off', async () => {
      await system({ 'proc/sys/user/max_user_namespaces': '0' });
      expect(await sandboxed()).toBe(false);
      await system({
        'proc/sys/user/max_user_namespaces': '1000',
        'proc/sys/kernel/unprivileged_userns_clone': '0',
      });
      expect(await sandboxed()).toBe(false);
    });

    it("is on everywhere with root's helper, which the Debian package sets up", async () => {
      await system(RESTRICTED);
      const helper = join(root, 'electron', 'chrome-sandbox');
      await b.program(helper, '');
      expect(await sandboxed()).toBe(false);
      await chmod(helper, 0o4755);
      // Only root may own it: this one is the test's.
      expect(await sandboxed()).toBe(false);
      await b.fake('stat', 'echo 0');
      expect(await sandboxed()).toBe(true);
    });
  });
});

describe('what an installer fills in', () => {
  const ROOT = '/home/ada/my apps/krasibeats';
  const fill = async (file: string) =>
    (await readFile(join(REPO_DIR, 'share', file), 'utf8')).replaceAll('@ROOT@', ROOT);
  const command = (text: string, key: string) => {
    const file = new RegExp(`^${key}="${ROOT}/(.+)"$`, 'm').exec(text)?.[1];
    expect(existsSync(join(REPO_DIR, file!)), `${key} of\n${text}`).toBe(true);
    return file;
  };

  it('the units start the two programs, sound first, and are bound to no PC', async () => {
    const engine = await fill('units/krasibeats-engine.service.in');
    const core = await fill('units/krasibeats-core.service.in');
    expect(command(engine, 'ExecStart')).toBe('bin/krasibeats-engine-start');
    expect(command(core, 'ExecStart')).toBe('bin/krasibeats-core-start');
    expect(engine).toMatch(/^CPUWeight=1000$/m);
    for (const unit of [engine, core]) expect(unit).toMatch(/^Restart=on-failure$/m);
    // The core may start the engine again only because its own unit says which one that is.
    expect(core).toMatch(/^Environment=KB_ENGINE_UNIT=krasibeats-engine\.service$/m);
    expect(engine + core).not.toMatch(/@|%h|match|--/);
  });

  it('the desktop entry opens the window', async () => {
    const entry = await fill('krasibeats-app.desktop.in');
    expect(command(entry, 'Exec')).toBe('bin/krasibeats');
    expect(entry).toMatch(/^StartupWMClass=krasibeats-app$/m);
  });
});

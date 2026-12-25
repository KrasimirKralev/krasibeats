// scripts/install.sh and uninstall.sh in a throwaway home with a made-up systemctl: what they put
// where, going back, and that they leave alone what somebody else put there.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer } from '../core/src/server/http.ts';
import type { CoreServer } from '../core/src/server/http.ts';
import { ensureToken, readCoreInfo } from '../core/src/store/settings.ts';
import { startHarness } from '../core/test/core-harness.ts';
import type { Harness } from '../core/test/core-harness.ts';
import { waitFor } from '../core/test/helpers.ts';
import { ProgramBench } from '../core/test/program-bench.ts';
import { DumpBuilder } from '../core/test/pw-dump-builder.ts';
import { REPO_DIR } from '../core/test/spawn.ts';

const TOOLS =
  'basename cat cp cut df dirname du grep id ln ls mkdir mv readlink rm rmdir sed stat tail uname';

let b: ProgramBench;
let home: string;
let lib: string;
let units: string;
let entry: string;
let command: string;

/** An unpacked release of this version. */
async function release(version: string): Promise<string> {
  const dir = await b.packagedCopy(join(home, 'Downloads', `krasibeats-${version}-linux-x64`));
  const info = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as object;
  await writeFile(join(dir, 'package.json'), JSON.stringify({ ...info, version }, null, 2));
  await symlink('scripts/install.sh', join(dir, 'install.sh'));
  return dir;
}

const install = async (version: string, ...args: string[]) =>
  b.run(join(await release(version), 'install.sh'), args);
const installed = (script: string, ...args: string[]) =>
  b.run(join(lib, 'current', 'scripts', script), args);
const current = () => readlinkSync(join(lib, 'current'));
const systemd = () => (b.called('systemctl') ? b.noted('systemctl') : []);

async function put(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
}

/** Every file and link below a folder, for "nothing changed". */
function tree(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => join(e.parentPath, e.name))
    .sort();
}

beforeEach(async () => {
  b = await ProgramBench.create('install', TOOLS.split(' '));
  home = b.t.home;
  lib = join(home, '.local', 'lib', 'krasibeats');
  units = join(b.t.xdgConfigHome, 'systemd', 'user');
  entry = join(home, '.local', 'share', 'applications', 'krasibeats-app.desktop');
  command = join(home, '.local', 'bin', 'krasibeats');
  await b.fake(
    'systemctl',
    `echo "$*" >> '${b.file('systemctl')}'
[ "$2" != is-active ] || [ -e '${b.file('window-open')}' ]`,
  );
});

afterEach(() => b.cleanup());

describe('a first installation', () => {
  it('puts the program, the command, the menu entry and the units in place, all for one user', async () => {
    const { code, stdout, stderr } = await install('1.0.0');
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(current()).toBe('versions/1.0.0');
    expect(existsSync(join(lib, 'current', 'engine', 'krasibeats-engine'))).toBe(true);
    expect((await b.run(command, ['--version'])).stdout).toBe('1.0.0\n');
    expect(readFileSync(entry, 'utf8')).toContain(`Exec="${lib}/current/bin/krasibeats"`);
    for (const name of ['core', 'engine']) {
      const unit = readFileSync(join(units, `krasibeats-${name}.service`), 'utf8');
      expect(unit).toContain(`ExecStart="${lib}/current/bin/krasibeats-${name}-start"`);
      expect(unit).not.toContain('@ROOT@');
    }
    expect(existsSync(join(home, '.local/share/icons/hicolor/scalable/apps/krasibeats-app.svg')));
    expect(systemd()).toContain('--user daemon-reload');
    // It says what it did and how to undo it, with paths that work.
    expect(stdout).toContain('KrasiBeats 1.0.0');
    expect(stdout).toContain('~/.local/lib/krasibeats/current/scripts/uninstall.sh');
    expect(existsSync(join(lib, 'current', 'scripts', 'uninstall.sh'))).toBe(true);
    expect(stdout).not.toContain('--rollback');
  });

  it('starts nothing: the window does, and a sound engine at every login would keep the card busy', async () => {
    await install('1.0.0');
    expect(systemd().join('\n')).not.toMatch(/--user (start|enable|restart)/);
  });

  it('works without systemd for users and says what that means', async () => {
    await rm(join(b.path, 'systemctl'));
    const { code, stdout } = await install('1.0.0');
    expect(code).toBe(0);
    expect(stdout).toMatch(/no systemd/i);
    expect(stdout).not.toMatch(/Services/);
    expect(stdout).toContain('~/.local/lib/krasibeats/current/bin/krasibeats-engine-start');
    expect(stdout).toContain('~/.local/lib/krasibeats/current/bin/krasibeats-core-start');
    expect((await b.run(command, ['--version'])).stdout).toBe('1.0.0\n');
  });

  it('names a command that works now, also before ~/.local/bin is on the PATH', async () => {
    const { stdout } = await install('1.0.0');
    expect(stdout).toContain('or run: ~/.local/bin/krasibeats\n');
    expect(stdout).toMatch(/not on your PATH/);
    b.env.PATH = `${b.path}:${dirname(command)}`;
    const again = await install('1.0.0');
    expect(again.stdout).toContain('or run: krasibeats\n');
    expect(again.stdout).not.toMatch(/PATH/);
  });

  it('ends with what the computer still lacks, in the words of the doctor', async () => {
    const bare = await install('1.0.0');
    expect(bare.code).toBe(0);
    expect(bare.stdout).toContain('\nThis computer still lacks something KrasiBeats needs:\nFIX ');
    expect(bare.stdout).toMatch(/\nFIX {3}ffmpeg: missing/);
    // Nothing runs yet, and that is how it should be.
    expect(bare.stdout).not.toMatch(/FIX {3}(Core|Services)/);
    expect(bare.stdout).toMatch(/\nCheck it again with: ~\/\.local\/bin\/krasibeats doctor\n$/);

    const dump = new DumpBuilder();
    const node = { name: 'box', description: 'Acme Box', channels: ['FL', 'FR'] };
    dump.node({ ...node, mediaClass: 'Audio/Source' });
    dump.node({ ...node, mediaClass: 'Audio/Sink', name: 'box-out' });
    const list = dump.defaults({ source: 'box', sink: 'box-out' }).build();
    await writeFile(b.file('dump.json'), JSON.stringify(list));
    await b.fake('pw-dump', `cat '${b.file('dump.json')}'`);
    for (const name of ['pw-jack', 'ffmpeg']) await b.fake(name, '');
    const equipped = await install('1.0.0');
    expect(equipped.stdout).not.toMatch(/FIX|lacks/);
  });

  it('can be told again by the installed copy itself, which then copies nothing', async () => {
    await install('1.0.0');
    await rm(command);
    const { code } = await installed('install.sh');
    expect(code).toBe(0);
    expect(existsSync(command)).toBe(true);
    expect(current()).toBe('versions/1.0.0');
    expect(existsSync(join(lib, 'current', 'package.json'))).toBe(true);
  });

  it('refuses a copy that is not whole, another kind of computer, root and a full disk', async () => {
    const dir = await release('1.0.0');
    const refused = async (why: RegExp) => {
      const { code, stderr } = await b.run(join(dir, 'install.sh'));
      expect(code).toBe(1);
      expect(stderr).toMatch(why);
      expect(tree(lib)).toEqual([]);
      expect(existsSync(command)).toBe(false);
    };
    await b.fake('uname', 'echo aarch64');
    await refused(/64-bit Intel and AMD/);
    await b.fake('uname', 'echo x86_64');
    await b.fake('id', 'echo 0');
    await refused(/not as root/);
    await b.fake('id', 'echo 1000');
    await b.fake('df', 'echo Avail; echo 12');
    await refused(/room/);
    await b.fake('df', 'echo Avail; echo 99999999');
    await rm(join(dir, 'engine'), { recursive: true });
    await refused(/engine/);
  });
});

describe('an update', () => {
  it('adds a folder, moves the link, and starts a running sound again with the new version', async () => {
    await install('1.0.0');
    await rm(b.file('systemctl'));
    const { code, stdout } = await install('1.1.0');
    expect(code).toBe(0);
    expect(current()).toBe('versions/1.1.0');
    expect(readdirSync(join(lib, 'versions')).sort()).toEqual(['1.0.0', '1.1.0']);
    expect((await b.run(command, ['--version'])).stdout).toBe('1.1.0\n');
    expect(systemd()).toContain(
      '--user try-restart krasibeats-engine.service krasibeats-core.service',
    );
    expect(stdout).toMatch(/Go back .*current\/scripts\/install\.sh --rollback +\(to 1\.0\.0\)/);
  });

  it('--rollback goes back, and again forward', async () => {
    await install('1.0.0');
    await install('1.1.0');
    const back = await installed('install.sh', '--rollback');
    expect(back.code).toBe(0);
    expect(back.stdout).toContain('1.0.0');
    expect((await b.run(command, ['--version'])).stdout).toBe('1.0.0\n');
    expect((await installed('install.sh', '--rollback')).code).toBe(0);
    expect((await b.run(command, ['--version'])).stdout).toBe('1.1.0\n');
  });

  it('keeps the version before and drops older ones', async () => {
    for (const version of ['1.0.0', '1.1.0', '1.2.0']) await install(version);
    expect(readdirSync(join(lib, 'versions')).sort()).toEqual(['1.1.0', '1.2.0']);
    await installed('install.sh', '--rollback');
    expect(current()).toBe('versions/1.1.0');
  });

  it('the same version again repairs it and keeps the way back', async () => {
    await install('1.0.0');
    await install('1.1.0');
    await writeFile(join(lib, 'current', 'package.json'), 'broken');
    expect((await install('1.1.0')).code).toBe(0);
    expect((await b.run(command, ['--version'])).stdout).toBe('1.1.0\n');
    await installed('install.sh', '--rollback');
    expect(current()).toBe('versions/1.0.0');
  });

  it('asks to close a window that still runs the version before', async () => {
    await install('1.0.0');
    await writeFile(b.file('window-open'), '');
    expect((await install('1.1.0')).stdout).toMatch(/close it and open it again/);
  });

  it('says when there is nothing to go back to', async () => {
    await install('1.0.0');
    const { code, stderr } = await installed('install.sh', '--rollback');
    expect(code).toBe(1);
    expect(stderr).toMatch(/no earlier version/i);
    expect(current()).toBe('versions/1.0.0');
  });
});

describe('while a song plays or records', () => {
  let h: Harness;
  let server: CoreServer;

  beforeEach(async () => {
    await install('1.0.0');
    await install('1.1.0');
    h = await startHarness({}, true, b.t);
    server = await startServer({
      core: h.core,
      token: await ensureToken(b.t.configDir),
      port: 0,
      distDir: join(b.t.root, 'no-dist'),
      configDir: b.t.configDir,
    });
  });
  afterEach(async () => {
    await server.close();
    await h.core.close();
  });

  it('changes nothing and says to stop first', async () => {
    const dir = await release('1.2.0');
    await h.run('transport.play', { from: 0 });
    await rm(b.file('systemctl'));
    const before = tree(lib);
    for (const [file, args] of [
      [join(dir, 'install.sh'), []],
      [join(lib, 'current/scripts/install.sh'), ['--rollback']],
      [join(lib, 'current/scripts/uninstall.sh'), []],
    ] as [string, string[]][]) {
      const { code, stderr } = await b.run(file, args);
      expect(code).toBe(1);
      expect(stderr).toMatch(/playing.*stop/is);
    }
    expect(tree(lib)).toEqual(before);
    expect(systemd()).toEqual([]);
    await h.run('transport.stop');
    expect((await b.run(join(dir, 'install.sh'))).code).toBe(0);
    expect(current()).toBe('versions/1.2.0');
  });
});

describe('while a core runs', () => {
  const STILL = 'The version before still runs';
  let core: ChildProcess;
  let gone: Promise<unknown>;

  beforeEach(async () => {
    await install('1.0.0');
    const start = join(lib, 'current', 'bin', 'krasibeats-core-start');
    core = spawn(start, ['--engine', 'fake', '--port', '0'], { env: b.env, stdio: 'ignore' });
    gone = new Promise((resolve) => core.once('exit', resolve));
    await waitFor(() => readCoreInfo(b.t.configDir), { timeout: 15_000, what: 'core.json' });
  });
  afterEach(async () => {
    core.kill('SIGKILL');
    await gone;
  });

  it('that was started by hand, an update and the way back say how to end it', async () => {
    const line = `${STILL}: its core was started by hand. When you are done: kill ${core.pid}\n`;
    expect((await install('1.1.0')).stdout).toContain(line);
    expect((await installed('install.sh', '--rollback')).stdout).toContain(line);
    core.kill('SIGTERM');
    await gone;
    expect((await install('1.2.0')).stdout).not.toContain(STILL);
  });

  it('that was started by hand without systemd, both programs are to be ended first', async () => {
    await rm(join(b.path, 'systemctl'));
    const { stdout } = await install('1.1.0');
    expect(stdout).toMatch(/no systemd/i);
    expect(stdout).toContain(
      `${STILL}. When you are done, end its sound engine and its core (kill ${core.pid}),\n`,
    );
  });

  it('as a service, the new version runs after an update and nothing is said', async () => {
    // As the real one: the old core has ended when the command is over.
    await b.fake(
      'systemctl',
      `[ "$2" != try-restart ] || { kill ${core.pid}; while kill -0 ${core.pid}; do :; done; }
[ "$2" != is-active ]`,
    );
    const { stdout } = await install('1.1.0');
    expect(stdout).toContain('KrasiBeats 1.1.0 is installed');
    expect(stdout).not.toContain(STILL);
  });
});

describe('what somebody else put there', () => {
  it('a krasibeats command and menu entry of another program stay as they are', async () => {
    await put(command, '#!/bin/sh\necho another program\n');
    await chmod(command, 0o755);
    await put(entry, '[Desktop Entry]\nName=Another\nExec=/opt/another/run\n');
    const { code, stdout } = await install('1.0.0');
    expect(code).toBe(0);
    expect((await b.run(command)).stdout).toBe('another program\n');
    expect(readFileSync(entry, 'utf8')).toContain('/opt/another/run');
    // Each is named, with the path that works instead.
    expect(stdout).toContain('~/.local/bin/krasibeats belongs to another program');
    expect(stdout).toContain('krasibeats-app.desktop belongs to another program');
    expect(stdout).toContain('Run it with: ~/.local/lib/krasibeats/current/bin/krasibeats\n');
    expect(existsSync(join(units, 'krasibeats-core.service'))).toBe(true);

    expect((await installed('uninstall.sh')).code).toBe(0);
    expect((await b.run(command)).stdout).toBe('another program\n');
    expect(readFileSync(entry, 'utf8')).toContain('/opt/another/run');
  });

  it('a link of the same name that leads elsewhere stays too', async () => {
    await put(join(home, 'other'), '');
    await mkdir(dirname(command), { recursive: true });
    await symlink(join(home, 'other'), command);
    await install('1.0.0');
    await installed('uninstall.sh');
    expect(readlinkSync(command)).toBe(join(home, 'other'));
  });

  it('a folder of another program at our place is not used', async () => {
    await put(join(lib, 'notes.txt'), 'mine');
    const { code, stderr } = await install('1.0.0');
    expect(code).toBe(1);
    expect(stderr).toContain('~/.local/lib/krasibeats');
    expect(tree(lib)).toEqual([join(lib, 'notes.txt')]);
  });

  describe('the units and menu entry of the installer before this one', () => {
    const OLD_CORE = '[Service]\nExecStart=/usr/bin/node core/src/main.ts\n';
    const OLD_ENGINE = '[Service]\nExecStart=/usr/bin/pw-jack engine --output-match Box\n';
    const OLD_ENTRY = '[Desktop Entry]\nExec=/home/ada/src/krasibeats/bin/krasibeats-app\n';
    const text = (file: string) => readFileSync(file, 'utf8');

    beforeEach(async () => {
      await put(join(units, 'krasibeats-core.service'), OLD_CORE);
      await put(join(units, 'krasibeats-engine.service'), OLD_ENGINE);
      await put(entry, OLD_ENTRY);
      const { code, stdout } = await install('1.0.0');
      expect(code).toBe(0);
      expect(stdout).toMatch(/--rollback/);
    });

    it('are replaced, with the old text kept beside the new version', () => {
      const kept = join(lib, 'before-install');
      expect(text(join(kept, 'krasibeats-core.service'))).toBe(OLD_CORE);
      expect(text(join(kept, 'krasibeats-engine.service'))).toBe(OLD_ENGINE);
      expect(text(join(kept, 'krasibeats-app.desktop'))).toBe(OLD_ENTRY);
      expect(text(join(units, 'krasibeats-core.service'))).toContain('krasibeats-core-start');
      expect(text(entry)).toContain(`${lib}/current/bin/krasibeats`);
    });

    it('--rollback from the first version puts them back', async () => {
      const script = join(lib, 'versions', '1.0.0', 'scripts', 'install.sh');
      const { code, stdout } = await b.run(script, ['--rollback']);
      expect(code).toBe(0);
      expect(text(join(units, 'krasibeats-core.service'))).toBe(OLD_CORE);
      expect(text(join(units, 'krasibeats-engine.service'))).toBe(OLD_ENGINE);
      expect(text(entry)).toBe(OLD_ENTRY);
      expect(existsSync(join(lib, 'current'))).toBe(false);
      expect(existsSync(command)).toBe(false);
      expect(systemd()).toContain(
        '--user try-restart krasibeats-engine.service krasibeats-core.service',
      );
      // And the new version can be taken again from where it lies.
      expect(stdout).toContain('versions/1.0.0/scripts/install.sh');
      expect((await b.run(script)).code).toBe(0);
      expect(text(join(units, 'krasibeats-core.service'))).toContain('krasibeats-core-start');
      expect(text(join(lib, 'before-install', 'krasibeats-core.service'))).toBe(OLD_CORE);
    });

    it('a later update keeps the first text, and uninstalling brings it back', async () => {
      await install('1.1.0');
      expect(text(join(lib, 'before-install', 'krasibeats-core.service'))).toBe(OLD_CORE);
      expect((await installed('uninstall.sh')).code).toBe(0);
      expect(text(join(units, 'krasibeats-core.service'))).toBe(OLD_CORE);
      expect(text(entry)).toBe(OLD_ENTRY);
      expect(existsSync(lib)).toBe(false);
    });

    for (const [how, script, args] of [
      ['uninstalling', 'uninstall.sh', []],
      ['--rollback', 'install.sh', ['--rollback']],
    ] as const) {
      it(`${how} puts them back also where ours were deleted by hand`, async () => {
        await rm(units, { recursive: true });
        await rm(entry);
        const { code, stderr } = await installed(script, ...args);
        expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
        expect(text(join(units, 'krasibeats-core.service'))).toBe(OLD_CORE);
        expect(text(join(units, 'krasibeats-engine.service'))).toBe(OLD_ENGINE);
        expect(text(entry)).toBe(OLD_ENTRY);
        expect(existsSync(join(lib, 'before-install'))).toBe(false);
      });

      it(`${how} leaves one of ours that was changed by hand, and keeps the old text`, async () => {
        const unit = join(units, 'krasibeats-engine.service');
        const mine = '[Service]\nExecStart=/opt/mine --block-size 64\n';
        await writeFile(unit, mine);
        const { code, stdout } = await installed(script, ...args);
        expect(code).toBe(0);
        expect(text(unit)).toBe(mine);
        expect(text(join(lib, 'before-install', 'krasibeats-engine.service'))).toBe(OLD_ENGINE);
        expect(stdout).toContain('krasibeats-engine.service was changed by hand, so it stays');
        expect(stdout).toContain('~/.local/lib/krasibeats/before-install');
        expect(text(join(units, 'krasibeats-core.service'))).toBe(OLD_CORE);
        // A new installation takes the place again, and loses neither text.
        expect((await install('1.1.0')).code).toBe(0);
        expect(text(unit)).toContain('krasibeats-engine-start');
        const kept = readdirSync(join(lib, 'before-install')).map((name) =>
          text(join(lib, 'before-install', name)),
        );
        expect(kept).toEqual(expect.arrayContaining([OLD_ENGINE, mine]));
      });
    }

    it('uninstalling leaves alone whether the old ones start at every login', async () => {
      await rm(b.file('systemctl'));
      await installed('uninstall.sh');
      expect(systemd()).toContain('--user stop krasibeats-core.service krasibeats-engine.service');
      expect(systemd().join('\n')).not.toContain('disable');
    });
  });
});

describe('uninstalling', () => {
  it('takes away everything it put there and nothing of the user', async () => {
    await install('1.0.0');
    await install('1.1.0');
    await put(join(b.t.configDir, 'settings.json'), '{}');
    const windowFiles = join(b.t.xdgConfigHome, 'KrasiBeats');
    await put(join(windowFiles, 'Preferences'), '{}');
    await put(join(home, 'Music', 'KrasiBeats', 'Song', 'song.json'), '{}');
    await put(join(home, '.local', 'bin', 'other-tool'), '');
    const before = tree(home).filter((file) => file.includes('Downloads'));
    const { code, stdout, stderr } = await installed('uninstall.sh');
    expect({ code, stderr }).toEqual({ code: 0, stderr: '' });
    expect(tree(home)).toEqual(
      [
        ...before,
        join(home, 'Music', 'KrasiBeats', 'Song', 'song.json'),
        join(home, '.local', 'bin', 'other-tool'),
      ].sort(),
    );
    expect(existsSync(lib)).toBe(false);
    expect(readdirSync(units)).toEqual([]);
    expect(existsSync(join(b.t.configDir, 'settings.json'))).toBe(true);
    expect(systemd()).toContain(
      '--user disable --now krasibeats-core.service krasibeats-engine.service',
    );
    expect(stdout).toMatch(/songs.*settings/is);
    expect(existsSync(windowFiles)).toBe(true);
    expect(stdout).toContain(windowFiles.replace(home, '~'));
  });

  it('says so when there is nothing to remove', async () => {
    const dir = await release('1.0.0');
    const { code, stdout } = await b.run(join(dir, 'scripts', 'uninstall.sh'));
    expect(code).toBe(0);
    expect(stdout).toMatch(/not installed/);
  });
});

describe('from a checkout', () => {
  /** The files of a checkout that has been built, without the packaged engine and Electron. */
  async function checkout(): Promise<string> {
    const dir = await release('1.0.0');
    await writeFile(join(dir, 'engine', 'CMakeLists.txt'), 'project(made-up)\n');
    await mkdir(join(dir, 'build', 'engine-dist'), { recursive: true });
    await mkdir(join(dir, 'node_modules', 'electron', 'dist'), { recursive: true });
    for (const [from, to] of [
      ['engine/krasibeats-engine', 'build/engine-dist/krasibeats-engine'],
      ['electron/electron', 'node_modules/electron/dist/electron'],
    ] as const) {
      await writeFile(join(dir, to), await readFile(join(dir, from)), { mode: 0o755 });
      await rm(join(dir, from));
    }
    return dir;
  }

  it('runs from the checkout itself, so a change there is used at the next start', async () => {
    const dir = await checkout();
    const { code, stdout } = await b.run(join(dir, 'scripts', 'install.sh'));
    expect(code).toBe(0);
    expect(stdout).toContain('checkout');
    expect(current()).toBe('versions/checkout');
    expect(readlinkSync(join(lib, 'versions', 'checkout'))).toBe(dir);
    expect((await b.run(command, ['--version'])).stdout).toBe('1.0.0\n');
    // Uninstalling takes the link away, not the checkout.
    expect((await installed('uninstall.sh')).code).toBe(0);
    expect(existsSync(lib)).toBe(false);
    expect(existsSync(join(dir, 'package.json'))).toBe(true);
  });

  it('names every step that is still missing', async () => {
    const dir = await checkout();
    await rm(join(dir, 'build'), { recursive: true });
    await rm(join(dir, 'screen', 'dist'), { recursive: true });
    const { code, stderr } = await b.run(join(dir, 'scripts', 'install.sh'));
    expect(code).toBe(1);
    expect(stderr).toContain('scripts/build-engine.sh');
    expect(stderr).toContain('npm run screen:build');
    expect(existsSync(lib)).toBe(false);
  });

  it('is the way back from a release for as long as it is there', async () => {
    const dir = await checkout();
    await b.run(join(dir, 'scripts', 'install.sh'));
    await install('1.1.0');
    expect((await installed('install.sh', '--rollback')).code).toBe(0);
    expect(current()).toBe('versions/checkout');
    expect((await installed('install.sh', '--rollback')).code).toBe(0);
    expect(current()).toBe('versions/1.1.0');
    await rm(dir, { recursive: true });
    const { code, stderr } = await installed('install.sh', '--rollback');
    expect(code).toBe(1);
    expect(stderr).toMatch(/no earlier version/i);
    expect(current()).toBe('versions/1.1.0');
  });
});

describe('install-sandbox-profile.sh', () => {
  /** The profile as root would get it: a made-up pkexec puts it into the made-up /etc. */
  const profile = () => join(b.t.root, 'sysroot/etc/apparmor.d/krasibeats-app');
  const restricted = () =>
    put(join(b.t.root, 'sysroot/proc/sys/kernel/apparmor_restrict_unprivileged_userns'), '1\n');
  const windowIsSandboxed = async () => {
    await b.fake('systemd-run', b.notes('systemd-run'));
    expect((await b.run(join(lib, 'current/bin/krasibeats'))).code).toBe(0);
    return !b.noted('systemd-run').includes('--no-sandbox');
  };

  beforeEach(async () => {
    for (const tool of ['mktemp', 'sh']) await b.tool(tool);
    await mkdir(dirname(profile()), { recursive: true });
    await b.fake('pkexec', `cat "\${@: -1}" > '${profile()}'`);
  });

  it('lets the window use its sandbox on Ubuntu, also after an update', async () => {
    await restricted();
    await install('1.0.0');
    expect(await windowIsSandboxed()).toBe(false);
    expect((await installed('install-sandbox-profile.sh')).code).toBe(0);
    const text = readFileSync(profile(), 'utf8');
    expect(text).toContain(`profile krasibeats-app ${lib}/versions/*/electron/electron flags=`);
    expect(await windowIsSandboxed()).toBe(true);
    await install('1.1.0');
    expect(await windowIsSandboxed()).toBe(true);
  });

  it('asks for no password where there is nothing to do', async () => {
    await install('1.0.0');
    const { code, stdout } = await installed('install-sandbox-profile.sh');
    expect(code).toBe(0);
    expect(stdout).toMatch(/nothing to do/i);
    expect(existsSync(profile())).toBe(false);
  });
});

it('is what the packager packs', () => {
  const pack = readFileSync(join(REPO_DIR, 'scripts', 'package.sh'), 'utf8');
  for (const script of ['install.sh', 'uninstall.sh', 'install-sandbox-profile.sh']) {
    expect(pack).toContain(`scripts/${script}`);
    expect(existsSync(join(REPO_DIR, 'scripts', script))).toBe(true);
  }
});

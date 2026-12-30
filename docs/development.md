# Development

KrasiBeats is three programs: the sound engine (C++), the core (TypeScript, run by Node) and the
window (React in Electron). [Architecture](architecture.md) says how they talk. The rules for a
change are in [CONTRIBUTING.md](../CONTRIBUTING.md).

## What you need

- Linux on a 64-bit Intel or AMD computer.
- git, Node 24 or newer (`.nvmrc` says 24) and ffmpeg.
- For the engine: a C++20 compiler, CMake 3.22 or newer, Ninja, and the ALSA, JACK, font and X11
  headers.

**Debian and Ubuntu**

```bash
sudo apt install git ffmpeg pipewire pipewire-jack build-essential cmake ninja-build pkg-config \
  libasound2-dev libjack-jackd2-dev libfreetype-dev libfontconfig-dev libx11-dev libxext-dev \
  libxrandr-dev libxinerama-dev libxcursor-dev libxi-dev libxrender-dev libxcomposite-dev
```

This line installs no Node, because the package of your release can be older than 24. Check with
`node --version`. If you need a newer one, get Node 24 from
[nodejs.org](https://nodejs.org/en/download) or with a version manager such as nvm, which reads
`.nvmrc`.

**Fedora**

```bash
sudo dnf install git ffmpeg-free pipewire pipewire-jack-audio-connection-kit nodejs24 nodejs24-bin \
  nodejs24-npm nodejs24-npm-bin gcc-c++ cmake ninja-build pkgconf-pkg-config libatomic \
  alsa-lib-devel pipewire-jack-audio-connection-kit-devel freetype-devel fontconfig-devel \
  libX11-devel libXext-devel libXrandr-devel libXinerama-devel libXcursor-devel libXi-devel \
  libXrender-devel libXcomposite-devel
```

**Arch**

```bash
sudo pacman -S --needed git ffmpeg pipewire pipewire-jack nodejs-lts-krypton npm base-devel cmake \
  ninja alsa-lib freetype2 fontconfig libx11 libxext libxrandr libxinerama libxcursor libxi \
  libxrender libxcomposite
```

## Build from a checkout

```bash
git clone https://github.com/KrasimirKralev/krasibeats.git
cd krasibeats
npm ci
node node_modules/electron/install.js   # downloads Electron for the window
npm run screen:build                    # builds the window into screen/dist
scripts/build-engine.sh                 # builds the engine into build/engine-dist
```

The first engine build downloads Tracktion Engine and JUCE (about 250 MB) and takes a while. So does
the first one after a change of `engine/patches`. On Debian and Ubuntu,
`scripts/build-engine.sh --deps` installs the build packages first and asks for root.

## Run your build without touching your songs

A test run needs its own settings and song folders. Set them first, in every terminal you use:

```bash
export XDG_CONFIG_HOME="$HOME/kb-dev/config" KB_SONGS_DIR="$HOME/kb-dev/songs"
```

**Without the engine.** Enough for most work on the core and the window:

```bash
node core/src/main.ts --engine fake --port 0 &
KB_NO_UNITS=1 npm run app
```

**With the real engine on a virtual sound device.** No audio interface is touched:

```bash
RUN="$HOME/kb-dev/run"
mkdir -p "$RUN/krasibeats" && chmod 700 "$RUN"
build/engine-dist/krasibeats-engine --driver virtual \
  --socket "$RUN/krasibeats/engine.sock" --config-dir "$XDG_CONFIG_HOME/krasibeats/engine" &
XDG_RUNTIME_DIR="$RUN" node core/src/main.ts --port 0 &
KB_NO_UNITS=1 npm run app
```

- `KB_NO_UNITS=1` stops the window from starting an installed KrasiBeats.
- `--port 0` takes any free port, so an installed KrasiBeats keeps its own.
- Keep the separate `RUN` folder. An engine that starts replaces the socket file it finds.
- `node bin/kb.ts status` talks to this test core.
- Stop the background programs with `kill %1`, or `kill %1 %2` for both.

**On Ubuntu 23.10 and newer** `npm run app` can stop with "The SUID sandbox helper binary was found,
but is not configured correctly". Run `npm run app -- --no-sandbox`, or allow the sandbox once with
`scripts/install-sandbox-profile.sh`, which asks for root.

To play through your sound card, install your build with `scripts/install.sh`. It needs no root.
`scripts/uninstall.sh` takes it out again and keeps your songs and settings.

## Tests

| Command | What it proves | Needs |
| --- | --- | --- |
| `npm run typecheck` | The core, the window and the tests compile as strict TypeScript. | |
| `npm test` | Commands, the song model, undo, saving, the local server, the command line, the MCP server and the window's logic. | ffmpeg |
| `npm run test:screen` | The built window in a browser against a stand-in core: layout, keys, panels, contrast. | Google Chrome |
| `npm run test:acceptance` | The real window, core and engine on a virtual sound device, down to the samples in the files. | a built engine, `xvfb-run`, ffmpeg |
| `build/engine-dist/krasibeats-engine --selftest` | The engine's own tests: transport, recording, mixing, rendering. | a built engine |

The whole-program tests need to know where the engine is:

```bash
KB_ENGINE_BIN="$PWD/build/engine-dist/krasibeats-engine" npm run test:acceptance
```

One file at a time:

```bash
npx vitest run core/src/store/settings.test.ts
npm run test:screen -- csp.spec.ts
KB_ENGINE_BIN="$PWD/build/engine-dist/krasibeats-engine" npm run test:acceptance -- timesig.spec.ts
```

- Some engine and whole-program checks measure timing. Run them while the computer is not busy.
- `xvfb-run` is in `xvfb` (Debian, Ubuntu), `xorg-x11-server-Xvfb` (Fedora) and `xorg-server-xvfb`
  (Arch).
- `tests/agent/battery.ts` runs **real agent turns** on your Claude account.
  `node tests/agent/battery.ts --list` only lists the cases.
- `scripts/device-smoke.sh` opens your real audio interface. Run it by hand, never from a test.
- `tests/package/try-install.sh` installs a finished package in a clean container and uses it. It
  needs Docker.

## Add a command

One definition gives you the window's call, `krasibeats call`, the HTTP API and the agent's tool.
This example adds `marker.clear`, which removes every marker.

**1. Write the test**, `core/src/commands/marker-clear.test.ts`:

```ts
import { afterEach, beforeEach, expect, it } from 'vitest';
import { startHarness, type Harness } from '../../test/core-harness.ts';

let h: Harness;
beforeEach(async () => {
  h = await startHarness();
});
afterEach(() => h.close());

it('marker.clear removes every marker, and one undo brings them back', async () => {
  await h.run('marker.add', { beat: 0, name: 'VERSE' });
  await h.run('marker.add', { beat: 16, name: 'CHORUS' });

  expect(await h.run('marker.clear')).toEqual({ removed: 2 });
  expect(h.core.song.markers).toEqual([]);

  await h.run('undo');
  expect(h.core.song.markers.map((m) => m.name)).toEqual(['VERSE', 'CHORUS']);
});
```

Run it and watch it fail with `Unknown command marker.clear`:

```bash
npx vitest run core/src/commands/marker-clear.test.ts
```

**2. Define the command** in `core/src/commands/song-defs.ts`, next to the other marker commands:

```ts
  defineCommand({
    name: 'marker.clear',
    description: 'Remove every marker from the song.',
    args: obj({}),
    undo: 'yes',
    label: 'Clear markers',
    run: ({ song }) => {
      const removed = song.markers.length;
      song.markers = [];
      return { removed };
    },
  }),
```

- `description` is what agents read.
- `args` is checked before `run`. The building blocks are in `validate.ts`.
- `undo`: `'yes'` is one undo step, `'session'` is saved but never undone, `'none'` changes nothing
  in the song.
- `label` is the name of the step in the history.
- `run` gets a private copy of the song. Throw `UserError` with a plain sentence for anything the
  user can put right.
- `tool: false` keeps a command from agents.

**3. Add the row** to the table of its area in [api.md](api.md), one command to a row. A command
without its row fails `core/src/commands/reference.test.ts`.

```markdown
| `marker.clear` | `{}` | `{ removed }` | yes |
```

**4. Give it to the window.** In `screen/src/actions.ts`:

```ts
export function clearMarkers(): void {
  void run('marker.clear', {});
}
```

Call it from a button or a menu (the song menu is `screen/src/components/SongMenu.tsx`), teach the
stand-in core in `tests/screen/mock-core.ts` the command, and add a window test.

**5. Check everything:**

```bash
npm run typecheck
npm test
```

## CI and releases

`.github/workflows/ci.yml` runs on every push: the type check, the unit tests and the window tests.
On `main`, on pull requests, on tags and by hand it also builds the engine, runs the engine's
selftest and runs the whole-program tests.

`.github/workflows/release.yml` runs when you push a tag like `v1.2.3`:

1. Everything in `ci.yml`.
2. `scripts/package.sh` builds the `.deb`, the `.tar.xz` and `SHA256SUMS`.
3. Each package is installed and used in clean Ubuntu 24.04, Ubuntu 26.04, Debian 13, Fedora and
   Arch containers.
4. The files go to the release page, with notes taken from `CHANGELOG.md`.

For a release: set the version in `package.json`, add a `## <version>` section to `CHANGELOG.md` and
push the tag `v<version>`. The tag and the version must match. Running the workflow by hand does
everything except publishing.

To build the packages yourself, after the engine:

```bash
scripts/package.sh
```

The files are in `release/`. It needs `tar`, `xz` and, for the `.deb`, `dpkg-deb`. `--no-deb` leaves
the `.deb` out.

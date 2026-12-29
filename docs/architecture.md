# Architecture

How KrasiBeats is put together, and why. Commands and events are in [api.md](api.md), the rules the
code holds to in [design-decisions.md](design-decisions.md), the file on disk in
[song-format.md](song-format.md).

- [Three processes](#three-processes)
- [The life of an edit](#the-life-of-an-edit)
- [The life of a take](#the-life-of-a-take)
- [The life of an agent turn](#the-life-of-an-agent-turn)
- [Folder map](#folder-map)
- [Where files live](#where-files-live)

## Three processes

| Process | Job | Code |
| --- | --- | --- |
| **engine** | Sound only: plays, records, renders. C++20 on Tracktion Engine and JUCE. | `engine/` |
| **core** | Owns the song. Runs every command, keeps undo, saves, serves the API. TypeScript on Node. | `core/` |
| **window** | What you see. A React page served by the core, shown by Electron. | `screen/`, `app/` |

They are separate so that sound never depends on the window. Closing or crashing the window stops
neither the music nor a take. The engine and the core run as systemd user services; the window is a
program you can open and close.

The command line and the MCP server for agents are one more small program, `bin/kb.ts`. It talks to
the core like the window does.

```mermaid
flowchart LR
  screen["window: React page in Electron"]
  kb["kb: command line and MCP server"]
  agent["agent program<br/>Claude Code, or your own"]
  core["core: song, commands,<br/>undo, autosave"]
  engine["engine: play,<br/>record, render"]
  disk[("song folder:<br/>song.json, audio,<br/>versions, exports")]
  sound["PipeWire through JACK:<br/>your audio interface"]

  screen -->|"HTTP commands"| core
  core -->|"events"| screen
  kb -->|"HTTP commands"| core
  agent -->|"MCP on stdio"| kb
  core -.->|"starts a turn"| agent
  core <-->|"JSON lines on a Unix socket"| engine
  core <--> disk
  engine <--> disk
  engine <--> sound
```

Three rules follow from this picture:

- **One command table serves every caller.** The window, the command line and the agent go through
  the same list, so a rule written there holds for all of them.
- **The core owns the song and the engine mirrors it.** After every change the core sends the whole
  song to the engine, and again after a reconnect. The engine changes only what differs.
- **The core answers only this machine.** It listens on `127.0.0.1` and wants a token on every API
  request. See [Safety](agents.md#safety).

The sound device is a setting. The core lists the devices PipeWire knows and saves your choice.
Another output is taken by the running engine, without a pause; for another input or block size the
core starts the engine again. With no choice, it takes the desktop's default device.

## The life of an edit

You drag a clip, or an agent moves it.

1. The caller sends `POST /api/cmd` with a command name and its arguments, for example
   `clip.move`.
2. The core checks the arguments against the command table. Unknown commands and arguments are
   refused with a plain sentence.
3. Edits wait in one queue. The command runs on a **copy** of the song. If it fails, nothing changes.
   If it changes nothing, there is no undo step.
4. The core records an undo step, makes the copy the current song and raises the revision number.
5. It sends a `song` event to every window and gives the engine the new song.
6. It saves 300 ms after the last change, and at the latest 2 s after the first unsaved one. The file
   is written beside `song.json` and renamed over it, so a crash leaves the old file or the new one.
   At most once a minute a copy goes into `versions/`.

Arm, monitor, mute, solo, input, loop, click and count-in are saved too, but undo never changes them.

## The life of a take

1. You press record. The core checks that a track is armed, then writes a **journal**,
   `.recording.json`, that names the files this take will use.
2. Only then does it tell the engine to record. The engine writes WAV files into `audio/`, including
   the count-in before the start point (that part is hidden in the clip).
3. You press stop. The engine reports the files, and the core puts them into the song as one undo
   step. A take that overlaps an existing clip by at least half of the shorter one becomes another
   take of that clip; otherwise it is a new clip. With the loop on, every pass is one more take of
   the whole loop. Bars the player waited through in a take without a second pass do not cover an
   older recording: the take begins at its first note.
4. The core saves `song.json` and only then removes the journal.

If the computer or a process dies during a take, the journal is still there. At the next start the
core asks the engine whether it is still recording those files. If it is, the core takes the
recording over. If it is not, the core repairs the WAV headers and puts what is on disk into the
song. Drum pad hits are the exception: if the engine dies during a take, they are lost.

## The life of an agent turn

This is the agent in the window (press **Ctrl+K**).

1. Your message goes to the core as `agent.send`. The core opens one undo group for the turn and
   starts Claude Code, headless, with only the KrasiBeats tools. Built-in tools are off, and your own
   hooks, plugins and instruction files are not loaded.
2. Claude Code starts `kb mcp`, which offers the commands as tools. Each tool call is one command;
   you see it happen in the window.
3. All commands of the turn join **one undo step**, so one undo takes the whole reply back. If you
   edit something yourself during the turn, your edit keeps its own step.
4. The core sends the agent's words and tool calls to the window as `agent` events, and a `done` event
   at the end.

One turn runs at a time, and it is stopped after 10 minutes. The next message in the same
conversation resumes the same session; a restart of the core starts fresh.

## Folder map

| Folder | What is in it |
| --- | --- |
| `core/` | The core: commands, song model, store, server, agent, hearing, drum and bass writers, demo song |
| `screen/` | The window (React, built with Vite) |
| `app/` | The Electron shell and the icons |
| `engine/` | The C++ engine, its patches and the drum kit |
| `bin/` | `krasibeats` (start here), `kb` (command line and MCP server), the service start scripts |
| `scripts/` | Build, install, uninstall, package, and a check with a real interface |
| `share/` | Templates for the service and desktop files |
| `tests/` | `screen/` (window against a mock core), `acceptance/` (the whole program), `package/` (a finished package in a clean system), `agent/` (real agent turns) |
| `docs/` | These documents |

A checkout and an installed copy have the same shape, and every script finds its files from its own
place.

## Where files live

| What | Where |
| --- | --- |
| Songs | `~/Music/KrasiBeats/<Song>/`. Change it with `songsDir` in the settings, or the `KB_SONGS_DIR` variable. |
| Settings | `~/.config/krasibeats/settings.json` |
| Access token (mode 0600) | `~/.config/krasibeats/token`, new at each start of the core |
| Where the core listens | `~/.config/krasibeats/core.json` (port and process id) |
| Agent working folder | `~/.config/krasibeats/agent/` |
| Engine settings | `~/.config/krasibeats/engine/` |
| What reads the drums of a record | `~/.config/krasibeats/drum-reader/`, two files downloaded for the first one |
| Engine socket | `$XDG_RUNTIME_DIR/krasibeats/engine.sock` |
| Program, installed for you only | `~/.local/lib/krasibeats/versions/<version>/`, with `current` pointing at one |
| Program, from the `.deb` | `/opt/krasibeats/` |
| Services | `krasibeats-engine` and `krasibeats-core` (systemd user units) |
| Logs | `journalctl --user -u krasibeats-engine -u krasibeats-core` |

`~/.config` follows `XDG_CONFIG_HOME` when you set it. Updating adds a new version folder; settings
and songs are not touched, also not by the uninstaller.

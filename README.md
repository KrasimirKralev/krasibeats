<h1 align="center">KrasiBeats</h1>

<p align="center"><b>A music studio for Linux that you play and your AI agent can drive.</b></p>

<p align="center">
  <a href="https://github.com/KrasimirKralev/krasibeats/releases/latest"><img alt="latest release" src="https://img.shields.io/github/v/release/KrasimirKralev/krasibeats"></a>
  <a href="https://github.com/KrasimirKralev/krasibeats/actions/workflows/ci.yml"><img alt="tests" src="https://github.com/KrasimirKralev/krasibeats/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="licence: AGPL-3.0-or-later" src="https://img.shields.io/badge/licence-AGPL--3.0--or--later-blue"></a>
</p>

<p align="center">
  <img src="docs/media/window.png" width="960" alt="The KrasiBeats window: guitar, bass and drum tracks over a mixer, with the agent's pop-up open">
</p>

Plug in a guitar, press **F9**, play. KrasiBeats keeps every take, mixes with built-in effects, and
writes drums and a bass line to what you just recorded. Everything the window can do is also a plain
command, so you, your scripts and an AI agent work on the same song, and Ctrl+Z takes back what any
of them did.

## Install

**Ubuntu 24.04 or newer, Debian 13 or newer**

```bash
curl -LO https://github.com/KrasimirKralev/krasibeats/releases/download/v1.5.0/krasibeats_1.5.0_amd64.deb
sudo apt install ./krasibeats_1.5.0_amd64.deb
```

**Fedora, Arch and others, or without root**

```bash
curl -L https://github.com/KrasimirKralev/krasibeats/releases/download/v1.5.0/krasibeats-1.5.0-linux-x64.tar.xz | tar -xJ
krasibeats-1.5.0-linux-x64/install.sh
```

Then open **KrasiBeats** from your app menu and choose **OPEN THE DEMO SONG**. You need a 64-bit
Intel or AMD computer with PipeWire, which these distributions already use. `krasibeats doctor` checks
your set-up and says what to do about anything that is missing.

There is no account and no telemetry. Two things use the internet, each only when you use it: the agent
gets your words and what it reads in the song, never the recordings; and for the drums of a record its
link goes to YouTube, and the drum reader comes down once. To remove the program, run
`sudo apt remove krasibeats` or `~/.local/lib/krasibeats/current/scripts/uninstall.sh`; your songs stay.

## See the agent work

<p align="center">
  <img src="docs/media/agent.gif" width="960" alt="Typing 'drums for the guitar' into the agent's pop-up: a drum part appears under the guitar, and UNDO takes it away again">
</p>

Press **Ctrl+K** and say it in your own words: *"tighten the drums in bars 9 to 12"*, *"make the
second guitar quieter in the verse"*, *"write a bass line for the guitar"*. The agent uses the same
commands as the window. What it did stands in the song at once, and **UNDO** takes back the whole
turn in one step.

The pop-up uses [Claude Code](https://code.claude.com) with your own sign-in. Any other agent that speaks MCP can
do the same work; [Drive it from an agent or a script](docs/agents.md) has the configuration for
Claude Code, Codex, Gemini CLI, Cursor, VS Code and Zed. Everything else in the program works without
an agent.

## What you can do

| | |
| --- | --- |
| **Record** | Any audio interface or microphone. Count-in, click, loop recording with one take per pass, double tracking, a warning when a take clipped. A crash of the window never stops a take, and a crash of the sound engine leaves it on disk. |
| **Edit** | Split, trim, join, duplicate, fade and move clips on a grid, or import audio by dropping files on the song. Takes stay switchable. Undo reaches back over everything, and earlier versions of the song are kept. |
| **Mix** | Volume, pan, mute, solo and a reverb send on every track. Gate, EQ, compressor, delay, reverb and limiter in any order, on tracks, on the reverb bus and on the master. Groups hold tracks together: one fader, one mute, one solo, folded away when you need the room. A group can become one track that sounds the same. |
| **Write** | A drum grid with a sampled kit, and **MAKE DRUMS FROM THIS**, which writes a part to your accents. Paste a YouTube link: it listens to the record and writes its drums as hits that you can change. Press **BASS** on a recorded guitar: it reads the riff note by note and plays it an octave lower on a real bass; every note can be moved. |
| **Export** | MP3 and 24-bit WAV, as mixed or at streaming loudness, and one stem per track. |

## Drive it from a script

```bash
krasibeats call song.demo
krasibeats call export.mp3 '{"loudness":"streaming"}'
krasibeats call transport.play
```

All commands, their arguments and events are in the [command reference](docs/api.md). A song is one readable
[JSON file](docs/song-format.md) next to its recordings.

## What it is not

- It hosts no plug-ins (VST3, LV2, CLAP), has no amp simulation, and no instruments besides the drum
  kit and the bass.
- It records one mono input per track, on Linux with PipeWire, on 64-bit Intel and AMD computers.
- For orchestral scores, surround or film work, look at [Ardour](https://ardour.org) or
  [Qtractor](https://qtractor.org).

## Learn more

| | |
| --- | --- |
| [User guide](docs/user-guide.md) | From the first recording to the export, and every key |
| [Agents and scripts](docs/agents.md) | MCP, command line, HTTP |
| [Troubleshooting](docs/troubleshooting.md) | No sound, no input, crackles, the agent does not answer |
| [Architecture](docs/architecture.md) · [Design decisions](docs/design-decisions.md) | Three processes, and why |
| [Development](docs/development.md) · [Contributing](CONTRIBUTING.md) | Build it, test it, add a command |

## Is it tested?

Every change runs more than 2,800 automated tests: the song model and the commands, the window in a
real browser, and the whole program (the real window, core and sound engine on a virtual sound
device) down to the samples in the exported file. Each release is also installed and used in clean
Ubuntu, Debian, Fedora and Arch containers before it is published.

## Licence and thanks

KrasiBeats is free software under the [GNU AGPL 3.0 or later](LICENSE). The sound engine is built on
[Tracktion Engine](https://github.com/Tracktion/tracktion_engine) and [JUCE](https://juce.com); the drum kit
is Glen MacArthur's and Sebastian Moors' GMRockKit (GPL); the bass is
[Black And Blue Basses](https://github.com/sfzinstruments/karoryfer.black-and-blue-basses) by Karoryfer
Samples (CC0); the letters are [Inter](https://rsms.me/inter/). The drum reader that it downloads for
the drums of a record is [ADTOF](https://github.com/MZehren/ADTOF) by Mickaël Zehren, Marco Alunno and
Paolo Bientinesi (CC BY-NC-SA 4.0, not part of KrasiBeats); where its bars start it asks
[Beat This!](https://github.com/CPJKU/beat_this) by Francesco Foscarin, Jan Schlüter and Gerhard Widmer
(MIT, downloaded as well). How drummers fill a bar was measured on
the [Groove MIDI Dataset](https://magenta.tensorflow.org/datasets/groove) (Google LLC, CC BY 4.0) and
on [MDB Drums](https://github.com/CarlSouthall/MDBDrums) (CC BY-NC-SA 4.0). The notices of everything inside ship with each package in `THIRD-PARTY-NOTICES.txt`.

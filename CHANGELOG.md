# Changelog

What people can notice, newest first. Versions follow [semantic versioning](https://semver.org).

## 1.0.0 (2026-12-25)

The first public release.

**Recording**

- Any audio interface or microphone on PipeWire; the AUDIO panel lists them, follows one that is
  plugged in later and says which input is which.
- Count-in, click, recording over a loop with one take per pass, and overdubs that line up with what
  you heard.
- A take survives a crash: the window can go away while you play, and a sound engine that stops leaves
  what was recorded on disk.

**Editing**

- Move, trim, split, join, duplicate, fade, nudge and normalize clips, with a grid or without.
- Choose and remove takes; double a track; copy whole time ranges.
- Drop sound files on the song to import them.
- Markers, a loop, tap tempo, and keys for everything (press **?**).
- Undo reaches back over every edit, and the song keeps earlier versions to go back to.

**Drums and bass**

- A drum grid with a sampled kit, velocities, pads over MIDI and quantize.
- **MAKE DRUMS FROM THIS** and **MAKE BASS FROM THIS** write a part to a recorded guitar.
- **CHECK SYNC** measures how two recordings of the same riff fit together and can line them up.

**Mixing and export**

- Volume, pan, mute, solo, a reverb bus, and gate, EQ, compressor, delay, reverb and limiter in any
  order.
- MP3 and 24-bit WAV as mixed or at streaming loudness, and one stem per track.

**Agents and scripts**

- A pop-up in the window (Ctrl+K) that works with your own Claude Code sign-in, on Sonnet or Opus.
- An MCP server (`krasibeats mcp`), a command line (`krasibeats call …`) and HTTP, all with the
  commands of the window.

**Installing**

- A package for Ubuntu 24.04 and newer and Debian 13 and newer, and an archive with an installer that
  needs no root for other distributions.
- `krasibeats doctor` checks the set-up and says how to repair it.

What it does not do is listed under
[known limits](docs/design-decisions.md#known-limits).

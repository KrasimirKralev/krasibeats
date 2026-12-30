# Drive KrasiBeats from any agent or script

Almost everything the window does is a **command** with a name and JSON arguments. You can send
commands four ways:

| Way | For |
| --- | --- |
| [The agent in the window](#the-agent-in-the-window) | Asking in plain words while you work |
| [The MCP server](#the-mcp-server) | Claude Code, Codex, Gemini, Cursor, VS Code, Zed and other agents |
| [The command line](#the-command-line) | You and your scripts |
| [The HTTP API](#the-http-api-and-events) | Programs, with live events |

The full list of commands is in [api.md](api.md). Read [Safety](#safety) before you give an agent
access.

**KrasiBeats must be running** for all of them. Open the window once; the core keeps running after
you close it. Check with:

```bash
krasibeats status
```

```text
KrasiBeats core: running (pid 1053020, http://127.0.0.1:39711)
Sound engine: connected (virtual), device ok, 48000 Hz
Input: Virtual input
Output: Virtual output
Song: My Riff (rev 2, 3 tracks)
Folder: /home/you/Music/KrasiBeats/My Riff
```

(The outputs on this page come from a test core with a virtual sound device, with the folder names
changed. On your computer the sound engine line names your own setup.)

## The agent in the window

Press **Ctrl+K**, type what you want, press Enter. For example: "write drums that follow the
guitar", "make the chorus vocals louder", "tighten bars 25 to 27 on the second guitar". The buttons
above the text box send ready sentences.

**What it needs**

- [Claude Code](https://code.claude.com/docs/en/overview) installed and signed in. Its use counts
  against your Claude account.
- An internet connection. Recording and editing work without one.
- It uses the Sonnet model. You can pick Opus instead in the agent window.

If it cannot run, the agent window says why. See
[The agent does not answer](troubleshooting.md#the-agent-does-not-answer).

**How a reply works**

- It reads the song, then changes it with commands. You see each change as it happens.
- What you have selected in the window goes along with your message.
- **One reply is one undo step.** Press **Undo** under the reply, or Ctrl+Z. If you edit something
  yourself while it works, your edit keeps its own step.
- **Play it** plays from the first place it changed.
- **Stop** ends a reply. A reply is also stopped after 10 minutes, and when you open another song.

**What it may not do**

- It has the KrasiBeats commands only: no shell, no web. Your own Claude Code hooks, plugins and
  instruction files are not loaded.
- Of your other files it can only bring in a sound file, by its full path, with the import command.
- It cannot open or start a song, press record, or undo.
- It cannot stop a take. Only you do that.
- It cannot hear. It measures your recordings and says what it measured.
- It can remove clips and tracks, or go back to an earlier version of the song, when you ask. Undo
  takes that back, and no command deletes a recording file.

## The MCP server

`krasibeats mcp` is an [MCP](https://modelcontextprotocol.io) server on standard input and output.
Each command is one tool, with `.` written as `_` (`track.add` is `track_add`), plus `song_summary`,
which gives the song as short text with every id. Commands for opening songs, recording, undo and
devices are not offered.

**Give the full path.** Agents often start with a short `PATH`. Find yours with
`command -v krasibeats`. The examples use the path of an install for one user; from the `.deb` it is
`/usr/bin/krasibeats`. Replace `/home/you` with your own home folder.

The server knows that an agent is calling. Your agent's changes are **one undo step per call**, not
one per reply, and it cannot stop a take you are recording.

### Claude Code

```bash
claude mcp add --scope user krasibeats -- "$(command -v krasibeats)" mcp
```

Or in a project, the file `.mcp.json`:

```json
{
  "mcpServers": {
    "krasibeats": {
      "type": "stdio",
      "command": "/home/you/.local/lib/krasibeats/current/bin/krasibeats",
      "args": ["mcp"]
    }
  }
}
```

### Codex CLI

```bash
codex mcp add krasibeats -- "$(command -v krasibeats)" mcp
```

Or add to `~/.codex/config.toml`:

```toml
[mcp_servers.krasibeats]
command = "/home/you/.local/lib/krasibeats/current/bin/krasibeats"
args = ["mcp"]
```

### Gemini CLI

In `~/.gemini/settings.json` (or `.gemini/settings.json` in a project):

```json
{
  "mcpServers": {
    "krasibeats": {
      "command": "/home/you/.local/lib/krasibeats/current/bin/krasibeats",
      "args": ["mcp"]
    }
  }
}
```

Gemini CLI connects to local servers only in folders you trust.

### Cursor

In `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "krasibeats": {
      "type": "stdio",
      "command": "/home/you/.local/lib/krasibeats/current/bin/krasibeats",
      "args": ["mcp"]
    }
  }
}
```

### VS Code

In `~/.copilot/mcp-config.json`:

```json
{
  "mcpServers": {
    "krasibeats": {
      "type": "stdio",
      "command": "/home/you/.local/lib/krasibeats/current/bin/krasibeats",
      "args": ["mcp"],
      "tools": ["*"]
    }
  }
}
```

VS Code versions that use `.vscode/mcp.json` take the same `command` and `args` under the key
`servers` instead of `mcpServers`, without `tools`.

### Zed

In your settings file (command palette: `zed: open settings file`):

```json
{
  "context_servers": {
    "krasibeats": {
      "command": "/home/you/.local/lib/krasibeats/current/bin/krasibeats",
      "args": ["mcp"]
    }
  }
}
```

### Any other MCP client

Point it at a local (stdio) server: command the full path of `krasibeats`, argument `mcp`. There is
no address or key to fill in: the server finds the running core and its token by itself.

A good first request: "Read the song with song_summary and tell me what is in it."

## The command line

```bash
krasibeats call <command> '<json arguments>'
```

It prints the result as JSON. Arguments can be left out when there are none. With `-` instead of the
JSON, it reads it from standard input. A refused command prints `Error: …` and ends with code 1.

```bash
krasibeats call song.setTempo '{"bpm": 900}'
```

```text
Error: args.bpm must be between 40 and 300
```

```bash
echo '{"bpm": 100}' | krasibeats call song.setTempo -
```

Positions are **beats** (quarter notes) from the start. In 4/4, bar 5 starts at beat 16.

### Worked examples

The examples use a short song with two guitar tracks and a drum track. The second guitar plays a
little late in bars 5 and 6. They need `jq`, a small tool for reading JSON (install it with your
package manager). First look up the ids:

```bash
krasibeats call song.get | jq -r '.song.tracks[] | "\(.id)  \(.name)  \(.kind)  clips: \(.clips | length)"'
```

```text
trk-207bdd92fd  GUITAR  audio  clips: 1
trk-b4d17f278a  GUITAR 2  audio  clips: 1
trk-e21665fb2f  DRUMS  drums  clips: 0
```

```bash
G=$(krasibeats call song.get | jq -r '.song.tracks[] | select(.name=="GUITAR").id')
G2=$(krasibeats call song.get | jq -r '.song.tracks[] | select(.name=="GUITAR 2").id')
```

#### 1. Write drums for a guitar track

```bash
krasibeats call drums.fromTrack "{\"sourceTrackId\": \"$G\"}"
```

```json
{
  "trackId": "trk-e21665fb2f",
  "clipId": "clip-4261131ff6",
  "notes": 128,
  "summary": "Drums for bars 1-8 after GUITAR (follow): 128 hits."
}
```

It listens to the guitar, puts the kick on its accents and rests where it rests. Try
`"style": "half-time"` or `"driving"`, or `"intensity": 3`.

#### 2. Write a bass line for the same guitar

```bash
krasibeats call bass.fromTrack "{\"sourceTrackId\": \"$G\"}"
```

```json
{
  "trackId": "trk-7c37359f1b",
  "clipId": "clip-d532da7fdc",
  "file": "audio/bass-20260112-193030.wav",
  "notes": 52,
  "summary": "Bass for bars 1-8 after GUITAR (bassist, both): 52 notes C1 to E1, at the level of GUITAR (clip gain -8 dB)."
}
```

It reads the riff note by note and plays it an octave lower on a recorded bass. `"style": "riff"` keeps
to your notes, `"roots"` holds one note on each chord; `"sound": "dirt"` is the same bass through a
driven amp. Called again for the same bars, it adds a take to the clip, unless nothing has changed.

To change single notes, read them, edit the list and send it back:

```bash
B=$(krasibeats call song.get | jq -r '.song.tracks[] | select(.name=="BASS").clips[0].id')
krasibeats call bass.notes "{\"clipId\": \"$B\"}" |
  jq --arg c "$B" '{clipId: $c, notes: (.notes | .[0].midi += 12)}' |
  krasibeats call bass.write -
```

#### 3. Write the drums of a record

```bash
krasibeats call drums.fromRecord '{"link": "https://youtu.be/VIDEO"}'
```

```json
{
  "trackId": "trk-5f0c1b7a2e",
  "clipId": "clip-90ab3d17c4",
  "title": "The Example Band - First Song",
  "notes": 1184,
  "bars": 96,
  "bpm": 112,
  "sure": 0.91,
  "start": 2.14,
  "summary": "The drums of The Example Band - First Song: 1184 hits in bars 1-96. The record runs at 112 bpm, the song stays at 100. Its first bar with drums starts at 0:02."
}
```

A song of four minutes takes about ten seconds. `"path"` reads a sound file instead of a link.
Were the bars counted wrong, call it again with `"instead"` and the clip, and with `"bpm"` (half or
twice the tempo) or `"shift": 1` (the bar starts one beat later). That takes a second, because the hits
are still known:

```bash
krasibeats call drums.fromRecord \
  '{"link": "https://youtu.be/VIDEO", "instead": "clip-90ab3d17c4", "bpm": 56}'
```

#### 4. Tighten bars 5 and 6

Cut those bars out as their own clip, measure it against the first guitar, then move it.

```bash
krasibeats call range.split "{\"trackIds\": [\"$G2\"], \"start\": 16, \"end\": 24}"
C=$(krasibeats call song.get | jq -r --arg t "$G2" '.song.tracks[] | select(.id==$t).clips[] | select(.start==16).id')
krasibeats call sync.check "{\"clipIds\": [\"$C\"], \"reference\": \"$G\"}" | jq -r .text
```

```text
Sync against GUITAR (its audio), searched up to ±200 ms either way.
+ = late. In sync below 10 ms; "cannot tell" below confidence 0.5; drifts when its start and end differ by 20 ms or more.
GUITAR 2 / GUITAR 2 take (bars 5-7): 34.9 ms late (confidence 1.00, drift +1.5 ms, uncertain)
```

```bash
krasibeats call sync.fix "{\"clipIds\": [\"$C\"], \"reference\": \"$G\"}"
```

```json
{
  "moved": [
    {
      "clipId": "clip-3f4c1f99f6",
      "ms": -34.9
    }
  ],
  "skipped": []
}
```

`sync.fix` moves a clip only against another audio track. Against the click or the drum track it
moves nothing, because that reading is too rough; `sync.check` still shows it. Undo brings the clip
back.

#### 5. Mix the two guitars and mark the chorus

```bash
krasibeats call track.setPan "{\"trackId\": \"$G\", \"pan\": -0.6}"
krasibeats call track.setPan "{\"trackId\": \"$G2\", \"pan\": 0.6}"
krasibeats call track.setVolume "{\"trackId\": \"$G2\", \"db\": -4}"
krasibeats call track.setSend "{\"trackId\": \"$G\", \"db\": -18}"
E=$(krasibeats call effect.add "{\"target\": \"$G\", \"type\": \"compressor\"}" | jq -r .effectId)
krasibeats call effect.set "{\"target\": \"$G\", \"effectId\": \"$E\", \"params\": {\"threshold\": -24, \"ratio\": 3}}"
krasibeats call marker.add '{"beat": 16, "name": "CHORUS"}'
krasibeats call loop.set '{"on": true, "start": 16, "end": 32}'
```

Each of these prints `{}` or the new id. What is in the undo history now:

```bash
krasibeats call history | jq -r '.undo[].label'
```

```text
Write drums
Write bass
Split selection
Sync clip
Change pan
Change pan
Change volume
Change reverb send
Add compressor
Change effect
Add marker
```

`krasibeats call undo` takes the last one back and `krasibeats call redo` brings it again. The loop
is not in the list: it is a switch, not an edit.

#### 6. Put the two guitars in a group, or make one track of them

```bash
GROUP=$(krasibeats call group.create "{\"trackIds\": [\"$G\", \"$G2\"]}" | jq -r .groupId)
krasibeats call group.setVolume "{\"groupId\": \"$GROUP\", \"db\": -2}"
```

The group is called `GUITAR`, the word that both names begin with. The second command brings its
louder fader to -2 dB, the other one keeps its distance, and it prints `{"db": -2}`. `group.mute` and
`group.solo` act on both tracks too.

To make one track of the two:

```bash
krasibeats call track.consolidate "{\"trackIds\": [\"$G\", \"$G2\"]}"
```

```json
{
  "trackId": "trk-411cd59f5d",
  "how": "recording",
  "reverbInside": true
}
```

The song sounds as before. `how` says that the engine recorded the two into one file, because their
faders and effects are not the same. The reverb is in it, because they sent different amounts to it.
`krasibeats call undo` brings both tracks back, and the recordings never went away.

#### 7. Export the mix and the stems

```bash
krasibeats call export.mp3
krasibeats call export.mp3 '{"start": 16, "end": 32}'
```

Each writes a 320 kb/s MP3 into the song's `exports/` folder and prints its path, its loudness
(`lufs`) and its peak (`peakDb`):

```json
{
  "file": "/home/you/Music/KrasiBeats/My Riff/exports/My Riff-20261224-151526.mp3",
  "lufs": -11.4,
  "peakDb": -10.5
}
```

With `'{"loudness": "streaming"}'` the file is set to -14 LUFS for streaming sites. `export.wav`
takes the same arguments and writes a 24-bit WAV. For one WAV file per track, to mix somewhere else:

```bash
krasibeats call export.stems
```

To bring a sound file into the song, give `audio.import` its full path:

```bash
krasibeats call audio.import '{"paths": ["/home/you/Downloads/riff.wav"]}'
```

## The HTTP API and events

The window itself uses this API. It is on `127.0.0.1` only; the port is in
`~/.config/krasibeats/core.json` and the token in `~/.config/krasibeats/token`.

In `bash`, this sends the token without ever putting it on a command line:

```bash
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/krasibeats"
PORT=$(jq .port "$CONFIG/core.json")
auth() { printf 'Authorization: Bearer %s' "$(cat "$CONFIG/token")"; }
```

One command:

```bash
curl -sS -H @<(auth) "http://127.0.0.1:$PORT/api/cmd" \
  -d '{"name": "marker.add", "args": {"beat": 16, "name": "CHORUS"}}'
```

```json
{"ok":true,"result":{"markerId":"mark-eb4efaef82"},"rev":2}
```

A refused command answers 400 with `{"ok":false,"error":"…"}`. A missing or wrong token answers 401.
A `Host` header other than `127.0.0.1:<port>` or `localhost:<port>` answers 403.

**Events** come as server-sent events:

```bash
curl -sN -H @<(auth) "http://127.0.0.1:$PORT/api/events"
```

The first two messages are `hello` (the engine) and `song` (the whole song). After that: `song` on
every change, `transport` and `meters` while things move, `saved`, `engine`, `agent`, `recording` and
`recorded`. Their fields are in [api.md](api.md#events-sse-get-apieventsttoken). Press Ctrl+C to stop.

A program that acts for an agent should send the header `X-KB-Group: <any name>`. KrasiBeats then
refuses to let it stop your take, and answers about what it heard are short text. The token changes
every time the core starts, so read the file each time.

## Safety

- **Local only.** The core listens on `127.0.0.1` and checks the host name, so other machines and web
  pages cannot use it.
- **One token.** It is in a file only you can read and is new at each start. Do not put it on a
  command line, in a log or in an issue.
- **The agent in the window** has the KrasiBeats commands and nothing else. One of them, the import,
  reads a sound file from any path you can read.
- **No agent connected through MCP can stop a take.** The tool server marks every caller as an agent.
- **Your own agent** may also have a shell. With a shell it can do anything you can do, including
  every command here: recording, stopping a take, opening songs, undo. Give it only what you would
  give a person at your keyboard.
- **Sound can start.** Agents can press play. Turn your monitors down when you let one work for the
  first time.
- **Recordings stay.** No command deletes a recording file. Removed clips and tracks come back with
  undo, while KrasiBeats keeps running.
- **Agents cannot hear.** Listen to the result yourself.

To report a security problem, see [SECURITY.md](../SECURITY.md).

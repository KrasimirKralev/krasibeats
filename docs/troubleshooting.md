# Troubleshooting

## First, run the doctor

Open a terminal and type:

```bash
krasibeats doctor
```

It checks the sound server, the engine and the core, your input and output, ffmpeg, yt-dlp, the songs
folder, the agent program and the window. For each problem it says what is wrong and what to do. It also
works when the rest of KrasiBeats does not.

A shorter look at a running KrasiBeats is `krasibeats status`:

```text
KrasiBeats core: running (pid 1277894, http://127.0.0.1:35195)
Sound engine: connected (virtual), device ok, 48000 Hz
Input: Virtual input
Output: Virtual output
Song: New Song (rev 1, 3 tracks)
Folder: /home/you/Music/KrasiBeats/New Song
```

(This one comes from a test computer with a virtual sound device.) `not connected` or
`no audio device` on the second line, or `(not connected)` after the input or the output, points at
the sound sections below.

Then find your problem:

- [There is no sound](#there-is-no-sound)
- [Nothing comes in, or nothing is recorded](#nothing-comes-in-or-nothing-is-recorded)
- [Crackles, clicks or dropouts](#crackles-clicks-or-dropouts)
- [The wrong device is used](#the-wrong-device-is-used)
- [The window does not open](#the-window-does-not-open)
- [The agent does not answer](#the-agent-does-not-answer)
- [An export or an import fails](#an-export-or-an-import-fails)
- [The drums of a link are not written](#the-drums-of-a-link-are-not-written)
- [The computer or KrasiBeats stopped during a take](#the-computer-or-krasibeats-stopped-during-a-take)
- [A song is damaged, or you want an earlier version](#a-song-is-damaged-or-you-want-an-earlier-version)
- [The settings are gone](#the-settings-are-gone)

## There is no sound

1. Look at **OUT** in the status bar at the bottom of the window. It names the output that KrasiBeats
   plays through. When it is red, that output is not connected: connect it, or click **OUT** and
   choose another one.
2. Look at the **MASTER** fader, and at the **M** (mute) and **S** (solo) buttons of the tracks.
3. Check the volume of your computer and of your interface or speakers. With **AUTOMATIC**, KrasiBeats
   takes the output of your desktop's sound settings. After you have changed it there, click **OUT**
   and **AUTOMATIC** once more.
4. A "Sound engine offline" banner means the engine stopped. It starts again by itself. If the banner
   stays, start both parts again and read what they say:

```bash
systemctl --user restart krasibeats-engine krasibeats-core
journalctl --user -u krasibeats-engine -u krasibeats-core
```

To hear yourself while you play, press **MON** on the track. The direct monitor switch of your
interface does the same with no delay.

## Nothing comes in, or nothing is recorded

1. Play and watch the **IN 1** and **IN 2** meters at the top. They are the first two inputs of your
   device.
2. If they stay dark, turn up the gain knob of your interface and check the cable. A condenser
   microphone also needs phantom power (48 V).
3. Check the input box on the track: **IN 1** or **IN 2**, not **NO INPUT**.
4. Press the round button on the track to arm it. While **REC** says **NOTHING TO RECORD**, no track
   is armed.
5. Check that the input is not muted in your desktop's sound settings.
6. Still dark: you may be on [the wrong device](#the-wrong-device-is-used).

## Crackles, clicks or dropouts

1. **Raise the block size.** Stop playback. Click **IN** in the status bar, pick 512 and
   press **USE THIS**. A bigger block is safer and adds delay. The sound stops for about two seconds
   while it changes. From a terminal:

```bash
krasibeats call audio.setDevices '{"bufferSize": 512}'
```

2. Close programs that use much processor time: video calls, games, big builds.
3. On a laptop, plug in the power.
4. Plug a USB interface straight into the computer, not into a hub.

## The wrong device is used

For another output, click **OUT** in the status bar and choose it. For another input, click **IN**,
choose it and press **USE THIS**. **AUTOMATIC** means the default device of your desktop.

From a terminal, list the devices, then choose one by its `id`:

```bash
krasibeats call audio.devices
krasibeats call audio.setDevices '{"input": "alsa_input.usb-Acme_Duo-00.pro-input-0"}'
krasibeats call audio.setDevices '{"input": null}'
krasibeats call audio.setDevices '{"output": "alsa_output.usb-Acme_Duo-00.pro-output-0"}'
```

`null` goes back to automatic. Stop playback and recording before you change the input. Another
output is taken at once, also while the song plays.

- A device that you chose and then unplugged is waited for. KrasiBeats does not switch to another one
  by itself. Plug it in again, or choose another.
- Two interfaces of the same model have the same name, and KrasiBeats cannot tell them apart. Unplug
  one of them.
- Bluetooth headsets add a long delay. Use a wired connection to record.

## The window does not open

1. Start it from a terminal and read what it says:

```bash
krasibeats
```

2. It may be open already, behind other windows or on another workspace. Starting it again brings it
   to the front.
3. The window says "KrasiBeats could not reach its sound": close it and open it again. If that does
   not help, run `krasibeats doctor`, or read the log and start the core again:

```bash
journalctl --user -u krasibeats-core
systemctl --user restart krasibeats-core
```

4. On a computer without systemd, `krasibeats` prints two programs that you start yourself, in two
   terminals.

## The agent does not answer

The agent needs [Claude Code](https://code.claude.com/docs/en/overview), installed and signed in, and
an internet connection. Everything else in KrasiBeats works without it. The agent window says what is
wrong:

| It says                                               | Do this                                               |
| ----------------------------------------------------- | ----------------------------------------------------- |
| Claude Code was not found, or is not on this computer | Install it. If it is installed, set its path (below). |
| Claude is not signed in for the studio                | Run `claude` in a terminal and sign in.               |
| The account has reached its usage limit               | Wait until the limit resets.                          |
| The account has no credit left                        | Add credit to that account.                           |
| Claude could not be reached                           | Check the internet connection.                        |
| Claude is busy right now                              | Try again in a minute.                                |
| The agent is still answering the last message         | Wait, or press **Stop**.                              |
| The agent took too long and was stopped               | Ask for a smaller step. A reply may take 10 minutes.  |
| Another song was opened, so the agent stopped         | Ask again, in the song that you mean.                 |

To set the path or the sign-in folder, add an `agent` entry to
`~/.config/krasibeats/settings.json`. Keep what is already in the file:

```json
{
  "agent": {
    "claudePath": "/home/you/.local/bin/claude"
  }
}
```

`claudeConfigDir`, in the same place, names another signed-in Claude Code folder. Then start the core
again with `systemctl --user restart krasibeats-core`.

**Your own agent** (through [MCP](agents.md#the-mcp-server)) says the core is not running: open
KrasiBeats first. If it cannot start the server at all, give its settings the full path of
`krasibeats`.

## An export or an import fails

**Exporting needs ffmpeg, which is not on this computer** (or **Importing audio needs ffmpeg**):
install it and try again.

```bash
sudo apt install ffmpeg          # Debian, Ubuntu
sudo dnf install ffmpeg-free     # Fedora
sudo pacman -S ffmpeg            # Arch
```

Other messages:

- **Nothing to export yet: the song has no clips.** Record or import something first.
- **The sound engine is not running.** See [There is no sound](#there-is-no-sound).
- **MP3 encoding failed** or **Writing the WAV failed**: the words behind it say why. Check the free
  space with `df -h ~`.

## The drums of a link are not written

The panel **DRUMS FROM A LINK** says why. The usual reasons:

- **Reading a link needs yt-dlp**: install it with `pipx install "yt-dlp[default]"`. KrasiBeats finds
  it in `~/.local/bin` by itself, and takes it before the one of your system.
- **YouTube has changed something**, or **YouTube does not hand out its sound right now**: run
  `pipx upgrade yt-dlp` and try again.
- **YouTube wants a sign-in from this computer right now**, or **YouTube gives this computer nothing
  for now**: it does that for a while after many downloads, or behind a VPN. KrasiBeats never signs
  in. Wait, or turn the VPN off.
- **the video is private**, **it is blocked in this country**: another upload of the same song often
  works. A sound file works, too: **FILE…** in the panel.
- **it is longer than 20 minutes**: ask the agent for a part of it, "write the drums of" and the link,
  "from 1:20 to 4:00".
- **There are no drums in it**: it heard hardly any. Very quiet brushes and drums that are only a part
  of the noise are not heard.
- **There are too few drums in it to count its bars**: that part of the record is too short, or has
  hardly a beat in it. Read a longer one.

The hits are there, but in the wrong bars? [Put it right](user-guide.md#drums-from-a-link) with **HALF**,
**DOUBLE** or **A BEAT LATER**.

## The computer or KrasiBeats stopped during a take

Start KrasiBeats again. It finds the take that was running and puts it into the song.

- A crash of the window does not stop a take.
- Recordings are WAV files in the song's `audio/` folder. No command deletes them.
- Drum pad hits are the exception: if the sound engine dies during a take, they are lost.
- "The last take is not saved yet. Free disk space, then record again" means the disk is full.

## A song is damaged, or you want an earlier version

If a song file cannot be read at start, KrasiBeats opens the newest good copy by itself, keeps the
damaged file beside it and tells you in a "File problem" banner.

To go back to an earlier version of the open song, list them and pick one by its `id`:

```bash
krasibeats call song.versions
krasibeats call song.restoreVersion '{"id": "20261224-150825"}'
```

It is one undo step, so you can take it back.

## The settings are gone

If `settings.json` cannot be read at start, most often because of a comma too many or a missing quote
after a change by hand, KrasiBeats starts with the usual settings. It keeps your file beside the new one as
`settings.damaged-<time>.json` and tells you in a "File problem" banner what is wrong with it. To use
your file again:

1. Correct the place that the banner names.
2. Close KrasiBeats and stop its core: `systemctl --user stop krasibeats-core`.
3. Give the file its old name, with the time that is in yours:

   ```bash
   cd ~/.config/krasibeats && mv settings.damaged-20260102-030405.json settings.json
   ```

4. Open KrasiBeats.

## Still stuck

[Open an issue](https://github.com/KrasimirKralev/krasibeats/issues) and paste the output of
`krasibeats doctor`. Add the last lines of the log if they look useful: each command that KrasiBeats
turned down has a line there with the word `Refused`, the command and the reason, which may name a
track, a file or a folder. Read what you paste: remove anything private, and never paste the access
token. For a security problem, see [SECURITY.md](../SECURITY.md).

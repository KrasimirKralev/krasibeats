# Changelog

What people can notice, newest first. Versions follow [semantic versioning](https://semver.org).

## 1.5.0 (2026-12-30)

**Groups of tracks**

- Right-click a track and press **GROUP TRACKS…**. The guitars, the voices or any other tracks get one
  row of their own, with one level, one **M** and one **S** for all of them, also in the mixer.
- **▾** folds the group: its row then shows the clips of all its tracks as thin bars.
- Drag a group and its tracks go along. Drag a track into a group, or out of it.
- The song file says which tracks belong together. KrasiBeats 1.4 and older still open such a song and
  show its tracks one by one; there the **M** and **S** of a group do nothing.

**Several tracks become one**

- **MAKE ONE TRACK…** in the menu of a group makes one track of all its tracks, and the song sounds as
  before. It says first what cannot be changed after that, one **Ctrl+Z** brings the tracks back, and
  the song with all of them stays under **EARLIER VERSIONS…**.
- Agents and scripts can do the same: `group.*` and `track.consolidate`.

**Fixed**

- With a limiter in the song, and every new song has one on its master, the first 9 ms of an exported
  MP3 or WAV were 1.5 ms late, with a small jump after them. They are in their place now.
- A right-click menu that you close with a key gives the focus back to where it was. So does the
  field for the name of a track.

## 1.4.0 (2026-12-30)

**Choose where you listen, with one click**

- **OUT** in the status bar names the output that plays your song. Click it and choose another one:
  headphones, a screen, a Bluetooth speaker. The sound goes there at once and the song plays on.
  Before, this took a panel, a stopped song and about two seconds of silence.
- When your output is away, **OUT** turns red and a banner says **NO SOUND**, with a button that opens
  the list. Before, the song played on in silence and nothing said why.
- Several outputs that your desktop plays as one, like two screens with the same sound, are in the
  list too.
- Takes stay in time: each one is put right by the delay of the output in use. For a second or two
  after a change, and after a speaker comes back by itself, REC tells you to wait until that delay is
  known. Before, a take started right then could land too early or too late.
- `krasibeats status` names the input and the output.

**Fixed**

- When the sound engine starts again for another input or block size, the window no longer flashes
  **Sound engine offline** for an instant.

## 1.3.2 (2026-12-29)

**Fixed**

- The bars you wait through before your first note no longer cover an older recording. With the loop
  on, or with REC pressed some bars early, the silence went over the take that was there. Now the old
  take plays on until your first note. (A rest of half a bar or less still belongs to the new take.
  When the loop goes round again while you record, each round is still a take of the whole loop.)
- When the computer or the sound engine stopped during the first round of a loop, the rescued take
  silenced the rest of the loop. It now ends where the recording ended.

## 1.3.1 (2026-12-29)

There is no release 1.3.0: the last check found the Arch problem below, and it was not published.

**Play it again**

- **F10** throws a take away and records the same place again, with its count. Press it during the
  take when it begins badly, or after it. **Ctrl+Z** twice brings the old take back.
- A new take changes only the part you play. Before, a take over the second half of a clip took over
  the whole clip, and its first half went silent. Now the old recording plays on before the new one
  and after it (a rest of half a bar or less at the end does not). Both fade for 1.5 ms where they
  meet, so that the cut does not click.

**Several clips at once**

- Click one clip, **Ctrl**+click the others, and drag any of them: they move together, also on
  several tracks.
- Hold **Ctrl** while you drag and they stay where they are: copies land where you let go.
- **Ctrl+C** and **Ctrl+V** put a copy from several tracks back onto the same tracks, and one
  **Ctrl+Z** takes it out again.

**Fixed**

- A take stopped in the moment it began could freeze the recording: the sound engine waited for a
  click on a message box.
- On a fresh Arch Linux the sound engine cannot start without `libatomic`, which Arch no longer
  installs by itself. `krasibeats doctor` now names exactly that package.

## 1.2.0 (2026-12-28)

**The drums of a record, from a link**

- Copy the link of a YouTube video, click your song and press **Ctrl+V**. KrasiBeats listens to the
  record and writes its kick, snare, hi-hats, toms and cymbals as hits on a drum track, bar by bar in
  the tempo of your song. **DRUMS FROM A LINK…** in the song menu takes a sound file, too.
- A song of four minutes takes about ten seconds on a laptop with six cores, download included, and
  you can go on playing and editing meanwhile.
- Counted wrong? One press each: **HALF** or **DOUBLE** the tempo, the bar **A BEAT EARLIER** or **A BEAT
  LATER**, the hits **AS ON THE RECORD** or **ON THE GRID**. When it is not sure, it says so. When it
  finds that the record is in 7/8 or 5/4 and your song is not, one press sets the song to it.
- The agent can do it: "write the drums of" and the link (`drums.fromRecord`).
- A link needs [yt-dlp](https://github.com/yt-dlp/yt-dlp) on your computer; `krasibeats doctor` tells
  whether it is there. The first reading downloads the drum reader (3.6 MB, for non-commercial use
  only) and a helper that finds the first beat of the bar (8.5 MB).

**Also**

- The hits of a long drum clip open at once and scroll smoothly: the grid draws what is in sight.

## 1.1.0 (2026-12-28)

**A bass from your guitar**

- Press **BASS** on a recorded guitar track. KrasiBeats reads the riff note by note, plays it an
  octave lower and puts it on the **BASS** track, in tune with your guitar and about as loud. Before,
  the bass only played the root of each chord.
- It sounds like a bass now: recorded notes of two real ones. **FINGERS + PICK**, **FINGERS**, **PICK**
  or **DIRTY**.
- The notes open under the song. Drag one to another pitch or place, take some out, press **WRITE**.
- Three ways to follow you: **BASS PLAYER** (your riff with small changes), **SAME RIFF** and **ROOTS**,
  each where you play or on the beats of the song.
- `bass.fromTrack` takes `transpose` and `feel`, two new styles (`bassist`, now the default, and
  `riff`) and four new sounds (`both` is the default). `roots` plays long notes now, one on each chord.
  A bass from 1.0 keeps its sound until it is made again; with a new sound it is about 3 dB softer, so
  give its clip a little gain.

**The agent has better hands**

- "Balance the two guitars": it measures how loud they are and how they sound, sets the faders and a
  small EQ, and says what was different (`mix.balance`).
- "Make them laid back", "push a little": all the parts move together by a few milliseconds and keep
  their ends (`sync.lean`).
- "An effect for the intro": one stretch sounds like a small radio, echoes in time, comes in from a big
  room or swells up from nothing, on a track of its own (`range.effect`).

A bass made with 1.1 plays in 1.0, but 1.0 cannot read its notes.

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

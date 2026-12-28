# User guide

From the first start to a finished MP3. Words in **BOLD CAPITALS** are what the window says. All the
keys are in [one table](#keys).

- [Before you start](#before-you-start)
- [First start and the demo song](#first-start-and-the-demo-song)
- [Choose your interface](#choose-your-interface)
- [Record your first take](#record-your-first-take)
- [Takes](#takes)
- [Edit](#edit)
- [Double a guitar](#double-a-guitar)
- [Markers and the loop](#markers-and-the-loop)
- [Import a sound file](#import-a-sound-file)
- [Drums](#drums)
- [Bass](#bass)
- [Mix](#mix)
- [Check the timing of two recordings](#check-the-timing-of-two-recordings)
- [The agent](#the-agent)
- [Export](#export)
- [Undo, earlier versions and your files](#undo-earlier-versions-and-your-files)
- [Cream and Night](#cream-and-night)
- [Keys](#keys)
- [Import from MAGDA](#import-from-magda)

## Before you start

[Install KrasiBeats](../README.md#install). If something does not work, run `krasibeats doctor` in a
terminal: it says what is wrong and what to do.

What it does not have: it hosts no plug-ins (VST3, LV2, CLAP), has no amp simulation, and has no
instruments besides a drum kit and a bass. A track records one mono input.

## First start and the demo song

Open **KrasiBeats** from your app menu. The first time, you get an empty song called **NEW SONG**
with three tracks: **GUITAR**, **VOCALS** and **DRUMS**. A card on the song says how to begin.

![A new song: the top bar, the tracks GUITAR, VOCALS and DRUMS, and a card with OPEN THE DEMO SONG, IMPORT AUDIO and AUDIO SETTINGS](media/guide/start-card.png)

1. Press **OPEN THE DEMO SONG** on the card. It opens as a song of its own, **DEMO SONG**: sixteen
   bars of two guitars, bass and drums, with the markers **VERSE** and **CHORUS**.
2. Press **▶ PLAY**, or `Space`. Press it again to stop.
3. Press **⏮**, or `Home`, to go back to bar 1.

The window has four parts, from top to bottom: the top bar (play, record, position, tempo, meters,
agent), the song (tracks and their clips), the mixer and the status bar (audio device, grid, undo).
Short messages appear above the status bar: a green edge means done, a red one that something went
wrong.

![The demo song: the top bar, the tracks GUITAR, LEAD, BASS and DRUMS with their clips under the bar numbers, and the mixer below](media/guide/demo-song.png)

The name of the song, above the track names, is a menu. **OPEN SONG** takes you to another song.
**NEW SONG** makes an empty one, which has the card again.

## Choose your interface

Plug in your interface or microphone first.

1. Click the name of the device in the status bar. The **AUDIO** panel opens.
2. Under **INPUT**, choose your interface.
3. Under **OUTPUT**, choose where you listen. **AUTOMATIC** means the default of your desktop.
4. Leave **BLOCK SIZE** as it is for now. A smaller block has less delay, a larger one has fewer
   crackles.
5. Press **USE THIS**: nothing changes before that. The sound stops for about two seconds.

Stop the song before you change the device.

<img src="media/guide/audio-panel.png" width="480" alt="The AUDIO panel: INPUT and OUTPUT with AUTOMATIC and two interfaces, BLOCK SIZE and USE THIS">

A track records the first or the second input of the device. Choose **IN 1 · GUITAR** or
**IN 2 · VOCAL** in the box beside the track's name; either input takes any instrument or a
microphone. In a new song, the **GUITAR** track is on input 1 and **VOCALS** on input 2.

The two meters at the top show what comes in. Play, and turn up the gain on your interface until the
meter moves well. A red **CLIP** light means it went too far: turn the gain down and click the light.
If the meters stay dark, see [nothing comes in](troubleshooting.md#nothing-comes-in-or-nothing-is-recorded).

## Record your first take

Start in an empty song: open the song menu, press **NEW SONG**, type a name and press **CREATE**.

1. Press **●** on the **GUITAR** track. The track is armed: it will record.
2. To hear yourself through KrasiBeats, press **MON**. If your interface has a direct monitor switch,
   use that instead: it has no delay.
3. Click the **TEMPO** box, type a number and press `Enter`. You can also drag the box up or down.
   To take the speed from the music, tap `T` at each beat, four times or more, or tap **TAP** in the
   box.
4. **CLICK** turns the metronome on or off. **COUNT-IN 1** is the number of bars the click counts
   before the take. Press it to change: 0, 1 or 2.
5. Click in the song where the take should start. The **● REC** button now says what it will do, for
   example **→ GUITAR** and **FROM BAR 1**.
6. Press `F9`, or **● REC**. Wait for the count, then play.
7. Press `Space` to stop.

![While recording: the REC button says TAKE 1 RECORDING to GUITAR, the IN 1 meter moves and the take grows on the GUITAR track](media/guide/recording.png)

The take is now a clip on the track, **GUITAR TAKE 1**. Press `Home`, then `Space`, to hear it.

- To record a voice and a guitar at once, arm both tracks, one on **IN 1** and one on **IN 2**.
- A take that may have clipped says so in a message when you stop.
- Closing the window does not stop a take. See also
  [if the computer stops during a take](troubleshooting.md#the-computer-or-krasibeats-stopped-during-a-take).

## Takes

Record again over a clip and the new take goes into the same clip, when it covers at least half of
the shorter of the two. You hear the new one. A take that covers less becomes a clip of its own, and
cuts away the part of the old clip that it lies on. The recordings stay on disk in both cases.

To record one take after the other without stopping:

1. Drag along the bar numbers, from the first bar of the part to its end. This is the loop.
2. Arm the track and press `F9`. The take starts at the start of the loop.
3. Play the part again and again. Each time round is one take.
4. Press `Space`. The clip plays the last full round.

To choose a take, click **TAKE 3/3** on the clip to go to the next one. Or right-click the clip and
press a number beside **TAKE**.

To play only the end of a part again, cut the clip there first: click in the clip at that place,
press `Ctrl+E`, and record from there. Without the cut, a new take inside the clip takes over the
whole clip: the old playing before your start is no longer heard. Choose the old take to get it back.

To remove a take, choose it, right-click the clip and press **REMOVE TAKE** with its number.

<img src="media/guide/takes-menu.png" width="284" alt="The menu of a clip with several takes: the TAKE numbers, REMOVE TAKE, GAIN, NORMALIZE, RENAME and the fades">

## Edit

**Select**

- Click a clip to select it. `Shift`+click adds one more.
- Drag across the body of the clips to select a stretch of time, on one track or on several.
- `Ctrl+A` selects every clip. `Esc` selects nothing.

**Change**

- **Move:** drag the top bar of a clip, along the track or to another track of the same kind.
- **Trim:** drag the left or the right edge of a clip.
- **Split:** click in the clip where the cut goes, then press `Ctrl+E`.
- **Join:** select two or more clips on one track and press `Ctrl+J`. Joining different clips keeps
  only the take that plays in each.
- **Repeat:** `Ctrl+D` puts a copy right after. To make several, select the clip and drag the **»** at
  its top right corner to the right.
- **Copy:** `Ctrl+C` or `Ctrl+X`, click where it goes, `Ctrl+V`.
- **Delete:** `Del`.
- **Fade:** drag the small handle in the upper left or right corner of the clip inwards. Double-click
  the handle to take the fade away.
- **Level:** right-click the clip. Set **GAIN**, or press **NORMALIZE** to bring its loudest point to
  −1 dB. The same menu has **RENAME**, **FADE IN** and **FADE OUT**.
- **Nudge:** `Alt+←` and `Alt+→` move the selected clips by one grid step. With `Shift`, by 10 ms.

**Grid and snap**

Clips and cuts snap to the grid. The status bar shows it: **GRID 1/16 · SNAP ON**. `Ctrl+1` makes it
finer, `Ctrl+2` coarser, `Ctrl+4` turns snap off and on.

`+` and `−` zoom, `W` (or **FIT**) shows the whole song, `Z` shows the selection.

## Double a guitar

Two takes of the same part, one on each side, sound wide.

1. Record the part once.
2. Right-click the name of the track and press **DOUBLE TRACK**. A new track, **GUITAR 2**, appears
   below with the same sound and input. It is armed, the first one is not, and the two are panned
   apart.
3. Click where the first take starts, press `F9` and play the part again.

<img src="media/guide/double-track.png" width="276" alt="The menu of the GUITAR track: DOUBLE TRACK with a line that says what it does, DUPLICATE TRACK, MAKE DRUMS FROM THIS, MAKE BASS FROM THIS and CHECK SYNC">

**DUPLICATE TRACK**, in the same menu, copies the recording too. That makes it louder, not wider.

## Markers and the loop

A marker is a name at a place in the song.

- Press `K` to put a marker at the play line. Or double-click under the bar numbers, type a name and
  press `Enter`.
- Click a marker to go there. Drag it to move it. Double-click it to rename it.
- Right-click a marker to remove it. It goes at once; `Ctrl+Z` brings it back.

The loop plays one stretch round and round.

- Drag along the bar numbers to make it. Drag its ends to resize it, its middle to move it.
- Or select clips or a stretch of time and press `L`: the loop goes round the selection.
- With nothing selected (`Esc`), **LOOP** at the top, or `L`, turns the loop off and on.

## Import a sound file

Drag a file from your file manager onto a track in the song. A line shows where it will land. Or
choose the track, click the start place and press `Ctrl+I` (**IMPORT AUDIO…** in the song menu).

WAV, MP3, FLAC, OGG, Opus, M4A, AIFF and the sound of a video work. KrasiBeats makes a copy in the
song's folder and only reads your file. No clip is covered: if the place is taken, the file goes to a
new track. Import needs ffmpeg.

## Drums

A new song has a **DRUMS** track. **+ DRUMS** adds another.

1. Double-click an empty place on a drum track. A clip of four bars appears, or a shorter one
   that fills the gap, and the drum grid opens under the song.
2. Click a square to add a hit. Click a hit to remove it.
3. Drag a hit up or down to make it louder or softer.
4. **1/8**, **1/16** and **1/32** set how fine the grid is. **CLOSE** brings the mixer back.

![The drum grid with two bars of kick, snare and hats, the buttons 1/8, 1/16, 1/32, QUANTIZE and CLOSE, and the play line](media/guide/drum-grid.png)

**QUANTIZE ▾** in the grid's bar puts loose hits on time: choose a grid, from **1/4** to **1/32**,
and every hit goes to the nearest line. Two hits of one drum on one line become one. `Ctrl+Z` takes
it back. While the song plays through the clip, the play line runs across the grid too.

The rows are kick, snare, hat, open hat, three toms, crash and ride. Double-click a drum clip to open
its grid again.

**Play them on pads.** Plug in a MIDI pad controller, keep the drum track on **MIDI · DRUM KIT**, arm
it and press `F9`.

**Let the program write them.** Right-click the name of your recorded guitar track and press **MAKE
DRUMS FROM THIS**. It listens to the recording and writes drums to it. If there are clips in those
bars already, it asks: **ON A NEW TRACK**, **REPLACE** or **CANCEL**.

## Bass

1. Record a guitar, or import one.
2. Press **BASS** next to the **M** and **S** of its track. (**MAKE BASS FROM THIS** in the track's
   menu does the same.)

KrasiBeats reads the riff note by note and plays it an octave lower on a recorded bass, on the
**BASS** track. Its notes open under the song. The clip is an ordinary one: move it, trim it, split
it. If **BASS** has other clips in those bars, it asks the same question as the drums.

Record more on the guitar track and press **BASS** again: only the new part gets a bass. When every
part has one, the button opens the notes.

![The notes of a bass under the song: the ways BASS PLAYER, SAME RIFF and ROOTS, the timing, the sounds, and the notes on a grid with a key for each row](media/guide/bass-notes.png)

**Have it played another way.** Each choice is a new take of the same clip, so you can go back.

| | |
| --- | --- |
| **BASS PLAYER** | Your riff with a small change now and then |
| **SAME RIFF** | Every note you play, an octave lower (two when you play high on the neck) |
| **ROOTS** | One long note on each chord |
| **WITH ME** · **ON THE GRID** | It starts its notes where you do, or on the beats of the song |
| **FINGERS + PICK** · **FINGERS** · **PICK** · **DIRTY** | The sound. The notes stay as they are |

**Change single notes.** Drag a note to another pitch or place. It moves in sixteenths; hold `Alt` to
move it freely. `Ctrl` and `Shift` choose more than one. With the keys: `←` `→` go from note to note,
`↑` `↓` change the pitch, `Shift+↑` `Shift+↓` an octave, `Alt+←` `Alt+→` move it, `Delete` takes it out,
`Ctrl+Z` steps back and `Ctrl+Y` forward again. A bass plays one note at a time: a note that you put on
another one takes its place.

Nothing changes in the song until you press **WRITE** (or `Enter`), or choose another sound. Then all
your changes become one new take. **CLOSE** or `Esc` brings the mixer back; changes that are not
written yet are still there when you open the notes of that take again, until you close KrasiBeats.

**NOTES** next to the **M** and **S** of the **BASS** track opens them at any time.

It reads one line of single notes and power chords well, clean or distorted. Of a full chord it takes
the lowest note. Very fast picking is the hardest: check those bars by ear. A guitar tuned lower than
drop A# is not read right.

## Mix

Under the song is the mixer: one strip for each track, then **REVERB** and **MASTER**. `M` hides and
shows it.

- **Level:** drag the fader. Double-click it for 0 dB.
- **PAN** places the track left or right. **REVERB** sends some of it into the room. Drag a knob up
  or down. Double-click it to reset.
- **M** mutes the track. **S** plays it alone. While a solo is on, the status bar says **SOLO ON** and
  clears it when you click there.
- **Effects:** press a **+** on a strip and pick **NOISE GATE**, **EQ**, **COMPRESSOR**, **DELAY**,
  **REVERB** or **LIMITER**. Click an effect to open its knobs. There you can switch it **ON** or
  **OFF**, move it **EARLIER** or **LATER**, add one after it, or **REMOVE** it.

The **REVERB** strip is the room that every track sends into. The **MASTER** strip is everything
together; its limiter keeps the sum from distorting.

![The mixer with the compressor of the GUITAR strip open: its knobs, ON, EARLIER, LATER and REMOVE](media/guide/mixer-effect.png)

## Check the timing of two recordings

Use this after you doubled a part.

1. Right-click the name of the second track, here **GUITAR 2**, and press **CHECK SYNC…**.
2. Under **AGAINST**, choose the first track.
3. Read the rows, one for each clip: **IN SYNC**, **MS LATE**, **MS EARLY**, **UNSURE** or **DRIFTS**.
4. Press **FIX** on a row, or **FIX ALL**. Nothing moves before that. `Ctrl+Z` takes it back.

**FIX** is offered only against another recording. A reading against drum notes or against **THE
GRID** is too rough to move anything. The check measures up to 200 ms either way. It does not replace
your ears: play the part after a fix.

<img src="media/guide/check-sync.png" width="470" alt="CHECK SYNC for GUITAR 2 against GUITAR: both clips read 30 MS LATE, with FIX on each and FIX ALL">

## The agent

The agent changes the song when you ask in your own words. It needs
[Claude Code](https://code.claude.com/docs/en/overview), installed and signed in, and the internet.
What it does counts against your account. Everything else works without it.

1. Press `Ctrl+K`, or **✦ AGENT**.
2. Type what you want and press `Enter`. For example: _make the second guitar quieter in the verse_.
3. Under the answer, **UNDO** takes back all of it, and **PLAY IT** plays from the first change.

The buttons above the text box send a ready sentence at one press: **LOOP CHORUS**, **CLEAN NOISE**,
**BOUNCE MIX**, **DRUMS FOR THE GUITAR** and **BASS FOR THE GUITAR**. What you have selected in the
song goes along with your words. **STOP** ends a reply. **SONNET** or **OPUS** chooses the model,
and **POP OUT** gives the agent a window of its own.

<img src="media/guide/agent.png" width="470" alt="The agent pop-up with the ready sentences LOOP CHORUS, CLEAN NOISE, BOUNCE MIX, DRUMS FOR THE GUITAR and BASS FOR THE GUITAR">

Some things it does in one step:

| Say | What happens |
| --- | --- |
| _balance the two rhythm guitars_ | They are measured, then equally loud and a little more alike in tone |
| _make them laid back_ | All the parts you name play a few milliseconds later, together |
| _an effect for the intro_ | That stretch sounds like a small radio, echoes in time, comes in from a big room or swells up from nothing. It gets a track of its own right below |

The agent cannot record, undo, open songs or hear. More, and how to use your own agent, is in
[Drive KrasiBeats](agents.md).

## Export

For one MP3, open the song menu and press **EXPORT MP3**. The row says what goes out: the selection,
else the loop when it is on, else the whole song.

For more choice, press `Ctrl+Shift+E`:

1. **WHAT:** **MP3**, **WAV** (24-bit) or **STEMS** (one WAV for each track that has clips).
2. **HOW MUCH:** **WHOLE SONG**, **SELECTION** or **LOOP**.
3. **HOW LOUD:** **AS MIXED**, or **STREAMING** (−14 LUFS, the level streaming services play at).
4. Press **EXPORT MP3** (the button names what you chose).

<img src="media/guide/export-panel.png" width="470" alt="The EXPORT panel: WHAT, HOW MUCH and HOW LOUD, each choice with a line that says what it does">

The panel then says the name of the file and how loud it is. **SHOW IN FOLDER** opens the folder,
`exports` inside the song's folder. MP3 and WAV need ffmpeg.

Stems have each track's own effects, level and pan, without the reverb channel and the master.

## Undo, earlier versions and your files

`Ctrl+Z` takes back the last step, `Ctrl+Y` brings it again. The **↶** and **↷** buttons in the status
bar name the step. Arm, monitor, mute, solo, the loop, the click and the count-in are switches: undo
leaves them as they are. The undo steps are gone once you open another song or restart the
computer.

There is no save button. The song saves itself, and the top right corner says **SAVED**.

KrasiBeats also keeps earlier versions as you change the song, at most one a minute, the newest 20.
Open the song menu, press **EARLIER VERSIONS…** and **GO BACK TO THIS**. That is one undo step too.

Each song is one folder, `~/Music/KrasiBeats/<song name>/`:

| In the folder | What it is                                                   |
| ------------- | ------------------------------------------------------------ |
| `song.json`   | The song ([format](song-format.md))                          |
| `audio/`      | Your recordings and imported files. No command deletes them. |
| `versions/`   | The earlier versions                                         |
| `exports/`    | What you exported                                            |

Copy the folder to back up a song. To keep songs somewhere else, see
[where files live](architecture.md#where-files-live).

## Cream and Night

The window has two looks. Press **CREAM** or **NIGHT** in the status bar.

![The demo song in the Night look](media/guide/night.png)

## Keys

Press `?` or `F1` to see the keys in the window.

| Keys                              | What it does                                     |
| --------------------------------- | ------------------------------------------------ |
| **Play and record**               |                                                  |
| `SPACE`                           | Play, or stop                                    |
| `F9`                              | Record, or stop the take                         |
| `L` `CTRL+L`                      | Loop the selection, or loop off                  |
| `HOME`                            | Back to bar 1                                    |
| `K`                               | Put a marker at the play line                    |
| `T`                               | Tap the tempo, four times or more                |
| `←` `→`                           | Move the cursor by a grid step                   |
| **View**                          |                                                  |
| `+` `−`                           | Zoom in, zoom out                                |
| `Z`                               | Fit the selection into the window                |
| `W`                               | Fit the whole song into the window               |
| `PAGE UP` `PAGE DOWN`             | A page back, a page on                           |
| `↑` `↓`                           | Choose the track above, below                    |
| `CTRL+1` `CTRL+2`                 | Finer grid, coarser grid                         |
| `CTRL+4`                          | Snap to the grid, on or off                      |
| `M`                               | Show or hide the mixer                           |
| **Edit**                          |                                                  |
| `CTRL+Z`                          | Undo                                             |
| `CTRL+Y` `CTRL+SHIFT+Z`           | Redo                                             |
| `CTRL+X`                          | Cut                                              |
| `CTRL+C`                          | Copy                                             |
| `CTRL+V`                          | Paste at the cursor                              |
| `CTRL+D`                          | Duplicate                                        |
| `DEL` `BACKSPACE`                 | Delete the selection                             |
| `CTRL+E`                          | Split at the cursor                              |
| `CTRL+J`                          | Join the selected clips                          |
| `ALT+←` `ALT+→`                   | Move the clips by a grid step                    |
| `ALT+SHIFT+←` `ALT+SHIFT+→`       | Move the clips by 10 ms                          |
| `CTRL+A`                          | Select every clip                                |
| **Panels**                        |                                                  |
| `CTRL+K`                          | The agent                                        |
| `CTRL+SHIFT+E`                    | Export…                                          |
| `CTRL+I`                          | Import audio…                                    |
| `?` `F1`                          | These keys                                       |
| `ESC`                             | Close, or select nothing                         |
| **On a track, a fader, a knob**   |                                                  |
| `F2`                              | Rename the track or marker                       |
| `ALT+↑` `ALT+↓`                   | Move the track up, down                          |
| `ENTER` `DEL`                     | Go to the marker, remove it                      |
| `↑` `↓`                           | Turn it up, down · SHIFT: finer                  |
| **In the notes of a bass**        |                                                  |
| `←` `→`                           | Choose a note                                    |
| `↑` `↓`                           | Its pitch · SHIFT: an octave                     |
| `ALT+←` `ALT+→`                   | Move it by a sixteenth                           |
| `DEL`                             | Take it out                                      |
| `ENTER`                           | Write the changes                                |
| **With the mouse**                |                                                  |
| `CTRL+WHEEL`                      | Zoom where you point                             |
| `SHIFT+WHEEL`                     | Along the song                                   |
| `SHIFT+CLICK`                     | Select one more clip                             |
| **In the drum grid and in menus** |                                                  |
| `↑` `↓` `←` `→`                   | Move to another cell of the drum grid            |
| `ENTER` `DEL`                     | Put a hit in the cell or take it away, remove it |
| `MENU` `SHIFT+F10`                | Open the menu of the selected clip               |
| `ENTER` `ESC`                     | In a name box or a number box: keep it, leave it |

## Import from MAGDA

To bring over a song made in MAGDA, open the song menu, press **IMPORT MAGDA PROJECT…** and pick the
`.mgd` file. A new song opens with its tracks, recordings and drum grids. The project is only read.

Plug-ins, effects, sends, automation and notes that are not drums do not come over. The menu lists
under **NOT AS BEFORE** what is different.

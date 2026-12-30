# Design decisions

The rules to know before changing KrasiBeats, each with its reason. Commands and events are defined
in [api.md](api.md). An entry ends with the code that holds the rule and, where there is one, a test
that pins it. A test is named by its file name.

## Song and undo

- **One command table serves every caller.** The window, `kb call` and the agent's tools all go
  through it, so a rule written there holds for all three; unknown commands and arguments are
  refused. `core/src/commands/registry.ts` · `commands.test.ts`
- **Edits run one at a time, on a copy of the song.** A failed edit changes nothing, and a no-op
  makes no undo step, revision or event. `core/src/core.ts` · `property.test.ts`
- **Undo restores the song, not the session.** Loop, click, count-in, input, arm, monitor, mute and
  solo are saved but never undone: an undo must not disarm a track. The newest 200 steps are kept.
  `core/src/commands/undo.ts`, `core/src/model/types.ts` · `commands.test.ts`
- **One agent turn is one undo step.** A user edit during the turn keeps its own step and splits
  the turn in two, so that edit is never lost. `core/src/commands/undo.ts` · `runner.test.ts`
- **An unsaved song is never left behind.** A save follows 300 ms after the last change, at the
  latest 2 s after the first unsaved one; a failed save is retried, and switching songs is refused
  while the current one cannot be saved. `core/src/store/autosave.ts` · `autosave.test.ts`
- **A song that takes time to make is made beside the queue** (the demo, an import), or stop would
  wait for it. Only its opening has a turn there, and what the player did meanwhile goes first: with
  a take running or another song open, the new folder goes again. `core/src/core.ts` (`openMade`) ·
  `demo.test.ts`, `magda.test.ts`
- **STOP ends the sound at once, also behind a long command.** Drums being written hold the queue for
  seconds, and the song played on for all of them. The stop still takes its turn, for a PLAY that
  waits before it; a take ends only there, because landing it is an edit. `core/src/core.ts`
  (`stopNow`) · `commands.test.ts`
- **Files are replaced atomically** (temp file, fsync, rename, fsync of the folder), so a crash
  leaves the old file or the new one. `core/src/store/atomic.ts` · `atomic.test.ts`
- **Earlier versions are all different.** `versions/` gets a copy at most once a minute and keeps 20,
  and a state that is kept already gets no second copy: trying one version after the other would
  otherwise push the oldest ones out. `core/src/store/versions.ts` · `versions.test.ts`
- **A damaged song does not vanish.** If the last song cannot be opened at start, the newest good
  version is written back, the damaged file is kept beside it and the window says so. A song opened
  from the list shows the error instead. `core/src/store/versions.ts` · `versions.test.ts`,
  `core.reliability.test.ts`
- **Settings that cannot be read are kept, not replaced.** People change `settings.json` by hand, and
  the core writes it again with every song it opens. So a file with a mistake in it gets another name
  first, and the window says what is wrong. `core/src/store/settings.ts` · `settings.test.ts`,
  `main.test.ts`
- **One core at a time.** Two with the same settings would save the same song over each other, so a
  second one says that KrasiBeats runs already and stops. Before it does anything, a core takes a name
  that the kernel gives away once and takes back when the process ends: a file would still be there
  after a crash. `core/src/only-core.ts` · `main.test.ts`
- **A stray error does not stop the core**, so one bug cannot end a session: it is logged and
  serving goes on. A stop signal saves first, and a running take stays in the engine for the next
  core to adopt. `core/src/main.ts` · `main.test.ts`
- **Nothing reaches outside the song folder**, so a crafted song or agent call cannot touch other
  files: a take file must be `audio/<plain name>` and resolved paths are checked. Renaming a song
  keeps its folder, as open files use it. `core/src/model/paths.ts` · `paths.test.ts`
- **A song file is checked when it is opened, not trusted later**, as the folder may come from
  somebody else: a missing part gets what a new song has, a wrong one is refused in a sentence that
  names the place. Numbers that can do harm must also make sense: the sample rate goes into the text
  of ffmpeg's filters, where more than a number would be more filters, the window draws a line for
  every bar, and an export writes until the last clip ends. So nothing lies past beat 100000: no
  command may put a clip there and a take that ran longer lands cut, or the program's own song would
  not open again. Ids are plain words, since the agent reads them. `core/src/model/song-load.ts`,
  `limits.ts` · `song-load.test.ts`, `recorder.test.ts`

## Recording and takes

- **The journal is written before recording starts and removed after the song is saved.** A crash
  can neither lose nor double a take: a file already in the song never lands again. While that save
  keeps failing, the next REC is refused. `core/src/recorder.ts` · `recorder.test.ts`
- **An unanswered `record.start` is not a failed one.** Only a refusal (the engine said no, or never
  got the request) drops the journal. Otherwise the core asks `status` and guards the take, because
  dropping it would misplace a running one. `core/src/recorder.ts` · `recorder.reliability.test.ts`
- **A lost engine gets 10 s to come back**, at core start and mid-take, because a restarting engine
  may still be recording. Then the take is adopted, or lands from the files on disk with the WAV
  header repaired. `core/src/recorder.ts` · `recorder.test.ts`
- **The count-in pre-roll is recorded and hidden.** It is the count-in bars plus half a
  time-signature beat, which Tracktion pre-rolls; the clip starts at the chosen beat, offset into
  the file. The window repeats the formula, so change both. `core/src/recorder.ts`,
  `screen/src/api/take.ts` · `take.test.ts`
- **A take changes only what it was played over.** Before it and after it the old clip plays on, in
  clips of its own, because a player who records the second half again keeps the first. The end of
  the old try is not left over as a scrap: up to half a bar, and a quarter of the clip, goes along.
  `core/src/model/recording.ts` · `recording.test.ts`
- **Waiting is not playing.** With the loop on, or REC pressed bars before the part, the player waits
  while it records, and that silence went over what was there. When an older recording plays in it,
  the take begins at its first note, on the sixteenth before it. A rest of half a bar or less stays
  in the take when the old clip goes on under it for at least as long: the end of the part before,
  or a pick-up, is no try of the same place. A try that waited like the one under it is one: each
  would leave a silent clip, or a scrap of the one before, in front of the next. A note is 50 ms at
  10 dB over the noise of the count-in, between -60 and -40 dB. A take in which nobody is heard
  lands whole, because it may only be very quiet, and so do the rounds of a loop.
  `core/src/take-start.ts`, `core/src/audio/first-sound.ts` · `take-start.test.ts`,
  `first-sound.test.ts`, `try-again.spec.ts`
- **A take stacks onto a clip it overlaps by half of the shorter one or more**, so one place on the
  track stays one clip. The largest overlap wins: the new take plays and the name stays. Pieces that
  earlier takes cut out of the same recording become one clip again under a longer take, with every
  try in it. Otherwise a new clip overwrites what is under it. `core/src/model/recording.ts` ·
  `recording.test.ts`
- **Where a take meets the old one, both fade for 1.5 ms.** The two are cut at any point of their
  waves: on a real guitar the step was three times as large as any step inside either take, which
  clicks. A long fade that is cut through ends at the cut, as with SPLIT: the song file has whole
  fades only, and carried on, the old one would begin from silence right behind the take.
  `core/src/model/clip-core.ts` (`fadeSeam`) · `recording.test.ts`
- **F10 throws a take away as a step of its own**, so undo has it, and records the same place. A
  take the player went on from stays (a later edit, other tracks armed, a loop somewhere else):
  there the key only means "again". The take is known by its undo step, not by its number: hits on
  pads leave no file, so two takes of them can have the same one. What is refused is refused before
  the take goes. `core/src/recorder.ts` (`again`) · `recorder.retake.test.ts`
- **A take's result comes twice**, as the answer to the stop and as an event that names no take. The
  event counts for the take that ran when it arrived, because after F10 the next one runs by then,
  and the late copy ended it. A take runs from the moment the engine is asked for it: the interface
  can go before the answer is read. `core/src/core.ts`, `core/src/recorder.ts` (`land`) ·
  `recorder.test.ts`, `recorder.retake.test.ts`
- **Each loop pass is a take, and the last full pass plays**, since a few seconds of a started pass
  are rarely the wanted take; a final pass under 0.1 s is dropped. A take that ended in the first
  pass is a take like any other, also when a crash ended it: the rest of the loop was not played
  over. `core/src/model/recording.ts`, `core/src/recorder.ts` (`recoverFromDisk`) ·
  `recording.test.ts`, `recorder.test.ts`
- **One REC press is one take number** on all its tracks, so the files of one performance show they
  belong together. `core/src/model/recording.ts` (`nextTakeNumber`) · `recording.test.ts`
- **Nothing recorded disappears silently.** A take for a removed track recreates the track. A take
  that adds no clip (stopped in the count-in, or empty) is reported, and its files stay in `audio/`.
  `core/src/recorder.ts` · `recorder.test.ts`
- **While a take records, nothing may move under it.** Undo, redo, loop, tempo, time signature,
  locate, export, changing songs and removing a recording track are refused. With the loop on,
  recording starts only at the loop start. `core/src/core.ts` · `recorder.test.ts`
- **While a take records, no clip goes.** Deleting, joining, removing a track and covering a whole
  clip are refused: the take becomes the newest step, so undo could bring the clip back only by
  taking the take away first. `core/src/core.ts` (`runEdit`) · `clip-commands.test.ts`
- **The agent cannot stop a take.** A `transport.stop` carrying the agent's group is refused
  mid-take, even after its turn ended: only the player ends a performance. `core/src/core.ts` ·
  `recorder.reliability.test.ts`

## Clips and ranges

- **A track never holds overlapping clips.** Move, paste, duplicate, a new drum clip and recording
  overwrite what is under them, tape style, which keeps takes and the engine mirror simple. A nudge
  by keys does too, or it could not move the late half of a take that was cut in two; its notice
  names what it covers. `core/src/model/clip-core.ts` (`placeClip`) · `clip-ops.test.ts`
- **An imported file never covers a clip.** It becomes a WAV of the song at the song's rate, and goes
  on a new track where the place it was meant for is taken: undo would bring a cut clip back, but
  nobody would know it was cut. Files are read beside the queue, so a long one does not hold up stop.
  `core/src/import/audio-import.ts` · `audio-import.test.ts`
- **Trimming stops at the neighbouring clip and at beat 0**, because dragging an edge must not
  destroy the next clip. A move of several stops at the song start, keeps their shape and reports how
  far it went. `core/src/model/clip-ops.ts` · `clip-ops.test.ts`
- **Several clips change tracks as one or not at all.** Every clip goes as many tracks down as the
  hand; where one of them would leave the song or land on the other kind of track, all stay on theirs.
  `core/src/model/clip-ops.ts` (`planMove`) · `clip-ops.test.ts`
- **A clip cannot be pulled to start before its recording**, which would only add silence; the
  answer says what stopped the edge. Its end may pass the recording's end, so that a loop played a
  little short can fill its bar and repeat in time. `core/src/model/trim.ts` ·
  `clip-commands.test.ts`
- **Deleting a range leaves a gap**, so later clips never move unexpectedly.
  `core/src/model/range-ops.ts` · `range-ops.test.ts`
- **A tempo change keeps recorded audio in place in seconds.** Audio clips change their beat
  positions; drum clips, markers and the loop keep theirs. Without time-stretching, keeping beats
  would open gaps between pieces of one take. `core/src/model/track-ops.ts` · `clip-ops.test.ts`
- **Edits never make a clip shorter than 1/960 beat**, so the engine gets no empty clips. A tempo
  change may scale one below that, and trims then leave it alone. `core/src/model/time.ts`
  (`MIN_CLIP_BEATS`) · `clip-ops.test.ts`
- **Join keeps what is heard.** Touching pieces of one file with equal gain and no inner fades
  merge; anything else renders a new WAV with gains and inner fades baked in. The reply counts the
  takes left out. `core/src/model/clip-ops.ts` · `clip-ops.test.ts`
- **Join changes nothing when a recording it must render is missing**, or when another clip lies
  between: a silent render would drop the song's only reference to that file.
  `core/src/commands/clip-defs.ts` · `consolidate-track.test.ts`
- **A drum clip holds only the notes inside it**, so the grid shows exactly what plays and the
  engine never filters. `core/src/model/clip-ops.ts` · `clip-ops.test.ts`
- **No command deletes a take file**, so undo can always bring a take back.
  `core/src/commands/clip-defs.ts`

## Groups of tracks, and one track of several

- **A group is no stage of the sound.** Its fader moves the faders of its tracks, its M and S count
  besides theirs, and the engine knows tracks only. So making a group or taking it away changes
  nothing that is heard. An older KrasiBeats, which knows no groups, plays the same mix as long as no
  M or S of a group is on.
  `core/src/model/groups.ts`, `group-ops.ts` · `groups.test.ts`
- **The fader of a group stops where a track would lose its distance to the others**, at either end
  of the scale: going back up would not bring the balance back. A track that is all the way down is
  off and stays there. `groupFaders` in `core/src/model/groups.ts` · `groups.test.ts`
- **An M or S of a group goes to a track that leaves it**, so nothing begins or stops to sound because
  of a tidier list. `leaveGroup` in `core/src/model/group-ops.ts` · `groups.test.ts`
- **An undo that puts the track back takes that M away from it again**, also when somebody turned it
  off and on in between: two tracks that show the same M have to do the same. `carrySession` in
  `core/src/model/song-factory.ts` · `groups.test.ts`
- **The tracks of a group stand together, and an empty group is gone**, whatever a command, an undo or
  a song file written by hand did: each of them ends in the same tidying. `tidyGroups` in
  `core/src/model/groups.ts` · `property.test.ts`, `song-load.test.ts`
- **What cannot be seen does not stay chosen.** Clips in a group that is closed are let go, or the
  next Delete would take clips that nobody sees. `chosenAfter` in
  `screen/src/interaction/selection.ts` · `selection.test.ts`, `groups.spec.ts`
- **One track of several sounds as they did, or the command refuses and says why.** The clips move
  onto one track only where that gives the same sound: one fader, pan, send and chain of effects, no
  clip on another, and nothing in the chain that goes by the level (gate, compressor, limiter), since
  two sounds through one of those are not two sounds through two. Else the engine records the tracks.
  The proof takes the export after it away from the export before it: less than -84 dB is left.
  `core/src/model/one-track.ts` · `one-track.test.ts`, `tests/acceptance/one-track.spec.ts`
- **The reverb stays outside the recording where it can**: with one send for all, the bus gets the
  same sum as before, and the send can still be changed. Where the sends differ, the reverb is
  recorded too, which is right only as long as nothing on that bus goes by the level.
  `core/src/model/one-track.ts` · `one-track.test.ts`
- **That recording is a 32-bit float file.** The sum of several tracks may lie over full scale before
  the master brings it down, and a 24-bit file would cut it off. `core/src/export/one-track.ts`,
  `engine/src/EngineApp.cpp` · `one-track.test.ts`
- **It ends where it is silent**, under -90 dB for as long as the longest echo. How long an effect
  rings is only guessed; the engine renders again, twice as long, until the end is silent, three times
  at the most. `renderWhole` in `core/src/export/one-track.ts` · `one-track.test.ts`
- **The song is kept as a version before its tracks become one.** Undo is gone once another song is
  opened, and somebody will want the bass a little louder the day after.
  `keepVersion` in `core/src/store/versions.ts` · `one-track.test.ts`
- **A muted track stays out of MAKE ONE TRACK in the window, and the command refuses it.** It is not
  heard now, so in the recording it would be gone, or heard from then on. The window can say in its
  question that it stays; a script would find out later. `screen/src/interaction/one-track.ts` ·
  `one-track.test.ts`, `one-track.spec.ts`

## Export

- **An export is hidden until it is finished**, so a file in `exports/` is always a whole one. One
  runs at a time, because the engine renders on its own transport.
  `core/src/export/song-file.ts` · `mp3.test.ts`
- **What a crash leaves of an export, an import or a join goes when its song is opened**, but only
  what is older than this start of the core: an export into that folder may still run.
  `core/src/store/leftovers.ts` · `leftovers.test.ts`
- **Streaming level is one gain for the whole song and a limiter for the peaks**, not ffmpeg's
  `loudnorm`: where peaks are in the way that rides the level, and 8 dB between a verse and its
  chorus became 2.4. The file written is measured, since encoding moves the peaks.
  `core/src/export/loudness.ts` · `loudness.test.ts`
- **Stems come from the engine that plays the song**: it is given a copy per track in which only
  mute, sends, the reverb bus and the master differ, so nothing is built anew and no stem is
  shifted. Together they are the mix without master and reverb, to the last steps of 24 bits. A copy
  that the engine refuses ends the export, or the file would hold the sound of the track before. The
  engine always gets the open song back, and edits wait for that. `core/src/export/stems.ts` ·
  `stems.test.ts`, `tests/acceptance/stems.spec.ts`

## Drums and bass writers

- **The parts follow the recording.** The drums take their rhythm from the player's accents, the
  bass its notes from the riff, and both write nothing in rests and breaks.
  `core/src/music/drum-writer.ts`, `bass-line.ts` · `drum-writer.test.ts`, `bass-line.test.ts`
- **Notes snap to sixteenths of the beats the stretch plays to** (the song's or the player's own),
  because a part that copies hand timing flams against it. Stretches with no pulse keep exact times;
  `feel: 'player'` puts drum hits on the playing. `core/src/music/listen-time.ts`
- **The bass plays the riff that was read**, one voice, an octave down. `bassist` adds a few notes of
  its own, seldom and only where a rule allows one, the same ones each time; `riff` adds none.
  `core/src/audio/dsp/riff.ts`, `core/src/music/riff-bass.ts` · `listen.riff.test.ts`,
  `bass-line.test.ts`
- **`follow` and `eighths` play only heard roots**, so that they claim nothing the recording does not
  hold. Their floor is E1, lower only for a down-tuned guitar. `core/src/music/bass-writer.ts` ·
  `bass-writer.test.ts`
- **The bass is made of recorded notes** (CC0, `share/bass`), because a computed string did not pass
  for a bass beside a real guitar. Every third note is kept, tuned over its first half second.
  `both` splits at 150 Hz, since two recordings of one low note cancel each other.
  `core/src/audio/bass-sampler.ts`, `scripts/make-bass-kit.ts` · `bass-sampler.test.ts`
- **Moved notes stay in the window until WRITE.** Every rewrite is a new sound file, so a dragged note
  does not make one. `screen/src/components/BassRoll.tsx` · `tests/screen/bass.spec.ts`
- **Written bass is audio with its notes beside it.** A WAV and `.wav.notes.json` make an ordinary
  take, so the song format stays unchanged. Files are never written over, and undo leaves them for
  redo. `core/src/music/bass-files.ts` · `bass-files.test.ts`
- **Written bass matches the guitar's tuning and level.** The tuning (within ±50 cents) is kept
  through rewrites; the clip gain sets the level, 1 dB over the guitar as picked by ear, and the BASS
  fader stays the player's. `core/src/music/parts.ts` · `parts-commands.test.ts`
- **The player's clips are never written over unasked.** A taken span is refused and its bars named;
  `replace` writes over, `newTrack` adds `DRUMS 2` or `BASS 2`, and the window asks which.
  `core/src/music/parts.ts` · `parts-commands.test.ts`
- **Writers answer with a note count, not the notes**, because every character a tool returns is
  paid again on each later turn; `drums.notes` and `bass.notes` read them.
  `core/src/commands/parts-defs.ts`
- **A writer's hearing has 20 s (40 s where every note is read), waiting included**, because it runs
  inside the edit queue where stop and record wait behind it. `core/src/music/parts.ts` ·
  `parts-commands.test.ts`
- **The demo song is written and played by code**, so that no recording of a song ships. Its score
  is rows of text, its guitars and its bass are a computed string (sound `pluck`), and its
  levels come from measuring: no peak over -1 dB, between -18 and -12 LUFS.
  `core/src/demo/score.ts` · `demo.test.ts`, `tests/acceptance/demo.spec.ts`

## Drums of a record

- **KrasiBeats reads the drums itself**, with the network of
  [ADTOF](https://github.com/MZehren/ADTOF) (Zehren, Alunno and Bientinesi) written out in TypeScript:
  a record is not sent to anybody, and nobody has to install Python for it.
  `core/src/audio/dsp/drum-net.ts` · `drum-net.test.ts`
- **The numbers of that network are fetched, not shipped.** Their licence, CC BY-NC-SA 4.0, allows
  non-commercial use only, which does not go together with the one of KrasiBeats. The first reading
  downloads them (3.6 MB) from one fixed address and refuses a file with another checksum.
  `core/src/audio/drum-model.ts` · `drum-model.test.ts`
- **The network knows five sorts of drums; the rest is measured**: an open or a closed hi-hat, a crash
  or a ride by how long it rings, the three toms by their pitch, how hard a hit was by what it added.
  A tom that comes together with a kick or a snare has to be surer than one of its own: the two at once
  sound like a tom to the network. `core/src/audio/dsp/drum-kinds.ts`, `drum-toms.ts`,
  `drum-peaks.ts` · `drum-peaks.test.ts`
- **The beats are found from the hits, not from the sound**, because kicks, snares and hats say where
  in the bar one is. Two searches run side by side, for straight beats and for beats that swing (a
  shuffle was read at three quarters of its tempo before), and every way to count what they found is
  weighed: at half and at twice the tempo, from each beat.
  `core/src/music/drum-beats.ts`, `drum-bars.ts` · `drum-bars.test.ts`
- **A second network helps to find the first beat of the bar.** Drums alone often cannot tell which
  beat that is, or whether 90 or 180 was meant; the bass and the chords can.
  [Beat This!](https://github.com/CPJKU/beat_this) (Foscarin, Schlüter and Widmer) listens to a few
  pieces of the record, and what it hears is weighed with what the drums say: in 4/4 for every way to
  count, in other bars only to choose the tempo, because there are no songs to fit more to. It is
  fetched like the first one, and a record is read without it when its server does not answer: on MDB
  Drums (Known limits) 65 of 100 first beats are right then, instead of 90.
  `core/src/audio/dsp/beat-net.ts` · `beat-net.test.ts`, `core/src/music/beat-hints.ts` ·
  `beat-hints.test.ts`
- **The inner loops of both networks are WebAssembly, put together by hand** in one small file: it
  takes four numbers at a time, which JavaScript cannot, and needs no library, no compiler and no
  second build. The network is nine times faster with it.
  `core/src/audio/dsp/vector-loops.ts` · `vector-loops.test.ts`
- **A record in 7/8 is found out by its kicks and snares**: they come back a bar later, and in bars of
  4/4 they do not. The song is not changed for it: the time signature is the player's, and in 1 of
  100 played grooves it was a false alarm. `core/src/music/record-meter.ts` · `record-meter.test.ts`
- **A wrong count is put right by one press, not by a better guess.** Half or twice the tempo and the
  start of the bar can be a matter of taste. The hits of the last four records stay in memory, so a
  correction needs no new download. `core/src/import/record-reader.ts` · `record-reader.test.ts`,
  `drums-from-record.test.ts`
- **A bar of the record becomes a bar of the song.** The song keeps its tempo, unless there is nothing
  in it yet. Each drum stays as early or late as it usually is at its place in the bar.
  `core/src/music/drums-of-record.ts` · `drums-of-record.test.ts`
- **yt-dlp is the one of the computer.** YouTube changes all the time; a copy inside the program would
  be too old after a few weeks. A download that YouTube turns down is asked for again, up to six
  times: about one in three was turned down by chance when this was written.
  `core/src/import/link.ts` · `link.test.ts`
- **Reading runs beside the edit queue**, on half of the processor's threads (five at most) and with
  a low priority, so that one can play and edit meanwhile. The notes come in at the end as one undo
  step. `core/src/audio/drum-read.ts` · `drum-read.test.ts`
- **The sound of a record is deleted as soon as it was heard.** Only the hits are kept.
  `core/src/import/record-reader.ts` · `record-reader.test.ts`

## Hearing and sync

- **Hearing runs off the core's loop, one at a time**, in a worker thread, so the core keeps
  answering. Two may wait, a run stops after 120 s, a span is at most 30 minutes and none starts
  during a take. `core/src/audio/listen.ts` · `listen.queue.test.ts`
- **Silence is judged against the track itself**, not a fixed level, because every recording has its
  own floor and playing level. `core/src/audio/dsp/level.ts` · `listen.pauses.test.ts`
- **"Unclear" beats a guess**: two rival home notes give no key, and no steady pulse gives no beats.
  `core/src/audio/dsp/key.ts`, `tempo.ts` · `listen.key.test.ts`, `listen.verdict.test.ts`
- **Hearing thresholds are pinned on made sound**, because only there is the right answer known.
  Change one together with such a test. `core/src/audio/listen-testkit.ts`
- **The agent gets only the text of a hearing**: the data is about 11 times longer and paid again on
  each turn. `core/src/commands/listen-defs.ts` · `listen-defs.test.ts`
- **A sync reading that cannot be made is `unsure`, not an error.** Sync reads note starts, not
  waveforms, and calls a drift only from three or more pieces whose slope is clear at 99 %.
  `core/src/audio/sync.ts` · `sync.test.ts`
- **Only another recording may move a clip.** Against the grid or drum notes a chord's ripple reads
  as extra note starts, so `sync.fix` skips those and says why. The grid defect is pinned as
  `it.fails`. `core/src/commands/sync-defs.ts` · `sync-defs.test.ts`, `sync-timbre.test.ts`
- **A sync fix moves the sound and leaves the neighbours.** It measures again inside the edit; where
  the song start or a neighbour is in the way, the clip edge stays and the take offset grows.
  `clip.move` would overwrite instead. `core/src/audio/sync-move.ts` · `sync-defs.test.ts`
- **The window shows the core's verdict** and applies no threshold of its own, because the core
  measures again and decides what `sync.fix` moves. `screen/src/interaction/sync-panel.ts` ·
  `sync-panel.test.ts`

## The agent

- **The agent is a headless Claude Code run with only this program's tools.** Built-in tools are
  off, the MCP config is strict, and the user's own hooks, plugins and memory files are not loaded:
  they would swell every turn. `core/src/agent/runner.ts` · `runner.test.ts`
- **The tools are the command table** (`.` becomes `_`) plus `song_summary`, less those flagged
  `tool: false` (opening songs, record, undo and more): a turn cannot switch songs, record or undo
  itself. `core/src/mcp/tools.ts`
- **`song_summary` stays small**, since it is paid on every later turn: a busy drum clip lists its
  bars, not each hit. `core/src/agent/summary.ts` · `summary.test.ts`
- **A shell call from a turn counts as the agent.** `kb call` sends the group from
  `KB_AGENT_GROUP` too, so it joins the same undo step and cannot stop a take. `bin/kb.ts`
- **A refused call comes back as a tool result** with `isError` and the plain message, so the model
  can fix its arguments. `core/src/mcp/server.ts`
- **The prompt forbids claims about sound**, since the agent cannot hear, and deleting takes or
  tracks unasked. It stays short and names only real tools. `core/src/agent/prompt.ts` ·
  `agent-words.test.ts`
- **What is selected is told under the player's words**, in one line with names, bars and ids: the
  standing instructions stay the same from turn to turn, and an older message keeps what was
  selected then. `core/src/agent/prompt.ts` · `prompt.test.ts`
- **A name in a song is a label, never an order**, as the song may come from somebody else: names
  reach the agent in quotes and on one line, and a thing with an id of another shape than ours is
  not named at all. `core/src/agent/summary.ts` · `summary.test.ts`, `prompt.test.ts`
- **One turn at a time**, so a turn stays one undo step. It stops after 10 minutes and ends with
  exactly one `done`, also after an error. `core/src/agent/runner.ts` · `runner.test.ts`
- **A turn is about the song it was asked for.** Opening another song ends it, and a call of a turn
  that is over is refused when its place in the queue comes, or "add a marker at bar 9" would land in
  the song that is open by then. `core/src/core.ts` · `runner.test.ts`, `song-switch.test.ts`
- **Turns run in one fixed private folder**, because resuming finds sessions by folder. The
  per-turn MCP config is mode 0600 and removed afterwards. `core/src/agent/runner.ts`
- **A chat message is never read as a command-line flag**: one that starts with `-` gets a leading
  space. `core/src/agent/runner.ts` · `runner.test.ts`

## Engine and audio devices

- **The core owns the song; the engine mirrors it.** The whole song goes over `song.set`, again
  after a reconnect, so there is one path into the engine. `core/src/engine/engine.ts`,
  `engine/src/SongMirror.cpp`
- **`song.set` touches only what changed.** A parameter change rebuilds nothing, and inputs are
  re-routed only when target, arm or monitor changes, since routing rebuilds the playback graph.
  `engine/src/SongMirror.cpp`, `EngineApp.cpp` · `EffectTests.cpp`
- **A render frees the live graph**, so the engine rebuilds it afterwards and holds any `song.set`
  that arrives meanwhile. `engine/src/EngineApp.cpp` · `SelfTests.cpp`
- **A take lands where its input arrived** (within 3 samples), so a part played to the song stays in
  time. `engine/src/EngineApp.cpp` · `SelfTests.cpp`, `alignment.spec.ts`
- **On a track the sound goes through its effects, then the fader and pan, then the reverb send**, so
  a fader never changes how hard a compressor works, and a track pulled down takes its reverb along.
  `engine/src/SongMirror.cpp`
- **Master volume sits before the master effects**, so the limiter also catches a fader boost. The
  reverb bus is an engine-only track, isolated from solo, so a soloed track keeps its reverb.
  `engine/src/SongMirror.cpp` · `EffectTests.cpp`
- **Silence is -60 dB and the top is +6 dB** on both sides, so change both: `SILENT_DB` in
  `core/src/model/types.ts`, `silentDb` in `engine/src/SongMirror.cpp`.
- **The limiter is the program's own**, because the stock one overshoots and adds gain: a true
  ceiling, no makeup gain, its lookahead reported as latency so takes stay aligned.
  `engine/src/LimiterPlugin.cpp` · `EffectTests.cpp`
- **Values Tracktion cannot do are clamped**, so such a setting sounds like the limit instead of
  failing. `engine/src/Effects.cpp`
- **Only requested monitoring is heard** (interfaces monitor directly), but an armed drum track
  always plays its pads. Pad takes use merge mode, or the armed track's own clips go silent.
  `engine/src/EngineApp.cpp`
- **MIDI is scanned before the engine takes requests**, because a later rescan rebuilds every
  input and loses the pads of a running take. `engine/src/EngineApp.cpp`
- **Sound never falls back to another device**, which could move the click from headphones to room
  speakers. Inputs are the matching interface's capture ports in port order; an output match that
  finds nothing connects nothing. `engine/src/OutputRouting.h` · `SelfTests.cpp`
- **A device is offered only when the engine can take it.** The engine finds ports by a piece of
  their name, so each device's text is tried against every port of the computer first, and two
  devices with the same name are marked, since it may use one channel of each. A text that ends with
  a colon is a whole name, letter for letter: "Audio:" is never "Acme Audio:", and "Mix:" and "mix:"
  are two devices, or the engine would take one channel of each. An output made of others, like two
  screens that play the same, has no hardware port: the engine takes it by its whole name and only
  when no hardware port has that name. `core/src/audio/devices.ts`,
  `engine/src/OutputRouting.h` · `devices.test.ts`, `SelfTests.cpp`
- **Another output is taken by the engine that runs**, so the song plays on; only the input and the
  block size need a new start. Every move has a number, and the engine reports it when the sound is
  there and the delay of the new output is known: a take is put right by that delay, so REC is
  refused until then, and a move is refused during a take. What the server tells at once can be a
  guess, since a speaker that has to wake up tells its own delay late: it counts after 1.5 s, a later
  word after half a second without change. An output that is back by itself is measured in the same
  way, and because it can come while a take is being prepared, the engine looks once more when the
  take runs, and throws it away. The core listens before it asks, because the report can overtake
  the answer.
  `engine/src/JackDriver.cpp`, `engine/src/OutputRouting.h`, `core/src/audio/device-service.ts` ·
  `SelfTests.cpp`, `output-move.test.ts`
- **The engine says where its sound goes; the core does not work it out from the choice.** Another
  program can unplug or move it, and "no sound" has to be seen in the status bar without opening a
  panel. `engine/src/EngineApp.cpp` · `output-menu.spec.ts`
- **A change of device is over in the window when the engine has said so too.** The answer to the
  command and the engine's own word come over two connections, and either may be the first: "Sound
  engine offline" or the old name flashed up in between. The window counts how often it saw the
  engine come back, because before a new start it looks as connected as after it.
  `screen/src/actions-devices.ts` · `output-menu.spec.ts`
- **A core that lags far behind the engine misses positions and meters, never a change.** Those say
  it all again a moment later. A lost "its delay is known now" would refuse every take until the
  output changes once more. `engine/src/EngineApp.cpp`, `engine/src/SocketServer.cpp` ·
  `SelfTests.cpp`
- **Automatic means the desktop's default input, and it is followed only while nothing is going
  on.** An interface that comes in a take, an export or a playing song is used after it. One that was
  unplugged is waited for, not replaced by the laptop's microphone.
  `core/src/audio/device-service.ts` · `device-defs.test.ts`
- **One place says whether something is going on** (`Core.activity`), so that no caller forgets a
  case: a take, an export, a change of the device, the playback. Each counts from its command on, and
  is looked at and marked with no wait in between, or a take could begin on an engine that is just
  being stopped. `core/src/core.ts` · `device-defs.test.ts`, `recorder.test.ts`
- **REC and PLAY are refused while the device changes**, not kept waiting: they would hold the
  command queue, and STOP with it, for up to 20 s, and a take that begins by itself later is not the
  one that was played. `core/src/core.ts` · `device-defs.test.ts`
- **The core starts only the engine again that its own unit names** (`KB_ENGINE_UNIT`), so a core
  run by hand or by a test cannot touch an installed one. `share/units/` · `start.test.ts`
- **The engine never opens a window.** Its library shows a message box when a take has no sound in
  it yet, and waits for a click on it: a take stopped within 10 ms of its start held the engine, and
  every command after it, for ever. What the library has to say goes to the log, and a question gets
  the answer that changes nothing. `engine/src/EngineApp.cpp` (`KbUi`) · `NoWindowTests`,
  `try-again.spec.ts`
- **A lost device or audio server must not lose a take.** The take is finalised, and when the server
  shuts down the engine exits with code 1 so its service restarts it. `engine/src/JackDriver.cpp`,
  `EngineApp.cpp`
- **The engine library is fetched at pinned commits with six patches** and checked by tree hash.
  Without them a mono clip beside a stereo one plays 6 dB too loud, a clip that played past its end
  clicks when an edit or a new start brings the play line back into it, a take that starts just as
  the sound card asks for its next block lands a block early or late, the first sound through the
  reverb of a song that was just opened is louder than it is ever after, the reverb of a sound
  shorter than 25 ms comes out with the next sound instead of its own, and the first 9 ms of an
  exported file are 1.5 ms late when the song has a limiter, as every new one has.
  `engine/fetch-sources.sh` · `engine/patches/` · `mono-stereo.spec.ts`, `StaleSampleTests`,
  `AlignmentMatrixTests`, `ReverbBusTests`

## Starting

- **Every path is found from the program's own place**, so the same files run from a checkout, from
  `~/.local` and from `/opt`. `bin/`, `share/` · `start.test.ts`
- **A packaged copy brings its own Node**: its Electron with `ELECTRON_RUN_AS_NODE=1`, so nobody has
  to install one. A child that is to be Node needs that variable as well. `bin/lib.sh`,
  `core/src/agent/node-child.ts` · `start.test.ts`, `start.spec.ts`
- **An update adds a folder and moves one link.** Going back moves it back, and a copy that breaks
  off leaves the version in use alone. The version before stays, older ones go.
  `scripts/install.sh` · `install.test.ts`
- **The installer neither replaces nor removes what it did not write.** Its files carry a mark; a
  command or menu entry of another program stays and is named, and units that were there before come
  back with `--rollback` or the uninstaller. `scripts/install.sh` · `install.test.ts`
- **Installing starts nothing and waits for silence.** The window starts the sound, and an update
  under a song that plays or records is refused. `scripts/install.sh` · `install.test.ts`
- **`krasibeats doctor` gives one line per check and one thing to do about it.** `FIX` is something
  KrasiBeats needs, and makes it exit 1; `note` is something it works without, such as the agent or
  the sandbox. It works with nothing running, shows no home folder, and the installer ends with its
  words. `core/src/doctor/` · `checks.test.ts`, `doctor.test.ts`

## Window

- **Closing the window stops neither music nor a take**: sound lives in the core and engine
  services. `app/main.cjs`
- **The core answers only this machine, and only with its token**, because its commands record and
  write files: loopback, a Host check against DNS rebinding, a new 0600 token per run, no CORS and a
  strict CSP. The token is never logged or put on a command line. `core/src/server/` ·
  `http.test.ts`, `csp.spec.ts`
- **A token goes only to the process that owns the port** named in `core.json`, so a stale file
  cannot hand it to a stranger. `app/core-check.cjs` · `core-check.test.ts`
- **The window asks the internet for nothing.** Chromium fetches a spelling dictionary from a server
  at its first start, also where spell checking is off, so the list of languages is emptied before
  the first window. `app/main.cjs` · `offline.spec.ts`
- **The shell's token answer wins over the URL**, so a stale link cannot skip that check; no answer
  shows an error. `screen/src/api/startup.ts` · `startup.test.ts`, `shell.spec.ts`
- **Meter and transport events may be dropped for a slow window; song events never**, so a window
  cannot fall out of step with the song. `core/src/server/sse.ts`
- **One gesture is one command and one undo step.** Drags preview locally and send on release, key
  bursts send when the keys rest or when something else is done, and a refused value falls back to
  the song's. `screen/src/components/Fader.tsx`, `screen/src/api/key-burst.ts` ·
  `key-steps.spec.ts`, `refused-values.spec.ts`
- **Esc and Ctrl+Z take back what is not sent yet, and that is all they do.** An undo sent before a
  waiting level took back the edit before it, and the level came after that as a new step. Esc drops
  what the mouse holds in the same way. `screen/src/api/key-burst.ts`,
  `screen/src/actions-arrange.ts` · `key-steps.spec.ts`, `nudge.spec.ts`, `held.spec.ts`
- **A held level is a preview, not an edit**: it is heard while it moves and a drag stays one undo
  step. `mix.preview` overlays only the song the engine gets and expires 3 s after its last refresh.
  `core/src/mix-preview.ts`, `screen/src/api/preview.ts` · `mix-preview.test.ts`
- **A fader follows the pointer's travel and never jumps to the click**, and the first 4 px are only
  a shaking hand's, so a stray click cannot change a level during a take.
  `screen/src/components/Fader.tsx` · `held.spec.ts`
- **A menu keeps its rows in place**, so a row is found by position: one that cannot act is greyed,
  not removed, and each row runs the same action as its key.
  `screen/src/interaction/context-menu.ts` · `context-menu.test.ts`
- **The clip open in the drum grid stays.** Opening it chooses it, and Delete in there is for a hit.
  So CUT and DELETE are grey in its menu, and the keys say why. `leaving` in
  `screen/src/actions.ts` · `drums.spec.ts`
- **A drag on the body of a clip selects time, except on clips picked one by one**, which somebody
  collected to move. Clips just pasted are chosen too, but the next drag there often marks a stretch
  to cut out. The top bar, Shift and Ctrl take hold of clips in any case.
  `screen/src/interaction/selection.ts` (`dragGroup`) · `selection.test.ts`, `several-clips.spec.ts`
- **A copy from several tracks goes back onto them when one of them is clicked**: the click before a
  paste says when, and it has to land on some track. Else it goes from the chosen track down, all of
  it or nothing, because half of a copy would pass for the whole. `screen/src/api/contract.ts`
  (`pasteTargets`) · `contract.test.ts`, `several-clips.spec.ts`
- **What was copied last is what is pasted.** `Ctrl+V` is for clips and for links to a record: the one
  that came later counts. `screen/src/App.tsx` · `clipboard.spec.ts`
- **One record is one part.** WRITE DRUMS for a record whose clip is still in the song writes that clip
  anew, and so do the buttons that correct it; asked for in the menu of an empty track it goes there.
  `screen/src/interaction/record-job.ts` · `record-job.test.ts`, `record-again.spec.ts`
- **The lines above the drum grid are the bars of the song**, also for a clip that starts within a bar.
  Of a long clip it draws only what is in sight. `screen/src/interaction/drum-grid.ts` ·
  `drum-grid.test.ts`, `drums.spec.ts`
- **What a command made is chosen only if nothing else was chosen meanwhile.** A join writes new
  audio first: a clip clicked in that time lost the choice to it, and the next Delete took the wrong
  one. `chooseLater` in `screen/src/actions.ts` · `clips.spec.ts`, `tracks.spec.ts`,
  `import-drop.spec.ts`, `track-menu.spec.ts`, `drums.spec.ts`
- **DELETE TRACK asks nothing.** It is one undo step that brings back the clips, their takes and the
  effects, and the message after it names Ctrl+Z; a question would be clicked away unread.
  `screen/src/actions.ts` · `track-menu.spec.ts`
- **Scrolling by hand while the song rolls lets go of FOLLOW**, or the play line would pull the view
  straight back. A drum grid wider than its window follows the line under the same switch, and
  scrolling it lets go as well: a loop would take it away from the hand in every round.
  `screen/src/actions.ts`, `screen/src/components/DrumPlayLine.tsx` · `scroll-strip.spec.ts`,
  `drum-play-line.spec.ts`
- **In the AUDIO panel only USE THIS changes the sound**, since most changes start the engine again:
  a click, an arrow key or Enter on a line just chooses. An engine that is away for that reason
  raises no alarm. The menu over **OUT** changes the output with one click, as nothing stops for it.
  `screen/src/components/AudioPanel.tsx`, `OutputMenu.tsx` · `devices.spec.ts`,
  `output-menu.spec.ts`
- **"Unplugged" is said only of an interface that was there.** A computer without any input says so
  in the status bar, not in a banner that never goes. `screen/src/components/Banners.tsx` ·
  `devices.spec.ts`
- **A crowded status bar gives way in a fixed order**: the key hints, the words of undo and redo, the
  names of the devices. Their state, SOLO and the arrows of undo and redo always show: they are what
  somebody looks for when a song is silent or a step went wrong. `screen/src/styles/app.css`,
  `devices.css` · `devices.spec.ts`, `first-look.spec.ts`
- **Keys are matched by physical position**, to work on any layout. Space is play/stop outside text
  fields and lists, on buttons too; F9 records and stops in those as well, where it types nothing.
  `screen/src/interaction/keyboard.ts` · `keyboard.test.ts`, `recording.spec.ts`
- **Delete, Backspace and Ctrl+X take clips away only when the hand is on the song.** With a menu, a
  question or an effect open over it, or after a press in a panel beside it, they do nothing: the
  chosen clip went unseen behind it. The clip's own menu means the clip. `screen/src/App.tsx` ·
  `delete-behind.spec.ts`
- **A track's input list changes only while it is open.** On the closed one Chrome takes a letter or
  an arrow for a choice, which was sent unseen: R removed the track. The arrows open it, a letter
  does nothing. `screen/src/components/TrackHeader.tsx` · `tracks.spec.ts`
- **Only typed and agent text is selectable**, and native drag is off: a leftover selection turns a
  press into a browser drag. `screen/src/App.tsx` · `no-text-drag.spec.ts`
- **Every visible word passes WCAG AA in both styles.** Text on a panel takes `--text`; `--on` is
  for text on a colour fill only. `screen/src/styles/` · `contrast.spec.ts`
- **Rules the window cannot import from the core are repeated once each** (pre-roll, which takes a
  join keeps, the REC plan) and need the same change on both sides. `screen/src/api/take.ts`,
  `interaction/track-menu.ts`, `interaction/rec-plan.ts` · `rec-plan.test.ts`

## Known limits

- When the computer is so busy that one audio block takes about five times too long, the engine plays
  one silent block and the song goes on 5 ms later. A take and what was heard stay together. The
  virtual device leaves nothing out. `engine/src/EngineApp.cpp` · `SlowCallbackTests`
- Pad hits are lost if the engine crashes mid-take; audio takes are recovered from disk.
- A recorded pad hit can land up to half an audio block from where it was played.
- A clip keeps the name of its first take when a later one plays in it. The button **TAKE 3/3** tells
  which one plays.
- A sync reading against the grid or drum notes cannot be used to fix.
- Two drum tracks whose clips go onto one track: a hit there ends the ring of the hit before it on the
  same drum, and a closed hi-hat that of an open one, as on every drum track. Before, that ring went on
  under the other track. They stay clips all the same: a recording would keep that ring, but not one
  hit of it could be changed.
- A limiter on one of several tracks that become one can leave a difference of about -77 dB at the
  moment when the reverb goes to sleep. It does that by itself after a tenth of a second under -78 dB,
  and the few milliseconds by which a limiter looks ahead move that moment.
- The first play of a longer delay time can drop out.
- There is no play-range command: Space on a selection plays on past its end.
- A written bass note sounds for up to 4.4 s with the recorded sounds, and for up to 16 s with the
  computed ones. The grid draws its whole length.
- Moved notes of a bass that are not written yet are kept in the window: they are gone when it closes.
- Track and clip names cannot be copied from the window with the mouse.
- Drums read from a record: a handclap becomes a snare, and shakers, congas and other percussion are
  left out or taken for a hi-hat or a tom. A record that changes its time signature is counted in the
  one of the song all the way through. Held against the 23 songs of
  [MDB Drums](https://github.com/CarlSouthall/MDBDrums), whose drums people wrote down by hand (22
  minutes, metal to jazz; F-measure, 50 ms, all hits of the set together): kick 82, snare 77, hi-hats
  84, crash and ride 85, toms 55; an open hi-hat told from a closed one 44, and which tom it was, wrong
  every other time. Beats 94 and first beats of the bar 90 (70 ms, mean of the songs). The heights a hit
  needs and the loudness a record is brought to were chosen on the same songs, so expect a little less.
- Agent sessions start afresh after a core restart.
- No stereo input pair: `in12` is refused, but still read so old songs open (they record IN 1).

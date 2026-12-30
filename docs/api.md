# KrasiBeats core API (contract)

The core is one HTTP server on this computer. The window, `krasibeats call` and the agent all change
the song through the commands on this page. To connect an AI agent of your own, see
[agents.md](agents.md).

| Area | Commands |
|---|---|
| [Song](#song) | `song.*` |
| [Tracks](#tracks) | `track.*` |
| [Groups](#groups) | `group.*` |
| [Clips](#clips) | `clip.*` |
| [Time ranges](#time-ranges) | `range.*` |
| [Drums](#drums) | `drums.*` |
| [Bass](#bass) | `bass.*` |
| [Timing (sync)](#timing-sync) | `sync.*` |
| [Effects and mix](#effects-and-mix) | `effect.*`, `bus.setVolume`, `mix.*` |
| [Markers](#markers) | `marker.*` |
| [Loop, click, count-in](#loop-click-count-in) | `loop.set`, `click.set`, `countIn.set` |
| [Playing and recording](#playing-and-recording) | `transport.*` |
| [Undo](#undo) | `undo`, `redo`, `history` |
| [Export and import](#export-and-import) | `export.*`, `audio.import` |
| [Listening](#listening) | `analysis.*` |
| [Audio devices](#audio-devices) | `audio.devices`, `audio.setDevices` |
| [Agent](#agent) | `agent.*` |
| [Program](#program) | `app.info` |

Then: [Events](#events-sse-get-apieventsttoken), [Peaks](#peaks), [Files](#files),
[Test hooks](#test-hooks).

## Calling it

- **Address:** `http://127.0.0.1:<port>`. The port is in `$XDG_CONFIG_HOME/krasibeats/core.json`
  (`{port, pid}`; `$XDG_CONFIG_HOME` is `~/.config` when unset). The core takes 47800, or a free
  port when that one is busy.
- **Token:** the header `Authorization: Bearer <token>`. The token is in
  `$XDG_CONFIG_HOME/krasibeats/token` (mode 0600). A `GET` may carry it as `?t=<token>` instead, as
  the event stream does.
- **Host:** a request with another `Host` than `127.0.0.1:<port>` or `localhost:<port>` gets 403.
- **A command:** `POST /api/cmd` with the body `{ "name": string, "args": object }` answers
  `200 { ok: true, result, rev }`.
- **From a shell:** `krasibeats call song.setTempo '{"bpm": 100}'`.
- **The window:** `GET /` serves `screen/dist` without a token; the page reads the token from
  `location.hash` (`#t=`).
- **Agent turns:** the header `X-KB-Group: <id>` merges the command into that agent turn's single
  undo step. `krasibeats mcp` and `krasibeats call` set it from the env `KB_AGENT_GROUP`;
  `krasibeats mcp` without that sends `outside-agent`, which merges nothing. A call that carries the
  header counts as an agent's: `transport.stop` is refused during a take, and `analysis.listen`
  answers with text only. A call of a turn that is over gets a 400: "This agent turn is over, so
  nothing was changed".

### Units

- Beats are quarter notes from the song start (0 to 100000); a length is 1/960 to 100000 beats.
- `db` is decibels. The volume and send of a track, and the volume of a bus, are -60 to 6. Pan is
  -1 (left) to 1 (right).
- All ids are strings. Those of a song's tracks, clips, notes, markers and effects are at most
  200 characters.
- A name is 1 to 100 characters. A list of `clipIds` holds 1 to 2000 ids, a list of `trackIds`
  1 to 1000.
- `?` after an argument or a result field means it may be left out.

### Errors

| status | when |
|---|---|
| 400 | `{ ok: false, error }`: bad arguments, an unknown command, not possible now, or a body that is not JSON. `error` is a plain sentence. |
| 401 | the token is missing or wrong |
| 403 | the `Host` is another one |
| 404 | no such route or file |
| 413 | the body is larger than 5 MB |
| 500 | a fault inside the core; its log says more |

A refused command (400) leaves one line in the core's log, `Refused <name>: <error>`, cut at 300
characters. The arguments are not in it, but the error sentence may quote an id, a name or a path.
The token never is.

### The undo column

- `yes`: one undo step. A name in quotes is what the history calls it.
- `session`: a session setting. It is saved with the song and is never part of undo.
- `–`: no undo step.
- A command that changes nothing makes no undo step, no new `rev` and no `song` event.
- ‡ after a command name: the agent is not given it as a tool. (It reads the song with a tool of its
  own, `song_summary`.)

## Song

| command | arguments | result | undo |
|---|---|---|---|
| `song.get` ‡ | `{}` | `{ song, songDir }` | – |
| `song.new` ‡ | `{ name }` | `{ songDir }` | – (fresh history) |
| `song.open` ‡ | `{ path }` | `{ songDir }` | – (fresh history) |
| `song.importMagda` ‡ | `{ path }` | `{ songDir, tracks, clips, files, warnings: string[] }` | – (fresh history) |
| `song.demo` ‡ | `{}` | `{ songDir }` | – (fresh history) |
| `song.list` ‡ | `{}` | `{ songs: { name, path, modified }[] }` | – |
| `song.versions` | `{}` | `{ versions: { id, at, tracks, clips, seconds }[] }` | – |
| `song.restoreVersion` | `{ id }` | `{}` | yes, "Go back to an earlier version" |
| `song.rename` | `{ name }` | `{}` | yes |
| `song.setTempo` | `{ bpm }` 40..300 | `{}` | yes |
| `song.setTimeSig` | `{ num, den }` | `{}` | yes |

`song.new`: 400 when the open song cannot be saved, and during a take.

`song.open`: `path` is a song folder or its `song.json`. 400 as `song.new`.

`song.importMagda`: `path` is a MAGDA project (`.mgd`), which is only read. Other commands go on
while its recordings are copied. 400 as `song.new`, when no clip can be brought over, and "Another
song was opened meanwhile, so nothing was imported".

`song.demo`: makes a new song "Demo Song", then "Demo Song 2", …: sixteen bars at 110 BPM with two
guitars, a bass and drums, all played by code, and the markers VERSE and CHORUS. It takes a second
or two, and other commands go on meanwhile. 400 as `song.new`, "Stop recording before opening the
demo song" during a take, also one that began meanwhile, "Another song was opened meanwhile, so the
demo song was not opened", "The demo song is being made already" while one is, and when the disk is
full or the songs folder cannot be written to.

`song.list`: the newest comes first.

`song.versions`: the copies in the song's `versions/`, newest first: at most one a minute, none of a
state that is there already, and the newest 20 are kept. `at` is an ISO time, `seconds` runs up to
the end of the last clip. A version that does not open is left out.

`song.restoreVersion`: `id` comes from `song.versions`. The tracks, clips, effects, tempo, time
signature, sample rate, markers, reverb and master become that version's. The song keeps its name
and its session; a track that comes back gets its input and mute, but is neither armed nor solo. The
state before is kept as a version first, unless a version holds it already. Restoring the present
state changes nothing. 400 "Stop recording first" during a take, and when the version is gone or
damaged.

`song.setTempo`: refused while recording. Recorded audio stays where it is in seconds; drum clips,
markers and the loop stay on their beats.

`song.setTimeSig`: `num` 1 to 32, `den` 1, 2, 4, 8, 16 or 32. Refused while recording.

## Tracks

| command | arguments | result | undo |
|---|---|---|---|
| `track.add` | `{ kind: 'audio'\|'drums', name?, input?, index? }` | `{ trackId }` | yes |
| `track.duplicate` | `{ trackId, clips? }` | `{ trackId }` | yes, "Duplicate track" |
| `track.double` | `{ trackId }` | `{ trackId }` | yes, "Double track" |
| `track.remove` | `{ trackId }` | `{}` | yes |
| `track.rename` | `{ trackId, name }` | `{}` | yes |
| `track.move` | `{ trackId, toIndex, groupId?: string\|null }` | `{}` | yes |
| `track.consolidate` | `{ trackIds, name? }` | `{ trackId, how, reverbInside }` | yes, "Make one track" |
| `track.setColor` | `{ trackId, color }` | `{}` | yes |
| `track.setVolume` | `{ trackId, db }` -60..6 | `{}` | yes |
| `track.setPan` | `{ trackId, pan }` -1..1 | `{}` | yes |
| `track.setSend` | `{ trackId, db }` -60..6 | `{}` | yes |
| `track.setInput` | `{ trackId, input }` | `{}` | session |
| `track.arm` | `{ trackId, on }` | `{}` | session |
| `track.monitor` | `{ trackId, on }` | `{}` | session |
| `track.mute` | `{ trackId, on }` | `{}` | session |
| `track.solo` | `{ trackId, on }` | `{}` | session |

`track.add`: without `name` the track gets the next free `AUDIO` or `DRUMS` name; without `index` it
goes to the bottom. `input` is as in `track.setInput`. Between two tracks of a group it is one of
them.

`track.duplicate`: the copy sits right below, named with the next free number (GUITAR → GUITAR 2),
with the same colour, effects (with new ids), volume, pan, send and input. It is not armed,
monitored, muted or solo. Its clips play the same files. `clips` defaults to true; false leaves the
clips out. It is in the same group. 400 "Stop recording first" during a take.

`track.double`: an empty audio track right below, named, coloured and sounding as `track.duplicate`
does, for playing the part a second time. A source near the middle (pan closer to it than 0.05) goes
to -0.7 and the new track to +0.7; else the new track takes the mirrored pan. The new track is
armed, the source is not: arming is a session setting, so undo leaves the source unarmed. 400 for a
drum track, and "Stop recording first" during a take.

`track.remove`: 400 "That track is recording; stop recording first" for a track in the running take,
"Stop recording first" for any other during a take.

`track.move`: a `toIndex` past the end puts the track at the bottom. `groupId` says which
[group](#groups) it is in afterwards, `null`: in none. Without it a track that comes between two
tracks of a group is one of them, one at the edge of its own group stays in it, the only track of a
group takes the group along, and any other is in no group.

`track.consolidate`: makes one track of two or more, and the song sounds as before. Tracks without
clips go with the others and have no say in the rest.
- `how` is `clips` when the tracks have the same kind, fader, pan, reverb send and effects, no clip
  lies on another, and no gate, compressor or limiter is on. The clips then move onto the first
  track, with their takes.
- Else it is `recording`: what the tracks play, with their effects, faders and pans, becomes one
  stereo WAV (32-bit float) in the song's `audio/`. A new track plays it, with the fader at 0 and no
  effects: one clip for each stretch, to the end of what rings after it. A pause shorter than a bar
  stays inside a clip. Takes, notes and effects of the old tracks are there again after an undo, and
  the song with all of them is kept as a version first (`song.versions`).
- The new track sends to the reverb what each of the old ones did. When they sent different amounts,
  the reverb is in the recording: `reverbInside` is true and the send is off.
- It is where the first track with clips was, in what is left of that one's group, and on solo when
  they were. A whole group gives it its name and its colour, and is gone. `name` is another name.
- A recording stops the playback and takes some seconds; the other commands go on meanwhile.
- 400, with nothing changed: when a track with clips is muted, by its own M or its group's; when some
  are on solo and some are not; when nothing is heard; when a recording is missing or unreadable;
  when a fader is all the way down, or the sends differ and a gate, compressor or limiter on the
  reverb bus works on all of them together, or that version cannot be written (`recording` only);
  when these tracks were changed or another song was opened meanwhile; "Stop recording first" during
  a take; and when `export.wav` would be refused.

`track.setColor`: `color` is `blue`, `green`, `orange`, `pink` or `yellow`.

`track.setInput`: an audio track takes `in1`, `in2` or `none`, a drum track `midi` or `none`. `in12`
is refused in v1, here and by `track.add`.

## Groups

A group keeps tracks together: the guitars, the voices. They stand one after the other, and the
window shows them all or only the group. A track is in one group at most, and a group whose last
track goes is gone. A group is no stage of the sound: its fader moves the faders of its tracks, and
its M and S count for each of them.

| command | arguments | result | undo |
|---|---|---|---|
| `group.create` | `{ trackIds, name? }` | `{ groupId }` | yes, "Group tracks" |
| `group.set` | `{ groupId, name?, color?, trackIds? }` | `{}` | yes, "Change group" |
| `group.remove` | `{ groupId }` | `{}` | yes, "Ungroup tracks" |
| `group.move` ‡ | `{ groupId, toIndex }` | `{}` | yes |
| `group.setVolume` | `{ groupId, db }` -60..6 | `{ db }` | yes |
| `group.mute` | `{ groupId, on }` | `{}` | session |
| `group.solo` | `{ groupId, on }` | `{}` | session |
| `group.open` ‡ | `{ groupId, on }` | `{}` | session |

`group.create`: the tracks come together where the first of them is, in the order they had. Without
`name` the group is called by the words that all their names begin with (GUITAR for GUITAR and
GUITAR 2), else `GROUP`, `GROUP 2`. It takes the colour of its first track.

`group.set`: `trackIds` are all the tracks that the group has afterwards. It stays where it is; who
is new to it goes to its end. `color` is as in `track.setColor`.

`group.remove`: the tracks stay where they are and sound as before. An M or S that was on for the
group is then on for each of them, so nothing begins or stops to sound. The same goes for a single
track that leaves its group, by a command or by undo. An undo that puts it back takes that M or S
away again, as long as the one of the group is on.

`group.move`: `toIndex` counts the tracks that are not in the group. In the middle of another group
it goes below that one.

`group.setVolume`: the loudest fader of the group goes to `db`, the others keep their distance to
it. A fader that is all the way down stays there, unless all of them are: then all go to `db`. The
group goes down no further than where the next one would be all the way down as well. The answer says
where the loudest fader is now.

`group.mute`, `group.solo`: the tracks' own M and S stay as they are and count besides.

## Clips

| command | arguments | result | undo |
|---|---|---|---|
| `clip.move` | `{ clipIds, delta, toTrackId? \| rows?, copy? }` | `{ moved, created?, note? }` | yes, "Move clip(s)" or "Copy clip(s)" |
| `clip.trim` | `{ clipId, edge: 'start'\|'end', to }` | `{ start, length, note? }` | yes |
| `clip.split` | `{ at, clipIds?, trackIds? }` | `{ created: string[] }` | yes |
| `clip.duplicate` | `{ clipIds, count? }` 1..64 | `{ created: string[] }` | yes, "Duplicate" or "Repeat clips ×N" |
| `clip.delete` | `{ clipIds }` | `{}` | yes |
| `clip.join` | `{ clipIds }` | `{ clipId, droppedTakes }` | yes |
| `clip.paste` | `{ clips: Clip[], trackId, at }` | `{ created }` | yes |
| `clip.setTake` | `{ clipId, take }` | `{}` | yes |
| `clip.removeTake` | `{ clipId, take }` | `{}` | yes, "Remove take" |
| `clip.setGain` | `{ clipId, db }` -60..12 | `{}` | yes |
| `clip.normalize` | `{ clipIds, peakDb? }` -24..0 | `{ clips: { clipId, db }[], note? }` | yes, "Normalize" |
| `clip.setFades` | `{ clipId, fadeIn?, fadeOut? }` | `{}` | yes |
| `clip.rename` | `{ clipId, name }` | `{}` | yes |

During a take no command takes a clip away, since undo would have to take the take back first.
`clip.delete`, `clip.join`, `clip.removeTake` and `range.delete` answer 400 "Stop recording first";
one that would cover a whole clip (a move, a paste, a copy) "Stop recording first: this would take
the clip NAME away". Covering a part of one is allowed.

`clip.move`: `delta` is in beats; `toTrackId` moves all of them to that track. The group stops at
the song start. `moved` is how many beats the clips really moved; when that is not `delta`, `note`
says why in a plain sentence ("Moved by -5 beats, not -10: …", "Nothing moved: …"). Clips that the
moved ones land on are overwritten. 400 when a clip cannot go on that kind of track.
- `rows` moves every clip that many tracks down, or up when negative, so a group from several tracks
  stays one. 400 when the song has no track there for one of them, and with `toTrackId`.
- `copy: true` leaves the clips where they are and puts copies there; `created` has their ids, in
  time order.

`clip.trim`: `to` is an absolute beat. The edge stops at the neighbouring clip; the start also at
beat 0 and where the recording of the playing take starts. The end may go past the end of the
recording. The result is the clip as it is now; `note` is a plain sentence when the edge stopped
early ("The recording starts here, so the clip cannot start earlier").

`clip.split`: without `clipIds` and `trackIds` every clip under `at` is split; `clipIds` wins over
`trackIds`. 400 "No clip at beat N to split".

`clip.duplicate`: the copies land right after the end of the last selected clip, over what is there.
`count` repeats the selection end to end; the step is called "Duplicate", or "Repeat clips ×N" when
`count` is above 1. `created` is in timeline order.

`clip.join`: the clips of one track, at least two, in any order, with no other clip between them.
Each clip keeps only its playing take unless the clips are pieces of one clip; `droppedTakes` counts
the takes left out. Their files stay, and undo brings the takes back. `takesLostByJoin` in
`core/src/model/clip-ops.ts` says which before joining. 400 when a recording it would have to render
is missing or unreadable: nothing is joined.

`clip.paste`: `clips` are as `range.copy` gives them, starts relative to 0. They get new ids and
overwrite what is there. 400 when a clip cannot go on that kind of track.

`clip.setTake`: `take` is the index of the take.

`clip.removeTake`: `take` is the index. The same take plays on; when it is the one removed, the take
that gets its place plays. The file stays. 400 for the only take of a clip.

`clip.normalize`: sets each clip's gain, `db`, so that the loudest sample it plays, fades included,
reaches `peakDb` (default -1). Silent clips (below -60 dB) and drum clips are left alone and not
listed. A clip takes at most +12 dB; `note` says when that is not enough, or that there is no sound
at all. 400 when every clip is a drum clip, when a recording is missing or unreadable (nothing is
changed), and "Stop recording first" during a take.

`clip.setFades`: `fadeIn` and `fadeOut` are seconds (0 to 600), held to the length of the clip.

## Time ranges

| command | arguments | result | undo |
|---|---|---|---|
| `range.split` | `{ trackIds, start, end }` | `{ created }` | yes |
| `range.delete` | `{ trackIds, start, end }` | `{}` | yes |
| `range.duplicate` | `{ trackIds, start, end }` | `{ created }` | yes |
| `range.copy` | `{ trackIds, start, end }` | `{ clips: { trackId, clips: Clip[] }[] }` | – |
| `range.paste` ‡ | `{ clips: { trackId, clips: Clip[] }[], at }` | `{ created }` | yes, "Paste" |
| `range.effect` | `{ trackIds, start, end, style }` | `{ tracks: { trackId, from }[], text }` | yes, "Effect for a stretch" |

`start` and `end` are beats; 400 "The selection is empty" when they are less than 1/960 apart.

`range.delete`: what comes after the range stays where it is.

`range.duplicate`: the copy lands at `end`.

`range.paste`: takes `clips` as `range.copy` gives them, with any `trackId`, and puts each part onto
its track at `at`, as `clip.paste` does for one. A track without clips in the copy stays as it is.
400 when a clip cannot go on that kind of track, or when there is no clip at all: nothing is pasted
then.

`range.effect`: an effect for one stretch (an intro, a break, the last bar). On each track the
stretch moves to a new track right below with the same effects, volume, pan, send, color, mute and
solo, and what the style adds goes to the end of that track's chain. `from` is the track it came
from.
- `radio`: an `eq` with -18 dB at `lowFreq` 400 and at `highFreq` 3500, and +5 at `mid1Freq` 900.
- `echo`: a `delay` of a dotted eighth at the tempo of the song as it is now, `feedback` 40, `mix`
  35, and a little `reverb`.
- `space`: a `reverb` with `size` 90, `damping` 40 and `mix` 55, and a fade-in of two bars at most.
- `swell`: a fade-in over the whole stretch and no effect. Pieces of one take close again for it;
  separate takes rise step by step, by their gains.
- The new track is called `<name> RADIO` and so on, with the next free number.
- The clips are cut at `start` and `end`; what lies outside stays as it is, and no file is written.
  Inside a fade a cut would change that, so it is a 400 which says where to cut instead (a fade of up
  to 50 ms only keeps an edge from clicking and does not count).
- A track without a clip there is left alone, and `text` says so. `text` is plain words: which bars
  of which tracks, how they sound now and where they are.
- 400 during a take, for a drum track, and when no track has a clip there.

## Drums

| command | arguments | result | undo |
|---|---|---|---|
| `drums.addClip` | `{ trackId, start, length }` | `{ clipId }` | yes |
| `drums.addNote` | `{ clipId, beat, drum, velocity? }` | `{ noteId }` | yes |
| `drums.removeNote` | `{ clipId, noteId }` | `{}` | yes |
| `drums.setVelocity` | `{ clipId, noteId, velocity }` | `{}` | yes |
| `drums.addNotes` | `{ clipId, notes: { beat, drum, velocity? }[] }` | `{ noteIds }` | yes, "Add hits" |
| `drums.setNotes` | `{ clipId, notes }` | `{ noteIds }` | yes, "Replace hits" |
| `drums.quantize` | `{ clipId, grid, strength?, noteIds? }` | `{ moved }` | yes, "Quantize" |
| `drums.notes` | `{ clipId, start?, end? }` | `{ notes: { id, beat, drum, velocity }[] }` | – |
| `drums.fromTrack` | `{ sourceTrackId, start?, end?, targetTrackId?, style?, intensity?, fills?, feel?, replace?, newTrack? }` | `{ trackId, clipId, notes, summary }` | yes, "Write drums" |
| `drums.fromRecord` | `{ link \| path, start?, end?, bpm?, shift?, feel?, tempo?, at?, targetTrackId?, replace?, newTrack?, instead? }` | `{ trackId, clipId, title, notes, bars, bpm, sure, start, seemsIn?, summary }` | yes, "Drums from a record" |
| `drums.stopReading` | – | `{ stopped }` | – |

Beats in these commands are from the start of the clip, except in `drums.addClip`,
`drums.fromTrack` and `drums.fromRecord`. `drum` is `kick`, `snare`, `hatClosed`, `hatOpen`, `tomHigh`, `tomMid`,
`tomFloor`, `crash` or `ride` ([song-format.md](song-format.md)). `velocity` is 1 to 127, default
100.

`drums.addNotes`: 1 to 2000 hits, each checked as `drums.addNote` checks one (inside the clip,
velocity). The same drum on the same beat takes the new velocity. One bad hit refuses the whole
call. `noteIds` has one id per hit, in order.

`drums.setNotes`: 0 to 2000 hits that replace every hit of the clip, checked as `drums.addNotes`.

`drums.quantize`: `grid` is `1/4`, `1/8`, `1/8T`, `1/16`, `1/16T` or `1/32` (T = triplet).
`strength` (0 to 1, default 1) is how much of the way each hit goes to the nearest grid line of the
song. `noteIds` moves only those hits. `moved` is how many hits moved. Two hits of one drum that
land on one spot become the louder one; a hit whose nearest line lies outside the clip stays where
it was played. 400 "Stop recording first" during a take.

`drums.notes`: the hits from `start` up to but not at `end`, by default the whole clip, sorted by
beat, then drum. 400 "end must be after start", and "Clip … is not a drum clip".

`drums.fromTrack`: hears the audio track with the function of `analysis.listen` and writes one drum
clip over the span heard.
- `style` is `follow` (default), `half-time` or `driving`; `intensity` 1 to 3 (default 2); `fills`
  is true by default.
- `feel`: `grid` (default) puts the hits on the song's beats. `player` puts the kick and the crash
  on the attacks as heard, and the snare, hats and fills on the player's own lean around that beat.
  Both follow the player's own beats and bare accents. With `player` the summary says "(follow, on
  the playing)".
- The source must be an audio track with a recording; 400 "Nothing to play to…" when it has no clear
  notes there.
- It writes to `targetTrackId`, else the first drum track, else a new `DRUMS`. Clips already in the
  span are a 400 that names the bars, unless `replace`.
- `newTrack: true`: a new drum track instead, with the first free name of `DRUMS`, `DRUMS 2`, …, in
  its place by number among the tracks named so (else below the first drum track); the player's
  clips are untouched. 400 together with `targetTrackId` or `replace`.
- `notes` is how many hits. `summary` is one sentence in bars; with `newTrack` it names the track
  ("…, on a new track DRUMS 2").
- 400 "Stop recording first" during a take.
- The hearing has 20 s, its wait in line included. Then 400 "Track NAME took too long to hear" (with
  ": try a shorter stretch" when `start` or `end` was given), or "Another hearing is still running:
  try again in a moment" when the 20 s went in waiting, or "Another hearing ran first and the time
  ran out: try again in a moment" when it started after more than half of them. `bass.fromTrack` has
  the same three; with `bassist`, `riff` and `roots`, which read every note, it has 40 s. The core
  keeps the last two such hearings, so another style or feel over the same recording needs no new one.
- The same call again while the first still runs: 400 at once, "These drums are already being
  written: wait a moment".

`drums.fromRecord`: hears the drums in a finished mix and writes them as one drum clip in the bars
of the song.
- `link`: a YouTube link, or a text with one in it. Only the id of the video goes on, to the
  `yt-dlp` of this computer. YouTube turns down some downloads by chance: it is tried up to six
  times. `path`: any sound file ffmpeg reads, by its full path. One of the two.
- `start` and `end` in **seconds** of the record read a part of it: at least 1 second, at most 20
  minutes at once.
- `bpm`: about how fast it is, when it was counted at half or twice the tempo; one that its hits do not
  fit is refused (as triplets they fit a third, two thirds and one and a half times the tempo, too).
  `shift` (-16 to 16): the bar starts so many beats later. Both use what was heard before: the last four
  records are kept until the program closes, so such a call takes well under a second. `instead`, the
  `clipId` of the earlier reading: the new clip takes its place, at its start and on its track. When it
  gets longer and another clip is in the way, it goes to another track.
- `feel`: `record` (default) puts each drum as early or late as it usually is at that place of the
  bar, `grid` puts every hit on the nearest line.
- `tempo`: `record` gives the song the tempo of the record, `song` leaves the song's. Left out, a
  song with no other clip takes it and one with clips keeps its own. The notes are in beats either
  way.
- `at` (beats, default 0) is where bar 1 of the clip goes. The first bar with drums is bar 1.
- It writes to the first drum track with nothing in that span, else to a new one. With
  `targetTrackId`, `replace` or `newTrack` as `drums.fromTrack`.
- The bars are counted in the time signature of the song, 3/4, 6/8 or 7/8 as well. When the kicks and
  snares do not come back after such a bar, but do after one of 4/4, 3/4, 5/4 or 7/8, the result has
  it in `seemsIn` ([7, 8]), and the `summary` says to set the song to it (`song.setTimeSig`) and to
  read the record again. 7/8 and 5/4 are mostly found that way; a waltz mostly is not: two of its bars
  look like one of 4/4 that swings. Nor is a record in 4/4 when the song is in 3/4 or 5/4.
- `title` is the video's, or the file's name. `bpm` is what was counted, `start` the second of the
  record where bar 1 is, below 0 when the record begins in the middle of that bar. `sure` (0 to 1): how
  sure tempo and start of the bar are; below 0.9 the `summary` says how to correct them.
- It runs beside the queue: the song can be edited and played meanwhile, and `reading` events say how
  far it is. One record at a time. `drums.stopReading` ends it; the call that waits gets 400 "Reading
  the record was stopped".
- The first reading downloads what it reads with into the settings folder: `drum-reader/adtof.pth`
  (3.6 MB) hears the drums, `drum-reader/beat-this-small.ckpt` (8.5 MB) helps to find the first beat of
  the bar. They are not part of KrasiBeats. The authors of the first allow non-commercial use only
  (CC BY-NC-SA 4.0); the second has the MIT licence, and a record is read without it when it cannot be
  downloaded: then the `summary` says so, and the next call reads the record again once it is here.
  The sound itself is deleted as soon as it was heard.
- 400 "There are no drums in it", "There are too few drums in it to count its bars: read a longer
  part", "Its drums cannot be counted at N bpm", "Reading a link needs yt-dlp…", "Could not read this
  link: …", "Could not read this record: …", "Another record is being read: wait until it is done, or
  stop it first", "Another song was opened meanwhile, so no drums were written", and "Stop recording
  first" during a take.

## Bass

| command | arguments | result | undo |
|---|---|---|---|
| `bass.fromTrack` | `{ sourceTrackId, start?, end?, targetTrackId?, style?, sound?, transpose?, feel?, replace?, newTrack? }` | `{ trackId, clipId, file, notes, summary }` | yes, "Write bass" |
| `bass.notes` | `{ clipId }` | `{ notes: BassNote[], sound, tempo, source }` | – |
| `bass.write` | `{ notes: BassNote[], start?, trackId?, clipId?, takeId?, sound? }` | `{ trackId, clipId, file, notes }` | yes, "Change bass" |

`bass.fromTrack`: as `drums.fromTrack`, for a bass line.
- `style`: how it follows the guitar.
  - `bassist` (default): the riff as played, note by note, with small changes. Under a chord the
    guitar holds, it keeps the beat and ends on the octave. Into every second bar line it plays a
    lead-in of one to three sixteenths, where the guitar leaves room for it.
  - `riff`: every note that was read, and nothing else.
  - `roots`: one long note on each chord, the root that sounds longest in each half of a bar. A chord
    of more than 4 s is struck again, because a string has rung out by then; where the guitar rests
    for a beat, so does the bass.
  - `follow` and `eighths`: only the roots, on the player's rhythm or in straight eighth notes. Both
    are on the beats already, those of the song or, in a take that does not follow the song, the
    player's own: `feel` changes nothing.
- `sound`: `both` (default: the lows of the fingers under the attack of the pick), `finger`, `pick`
  or `dirt` (the pick through a driven amp) are recorded notes of real basses; `pluck` and `fuzz` are
  a computed string. A recorded note rings for up to 4.4 s, a computed one for up to 16 s.
- `transpose`: semitones from the recording to the bass, -36 to 12. Left out, the bass plays an octave
  lower, and a phrase whose middle would still lie above A2 another octave lower. Given, it is exactly
  that: only a phrase that would go below 21 or a note above 67 moves by whole octaves, and `summary`
  says how many notes did.
- `feel`: `player` (default) starts each note where the guitar does; `grid` puts it on the song's
  sixteenths or triplets.
- It renders `audio/bass-<stamp>.wav` and `audio/bass-<stamp>.wav.notes.json` at the guitar's tuning
  as heard (kept in the notes file as `tuningCents`) and puts a plain audio clip over the span
  heard.
- The clip's gain puts the RMS of its notes at the guitar's level in the mix (the 80th percentile of
  the heard bar levels plus the source fader) and 1 dB over it: -30 to 4 dB, -9 when there is
  nothing to follow. A new take keeps the clip's gain.
- It writes to `targetTrackId`, else the audio track named BASS, else a new `BASS` under the source.
  The exact span of a written bass clip adds a take to that clip, unless that clip plays these very
  notes, made the same way: then nothing changes, there is no undo step, and `summary` is "Nothing
  new in <source track>: the bass stays as it is." "The bass cannot go on the track it listens to".
- `newTrack: true`: a new audio track instead, with the first free name of `BASS`, `BASS 2`, …, in
  its place by number among the tracks named so, else under the source; the player's clips are
  untouched. 400 together with `targetTrackId` or `replace`.
- `notes` is how many. `summary` says "at the level of <source track>" unless the gain was held to
  its limits, and names a new track as `drums.fromTrack` does.
- Undo leaves the files; redo finds them.
- The same call again while the first still runs: 400 "This bass is already being written: wait a
  moment".

`bass.notes`: the notes of a written bass clip, in the song's beats from the clip's current start. A
note that began before the clip (after a split or a left trim) comes from beat 0 with what is left
of it; none is shorter than 1/64 beat. `tempo` is what the WAV was rendered at. `source` is
`{ trackId, style, feel, transpose }` when `bass.fromTrack` made it: `transpose` only when it was
given, and a file from 1.0 has no `feel`. A clip made by `bass.write` has no `source`; one that it
rewrote keeps its own. 400 "This clip was not written by the bass writer" for a recording, and "The
notes of this bass are missing. Make the bass again" when only the notes file is gone.

`bass.write`: 1 to 5000 notes, MIDI 21 (A0) to 67; a note is at least 1/64 beat long, velocity 100 when
left out (1 to 127). It is one voice: a note is cut where the next begins and at the end of the
clip, and of two on one beat one is dropped.
- With the `clipId` of a written bass: a new take of it, at the tuning in its notes file (none =
  A440). `start` may be left out; when given it is the clip's start. A note that starts at or after
  the end of the clip is refused. `sound` defaults to that of the old take. With `takeId`, the take
  that the notes were read from, nothing is written once the clip plays another one: 400 "This bass
  plays another take by now: look at its notes again".
- Without `clipId`: `start` is required. It makes a new clip of whole bars on `trackId`, or on BASS,
  at the tuning and clip gain of the nearest written bass on that track (none = A440, -9 dB).
  `sound` defaults to `both`. 400 when that span holds clips.
- 400 "That bass would be longer than 30 minutes: write it in parts" for a clip longer than that.
- Refused during a take.

## Timing (sync)

| command | arguments | result | undo |
|---|---|---|---|
| `sync.check` | `{ trackIds?, clipIds?, reference? }` | `{ reference, clips: SyncReading[], text }` | – |
| `sync.fix` | `{ clipIds, reference? }` | `{ moved: { clipId, ms }[], skipped: { clipId, why }[] }` | yes, "Sync clip" / "Sync clips" |
| `sync.lean` | `{ trackIds?, clipIds?, ms, reference? }` `ms` -60..60 | `{ moved: { clipId, ms }[], text }` | yes, "Lean back" / "Push ahead" |

`sync.check`: how early or late each clip plays.
- `reference` is `'grid'` (default, the song's beats) or a track id: its audio, or its notes when it
  is a drum track.
- Without a target it reads every audio clip. Clips on the reference track are not measured.
- `SyncReading` is in `core/src/audio/parts-types.ts`. `offsetMs` above 0 means it plays late.
- `verdict`: `in-sync` below 10 ms, `unsure` below a confidence of 0.5, `drifts` when start and end
  differ by 20 ms or more and that stands out from the scatter.
- `text` is the readings as plain lines. Against the grid or drum notes it says once that the
  reading is rough: chords can read up to 30 / 15 ms late.
- 400 while a take records, for a drum clip or drum track as target, and for a reference track with
  no audio or no notes.

`sync.fix`: moves clips into time, only against another audio track.
- With `reference` left out, `'grid'` or a drum track, nothing moves and every clip comes back in
  `skipped` with a plain `why`. Else it measures them again as `sync.check` does.
- Only `late` and `early` clips move. `in-sync`, `unsure`, `drifts` and the reference track's own
  clips are skipped with a plain `why`.
- `ms` is how far the clip's sound moved; negative is earlier, as the `delta` of `clip.move`.
- The clip moves with its sound. Where the song start or the neighbouring clip of its track is in
  the way, that edge stays there and its takes start that much further in, so no other clip changes
  and no file is written.
- No undo step when nothing moved.
- 400 while a take records, for a drum clip, an unknown clip or an unknown track.

`sync.lean`: parts a little behind the beat ("laid back", `ms` above 0) or ahead of it ("pushing",
below 0).
- Everything named moves by the same amount, so parts that sit together stay together. `trackIds`
  stands for every recording on those tracks.
- Without `reference`, or with `'grid'`, they move by exactly `ms` from where they are. `text` says
  so and nothing more, because a reading against the beats is rough.
- With `reference`, an audio track, they are read against it as `sync.check` does and then moved so
  that all together they sit `ms` behind it. `text`: "They sat 13 ms ahead of REAL DRUMS. Moved 33
  ms later: now 20 ms behind it." When none of them can be read they move by `ms`, and `text` says
  so. The reference itself never moves. When under 2 ms are missing nothing moves.
- They move as in `sync.fix`: an edge stays at the song start and at a neighbour that was not named.
  Touching clips that move together lose nothing.
- No undo step when nothing moved.
- 400 while a take records, for a drum clip or a drum track (also as the reference), when nothing is
  named, for tracks without a recording, and for `ms` 0 without a reference.

## Effects and mix

| command | arguments | result | undo |
|---|---|---|---|
| `effect.add` | `{ target, type, index? }` | `{ effectId }` | yes |
| `effect.remove` | `{ target, effectId }` | `{}` | yes |
| `effect.set` | `{ target, effectId, params }` | `{}` | yes |
| `effect.toggle` | `{ target, effectId, on }` | `{}` | yes |
| `effect.move` | `{ target, effectId, toIndex }` | `{}` | yes |
| `bus.setVolume` | `{ bus: 'reverb'\|'master', db }` -60..6 | `{}` | yes |
| `mix.balance` | `{ trackIds, tone? }` 2 to 8 tracks | `{ tracks: { trackId, lufs, volume, eq? }[], text }` | yes, "Balance tracks" |
| `mix.preview` ‡ | `{ target, volume?, pan?, send?, clear? }` | `{}` | – |

`target` is a track id, `'reverb'` or `'master'`. `type` is `gate`, `eq`, `compressor`, `delay`,
`reverb` or `limiter`; their parameters and ranges are in [song-format.md](song-format.md#effect).

`effect.set`: `params` may hold only some of the parameters. An unknown name is refused, a value
outside its range is held to it.

`mix.balance`: tracks that do the same job (two rhythm guitars) become equally loud and, unless
`tone` is false, more alike in tone.
- They are measured from their recordings, over the stretches where all of them have a clip, the
  first 90 s of those. The gains of the clips and the faders count; the pan and the effects do not,
  and `text` names every track that has an effect switched on.
- Faders: all end equally loud (EBU R128) and the group as loud as it was. None goes over +6 dB, the
  others come down instead. When they are less than 0.5 dB apart no fader moves.
- Tone: how much of the sound lies under 150 Hz, up to 500, up to 2500 and above. Where two tracks
  are 1.5 dB or more apart, every track goes half the way to the others, at most 2 dB, in steps of
  0.5. That is an `eq` at the end of its chain with `lowFreq` 150, `mid1Freq` 300, `mid1Q` 0.8,
  `mid2Freq` 1100, `mid2Q` 0.7 and `highFreq` 3000. A later balance knows its EQ by these numbers
  and sets its gains anew, so calling it twice adds nothing. When the tracks are alike by then they
  go to 0 and the EQ stays.
- `lufs` and `volume` are how loud the track is now and its fader; `eq` holds the four gains of its
  balance EQ. `text` is plain words without a number: what was different and what was done.
- No undo step when there is nothing to change.
- 400 during a take, without ffmpeg, for a drum track, a track without a recording or with its fader
  all the way down, for a recording that cannot be read, when the tracks play together for less than
  a bar, and when one of them is silent there (below -60 LUFS there is only hiss).

`mix.preview`: the engine plays the value while a control is held; the song, its `rev` and its
history do not change. `target` may be a group here, and its `volume` is as in `group.setVolume`.
`volume` and `send` are -60 to 6 dB, `pan` -1 to 1; `pan` and `send` only on a track. `clear: true`
lets go. A preview that is not refreshed for 3 s ends by itself.

## Markers

| command | arguments | result | undo |
|---|---|---|---|
| `marker.add` | `{ beat, name }` | `{ markerId }` | yes |
| `marker.remove` | `{ markerId }` | `{}` | yes |
| `marker.rename` | `{ markerId, name }` | `{}` | yes |
| `marker.move` | `{ markerId, beat }` | `{}` | yes |

## Loop, click, count-in

| command | arguments | result | undo |
|---|---|---|---|
| `loop.set` | `{ on?, start?, end? }` | `{}` | session |
| `click.set` | `{ on }` | `{}` | session |
| `countIn.set` | `{ bars }` 0, 1 or 2 | `{}` | session |

`loop.set`: `end` must be after `start`. 400 while recording.

## Playing and recording

| command | arguments | result | undo |
|---|---|---|---|
| `transport.play` | `{ from? }` | `{}` | – |
| `transport.stop` | `{}` | `{}` | – |
| `transport.locate` | `{ beat }` | `{}` | – |
| `transport.record` ‡ | `{ from? }` | `{ takeNumber }` | yes: the take, when it lands |
| `transport.retake` ‡ | `{}` | `{ takeNumber, from, thrownAway? }` | yes: the old take's going, and the new one |

`transport.play`, `transport.locate`, `transport.record` and, outside a take, `transport.stop` need
the sound engine: without it they answer 400 "The sound engine is not running", and while it starts
again for another audio device "The audio device is changing: try again in a moment".

`transport.play`: without `from` it starts at the play line. During a take it does nothing. 400
during an export.

`transport.stop`: stopping a take lands it. A call with `X-KB-Group` gets a 400 while a take
records: only the player stops their take.

`transport.locate`: refused while recording.

`transport.record`: without `from` it starts at the play line, or at the loop start when the loop is
on. 400 during an export, while the last take is not saved yet, when a take records already, when no
track with an input is armed, and when the loop is on and `from` is not the loop start. The clip
starts at `from`. When the player waited there over an older recording, for more than half a bar, it
starts at the first note, and the older one plays on until then. (Not when the loop went round: then
each round is a take of the whole loop.)

`transport.retake`: takes the running take away, or the one recorded last, and records again from
the beat where it started (with the loop on, from the loop start). `thrownAway` is its number: it
goes as an undo step of its own, "Throw take N away". A take that is not the newest step any more
stays, and so does one from other tracks than the armed ones or from another place; the recording
starts all the same. 400 when nothing was recorded in this song since the core started or opened it,
and whenever `transport.record` is refused: the take is still there then.

## Undo

| command | arguments | result | undo |
|---|---|---|---|
| `undo` ‡ | `{}` | `{ label }` | – |
| `redo` ‡ | `{}` | `{ label }` | – |
| `history` ‡ | `{}` | `{ undo: { label, group? }[], redo: { label }[] }` | – |

`undo`, `redo`: 400 while recording ("Stop recording first, then undo", "… then redo"), and when
there is nothing to undo or redo. `label` names the step.

`history`: each list has the oldest step first; the last one is what `undo` or `redo` takes next.

## Export and import

| command | arguments | result | undo |
|---|---|---|---|
| `export.mp3` | `{ start?, end?, loudness?: 'mix'\|'streaming' }` | `{ file, lufs, peakDb }` | – |
| `export.wav` | `{ start?, end?, loudness? }` | `{ file, lufs, peakDb }` | – |
| `export.stems` | `{ start?, end? }` | `{ folder, files: { trackId, name, file }[] }` | – |
| `audio.import` | `{ paths: string[], trackId? \| groupId?, at? }` | `{ clips: { clipId, trackId, name, seconds }[], skipped: { path, why }[], note? }` | yes, "Import audio" |

`export.mp3`, `export.wav` and `export.stems` take the song as it is at the call: edits made
meanwhile are heard afterwards. None of them runs while a take records, another export does or the
audio device changes.

`export.mp3`: writes a 320 kb/s MP3 and gives its absolute path as `file`.
- `start` and `end` are beats; without them it is from 0 to the end of the last clip and 2 s more.
- `loudness`: `mix` (default) is the sound as it is. `streaming` brings it to -14 LUFS with no true
  peak above -1 dB: one gain for the whole song, and a limiter only where peaks are in the way. A
  sound that cannot get to -14 LUFS without holding its peaks down by more than 12 dB stays softer:
  `lufs` says so.
- `lufs` is the integrated loudness and `peakDb` the true peak, measured on the file written;
  silence reads -70 and -120.
- 400 when nothing is there to export, when `end` is not after `start`, while a take records, while
  another export runs, while the audio device changes, without the engine, when the engine does not
  take the song, and without ffmpeg.

`export.wav`: as `export.mp3`, as a 24-bit WAV at the song's rate.

`export.stems`: a new folder in `exports/` with one 24-bit WAV per track that has clips, named like
`01 GUITAR.wav` in the order of the song, all of one length from one start. Each has its own track's
effects, volume and pan; not in it: the reverb bus, the master volume and the master effects. Muted
tracks are included, solo is ignored. `start` and `end` as for `export.mp3`. It needs no ffmpeg.

`audio.import`: brings sound files into the song.
- `paths` is 1 to 32 full paths; `at` is a beat (default 0). It takes anything ffmpeg reads: wav,
  mp3, flac, ogg, opus, m4a, aiff, the sound of a video.
- Each file becomes a WAV at the song's rate in the song's `audio/`, mono or stereo as it was.
- One readable file lands on the audio track `trackId` when its span there is free; else each file
  gets a new audio track named after it, below `trackId` and in its group, or at the bottom. With
  `groupId` every file gets a new track, at the end of that group. No clip that is there is ever cut
  or covered.
- `skipped` lists what was not brought in, each with why, such as a relative path or a file longer
  than 2 hours (less at a high sample rate).
  `note` says why a file is not on `trackId` ("GUITAR already plays there, so the file is on a new
  track"), and with several files "Each file is on a new track of its own".
- The files are read beside the other commands; the clips land together at the end.
- 400 "Could not import <file>: <why>" with the first file's reason when none can be read, "Stop
  recording first" during a take, when another song was opened meanwhile, and when ffmpeg is
  missing.

## Listening

| command | arguments | result | undo |
|---|---|---|---|
| `analysis.listen` | `{ trackId?, clipId?, start?, end? }` | `{ text, data }` | – |
| `analysis.noiseFloor` | `{ trackId }` | `{ db }` | – |

`analysis.listen`: measures what was recorded.
- Exactly one of `trackId` and `clipId`. An agent (a call with `X-KB-Group`) gets `{ text }` only.
- `data` is a `ListenResult` (`core/src/audio/listen-types.ts`): key, tuning, grid per region,
  beats, bars with level / root / onsets, pauses, sections, notes.
- The number work runs in a worker thread, one hearing at a time. A hearing that would be the third
  one waiting: 400 "Two hearings are already waiting: try again in a moment".
- 400 "Stop recording first" during a take, for a drum track, for more than 30 minutes and for a
  recording that cannot be read.

`analysis.noiseFloor`: `db` is the RMS of the quietest 10 % of the track's 50 ms windows. 400 when
the track has no audio clips.

## Audio devices

| command | arguments | result | undo |
|---|---|---|---|
| `audio.devices` ‡ | `{}` | `{ inputs: AudioDevice[], outputs: AudioDevice[], input, output, bufferSize, inUse, roundTripMs?, canRestart, canMove, note? }` | – |
| `audio.setDevices` ‡ | `{ input?, output?, bufferSize? }` | `{ restarted, moved?, note? }` | – |

`audio.devices`:
- `AudioDevice` is `{ id, name, short, channels, isDefault, missing?, twin? }`. `short` is its name
  for the status bar, another one for each device of a list. Listed are devices with hardware ports
  and, among the outputs, sinks made of others, like two screens that play the same. `missing`:
  chosen but not connected. `twin`: another device has the same name and the engine cannot tell the
  two apart.
- `input` and `output` are the chosen `id` (`string | null`); null is automatic, the desktop's
  default device. `inUse` is `{ input?, output? }`, as names.
- `bufferSize` is 64, 128, 256, 512 or 1024.
- `roundTripMs` is input to output as PipeWire reports it. `canRestart`: the core can start the
  engine again itself. `canMove`: the engine takes another output as it runs (since 1.4). `note`:
  why the lists are empty.

`audio.setDevices`: `input` and `output` take `string | null`; what is left out stays, null is
automatic. The choice is saved in `settings.json`. 400 for a device that is not there.
- **Another `output` alone** (`canMove`): the sound goes there at once, also while the song plays or
  is exported. The command answers when the engine is sure of the new output's delay:
  `restarted: false, moved: true`, and `output`, the short name of where the sound comes from now.
  The delay takes mostly a second and a half and at most two and a half to settle; saving the choice
  and changes asked for before come on top, so wait longer than that. Until then a take is refused:
  "The sound is moving to another output: try again in a moment". `moved: false` comes with a
  `note`; when the output is not connected, the sound goes there as soon as it is. 400 while a take
  records: it is put right by the delay of the output it began on.
- **An output that is back by itself**, or that automatic takes when a device comes or goes, is
  measured as well: "The output was only just connected: try again in a moment".
- **Everything else**: the engine starts again with the choice and the sound stops for about two
  seconds; the command answers when the engine is back. `restarted: false` with a `note` when it
  could not be started again; a `note` can also come with `restarted: true`. 400 while the song
  plays, records or exports. Until the engine is back, playing, recording and exporting are refused:
  "The audio device is changing: try again in a moment". The same holds when automatic moves to an
  interface that was plugged in.

## Agent

| command | arguments | result | undo |
|---|---|---|---|
| `agent.send` ‡ | `{ text, conversationId?, focus? }` | `{ conversationId, turnId }` | one step per turn |
| `agent.cancel` ‡ | `{ conversationId }` | `{}` | – |
| `agent.setModel` ‡ | `{ model: 'sonnet'\|'opus' }` | `{}` | – |

`agent.send`: `text` is 1 to 8000 characters. The reply streams as
[events](#events-sse-get-apieventsttoken). `focus` is what is selected in the window, `{ trackIds?,
clipIds?, start?, end? }`: that turn's prompt says it in one line, with names and bars. Ids that are
gone are left out. Opening, making or importing another song ends the running turn, with an `error`
that says so and `done`.

`agent.setModel`: kept in `settings.json` as `agent.model` and used from the next message on, also
in a running conversation. 400 when it cannot be saved.

## Program

| command | arguments | result | undo |
|---|---|---|---|
| `app.info` ‡ | `{}` | `{ version, songsDir, ffmpeg, exporting, busy, agent: { available, model, why? } }` | – |

`app.info`:
- `version` of the running core, from `package.json`. `songsDir` is where songs are kept.
- `ffmpeg` is true when import and export can work. `exporting` is true while an export is written.
- `busy` is what the sound engine is taken by, or null: `recording` (from `transport.record` until the
  take is in the song), `exporting`, `restarting` (for another audio device) or `playing`.
- `agent.model` is `sonnet` or `opus`. A model name written by hand into `settings.json` stays in
  use and shows as the one of the two it belongs to, any other as `sonnet`.
- `agent.why` is one plain sentence when the agent cannot run. ffmpeg and the agent's program are
  looked up at each call.

## Events (SSE `GET /api/events?t=<token>`)

Each SSE message has `event:` = type and `data:` = JSON. A ping comes every 15 s. A client that
reads too slowly may miss `meters` and `transport` messages.

- `hello` `{ rev, engine: { connected, driver, deviceOk, device?, output?, outputOk?, sampleRate },
  notice? }`: the first message after connect, followed by `song`, by `recording` while a take runs,
  and by `reading`. `driver` is null until the engine has connected once. The devices are as in
  `engine`, below.
  - `notice` (plain words) is there when a file could not be read as the core started:
    - `song.json` of the last song: its newest good `versions/` copy was opened and written back as
      `song.json`, with the damaged file kept beside it as `song.damaged-<stamp>.json`; or no
      version opened and a new song was started (the old folder is left as it is).
    - `settings.json`: the usual settings are in use, and the file is kept as
      `settings.damaged-<stamp>.json`.

    It goes once another song is opened or made.
- `song` `{ rev, song, songDir, canUndo, canRedo, undoLabel?, redoLabel? }`: after every change,
  with the full song.
- `transport` `{ playing, recording, countIn, looping, beat }`: 30 times a second while rolling, and
  once when it stops.
- `meters` `{ inputs: [db, db], tracks: { [id]: [l, r] }, reverb: [l, r], master: [l, r] }`: 30
  times a second.
- `saved` `{ at, ok, error? }`: after each autosave.
- `engine` `{ connected, deviceOk, message, device?, output?, outputOk? }`: `device` is the name of
  the input in use, short enough for the status bar. While `deviceOk` is false it is the one that is
  missing; absent when there never was one. `output` and `outputOk` say the same of the output:
  while `outputOk` is false nothing is heard. It is absent until the engine has looked, and with an
  engine from before 1.4.
- `agent` `{ conversationId, turnId, kind: 'text'|'tool'|'done'|'error', text?, tool?, summary? }`.
  - `done` also carries `groupId?`, present when the turn changed the song: UNDO is allowed while
    the latest `history.undo` entry has that group.
  - `done` also carries `focus?: { start, end? }`, the beats the turn touched; PLAY IT plays from
    `focus.start`.
- `recording` `{ takeNumber, tracks: string[] }`: when a recording starts.
- `recorded` `{ clipIds }`: when it lands. When a take that ran added no clip, it also carries
  `takeNumber` and `nothing`: `'count-in'` (it stopped inside the count-in) or `'empty'` (no audio
  and no pad hit came back). The file of such a take stays in `audio/`.

- `reading` `{ step: 'fetch'|'hear', part }`, or `null` when it is over: what `drums.fromRecord` does
  now. `part` is how much of the step is done, 0 to 1.

## Peaks

`GET /api/peaks?file=audio/x.wav`, with the token, answers `application/octet-stream`: Int8 pairs
`[min, max]` per bucket (×127), a mono mix. Headers: `X-Frames-Per-Peak: 256`, `X-Sample-Rate`,
`X-Frames`. 400 for a bad name, 404 for a missing file.

## Files

`GET /api/file?path=exports/x.mp3`, with the token, answers the file. Only files that lie directly
in `exports/` are served (not the folders of stems).

## Test hooks

`POST /api/test/virtual` (the same token and `Host` checks) takes one engine request without `id`
whose `type` starts with `virtual.`: `virtual.input`, `virtual.midi`, `virtual.unplug`,
`virtual.replug`, `virtual.output`, `virtual.capture` (their shapes are in
`core/src/engine/protocol.ts`).

- It answers `200 { ok: true, result }`, with the engine's reply fields, or `400 { ok: false, error
  }` for another type, when the engine is not connected, or when the engine refused.
- The engine takes one socket client, the core, so tests reach its virtual driver only through here.
- It is not a command: not in the command table, not in the undo history, not an MCP tool.
- The engine refuses `virtual.*` unless it runs with `--driver virtual`, so on a real device the
  route only returns that error.

# The song format

This page is for programs and agents that read or write KrasiBeats songs. If you only want to
change a song, send [commands](api.md) instead: they check what you send, they can be undone, and the
window shows the change at once. See [Drive KrasiBeats](agents.md).

The format is `krasibeats-song`, version 1. The types are in
[`core/src/model/types.ts`](../core/src/model/types.ts).

- [The song folder](#the-song-folder)
- [Units](#units)
- [song.json, field by field](#songjson-field-by-field)
- [A complete example](#a-complete-example)
- [Versions](#versions)
- [Rules for programs that write songs](#rules-for-programs-that-write-songs)

## The song folder

One song is one folder. Songs live in `~/Music/KrasiBeats` unless you set
[another place](architecture.md#where-files-live).

```text
My Song/
  song.json                      the song
  audio/                         recordings and other sound files the clips play
    <track>-take-<n>-<time>.wav  a recorded take
    bass-<time>.wav              a written bass line
    bass-<time>.wav.notes.json   the notes of that bass line, and how it was made
    <name>.wav.peaks             waveform cache (made again when missing)
  versions/                      older copies of song.json
  exports/                       MP3 and other exports
  .recording.json                only while a take records, or after a crash
  song.damaged-<time>.json       only after song.json could not be read
```

The folder name comes from the song name. Characters a file name cannot hold are dropped, and a
second song with the same name gets ` 2`. Renaming a song keeps its folder.

The core makes the folders it needs. A song you write by hand only needs `song.json` and the sound
files it points at.

## Units

| What | Unit |
| --- | --- |
| Positions and lengths of clips, notes, markers and the loop | **beats**: quarter notes from the song start, 0 to 100000 |
| Take offsets and fades | **seconds** |
| Volumes, gains, sends | **dB** |
| Tempo | beats (quarter notes) per minute |
| Pan | -1 (left) to 1 (right) |

A beat is always a quarter note, whatever the time signature says. A bar holds
`num × 4 / den` beats: 4 in 4/4, 3 in 3/4 and in 6/8. Bars are counted from 1, beats from 0, so bar
`n` starts at beat `(n - 1) × beats per bar`.

At the tempo `bpm`, `seconds = beats × 60 / bpm`.

`-60` dB means silent. Volumes and sends go up to `+6` dB.

## song.json, field by field

### The song

| Field | Type | Meaning |
| --- | --- | --- |
| `format` | `"krasibeats-song"` | Anything else is refused. |
| `version` | `1` | Anything else is refused. |
| `id` | string | Id of the song. |
| `name` | string | Name shown in the window, up to 100 characters. |
| `tempo` | number | 40 to 300. |
| `timeSig` | `[num, den]` | `num` 1 to 32, `den` 1, 2, 4, 8, 16 or 32. |
| `sampleRate` | number | Sample rate of exports and joined audio. New songs use 48000. |
| `tracks` | list of [tracks](#track) | Top to bottom as in the window. |
| `groups` | list of [groups](#group) | In the order of their tracks. Left out when there are none. |
| `reverb` | [bus](#bus) | The shared reverb that tracks send to. |
| `master` | [bus](#bus) | The master channel. |
| `markers` | list of [markers](#marker) | Sorted by beat. |
| `session` | [session](#session) | Loop, click, count-in and the track switches. |

### Track

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique in the song. Not `reverb`, `master` or `grid`: commands use those words. |
| `name` | string | Name in the window. |
| `kind` | `"audio"` or `"drums"` | An audio track holds audio clips, a drum track holds drum clips. |
| `color` | string | `blue`, `green`, `orange`, `pink` or `yellow`. |
| `volume` | dB | The fader, -60 to 6. |
| `pan` | number | -1 to 1. |
| `reverbSend` | dB | How much goes to the reverb, -60 (off) to 6. |
| `effects` | list of [effects](#effect) | Played in this order, before the fader. |
| `clips` | list of clips | Sorted by `start`. Clips on one track never overlap. |
| `groupId` | string | The group it is in. Left out when it is in none. |

### Group

Tracks that belong together. They stand one after the other in `tracks`, and a group has at least one
track. A group has no fader of its own: the window moves the faders of its tracks. KrasiBeats 1.4 and
older open a song with groups too; they show its tracks one by one, and the `mute` and `solo` of a
group do nothing there.

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique in the song. |
| `name` | string | Name in the window. |
| `color` | string | As that of a track. |

### Audio clip

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique in the song. |
| `kind` | `"audio"` | |
| `name` | string | |
| `start` | beats | From the song start, 0 or more. |
| `length` | beats | Longer than 0. |
| `gain` | dB | -60 to 12. |
| `fadeIn`, `fadeOut` | seconds | Together no longer than the clip. |
| `takes` | list of [takes](#take) | At least one. |
| `activeTake` | index | The take that plays, counted from 0. |

### Take

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique in the song. |
| `file` | string | `audio/<file name>`, relative to the song folder. No other folder is allowed. |
| `offset` | seconds | The point in the file that lines up with the clip start. A negative offset plays silence first. |

A take file is a WAV. The core reads PCM (8, 16, 24 or 32 bit) and float (32 or 64 bit), not RF64.
If a file is missing, the song opens and the clip stays silent.

### Drum clip

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique in the song. |
| `kind` | `"drums"` | |
| `name` | string | |
| `start` | beats | From the song start, 0 or more. |
| `length` | beats | Longer than 0. |
| `notes` | list of notes | Sorted by `beat`. |

One note:

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique in the song. |
| `beat` | beats | From the **clip** start, at least 0 and less than `length`. |
| `drum` | string | `kick`, `snare`, `hatClosed`, `hatOpen`, `tomHigh`, `tomMid`, `tomFloor`, `crash`, `ride`. |
| `velocity` | 1 to 127 | How hard it is hit. |

### Effect

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique in the song. |
| `type` | string | `gate`, `eq`, `compressor`, `delay`, `reverb` or `limiter`. |
| `on` | boolean | `false` bypasses it. |
| `params` | object | Numbers by name, see below. |

Parameters, with range and default:

| Type | Parameters |
| --- | --- |
| `gate` | `threshold` -80..0 dB (-50), `attack` 0.1..50 ms (1), `release` 5..1000 ms (120) |
| `eq` | `lowFreq` 20..500 Hz (100), `lowGain` -18..18 dB (0), `mid1Freq` 100..4000 Hz (500), `mid1Gain` -18..18 dB (0), `mid1Q` 0.3..8 (1), `mid2Freq` 500..10000 Hz (2500), `mid2Gain` -18..18 dB (0), `mid2Q` 0.3..8 (1), `highFreq` 2000..18000 Hz (8000), `highGain` -18..18 dB (0) |
| `compressor` | `threshold` -60..0 dB (-18), `ratio` 1..20 (4), `attack` 0.3..200 ms (10), `release` 10..1000 ms (120), `output` -12..24 dB (0) |
| `delay` | `time` 10..2000 ms (375), `feedback` 0..95 % (30), `mix` 0..100 % (25) |
| `reverb` | `size` 0..100 % (60), `damping` 0..100 % (50), `width` 0..100 % (100), `mix` 0..100 % (30) |
| `limiter` | `ceiling` -12..0 dB (-1), `release` 1..500 ms (60) |

A new song puts a `reverb` with `mix` 100 on the reverb bus and a `limiter` on the master.

### Bus

| Field | Type | Meaning |
| --- | --- | --- |
| `volume` | dB | -60 to 6. |
| `effects` | list of effects | On the master they come after the master volume. |

### Marker

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Unique in the song. |
| `beat` | beats | |
| `name` | string | For example `CHORUS`. |

### Session

Saved with the song, but undo never changes it.

| Field | Type | Meaning |
| --- | --- | --- |
| `loop` | `{ on, start, end }` | `start` and `end` in beats. |
| `click` | boolean | Metronome. |
| `countInBars` | `0`, `1` or `2` | Count-in before recording. |
| `tracks` | object | One entry per track id. |
| `groups` | object | One entry per group id. Left out when there are no groups. |

One entry of `session.tracks`:

| Field | Type | Meaning |
| --- | --- | --- |
| `input` | string | `in1`, `in2` or `none` on an audio track; `midi` or `none` on a drum track. Old songs may hold `in12`; it records IN 1. |
| `armed` | boolean | Records when you press record. |
| `monitor` | boolean | You hear the input while it is on. |
| `mute`, `solo` | boolean | |

One entry of `session.groups`:

| Field | Type | Meaning |
| --- | --- | --- |
| `open` | boolean | The window shows its tracks, not only the group. |
| `mute`, `solo` | boolean | For all its tracks, besides their own. |

## A complete example

Two bars in 4/4 at 100 BPM: a guitar clip, a drum clip, a marker, and a group of the two tracks. Put
it in
`~/Music/KrasiBeats/Two Bar Example/song.json`, and a WAV of at least 4.8 seconds at
`audio/guitar-take-1.wav` in the same folder.

```json
{
  "format": "krasibeats-song",
  "version": 1,
  "id": "song-example",
  "name": "Two Bar Example",
  "tempo": 100,
  "timeSig": [4, 4],
  "sampleRate": 48000,
  "tracks": [
    {
      "id": "trk-guitar",
      "name": "GUITAR",
      "kind": "audio",
      "color": "orange",
      "volume": -3,
      "pan": 0,
      "reverbSend": -18,
      "effects": [
        {
          "id": "fx-gate",
          "type": "gate",
          "on": true,
          "params": { "threshold": -50, "attack": 1, "release": 120 }
        }
      ],
      "clips": [
        {
          "id": "clip-riff",
          "kind": "audio",
          "name": "Riff",
          "start": 0,
          "length": 8,
          "gain": 0,
          "fadeIn": 0.01,
          "fadeOut": 0.2,
          "takes": [{ "id": "take-1", "file": "audio/guitar-take-1.wav", "offset": 0 }],
          "activeTake": 0
        }
      ],
      "groupId": "grp-band"
    },
    {
      "id": "trk-drums",
      "name": "DRUMS",
      "kind": "drums",
      "color": "green",
      "volume": 0,
      "pan": 0,
      "reverbSend": -60,
      "effects": [],
      "clips": [
        {
          "id": "clip-beat",
          "kind": "drums",
          "name": "DRUMS",
          "start": 0,
          "length": 8,
          "notes": [
            { "id": "note-1", "beat": 0, "drum": "kick", "velocity": 110 },
            { "id": "note-2", "beat": 1, "drum": "snare", "velocity": 100 },
            { "id": "note-3", "beat": 2, "drum": "kick", "velocity": 110 },
            { "id": "note-4", "beat": 3, "drum": "snare", "velocity": 100 },
            { "id": "note-5", "beat": 4, "drum": "kick", "velocity": 110 },
            { "id": "note-6", "beat": 5, "drum": "snare", "velocity": 100 },
            { "id": "note-7", "beat": 6, "drum": "kick", "velocity": 110 },
            { "id": "note-8", "beat": 7, "drum": "snare", "velocity": 100 }
          ]
        }
      ],
      "groupId": "grp-band"
    }
  ],
  "groups": [{ "id": "grp-band", "name": "BAND", "color": "orange" }],
  "reverb": {
    "volume": 0,
    "effects": [
      {
        "id": "fx-room",
        "type": "reverb",
        "on": true,
        "params": { "size": 60, "damping": 50, "width": 100, "mix": 100 }
      }
    ]
  },
  "master": {
    "volume": 0,
    "effects": [
      { "id": "fx-limit", "type": "limiter", "on": true, "params": { "ceiling": -1, "release": 60 } }
    ]
  },
  "markers": [{ "id": "mark-verse", "beat": 0, "name": "VERSE" }],
  "session": {
    "loop": { "on": false, "start": 0, "end": 8 },
    "click": true,
    "countInBars": 1,
    "tracks": {
      "trk-guitar": {
        "input": "in1",
        "armed": false,
        "monitor": false,
        "mute": false,
        "solo": false
      },
      "trk-drums": {
        "input": "midi",
        "armed": false,
        "monitor": false,
        "mute": false,
        "solo": false
      }
    },
    "groups": {
      "grp-band": { "open": true, "mute": false, "solo": false }
    }
  }
}
```

Open it with its folder or with the path of `song.json`:

```bash
krasibeats call song.open '{"path": "/home/you/Music/KrasiBeats/Two Bar Example"}'
```

## Versions

While you work, KrasiBeats copies `song.json` to `versions/song-YYYYMMDD-HHMMSS.json`: at most one
copy per minute, none of a state that is there already, and the newest 20 are kept.

If the last song cannot be read when KrasiBeats starts, the newest good version is opened and written
back as `song.json`. The damaged file is kept as `song.damaged-<time>.json`, and the window tells you.

You can also go back on purpose:

```bash
krasibeats call song.versions
krasibeats call song.restoreVersion '{"id": "<id from the list>"}'
```

Going back is one undo step, and the state before it is kept as a version too.

## Rules for programs that write songs

1. **Do not write `song.json` of the song that is open.** The core keeps the song in memory and saves
   over your change. Open another song first, or stop KrasiBeats, then write.
2. **Write every field on this page.** The core checks a song when it opens it. What is missing gets
   what a new song, track, clip or effect has there, also an id. Without `tempo`, `timeSig`,
   `sampleRate`, `tracks`, a `kind`, `start`, `length`, `takes`, `file`, `beat`, `drum` or the `type`
   of an effect there is nothing to fill in, and the song is refused. So is a value of another type
   than this page says, and the message names the place: `song.json cannot be right: the pan of
   track 1 is "0", not a number`.
3. **Keep the ranges yourself.** Checked against this page are only `tempo`, `timeSig`, `sampleRate`
   (8000 to 384000), everything in beats (0 to 100000), `countInBars`, `activeTake` and the fixed
   words. A song with one of these out of its range is refused.
4. **Keep ids unique** across the whole song, each up to 64 letters, digits, `-` and `_`.
5. **Do not overlap clips** on one track.
6. **Replace the file in one step**: write a temporary file next to it, then rename it over
   `song.json`.
7. **Change the tempo with the command** `song.setTempo`, not in the file. Recorded audio stays where
   it is in seconds, so its `start` and `length` in beats must change with the tempo; the command does
   that.
8. **Do not add fields of your own.** KrasiBeats does not promise to keep them.

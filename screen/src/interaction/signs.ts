// What the window's signs and short words mean: the tooltip of each, one sentence for someone who
// has never used a music program. One list, so ● says the same in a track's header and the mixer.
import type { EffectType } from '../../../core/src/model/types.ts';

export const SIGNS = {
  arm: 'Arm: REC records onto this track',
  monitor: 'Monitor: hear yourself through this track while you play',
  mute: 'Mute: this track is silent',
  solo: 'Solo: hear only this track, and others with S on',
  groupMute: 'Mute: every track of this group is silent',
  groupSolo: 'Solo: hear only the tracks of this group, and others with S on',
  groupOpen: 'Open: show the tracks of this group',
  groupClose: 'Close: show only the group',
  bass: 'The bass to this guitar: makes it, or opens its notes',
  bassNotes: 'The notes of this bass: move them, or hear it with another sound',
  position: 'Where the song is: bar, beat and sixteenth, and the time from its start',
  tap: 'Tap the beat here, or with T: four taps or more set the tempo',
  timeSig: 'Time signature: the beats in one bar. Click to change',
  click: 'Metronome: a click on every beat',
  countIn: 'Count-in: the bars the click counts before a take starts. Click to change',
  agent: 'The agent changes the song for you: say what you want in your own words',
  addAudio: 'A new track for recordings: a guitar, a voice, any sound',
  addDrums: 'A new track for drums',
  pan: 'How far to the left or the right this track sounds',
  send: 'How much of this track goes into the room (the REVERB channel)',
  reverb: 'The room that the REVERB knob of every track sends into',
  master: 'Everything together, as you hear it',
  grid: 'Clips and cuts keep to this grid: CTRL+1 finer, CTRL+2 coarser, CTRL+4 on or off',
  quantize: 'Quantize: every hit of this clip goes to the nearest line of a grid you choose',
} as const;

export const EFFECT_WORDS: Record<EffectType, string> = {
  gate: 'silence while you do not play',
  eq: 'more or less bass, middle and treble',
  compressor: 'evens out loud and soft',
  delay: 'echoes',
  reverb: 'the sound of a room',
  limiter: 'holds back the loudest moments, so nothing distorts',
};

/** The knobs of each effect, by their name in the song and in the order they stand. */
export const KNOB_WORDS: Record<EffectType, Record<string, string>> = {
  gate: {
    threshold: 'Anything softer than this is silenced',
    attack: 'How fast the sound opens when you play',
    release: 'How slowly it closes when you stop',
  },
  eq: {
    lowFreq: 'Where the bass ends: LOW GAIN works below this',
    lowGain: 'More bass, or less',
    mid1Freq: 'The part of the middle that MID 1 GAIN works on',
    mid1Gain: 'More of that part, or less',
    mid1Q: 'How narrow that part is: higher is narrower',
    mid2Freq: 'The part of the middle that MID 2 GAIN works on',
    mid2Gain: 'More of that part, or less',
    mid2Q: 'How narrow that part is: higher is narrower',
    highFreq: 'Where the treble starts: HIGH GAIN works above this',
    highGain: 'More treble, or less',
  },
  compressor: {
    threshold: 'Anything louder than this is turned down',
    ratio: 'How much it is turned down: 1:1 is not at all',
    attack: 'How fast it turns the sound down',
    release: 'How fast it lets the sound come back',
    output: 'Makes the result louder or softer',
  },
  delay: {
    time: 'From one echo to the next',
    feedback: 'How long the echoes go on',
    mix: '0% is the sound alone, 100% only the echoes',
  },
  reverb: {
    size: 'From a small room to a big hall',
    damping: 'How dark the room sounds',
    width: 'How wide the room spreads to the left and right',
    mix: '0% is the sound alone, 100% only the room',
  },
  limiter: {
    ceiling: 'Nothing gets louder than this',
    release: 'How fast it lets go after a loud moment',
  },
};

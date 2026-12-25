// The CLIP lights latch where the meters arrive, not in a painter, so an over between two
// frames still lights; a recording that went over gets one toast when it stops.
import {
  NO_TAKE_CLIPS,
  latchClips,
  noteTakeClips,
  takeClipText,
  takeInputNames,
} from '../interaction/clip-light.ts';
import { server, setUi, toast, ui } from './store.ts';

let take = NO_TAKE_CLIPS;

export function noteInputPeaks(inputs: readonly number[]): void {
  const was = ui.get().inputClip;
  const lit = latchClips(was, inputs);
  if (lit !== was) setUi({ inputClip: lit });
  const { transport, recording, song } = server.get();
  // The count-in records nothing, so an over in it is not the take's.
  if (!recording || !song || !transport.recording || transport.countIn) return;
  take = noteTakeClips(take, inputs, takeInputNames(song, recording.tracks), recording.takeNumber);
}

export function noteRecordingStopped(): void {
  const text = takeClipText(take);
  take = NO_TAKE_CLIPS;
  if (text) toast(text);
}

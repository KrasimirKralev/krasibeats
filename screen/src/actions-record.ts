// The drums of a record (`drums.fromRecord`, docs/api.md): what the DRUMS FROM A LINK panel sends.
import { linkIn } from '../../core/src/import/video-in.ts';
import type { TimeSig } from '../../core/src/music/record-meter.ts';
import type { DrumsFromRecordResult } from '../../core/src/music/record-part.ts';
import { chooseLater } from './actions.ts';
import { openSongPanel } from './actions-song.ts';
import { ApiError, call } from './api/client.ts';
import { run, server, setUi, toast, toastDone, ui } from './api/store.ts';
import {
  AS_FOUND,
  begun,
  ended,
  marked,
  readingOf,
  shownReading,
  signed,
  signOf,
  withoutRefusal,
  wrote,
  type Counting,
  type Reading,
  type Records,
  type RecordSource,
} from './interaction/record-job.ts';
import { emptyTrack, writtenToast } from './interaction/record-panel.ts';
import { findClip } from './interaction/selection.ts';

const change = (step: (r: Records) => Records): void =>
  setUi((s) => ({ records: step(s.records) }));

/** One record at a time: this window's or the agent's. */
const atWork = (): boolean => ui.get().records.job !== null || server.get().reading !== null;

/** What stands in the field. What was said about the record before it goes with its link. */
export const setRecordText = (recordText: string): void =>
  setUi((s) => ({ recordText, records: withoutRefusal(s.records) }));

/**
 * Opens the panel. In the menu of a track the drums are asked for on that one, and the panel that is
 * open already comes to the hand again; asked for elsewhere it leaves it at the track it has.
 */
export function openRecord(trackId: string | null = null): void {
  if (trackId !== null || ui.get().songPanel !== 'record') {
    setUi((s) => ({ recordTrack: trackId, recordAsked: s.recordAsked + 1 }));
  }
  openSongPanel('record');
}

/** A link or a path from outside the window: the panel has it in its field, ready to go. */
export function offerRecord(text: string): void {
  // The field shows what is being read: another link in it would be taken for that.
  if (atWork())
    return toast('Another record is being read: wait until it is done, or stop it first');
  setRecordText(text);
  openRecord();
}

/** The same for a text that links to a video. False: it does not. */
export function takeLink(text: string): boolean {
  const link = linkIn(text);
  if (link) offerRecord(link);
  return link !== null;
}

/**
 * WRITE DRUMS: reads the drums of `source` and writes them as they were found, one undo step. A
 * record whose clip is still in the song has that one written anew, for one record is one part;
 * asked for on a track of its own it gets that.
 */
export async function readRecord(source: RecordSource): Promise<void> {
  const { song, rev } = server.get();
  if (!song || atWork()) return;
  const { records, recordTrack } = ui.get();
  const track = emptyTrack(song, recordTrack);
  const earlier = track ? null : readingOf(records, source, song, rev);
  await write(source, AS_FOUND, earlier, track ? { targetTrackId: track.id } : {});
}

/** The same record counted another way: half as fast, a beat later, on the grid. */
export async function countAgain(how: Partial<Counting>): Promise<void> {
  const { song, rev } = server.get();
  const earlier = song && shownReading(ui.get().records, song, rev);
  if (!earlier || atWork()) return;
  // Only a new tempo is about the tempo: with another start or timing the song keeps its own, also
  // when that was set by hand since the record was written.
  const more = how.bpm === undefined ? { tempo: 'song' } : {};
  await write(earlier.source, { ...earlier.counting, ...how }, earlier, more);
}

/**
 * SET THE SONG TO 7/8: the drums do not fit the bars of the song, so it gets the ones they fit, and
 * the record is counted afresh in those. Two undo steps: only an agent turn makes one of several
 * commands.
 */
export async function takeItsMeter(): Promise<void> {
  const { song, rev } = server.get();
  const earlier = song && shownReading(ui.get().records, song, rev);
  const meter = earlier?.written.seemsIn;
  if (!song || !meter || atWork()) return;
  const counting = { ...AS_FOUND, feel: earlier.counting.feel };
  // In its own bars the record can turn out at another tempo: 90, not 60. A song that took the first
  // one goes along, if there is nothing else in it. One that was set by hand stays.
  const more = song.tempo === earlier.written.bpm ? {} : { tempo: 'song' };
  await write(earlier.source, counting, earlier, more, meter);
}

let jobs = 0;

/**
 * Sends it. With `earlier` the new clip takes the place of that one, with `meter` the song gets that
 * time signature first. It outlives the panel: when nobody looks at the panel at the end, a toast
 * tells what came of it.
 */
async function write(
  source: RecordSource,
  counting: Counting,
  earlier: Reading | null,
  more: { targetTrackId?: string; tempo?: string },
  meter?: TimeSig,
): Promise<void> {
  const id = ++jobs;
  const { songDir } = server.get();
  const { bpm, shift, feel } = counting;
  const args = {
    ...source,
    ...(bpm === undefined ? {} : { bpm }),
    ...(shift === 0 ? {} : { shift }),
    feel,
    ...(earlier ? { instead: earlier.written.clipId } : {}),
    ...more,
  };
  const wasChosen = earlier !== null && ui.get().selectedClips.includes(earlier.written.clipId);
  const choose = chooseLater();
  change((r) => begun(r, { id, source, counting, earlier }));
  const unsub = server.subscribe(() => {
    if (server.get().reading) change((r) => marked(r, 'heard'));
  });
  // Another song can be opened meanwhile: its window knows nothing of this record.
  const here = () => server.get().songDir === songDir;
  const seen = () => here() && ui.get().songPanel === 'record';
  try {
    // The song may be in it already: after one Ctrl+Z, or when only the reading was refused.
    if (meter && server.get().song?.timeSig.join('/') !== meter.join('/')) {
      await call('song.setTimeSig', { num: meter[0], den: meter[1] });
      if (!here()) return change((r) => ended(r, id, null));
    }
    const { result, rev } = await call<DrumsFromRecordResult>('drums.fromRecord', args);
    const { song } = server.get();
    if (!song || !here()) return change((r) => ended(r, id, null));
    change((r) => wrote(r, id, result, rev, song.timeSig));
    signWhenShown(result.clipId, rev);
    setUi({ revealTrack: result.trackId });
    if (wasChosen) choose({ selectedClips: [result.clipId] });
    if (!seen()) toastDone(writtenToast(result));
  } catch (err) {
    if (!(err instanceof ApiError)) console.error('drums.fromRecord', err);
    const why = err instanceof ApiError ? err.message : 'The drums could not be read.';
    const { job } = ui.get().records;
    const stopped = job?.id === id && job.stopped;
    change((r) => ended(r, id, stopped || !here() ? null : why));
    if (!stopped && !seen()) toast(why);
  } finally {
    unsub();
  }
}

/** Keeps how the clip was written: the panel tells when it was changed by hand since. */
function signWhenShown(clipId: string, rev: number): void {
  const look = (): boolean => {
    const { song, rev: now } = server.get();
    const clip = song && findClip(song, clipId)?.clip;
    if (clip?.kind === 'drums') change((r) => signed(r, clipId, signOf(clip)));
    return now >= rev;
  };
  if (look()) return;
  const unsub = server.subscribe(() => {
    if (look()) unsub();
  });
}

/** STOP: also for a record that the agent reads. */
export function stopRecord(): void {
  change((r) => marked(r, 'stopped'));
  void run('drums.stopReading');
}

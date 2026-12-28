// One of the drum reader's threads (drum-read.ts). It holds the networks and does one job after the
// other: hears a stretch of the record, makes hits of what all have heard, searches them for beats
// or listens to a piece of the record for beats.
import { readFile } from 'node:fs/promises';
import { setPriority } from 'node:os';
import { parentPort, workerData } from 'node:worker_threads';
import { findBeats } from '../music/drum-beats.ts';
import type { Beats, Count, HeardHit } from '../music/drum-beats.ts';
import { finishRecord } from './drum-finish.ts';
import type { FinishJob, HeardRecord } from './drum-finish.ts';
import { hearPiece, hearStretch } from './drum-hear.ts';
import type { PieceJob, Stretch, StretchJob } from './drum-hear.ts';
import { tensorsOf } from './drum-model.ts';
import { beatNet } from './dsp/beat-net.ts';
import type { BeatNet } from './dsp/beat-net.ts';
import { drumNet } from './dsp/drum-net.ts';
import type { DrumNet } from './dsp/drum-net.ts';

export interface BeatsJob {
  hits: readonly HeardHit[];
  seconds: number;
  count: Count;
}

/** The files of the weights; without those of the second network nobody can listen. */
export interface DrumModels {
  model?: string;
  beatModel?: string | null;
}

/** What a thread can be asked for, and what comes back. */
export interface DrumWork {
  hear: { job: StretchJob; reply: Stretch };
  finish: { job: FinishJob; reply: HeardRecord };
  count: { job: BeatsJob; reply: Beats[] };
  listen: { job: PieceJob; reply: Float32Array<ArrayBuffer> };
}
export type DrumJob = {
  [K in keyof DrumWork]: { what: K; job: DrumWork[K]['job'] };
}[keyof DrumWork];
export type DrumReply = { done: DrumWork[keyof DrumWork]['reply'] } | { failed: string };

if (parentPort) {
  const port = parentPort;
  try {
    // On Linux this is this thread alone: what plays meanwhile goes first.
    setPriority(0, 10);
  } catch {
    // Only slower for the others.
  }
  const { model, beatModel } = workerData as DrumModels;
  let drums: Promise<DrumNet> | undefined;
  let beats: Promise<BeatNet> | undefined;
  const work = async ({ what, job }: DrumJob): Promise<[DrumReply, ArrayBuffer[]]> => {
    switch (what) {
      case 'hear': {
        drums ??= readFile(model!).then((file) => drumNet(tensorsOf(file)));
        const done = await hearStretch(await drums, job);
        return [{ done }, [done.curves.buffer, done.levels.buffer]];
      }
      case 'finish':
        return [{ done: await finishRecord(job) }, []];
      case 'count':
        return [{ done: findBeats(job.hits, job.seconds, job.count) }, []];
      case 'listen': {
        beats ??= readFile(beatModel!).then((file) => beatNet(tensorsOf(file, 4)));
        const done = await hearPiece(await beats, job);
        return [{ done }, [done.buffer]];
      }
    }
  };
  port.on('message', (job: DrumJob) => {
    work(job).then(
      ([reply, moved]) => port.postMessage(reply, moved),
      (error: unknown) => {
        const failed = error instanceof Error ? (error.stack ?? error.message) : String(error);
        port.postMessage({ failed } satisfies DrumReply);
      },
    );
  });
}

// The hearing's worker thread: receives one AnalyseJob, answers with ListenData or a message.
// Node runs this .ts file directly (type stripping), in the core and under vitest alike.
import { parentPort } from 'node:worker_threads';
import { analyseJob } from './listen-analyse.ts';
import type { AnalyseJob } from './listen-analyse.ts';

parentPort?.once('message', (job: AnalyseJob) => {
  analyseJob(job).then(
    (data) => parentPort?.postMessage({ ok: true, data }),
    (error: unknown) =>
      parentPort?.postMessage({
        ok: false,
        message: error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error),
      }),
  );
});

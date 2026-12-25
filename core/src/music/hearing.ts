// The one door from the parts commands to the hearing. In the build it is `listen()` of
// core/src/audio/listen.ts; tests put hand-made ListenData behind it, so the
// writers are proven before the hearing lands and without sound files.
import { listen } from '../audio/listen.ts';
import type { ListenRequest } from '../audio/listen.ts';
import type { ListenResult } from '../audio/listen-types.ts';

export type Hearing = (request: ListenRequest) => Promise<ListenResult>;

let current: Hearing = listen;

export function hear(request: ListenRequest): Promise<ListenResult> {
  return current(request);
}

/** Tests only: hear with `fake` instead of `listen`; null puts `listen` back. */
export function useHearing(fake: Hearing | null): void {
  current = fake ?? listen;
}

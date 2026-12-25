// What the running program says of itself (`app.info`): its version, the agent's model, and
// whether the agent can run on this computer.
import { call } from './client.ts';
import type { AgentModel, AppInfo } from './song-types.ts';
import { createStore, run } from './store.ts';

/** Null until the core has said it once. */
export const appInfo = createStore<AppInfo | null>(null);

/** The questions so far, and the one whose answer is shown. */
let asked = 0;
let shown = 0;
/** Counts the choices made here: an answer from before one would show the old model again. */
let choices = 0;

/**
 * Asks again: the agent may have been installed since. Always a question of its own, for one that
 * is still on its way may have been answered before that, and CHECK AGAIN would do nothing. A core
 * that does not answer leaves what is known and says nothing (`call` puts it in the log).
 */
export async function readAppInfo(): Promise<void> {
  const question = (asked += 1);
  const before = choices;
  const answer = await call<AppInfo>('app.info').catch(() => null);
  // An older answer never takes the place of a newer one.
  if (!answer || question < shown || choices !== before) return;
  shown = question;
  appInfo.set(answer.result);
}

/** The model that answers from the next message on; shown at once, taken back when refused. */
export async function setAgentModel(model: AgentModel): Promise<void> {
  const was = appInfo.get()?.agent.model;
  if (!was || was === model) return;
  const show = (m: AgentModel) =>
    appInfo.set((info) => info && { ...info, agent: { ...info.agent, model: m } });
  const mine = (choices += 1);
  show(model);
  const done = await run('agent.setModel', { model });
  // A newer press has the word.
  if (mine === choices) show(done ? model : was);
}

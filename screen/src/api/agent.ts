// Talking to the agent, and keeping the conversation the same in the main and pop-out windows.
import { call } from './client.ts';
import { dispatch, server, setUi, ui, type UiState } from './store.ts';
import type { AgentState } from './reduce.ts';
import type { AgentFocus } from '../interaction/agent-focus.ts';

type Selected = Pick<UiState, 'selection' | 'selectedClips'>;
type SyncMsg =
  | { type: 'user'; turnId: string; text: string; conversationId: string }
  | { type: 'hello' }
  | { type: 'state'; agent: AgentState }
  /** What is selected in the song, for the pop-out, which has no song to select in. */
  | ({ type: 'selected' } & Selected);

const channel: BroadcastChannel | null =
  typeof BroadcastChannel === 'function' ? new BroadcastChannel('krasibeats-agent') : null;

/** The song window's side: the pop-out hears what is selected, now and at every change. */
function tellSelection(to: BroadcastChannel): () => void {
  let last: Selected | null = null;
  const tell = () => {
    const { selection, selectedClips } = ui.get();
    last = { selection, selectedClips };
    to.postMessage({ type: 'selected', ...last } satisfies SyncMsg);
  };
  ui.subscribe(() => {
    const u = ui.get();
    if (u.selection !== last?.selection || u.selectedClips !== last.selectedClips) tell();
  });
  return tell;
}

export function startAgentSync(popOut: boolean): void {
  if (!channel) return;
  const tell = popOut ? null : tellSelection(channel);
  channel.onmessage = (e: MessageEvent<SyncMsg>) => {
    const msg = e.data;
    if (msg.type === 'user') {
      dispatch({
        type: 'agentUser',
        turnId: msg.turnId,
        text: msg.text,
        conversationId: msg.conversationId,
      });
    } else if (msg.type === 'hello') {
      const agent = server.get().agent;
      if (agent.turns.length > 0) channel.postMessage({ type: 'state', agent } satisfies SyncMsg);
      tell?.();
    } else if (msg.type === 'selected') {
      if (popOut) setUi({ selection: msg.selection, selectedClips: msg.selectedClips });
    } else if (msg.type === 'state') {
      dispatch({ type: 'agentAdopt', agent: msg.agent });
    }
  };
  // A window opened later (the pop-out) asks the others for the conversation so far.
  channel.postMessage({ type: 'hello' } satisfies SyncMsg);
}

let localId = 0;

/** `focus`: what is selected in the song, when the user speaks about it (the pop-up's chip). */
export async function sendToAgent(text: string, focus?: AgentFocus): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return;
  const id = `local-${Date.now()}-${++localId}`;
  dispatch({ type: 'agentUser', turnId: id, text: trimmed });
  const conversationId = server.get().agent.conversationId ?? undefined;
  try {
    const res = await call<{ conversationId: string; turnId: string }>('agent.send', {
      text: trimmed,
      ...(conversationId ? { conversationId } : {}),
      ...(focus ? { focus } : {}),
    });
    dispatch({
      type: 'agentAccepted',
      localId: id,
      turnId: res.result.turnId,
      conversationId: res.result.conversationId,
    });
    channel?.postMessage({
      type: 'user',
      turnId: res.result.turnId,
      text: trimmed,
      conversationId: res.result.conversationId,
    } satisfies SyncMsg);
  } catch (err) {
    dispatch({
      type: 'agentFailed',
      turnId: id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function cancelAgent(): Promise<void> {
  const conversationId = server.get().agent.conversationId;
  if (!conversationId) return;
  dispatch({ type: 'agentStopped', conversationId });
  try {
    await call('agent.cancel', { conversationId });
  } catch (err) {
    console.error('agent.cancel failed', err);
  } finally {
    dispatch({ type: 'agentCancelled', conversationId });
  }
}

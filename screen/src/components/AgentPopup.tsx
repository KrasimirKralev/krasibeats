import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { cancelAgent, sendToAgent } from '../api/agent.ts';
import { appInfo, readAppInfo, setAgentModel } from '../api/app-info.ts';
import { getToken } from '../api/client.ts';
import { agentDid, undoPlace } from '../api/contract.ts';
import { agentWindowHash } from '../api/hash.ts';
import type { AgentTurn } from '../api/reduce.ts';
import type { AgentModel } from '../api/song-types.ts';
import type { HistoryResult } from '../api/types.ts';
import { run, server, setUi, ui, useStore } from '../api/store.ts';
import { shell } from '../api/shell.ts';
import { CHIPS, chipText } from '../interaction/agent-chips.ts';
import { agentFocus, type AboutChip } from '../interaction/agent-focus.ts';
import { agentPlace, POP_W } from '../interaction/agent-place.ts';

function prettyTool(tool: string): string {
  return tool
    .replace(/^mcp__krasibeats__/, '')
    .replace(/_/g, '.')
    .toUpperCase();
}

/** What UNDO beside a reply says, by where the steps of that reply lie. */
const UNDO_TITLE = {
  next: 'Undo everything this reply did',
  above: 'The song was changed after this reply: undo that first',
  gone: 'Nothing of this reply is left to undo',
} as const;

function Reply({ turn, history }: { turn: AgentTurn; history: HistoryResult | null }) {
  const texts = turn.items.filter((i) => i.kind === 'text');
  const tools = turn.items.filter((i) => i.kind === 'tool');
  const undoLies = turn.groupId === undefined ? 'gone' : undoPlace(history, turn.groupId);
  const canUndo = undoLies === 'next';
  // One press is one step: the history that disables the button comes a moment after the undo.
  const pressing = useRef(false);
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held && !canUndo) {
      pressing.current = false;
      setHeld(false);
    }
  }, [held, canUndo]);
  const undo = async () => {
    if (pressing.current) return;
    pressing.current = true;
    setHeld(true);
    if (!(await run('undo'))) {
      pressing.current = false;
      setHeld(false);
    }
  };
  const last = tools[tools.length - 1];
  const did = turn.status === 'done' ? agentDid(turn.summary, turn.items) : undefined;
  const acts = turn.status === 'done' && (turn.groupId !== undefined || turn.focus !== undefined);
  return (
    <div className={`ai${turn.error ? ' err' : ''}`} data-turn={turn.turnId}>
      {texts.map((t, i) => (
        <p key={i}>{t.kind === 'text' ? t.text : ''}</p>
      ))}
      {last?.kind === 'tool' && turn.status === 'running' && (
        <span className="tool lbl">▸ {last.summary ?? prettyTool(last.tool)}</span>
      )}
      {(turn.status === 'running' || turn.status === 'sending') && texts.length === 0 && (
        <span className="working">Working…</span>
      )}
      {did && !acts && <p className="did">{did}</p>}
      {turn.error && <p className="err">{turn.error}</p>}
      {turn.status === 'done' && !turn.error && (turn.stopped || (texts.length === 0 && !did)) && (
        <p className="working">{turn.stopped ? 'Stopped.' : 'No reply.'}</p>
      )}
      {acts && (
        <div className="acts">
          {turn.groupId && (
            <button
              type="button"
              className="mini"
              disabled={!canUndo || held}
              title={UNDO_TITLE[undoLies]}
              onClick={() => void undo()}
            >
              Undo
            </button>
          )}
          {turn.focus && (
            <button
              type="button"
              className="mini"
              onClick={() => void run('transport.play', { from: turn.focus?.start ?? 0 })}
            >
              Play it
            </button>
          )}
          {/* Next to the buttons, so a reply takes no line of its own. */}
          {did && (
            <span className="did" title={did}>
              {did}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const MODELS: readonly { key: AgentModel; title: string }[] = [
  { key: 'sonnet', title: 'Sonnet: the quicker one. Used from your next message.' },
  { key: 'opus', title: 'Opus: for harder work, and slower. Used from your next message.' },
];

/** SONNET / OPUS: who answers, from the next message on. */
function ModelSwitch() {
  const model = useStore(appInfo, (s) => s?.agent.model);
  if (!model) return null;
  return (
    <span className="models" role="group" aria-label="Model">
      {MODELS.map(({ key, title }) => (
        <button
          key={key}
          type="button"
          aria-pressed={model === key}
          title={title}
          // The focus stays in the text field: the next words are for the agent, not song keys.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void setAgentModel(key)}
        >
          {key.toUpperCase()}
        </button>
      ))}
    </span>
  );
}

/** The agent cannot run here: what to do about it, instead of a message that fails. */
function AgentAway({ why }: { why?: string }) {
  return (
    <div className="away">
      <b>The agent is not ready</b>
      <p>{why ?? 'It cannot run on this computer right now.'}</p>
      <p>Everything else in KrasiBeats works without the agent.</p>
      <button type="button" className="mini yes" onClick={() => void readAppInfo()}>
        Check again
      </button>
    </div>
  );
}

/** What goes along with the words: what is selected in the song, until ✕ leaves it out. */
function About({ about, onLeaveOut }: { about: AboutChip; onLeaveOut: () => void }) {
  return (
    <div className="about" role="group" aria-label="Selected in the song">
      <span className="lbl">Selected</span>
      <span className="token" title={`${about.who}, ${about.bars}`}>
        <span className="who">{about.who}</span>
        <span>, {about.bars}</span>
      </span>
      <button
        type="button"
        aria-label="Leave it out of the message (it stays selected)"
        title="Leave it out of the message (it stays selected)"
        onClick={onLeaveOut}
      >
        ✕
      </button>
    </div>
  );
}

/** What takes a press first: the text field, or CHECK AGAIN when there is nobody to write to. */
const FIRST = '.ain input:enabled, .away button';

/** Conversation, chips and the input; shared by the pop-up and the pop-out window. */
export function AgentPanel({
  head,
  className,
  style,
  panelRef,
}: {
  head: ReactNode;
  className: string;
  style?: React.CSSProperties;
  panelRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const turns = useStore(server, (s) => s.agent.turns);
  const history = useStore(server, (s) => s.history);
  const selTrackId = useStore(ui, (s) => s.selTrackId);
  const song = useStore(server, (s) => s.song);
  // The pop-out window has no chosen track of its own: there the chips ask the agent to pick.
  const chosen = selTrackId ? song?.tracks.find((t) => t.id === selTrackId) : undefined;
  const [text, setText] = useState('');
  const msgs = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const busy = turns.some((t) => t.status === 'running' || t.status === 'sending');
  // A core that has not said so (yet) is taken to have its agent.
  const why = useStore(appInfo, (s) => s?.agent.why);
  const away = useStore(appInfo, (s) => s?.agent.available === false);

  // What is selected goes along with the words, and only while the chip shows it.
  const selection = useStore(ui, (s) => s.selection);
  const selectedClips = useStore(ui, (s) => s.selectedClips);
  const selected = song && !away ? agentFocus(song, { selection, selectedClips }) : null;
  const [leftOut, setLeftOut] = useState<string | null>(null);
  const about = selected && selected.key !== leftOut ? selected : null;
  // Left out once, not for ever: anything else selected, or nothing, forgets it.
  const selectedKey = selected?.key ?? null;
  useEffect(() => setLeftOut((key) => (key === selectedKey ? key : null)), [selectedKey]);

  // Asked each time the panel opens, and when the window is taken up again: the user may come
  // back from installing it.
  useEffect(() => {
    const look = () => void readAppInfo();
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, []);

  // The field greys, or CHECK AGAIN goes, under the focus: it moves to what takes a press now.
  // Read while the old button is still there; the effect runs after React took it away.
  const own = useRef<HTMLDivElement>(null);
  const root = panelRef ?? own;
  const wasAway = useRef(away);
  const hadFocus = useRef(false);
  if (wasAway.current !== away)
    hadFocus.current = root.current?.contains(document.activeElement) ?? false;
  useLayoutEffect(() => {
    if (wasAway.current === away) return;
    wasAway.current = away;
    if (hadFocus.current) root.current?.querySelector<HTMLElement>(FIRST)?.focus();
  }, [away, root]);

  // New words land at the bottom; keep them in view.
  useLayoutEffect(() => {
    const el = msgs.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, away]);

  // Enter while the agent works keeps the text for later; only the STOP button stops the turn.
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy || away || !text.trim()) return;
    void sendToAgent(text, about?.focus);
    setText('');
    // SEND turns into STOP under a mouse click: the next Enter must not stop the turn.
    field.current?.focus();
  };

  return (
    <div
      ref={root}
      className={`agent box ${className}`}
      style={style}
      role="dialog"
      aria-label="Agent"
      // A click in the transcript keeps the focus in here, away from the song's shortcuts.
      tabIndex={-1}
    >
      {head}
      <div className="msgs" ref={msgs} aria-live="polite">
        {turns.length === 0 && !away && (
          <p className="empty">
            Tell the agent what to change: “tighten bars 25–27 on the guitar”, “make the chorus
            vocals louder”.
          </p>
        )}
        {turns.map((t) => (
          <div key={t.turnId} style={{ display: 'contents' }}>
            {t.user && <div className="me">{t.user}</div>}
            <Reply turn={t} history={history} />
          </div>
        ))}
        {away && <AgentAway why={why} />}
      </div>
      <div className="chips">
        {CHIPS.map((c) => {
          const words = chipText(c, chosen);
          return (
            <button
              key={c.label}
              type="button"
              disabled={busy || away}
              // What it sends, before it is pressed.
              title={words}
              onClick={() => {
                void sendToAgent(words, about?.focus);
                // The chip is disabled while the agent works and would drop the focus to the page.
                field.current?.focus();
              }}
            >
              {c.label}
            </button>
          );
        })}
      </div>
      {about && (
        <About
          about={about}
          onLeaveOut={() => {
            setLeftOut(about.key);
            // The ✕ goes with its chip and would drop the focus to the page.
            field.current?.focus();
          }}
        />
      )}
      <form className="ain" onSubmit={submit}>
        <input
          ref={field}
          aria-label="Tell the agent"
          placeholder="Tell the agent…"
          value={text}
          disabled={away}
          onChange={(e) => setText(e.currentTarget.value)}
        />
        <span className="lbl">{busy ? 'Working…' : 'Enter sends'}</span>
        {busy ? (
          <button type="button" className="send" onClick={() => void cancelAgent()}>
            Stop
          </button>
        ) : (
          <button type="submit" className="send" disabled={away}>
            Send
          </button>
        )}
      </form>
    </div>
  );
}

/** The window's size, kept current: the pop-up moves in when the window is made smaller. */
function useWindowSize(): { width: number; height: number } {
  const [size, setSize] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  useEffect(() => {
    const resized = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, []);
  return size;
}

/** The agent as a window over the song: drag it by its header; ⧉ pops it out; ✕ or Esc closes. */
export function AgentPopup() {
  const open = useStore(ui, (s) => s.agentOpen);
  const pos = useStore(ui, (s) => s.agentPos);
  const drag = useRef<{ dx: number; dy: number; id: number } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const win = useWindowSize();

  // Focus the input on open and give focus back to where it was on close.
  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    panel.current?.querySelector<HTMLElement>(FIRST)?.focus();
    return () => {
      if (opener.current instanceof HTMLElement && document.contains(opener.current))
        opener.current.focus();
    };
  }, [open]);

  if (!open) return null;
  // Whole inside the window: where it was left, moved in as far as the window needs.
  const p = agentPlace(pos, win.width, win.height);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest('button')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { dx: e.clientX - p.x, dy: e.clientY - p.y, id: e.pointerId };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const { x, y } = agentPlace(
      { x: e.clientX - d.dx, y: e.clientY - d.dy },
      window.innerWidth,
      window.innerHeight,
    );
    setUi({ agentPos: { x, y } });
  };
  const up = () => {
    drag.current = null;
  };

  const popOut = () => {
    const sh = shell();
    // The shell's agent window asks for its own token; only a browser tab gets it in the hash.
    if (sh?.popOutAgent) sh.popOutAgent();
    else
      window.open(
        `${location.pathname}${agentWindowHash(getToken())}`,
        'krasibeats-agent',
        'width=520,height=760',
      );
    setUi({ agentOpen: false });
  };

  const head = (
    <div
      className="ahead"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      <span className="disp">AGENT</span>
      <span className="lbl grip">⠿ drag</span>
      <ModelSwitch />
      <button
        type="button"
        className="mini"
        onClick={popOut}
        aria-label="Pop out into its own window"
      >
        ⧉ POP OUT
      </button>
      <button
        type="button"
        className="mini"
        onClick={() => setUi({ agentOpen: false })}
        aria-label="Close the agent (Esc)"
      >
        ✕
      </button>
    </div>
  );

  return (
    <AgentPanel
      panelRef={panel}
      className="popup"
      style={{ left: p.x, top: p.y, width: POP_W, height: p.height }}
      head={head}
    />
  );
}

/** #view=agent: the same panel filling its own window. */
export function AgentWindow() {
  const turns = useStore(server, (s) => s.agent.turns);
  const busy = turns.some((t) => t.status === 'running' || t.status === 'sending');
  const away = useStore(appInfo, (s) => s?.agent.available === false);
  return (
    <AgentPanel
      className="full"
      head={
        <div className="ahead">
          <span className="disp">AGENT</span>
          <span className="state">{away ? '○ NOT READY' : busy ? '● WORKING' : '● READY'}</span>
          <ModelSwitch />
        </div>
      }
    />
  );
}

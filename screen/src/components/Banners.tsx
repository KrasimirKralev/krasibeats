import { openAudioPanel, openOutputMenu } from '../actions-devices.ts';
import { server, setUi, ui, useStore } from '../api/store.ts';
import { PathText } from './PathText.tsx';

/**
 * Problems that must not be missed: core gone, engine gone, the audio interface unplugged, an
 * output that is away, a failed save, a file that could not be read at the start (that one stays
 * until it is closed).
 */
export function Banners() {
  const conn = useStore(server, (s) => s.conn);
  const hasSong = useStore(server, (s) => s.song !== null);
  const engine = useStore(server, (s) => s.engine);
  const saved = useStore(server, (s) => s.saved);
  const notice = useStore(server, (s) => s.notice);
  const closedNotice = useStore(ui, (s) => s.closedNotice);
  const audioChanging = useStore(ui, (s) => s.audioChanging);
  const audioOpen = useStore(ui, (s) => s.songPanel === 'audio');
  const agentOpen = useStore(ui, (s) => s.agentOpen);
  const lost = conn !== 'open' && hasSong;
  // Without a name there never was one: the status bar says so, and nothing went wrong. Not while
  // another one is being chosen: it would lie over the panel's lists.
  const running = !lost && engine.connected && !audioOpen;
  const unplugged = running && !engine.deviceOk && engine.device;
  const silent = running && engine.outputOk === false && engine.output;
  return (
    <div className={`banners${agentOpen ? ' beside-agent' : ''}`}>
      {notice && notice !== closedNotice && (
        <div className="banner disp" role="alert">
          File problem <span className="lbl filenote">{notice}</span>
          <button
            type="button"
            className="banner-ok"
            aria-label="OK, close this notice"
            onClick={() => setUi({ closedNotice: notice })}
          >
            OK
          </button>
        </div>
      )}
      {lost && (
        <div className="banner disp" role="alert">
          Core disconnected{' '}
          <span className="lbl">reconnecting… sound and recording keep going</span>
        </div>
      )}
      {!lost && hasSong && !engine.connected && !audioChanging && (
        <div className="banner disp" role="alert">
          Sound engine offline <span className="lbl">it restarts by itself</span>
        </div>
      )}
      {unplugged && (
        <div className="banner disp" role="alert">
          Audio interface unplugged{' '}
          <span className="lbl">
            {engine.device}: plug it back in{engine.endedTake && ' · recording stopped'}
          </span>
          <button type="button" className="banner-ok" onClick={openAudioPanel}>
            CHOOSE ANOTHER
          </button>
        </div>
      )}
      {/* The same box may be both: once is enough. */}
      {silent && silent !== unplugged && (
        <div className="banner disp" role="alert">
          No sound <span className="lbl">{silent} is not connected</span>
          <button type="button" className="banner-ok" onClick={() => void openOutputMenu()}>
            CHOOSE ANOTHER
          </button>
        </div>
      )}
      {saved.status === 'failed' && (
        <div className="banner disp" role="alert">
          Not saved <span className="lbl">{saved.error ?? 'autosave failed'}</span>
        </div>
      )}
    </div>
  );
}

export function Toasts() {
  const toasts = useStore(ui, (s) => s.toasts);
  const notice = useStore(ui, (s) => s.notice);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast box${t.done ? ' done' : ''}`}>
          <PathText text={t.text} />
          {/* Pressed with the mouse it leaves the keys where they are: in a panel that is to be
              answered first, or in a name that is being typed. */}
          {t.action && (
            <button
              type="button"
              className="mini"
              onMouseDown={(e) => e.preventDefault()}
              onClick={t.action.run}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
      {notice && (
        <div key={notice.id} className="notice box">
          {notice.text}
        </div>
      )}
    </div>
  );
}

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import type { DevicesReply } from '../../../core/src/audio/device-service.ts';
import { applyDevices } from '../actions-devices.ts';
import { ApiError, call } from '../api/client.ts';
import { server, ui, useStore } from '../api/store.ts';
import {
  blockSizes,
  changeOf,
  deviceRows,
  onlyMoves,
  pickOf,
  type Picks,
} from '../interaction/audio-panel.ts';
import { Choices } from './ExportPanel.tsx';
import { SongPanel } from './SongPanels.tsx';

const LOOK_MS = 3000;

/**
 * What there is, read again whenever the engine says something and every few seconds, so that a
 * device plugged in while the panel is open shows up. Not while the song rolls: it can wait.
 */
function useDevices(rolling: boolean) {
  const engine = useStore(server, (s) => s.engine);
  const [devices, setDevices] = useState<DevicesReply | null>(null);
  const [error, setError] = useState('');
  const asked = useRef(0);
  const shown = useRef(0);

  const look = useCallback(async () => {
    const turn = ++asked.current;
    let result: DevicesReply | null = null;
    let why = '';
    try {
      ({ result } = await call<DevicesReply>('audio.devices'));
    } catch (err) {
      if (!(err instanceof ApiError)) console.error('audio.devices', err);
      why = err instanceof ApiError ? err.message : 'the core did not answer';
    }
    // An answer that a newer one overtook is out of date.
    if (turn < shown.current) return;
    shown.current = turn;
    if (result) setDevices(result);
    setError(why && `Could not read the sound devices: ${why}`);
  }, []);

  useEffect(() => void look(), [look, engine]);
  useEffect(() => {
    if (rolling) return;
    const timer = setInterval(() => void look(), LOOK_MS);
    return () => clearInterval(timer);
  }, [look, rolling]);
  return { devices, error, look };
}

/** Enter on a line of a list would send the form: whoever walks the list has only chosen. */
function enterChooses(e: KeyboardEvent<HTMLFormElement>): void {
  if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
}

/**
 * AUDIO: which input is recorded, which output plays and how much sound goes at a time. A click, an
 * arrow or Enter on a line only chooses; USE THIS sends it, because the engine starts again with
 * most of it. (Another output alone has its own menu in the status bar, where a click is enough.)
 */
export function AudioPanel() {
  const taking = useStore(server, ({ transport: t }) => t.recording || t.countIn);
  const rolling = useStore(server, ({ transport: t }) => t.playing || t.recording || t.countIn);
  const sampleRate = useStore(server, (s) => s.engine.sampleRate) || 48_000;
  const changing = useStore(ui, (s) => s.audioChanging);
  const { devices, error, look } = useDevices(rolling);
  const [picks, setPicks] = useState<Picks>({});
  const [said, setSaid] = useState('');

  const change = devices ? changeOf(devices, picks) : {};
  const moves = devices !== null && onlyMoves(devices, change);
  const waits = moves ? taking : rolling;
  const off = changing || waits || Object.keys(change).length === 0;
  const pick = (next: Picks) => {
    setPicks((now) => ({ ...now, ...next }));
    setSaid('');
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (off) return;
    const result = await applyDevices(change);
    if (result === null) return;
    await look();
    // It is saved now, so nothing is picked any more, except what was picked meanwhile.
    setPicks((now) => (now === picks ? {} : now));
    setSaid(result);
  };

  let line = moves ? 'The sound goes there at once.' : 'The sound stops for about two seconds.';
  if (changing) line = 'CHANGING… the sound is back in a moment.';
  else if (said) line = said;
  else if (waits && moves) line = 'Stop the take first: it keeps the output it began on.';
  else if (waits) line = 'Stop the song first: the sound stops for about two seconds.';
  else if (devices && !devices.canRestart && !moves)
    line = 'Used when the sound engine starts again.';

  return (
    <SongPanel title="AUDIO" name="Audio" className="audiop" focus="button.close" opener=".devbtn">
      <form onKeyDown={enterChooses} onSubmit={(e) => void submit(e)}>
        <div className="ap-lists">
          {!devices && !error && <p className="ap-note">Looking for your devices…</p>}
          {(error || devices?.note) && <p className="ap-note">{error || devices?.note}</p>}
          {devices && (
            <>
              <Choices
                legend="Input"
                choices={deviceRows(devices.inputs, devices.input, devices.inUse.input)}
                value={pickOf(devices, picks, 'input')}
                onPick={(input) => pick({ input })}
              />
              <Choices
                legend="Output"
                choices={deviceRows(devices.outputs, devices.output, devices.inUse.output)}
                value={pickOf(devices, picks, 'output')}
                onPick={(output) => pick({ output })}
              />
              <fieldset className="xp-group">
                <legend className="lbl">Block size</legend>
                <div className="ap-sizes">
                  {blockSizes(sampleRate).map(({ size, ms }) => (
                    <label key={size}>
                      <input
                        type="radio"
                        name="Block size"
                        value={size}
                        checked={(picks.bufferSize ?? devices.bufferSize) === size}
                        onChange={() => pick({ bufferSize: size })}
                      />
                      <b>{size}</b> <span>{ms}</span>
                    </label>
                  ))}
                </div>
                <p className="ap-line">
                  Small: less delay while you play. Large: fewer crackles.
                  {devices.roundTripMs !== undefined &&
                    ` From the input to the output it takes ${devices.roundTripMs} ms now.`}
                </p>
              </fieldset>
            </>
          )}
        </div>
        <div className="xp-go">
          <button type="submit" className="mini yes" aria-disabled={off}>
            Use this
          </button>
          <span role="status">{line}</span>
        </div>
      </form>
    </SongPanel>
  );
}

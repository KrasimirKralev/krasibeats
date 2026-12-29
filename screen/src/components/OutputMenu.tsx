import { useEffect, useRef } from 'react';
import { lookAtOutputs, openAudioPanel, openOutputMenu, sendSoundTo } from '../actions-devices.ts';
import { server, setUi, ui, useStore } from '../api/store.ts';
import { outputRows, outputWords } from '../interaction/audio-panel.ts';
import type { OutputRow } from '../interaction/audio-panel.ts';
import { MenuShell } from './MenuShell.tsx';

/**
 * OUT in the status bar: where the sound goes, red when it goes nowhere. Its menu sends it
 * elsewhere with one click, also while the song plays.
 */
export function OutputButton() {
  const engine = useStore(server, (s) => s.engine);
  const taking = useStore(server, ({ transport: t }) => t.recording || t.countIn);
  const going = useStore(ui, (s) => s.outputGoing);
  const menu = useStore(ui, (s) => s.outputMenu);
  const button = useRef<HTMLButtonElement>(null);
  const chosen = useRef<HTMLButtonElement>(null);
  const seen = useRef(engine);
  const open = menu !== null;
  const words = outputWords(engine, going);
  const devices = menu?.devices;
  const desktop = devices?.outputs.find((d) => d.isDefault)?.short;
  const rows = devices ? outputRows(devices) : [];

  // Each word of the engine may mean that an output came or went.
  useEffect(() => {
    if (open && seen.current !== engine) void lookAtOutputs();
    seen.current = engine;
  }, [open, engine]);

  // Back to the button: the focus fell to the page, where Delete means the chosen clips.
  const close = () => {
    setUi({ outputMenu: null });
    button.current?.focus();
  };

  const item = (row: OutputRow) => (
    <button
      key={row.id ?? ''}
      ref={row.chosen ? chosen : undefined}
      type="button"
      role="menuitemradio"
      aria-checked={row.chosen}
      className={`item out${row.id === null ? ' group' : ''}`}
      disabled={taking}
      onClick={() => {
        close();
        void sendSoundTo(row, desktop);
      }}
    >
      <span className="out-tick" aria-hidden="true">
        {row.chosen && '✓'}
      </span>
      <span className="out-name">{row.name}</span>
      {row.line && <span className="out-line">{row.line}</span>}
    </button>
  );

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`outbtn${words.warn ? ' away' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Where the sound comes from: click to send it elsewhere"
        onClick={open ? close : () => void openOutputMenu()}
      >
        <span>{(engine.output || going) && 'OUT · '}</span>
        <span className="dv-name">{words.name}</span>
        {words.state && ` · ${words.state}`}
      </button>
      <MenuShell
        at={menu?.at ?? null}
        up
        label="Output"
        opener={button}
        start={chosen}
        onClose={close}
      >
        <div className="list outs" role="presentation">
          {rows.filter((row) => row.id !== null).map(item)}
        </div>
        {rows.filter((row) => row.id === null).map(item)}
        {taking && <div className="why">A take keeps the output it began on</div>}
        <button
          type="button"
          role="menuitem"
          className="item group"
          onClick={() => {
            close();
            openAudioPanel();
          }}
        >
          Input and block size…
        </button>
      </MenuShell>
    </>
  );
}

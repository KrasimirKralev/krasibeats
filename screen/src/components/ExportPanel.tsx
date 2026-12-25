import { useState, type FormEvent } from 'react';
import type { Song } from '../../../core/src/model/types.ts';
import { showExport, startExport } from '../actions-song.ts';
import { ui, useStore, type ExportJob } from '../api/store.ts';
import {
  exportRanges,
  fileName,
  FORMATS,
  loudnessChoices,
  loudnessLine,
  quickRange,
  type Choice,
  type ExportFormat,
  type Loudness,
  type RangeKey,
} from '../interaction/export-panel.ts';
import { PathText } from './PathText.tsx';
import { SongPanel } from './SongPanels.tsx';

/** One group of choices: each row its word and one short line on it. */
export function Choices<K extends string>(props: {
  legend: string;
  choices: readonly Choice<K>[];
  value: K;
  onPick: (key: K) => void;
}) {
  const { legend, choices, value, onPick } = props;
  return (
    <fieldset className="xp-group">
      <legend className="lbl">{legend}</legend>
      {choices.map((c) => (
        <label key={c.key} className={`xp-row${c.on ? '' : ' off'}`}>
          <input
            type="radio"
            name={legend}
            value={c.key}
            checked={value === c.key}
            disabled={!c.on}
            onChange={() => onPick(c.key)}
          />
          <b>{c.name}</b>
          <span>{c.line}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** What came out: the file's name, its loudness and SHOW IN FOLDER. */
function Result({ job }: { job: ExportJob }) {
  const show = showExport(job);
  const loudness = loudnessLine(job.lufs, job.peakDb);
  const stems = job.files?.length ?? 0;
  return (
    <div className="xp-result">
      <div className="xp-saved">
        <p>
          {job.format === 'stems' && `Saved: ${stems} ${stems === 1 ? 'stem' : 'stems'} in `}
          {job.format !== 'stems' && 'Saved: '}
          {/* With no file manager to open, the whole path is what the user needs. */}
          <PathText text={show ? fileName(job.file) : job.file} />
        </p>
        {loudness && <p>{loudness}</p>}
      </div>
      {show && (
        <button type="button" className="mini" onClick={show}>
          Show in folder
        </button>
      )}
    </div>
  );
}

/**
 * EXPORT… from the song menu or Ctrl+Shift+E: what to write, how much of the song and how loud,
 * each explained in a line. It starts on what the menu's one-click MP3 would take and goes with
 * the selection until a range is chosen by hand.
 */
export function ExportPanel({ song }: { song: Song }) {
  const job = useStore(ui, (s) => s.exportJob);
  const selection = useStore(ui, (s) => s.selection);
  const selectedClips = useStore(ui, (s) => s.selectedClips);
  const [format, setFormat] = useState<ExportFormat>('mp3');
  const [loudness, setLoudness] = useState<Loudness>('mix');
  const [picked, setPicked] = useState<RangeKey | null>(null);

  const chosen = { selection, selectedClips };
  const ranges = exportRanges(song, chosen);
  const range =
    ranges.find((r) => r.key === picked && r.on) ??
    ranges.find((r) => r.key === quickRange(song, chosen))!;
  const busy = job?.status === 'busy';
  const name = format === 'stems' ? 'stems' : format.toUpperCase();

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!range.on) return;
    void startExport(format, range, loudness, () => ui.get().songPanel === 'export');
  };

  return (
    <SongPanel title="EXPORT" name="Export" className="exportp" focus="input:checked">
      <form onSubmit={submit}>
        <Choices legend="What" choices={FORMATS} value={format} onPick={setFormat} />
        <Choices legend="How much" choices={ranges} value={range.key} onPick={setPicked} />
        <Choices
          legend="How loud"
          choices={loudnessChoices(format)}
          value={format === 'stems' ? 'mix' : loudness}
          onPick={setLoudness}
        />
        <div className="xp-go">
          <button type="submit" className="mini yes" disabled={busy || !range.on}>
            Export {name}
          </button>
          <span role="status">
            {busy && `EXPORTING ${job.format.toUpperCase()}… (${job.what})`}
            {job?.status === 'failed' && 'The export did not finish.'}
          </span>
        </div>
      </form>
      <div aria-live="polite">{job?.status === 'done' && <Result job={job} />}</div>
    </SongPanel>
  );
}

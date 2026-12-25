import { keyOverview } from '../interaction/keys.ts';
import { SongPanel } from './SongPanels.tsx';

// The keys are the same as long as the program runs.
const SECTIONS = keyOverview();

/** KEYS… (? or F1): every shortcut at one look. */
export function KeysPanel() {
  return (
    <SongPanel title="KEYS" name="Keys" className="keysp" focus="button.close">
      <div className="ks-cols">
        {SECTIONS.map(({ title, rows }) => (
          <section key={title} aria-label={title}>
            <h2 className="lbl">{title}</h2>
            <dl>
              {rows.map(({ keys, words }) => (
                <div key={words}>
                  <dt>
                    {keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </dt>
                  <dd>{words}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </SongPanel>
  );
}

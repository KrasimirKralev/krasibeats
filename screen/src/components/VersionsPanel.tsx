import { useEffect, useRef, useState } from 'react';
import { restoreVersion } from '../actions-song.ts';
import { ApiError, call } from '../api/client.ts';
import type { SongVersion, VersionsResult } from '../api/song-types.ts';
import { server, useStore } from '../api/store.ts';
import { counted } from '../interaction/format.ts';
import { lengthWords, whenWords } from '../interaction/when.ts';
import { SongPanel } from './SongPanels.tsx';

/**
 * EARLIER VERSIONS…: the copies the core keeps while the user works, with what is in each, and
 * GO BACK TO THIS. It stays open, so two versions can be heard one after the other.
 */
export function VersionsPanel() {
  const rev = useStore(server, (s) => s.rev);
  const savedAt = useStore(server, (s) => s.saved.at);
  const [versions, setVersions] = useState<SongVersion[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** The version just taken, until the song changes again. */
  const [here, setHere] = useState<{ id: string; rev: number } | null>(null);
  const [again, setAgain] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  // The core keeps a copy when it saves, so every finished save is the moment to look again.
  useEffect(() => {
    let current = true;
    call<VersionsResult>('song.versions')
      .then(({ result }) => {
        if (!current) return;
        setVersions(result.versions);
        setError('');
      })
      .catch((err: unknown) => {
        if (!(err instanceof ApiError)) console.error('song.versions', err);
        const why = err instanceof ApiError ? err.message : 'the core did not answer';
        if (current) setError(`Could not read the earlier versions: ${why}`);
      });
    return () => {
      current = false;
    };
  }, [savedAt, again]);

  const goBack = async (version: SongVersion) => {
    const inList = !!list.current?.contains(document.activeElement);
    setBusy(true);
    const made = await restoreVersion(version);
    setBusy(false);
    if (made === null) return;
    setHere({ id: version.id, rev: made });
    setAgain((n) => n + 1);
    // Its button gives way to YOU ARE HERE. The focus would fall to the page, where Delete takes
    // the selected clips: it goes to the panel's ✕ instead.
    if (inList)
      list.current?.closest('.songp')?.querySelector<HTMLButtonElement>('button.close')?.focus();
  };

  return (
    <SongPanel
      title="EARLIER VERSIONS"
      name="Earlier versions"
      className="versionsp"
      focus="button.close"
    >
      <p className="vs-intro">Kept while you worked. Going back is one step: CTRL+Z undoes it.</p>
      {error && (
        <p className="vs-note" role="alert">
          {error}
        </p>
      )}
      {!versions && !error && <p className="vs-note">Loading…</p>}
      {versions?.length === 0 && (
        <p className="vs-note">No earlier version yet. The first is kept once the song changes.</p>
      )}
      {!!versions?.length && (
        <ul ref={list} className="vs-rows" aria-label="Earlier versions, newest first">
          {versions.map((v) => {
            const when = whenWords(Date.parse(v.at), Date.now());
            return (
              <li key={v.id}>
                <span className="vs-when">{when}</span>
                <span className="vs-len">{lengthWords(v.seconds)}</span>
                <span>
                  {counted(v.tracks, 'track')} · {counted(v.clips, 'clip')}
                </span>
                {here?.id === v.id && rev <= here.rev ? (
                  <b className="vs-here">YOU ARE HERE</b>
                ) : (
                  <button
                    type="button"
                    className="mini"
                    aria-label={`Go back to this: ${when}`}
                    disabled={busy}
                    onClick={() => void goBack(v)}
                  >
                    Go back to this
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </SongPanel>
  );
}

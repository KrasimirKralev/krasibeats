import { useEffect } from 'react';
import { perform } from '../actions.ts';
import { openClipMenu } from '../actions-arrange.ts';
import { server, setUi, ui, useStore } from '../api/store.ts';
import { clipRows } from '../interaction/clip-edit.ts';
import { menuItems, type MenuItem } from '../interaction/context-menu.ts';
import { keysToFocus } from '../interaction/keyboard.ts';
import { clipRefs, findClip } from '../interaction/selection.ts';
import { ClipPart } from './ClipPart.tsx';
import { MenuShell } from './MenuShell.tsx';

const close = () => setUi({ ctxMenu: null });

/**
 * The menu key and Shift+F10 on a selected clip open its menu. A track's name has its own (it
 * took the event already), a text field and the agent keep the key, and a right-click made with
 * the mouse is about what is under the pointer, not about the selection.
 */
function useMenuKey(): void {
  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button === 2) return;
      if (keysToFocus(document.activeElement, 'ContextMenu')) return;
      if (openClipMenu()) e.preventDefault();
    };
    window.addEventListener('contextmenu', onMenu);
    return () => window.removeEventListener('contextmenu', onMenu);
  }, []);
}

/** One row: the same action as its key, so the two can never drift apart. */
function Row({ item, group }: { item: MenuItem; group?: boolean }) {
  return (
    <button
      type="button"
      role="menuitem"
      className={`item${group ? ' group' : ''}`}
      disabled={!item.enabled}
      aria-describedby={item.stays ? 'why-stays' : undefined}
      onClick={() => {
        close();
        perform(item.action);
      }}
    >
      <span>{item.label}</span>
      <span className="keys" aria-hidden="true">
        {item.keys}
      </span>
    </button>
  );
}

/**
 * The right-click menu of the lanes. The Timeline has already made the selection the click
 * means. On clips it also has what only a clip has (ClipPart), before DELETE: that stays the last
 * row, so End, Enter deletes whatever the menu was opened on.
 */
export function ContextMenu() {
  const at = useStore(ui, (s) => s.ctxMenu);
  const selection = useStore(ui, (s) => s.selection);
  const selectedClips = useStore(ui, (s) => s.selectedClips);
  const clipboard = useStore(ui, (s) => s.clipboard);
  const openClipId = useStore(ui, (s) => s.drumClipId ?? s.bassClipId);
  const song = useStore(server, (s) => s.song);
  useMenuKey();
  const items = at ? menuItems({ selection, selectedClips, clipboard, openClipId }) : [];
  const last = items.at(-1);
  const rows = at && song ? clipRows(clipRefs(song, selectedClips)) : null;

  return (
    <MenuShell at={at} label="Edit" onClose={close}>
      {items.slice(0, -1).map((item) => (
        <Row key={item.action} item={item} group={item.action === 'duplicate'} />
      ))}
      {rows && song && (
        <ClipPart key={rows.clip?.id ?? 'several'} rows={rows} tempo={song.tempo} onClose={close} />
      )}
      {/* Its own line, as in ClipPart: drawn on the row, it would grey with it. */}
      {rows && <div className="msep" role="separator" />}
      {last && <Row item={last} />}
      {last?.stays && (
        <div className="why" id="why-stays">
          {song && openClipId && findClip(song, openClipId)?.clip.kind === 'audio'
            ? 'Its notes are open: close them first'
            : 'Open in the drum grid: close the grid first'}
        </div>
      )}
    </MenuShell>
  );
}

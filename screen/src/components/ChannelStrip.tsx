import { useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { EFFECT_PARAMS } from '../../../core/src/model/effects.ts';
import { groupLevel } from '../../../core/src/model/groups.ts';
import {
  SILENT_DB,
  type Effect,
  type Track,
  type TrackSession,
} from '../../../core/src/model/types.ts';
import type { MetersEvent } from '../api/types.ts';
import { openTrackMenu } from '../actions.ts';
import { openGroupMenu } from '../actions-groups.ts';
import { run, server, useStore } from '../api/store.ts';
import { formatDb, formatPan, formatParam } from '../interaction/format.ts';
import { membersOf, type InGroup } from '../interaction/groups.ts';
import { fromUnit, toUnit } from '../interaction/param-scale.ts';
import { KNOB_WORDS, SIGNS } from '../interaction/signs.ts';
import { EffectSlots } from './EffectSlot.tsx';
import { Fader } from './Fader.tsx';
import { loudest, OpenButton } from './GroupHeader.tsx';
import { Knob } from './Knob.tsx';
import { Meter, maxPair } from './Meter.tsx';
import { GroupSwitches, TrackSwitches } from './Switches.tsx';

interface StripProps {
  name: string;
  /** What a screen reader calls it. */
  label?: string;
  background: string;
  target: string;
  /** Between the name and the fader. */
  upper: ReactNode;
  db: number;
  onVolume: (db: number) => unknown;
  meter: (m: MetersEvent) => number | undefined;
  knobs?: ReactNode;
  buttons?: ReactNode;
  className?: string;
  /** The group it is in, by its colour. */
  group?: InGroup | null;
  /** What the strip is for, under the pointer (the buses). */
  title?: string;
  /** A right-click on the strip's name (track strips: the track's menu). */
  onNameMenu?: (e: MouseEvent<HTMLElement>) => void;
}

function Strip({
  name,
  label = `${name} channel`,
  background,
  target,
  upper,
  db,
  onVolume,
  meter,
  knobs,
  buttons,
  className,
  group,
  title,
  onNameMenu,
}: StripProps) {
  const [live, setLive] = useState<number | null>(null);
  return (
    <div
      className={`strip${group ? ' grouped' : ''}${className ? ` ${className}` : ''}`}
      style={group ? ({ '--g': `var(--c-${group.color})` } as CSSProperties) : undefined}
      data-strip={target}
      role="group"
      aria-label={label}
    >
      <div className="sname disp" style={{ background }} title={title} onContextMenu={onNameMenu}>
        {name}
      </div>
      {upper}
      <div className="smid">
        <Fader
          label={`${name} volume`}
          db={db}
          onCommit={onVolume}
          onLive={setLive}
          preview={{ target, kind: 'volume' }}
          meter={<Meter className="vmeter" segments={16} read={meter} />}
        />
        <div className="knobs">{knobs}</div>
      </div>
      <div className="hrow">
        <span className="sdb disp">{formatDb(live ?? db)}</span>
        {buttons}
      </div>
    </div>
  );
}

/** Knob position 0..1 to a pan (-1 left .. 1 right) and to a reverb send in dB (-60 .. +6). */
const panOf = (unit: number) => Math.round((unit * 2 - 1) * 100) / 100;
const sendOf = (unit: number) => Math.round((unit * 66 - 60) * 10) / 10;
/** A send all the way down sends nothing: it says so in a word, not as a level. */
const sendsNothing = (unit: number) => sendOf(unit) <= SILENT_DB;

export function TrackStrip({
  track,
  session,
  group,
}: {
  track: Track;
  session: TrackSession;
  group: InGroup | null;
}) {
  const taking = useStore(server, (s) => s.recording?.tracks.includes(track.id) ?? false);
  return (
    <Strip
      className={taking ? 'taking' : undefined}
      group={group}
      onNameMenu={(e) => openTrackMenu(e, track.id, true)}
      name={track.name}
      background={`var(--c-${track.color})`}
      target={track.id}
      upper={<EffectSlots target={track.id} effects={track.effects} />}
      db={track.volume}
      onVolume={(db) => run('track.setVolume', { trackId: track.id, db })}
      meter={(m) => maxPair(m.tracks[track.id])}
      knobs={
        <>
          <Knob
            label="PAN"
            title={SIGNS.pan}
            size={40}
            value={(track.pan + 1) / 2}
            display={(u) => formatPan(panOf(u))}
            resetTo={0.5}
            preview={{ target: track.id, kind: 'pan', value: panOf }}
            onCommit={(u) => run('track.setPan', { trackId: track.id, pan: panOf(u) })}
          />
          <Knob
            label="REVERB"
            title={SIGNS.send}
            size={40}
            value={(track.reverbSend + 60) / 66}
            display={(u) => (sendsNothing(u) ? 'OFF' : formatDb(sendOf(u)))}
            resetTo={0}
            ariaText={(u) => (sendsNothing(u) ? 'off' : `${formatDb(sendOf(u))} dB`)}
            preview={{ target: track.id, kind: 'send', value: sendOf }}
            onCommit={(u) => run('track.setSend', { trackId: track.id, db: sendOf(u) })}
          />
        </>
      }
      buttons={
        <>
          <TrackSwitches track={track} session={session} group={group} />
          <button
            type="button"
            className={`sq${session.armed ? ' on-rec' : ''}`}
            aria-pressed={session.armed}
            aria-label={`Arm ${track.name}`}
            title={SIGNS.arm}
            onClick={() => void run('track.arm', { trackId: track.id, on: !session.armed })}
          >
            ●
          </button>
        </>
      }
    />
  );
}

/** A group in the mixer: one fader for its tracks, whose own strips are beside it while it is open. */
export function GroupStrip({
  group,
  tracks,
  open,
}: {
  group: InGroup;
  tracks: readonly Track[];
  open: boolean;
}) {
  // Open, the strip of the track says it itself.
  const taking = useStore(
    server,
    (s) => !open && (s.recording?.tracks.some((id) => tracks.some((t) => t.id === id)) ?? false),
  );
  return (
    <Strip
      className={taking ? 'taking' : undefined}
      onNameMenu={(e) => openGroupMenu(e, group.id, true)}
      name={group.name}
      label={`${group.name} group channel`}
      background={`var(--c-${group.color})`}
      target={group.id}
      upper={
        <div className="ins">
          <OpenButton group={group} tracks={tracks} open={open}>
            {membersOf(tracks.length)}
          </OpenButton>
        </div>
      }
      db={groupLevel(tracks)}
      onVolume={(db) => run('group.setVolume', { groupId: group.id, db })}
      meter={loudest(tracks)}
      buttons={<GroupSwitches group={group} />}
    />
  );
}

/** One knob of a bus effect (reverb size, limiter ceiling) that is drawn as a knob. */
function BusKnob({
  target,
  effect,
  param,
}: {
  target: 'reverb' | 'master';
  effect: Effect | undefined;
  param: string;
}) {
  const spec = effect ? EFFECT_PARAMS[effect.type][param] : undefined;
  if (!effect || !spec) return null;
  return (
    <Knob
      label={spec.label}
      title={KNOB_WORDS[effect.type][param]}
      size={40}
      value={toUnit(effect.params[param] ?? spec.default, spec)}
      display={(u) => formatParam(fromUnit(u, spec), spec).replace(' ', '')}
      resetTo={toUnit(spec.default, spec)}
      onCommit={(u) =>
        void run('effect.set', {
          target,
          effectId: effect.id,
          params: { [param]: fromUnit(u, spec) },
        })
      }
    />
  );
}

export function BusStrip({
  bus,
  volume,
  effects,
}: {
  bus: 'reverb' | 'master';
  volume: number;
  effects: Effect[];
}) {
  const isMaster = bus === 'master';
  const main = effects.find((e) => e.type === (isMaster ? 'limiter' : 'reverb'));
  return (
    <Strip
      className={`bus ${bus}`}
      name={isMaster ? 'MASTER' : 'REVERB'}
      title={isMaster ? SIGNS.master : SIGNS.reverb}
      background={isMaster ? 'var(--accent)' : 'var(--panel)'}
      target={bus}
      upper={<EffectSlots target={bus} effects={effects} />}
      db={volume}
      onVolume={(db) => run('bus.setVolume', { bus, db })}
      meter={(m) => maxPair(isMaster ? m.master : m.reverb)}
      knobs={<BusKnob target={bus} effect={main} param={isMaster ? 'ceiling' : 'size'} />}
    />
  );
}

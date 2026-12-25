// Insert effects on tracks and on the reverb and master buses (params from the shared table).
import { UserError } from '../errors.ts';
import { EFFECT_PARAMS, sanitizeParams } from './effects.ts';
import { makeEffect } from './song-factory.ts';
import type { Effect, EffectType, Song } from './types.ts';

/** target = track id | 'reverb' | 'master' */
export function effectChain(song: Song, target: string): Effect[] {
  if (target === 'reverb') return song.reverb.effects;
  if (target === 'master') return song.master.effects;
  const track = song.tracks.find((t) => t.id === target);
  if (!track) throw new UserError(`No track or bus ${target}`);
  return track.effects;
}

function findEffect(
  song: Song,
  target: string,
  effectId: string,
): { chain: Effect[]; effect: Effect } {
  const chain = effectChain(song, target);
  const effect = chain.find((e) => e.id === effectId);
  if (!effect) throw new UserError(`No effect ${effectId} on ${target}`);
  return { chain, effect };
}

function clampIndex(index: number | undefined, length: number): number {
  return Math.min(length, Math.max(0, index ?? length));
}

export function addEffect(song: Song, target: string, type: EffectType, index?: number): string {
  const chain = effectChain(song, target);
  const effect = makeEffect(type);
  chain.splice(clampIndex(index, chain.length), 0, effect);
  return effect.id;
}

export function removeEffect(song: Song, target: string, effectId: string): void {
  const { chain, effect } = findEffect(song, target, effectId);
  chain.splice(chain.indexOf(effect), 1);
}

/** Partial update; values are clamped into range, unknown names are refused. */
export function setEffectParams(
  song: Song,
  target: string,
  effectId: string,
  params: Record<string, unknown>,
): void {
  const { effect } = findEffect(song, target, effectId);
  const known = EFFECT_PARAMS[effect.type];
  for (const [name, value] of Object.entries(params)) {
    if (!(name in known)) {
      throw new UserError(
        `${effect.type} has no parameter ${name} (it has ${Object.keys(known).join(', ')})`,
      );
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new UserError(`Parameter ${name} must be a finite number`);
    }
  }
  effect.params = sanitizeParams(effect.type, {
    ...effect.params,
    ...(params as Record<string, number>),
  });
}

export function toggleEffect(song: Song, target: string, effectId: string, on: boolean): void {
  findEffect(song, target, effectId).effect.on = on;
}

export function moveEffect(song: Song, target: string, effectId: string, toIndex: number): void {
  const { chain, effect } = findEffect(song, target, effectId);
  chain.splice(chain.indexOf(effect), 1);
  chain.splice(clampIndex(toIndex, chain.length), 0, effect);
}

export function setBusVolume(song: Song, bus: 'reverb' | 'master', db: number): void {
  song[bus].volume = db;
}

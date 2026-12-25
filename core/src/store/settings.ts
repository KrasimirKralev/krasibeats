// $XDG_CONFIG_HOME/krasibeats: settings.json, the API token (0600 from the start), core.json.
import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { AudioSettings } from '../audio/devices.ts';
import { log } from '../log.ts';
import { setAside, writeFileAtomic } from './atomic.ts';

export interface Settings {
  songsDir?: string;
  lastSong?: string;
  style?: string;
  audio?: AudioSettings;
  agent?: { model?: string; claudePath?: string; claudeConfigDir?: string };
}

export async function ensureConfigDir(configDir: string): Promise<void> {
  await mkdir(configDir, { recursive: true, mode: 0o700 });
}

const SETTINGS = 'settings.json';

export interface SettingsFile {
  /** Empty when there is no file, or none that can be read. */
  settings: Settings;
  /** Why the file that is there cannot be read. */
  problem?: string;
}

type Shape = 'text' | 'number' | { [name: string]: Shape };

const DEVICE: Shape = { id: 'text', name: 'text', match: 'text', card: 'text' };
/** `Settings`, for a file that can hold anything. */
const SETTINGS_SHAPE: Shape = {
  songsDir: 'text',
  lastSong: 'text',
  style: 'text',
  audio: { input: DEVICE, output: DEVICE, bufferSize: 'number' },
  agent: { model: 'text', claudePath: 'text', claudeConfigDir: 'text' },
};

/** What is wrong with `value`, or undefined. Names that are not in `shape` are nobody's business. */
function wrongKind(value: unknown, shape: Shape, name = ''): string | undefined {
  const it = name ? `"${name}"` : 'it';
  if (shape === 'text')
    return typeof value === 'string' ? undefined : `${it} is not a text in quotes`;
  if (shape === 'number') return typeof value === 'number' ? undefined : `${it} is not a number`;
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return `${it} is not a list of settings between { and }`;
  const values = value as Record<string, unknown>;
  for (const [key, inner] of Object.entries(shape)) {
    if (values[key] === undefined) continue;
    const wrong = wrongKind(values[key], inner, name ? `${name}.${key}` : key);
    if (wrong) return wrong;
  }
  return undefined;
}

/** settings.json as it is: players change it by hand, so it can be anything. */
export async function readSettingsFile(configDir: string): Promise<SettingsFile> {
  try {
    const text = await readFile(join(configDir, SETTINGS), 'utf8');
    if (text.trim() === '') return { settings: {} };
    const raw = JSON.parse(text) as Settings;
    const problem = wrongKind(raw, SETTINGS_SHAPE);
    return problem ? { settings: {}, problem } : { settings: raw };
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    return code === 'ENOENT' ? { settings: {} } : { settings: {}, problem: message };
  }
}

export async function readSettings(configDir: string): Promise<Settings> {
  return (await readSettingsFile(configDir)).settings;
}

/**
 * The settings the core starts with. It writes the file again soon, so one that cannot be read is
 * kept under another name first; `notice` tells the player.
 */
export async function openSettings(
  configDir: string,
  now = Date.now(),
): Promise<{ settings: Settings; notice?: string }> {
  const { settings, problem } = await readSettingsFile(configDir);
  if (problem === undefined) return { settings };
  const kept = await setAside(join(configDir, SETTINGS), now);
  const notice =
    `Could not read ${SETTINGS}: ${problem}. KrasiBeats started with the usual settings; ` +
    `your file is kept as ${kept} in ${configDir}`;
  log.warn(notice);
  return { settings, notice };
}

export async function writeSettings(configDir: string, settings: Settings): Promise<void> {
  await ensureConfigDir(configDir);
  await writeFileAtomic(join(configDir, SETTINGS), `${JSON.stringify(settings, null, 2)}\n`);
}

/** Reads the token, creating it if missing (32 random bytes, hex, mode 0600 from the start). */
export async function ensureToken(configDir: string): Promise<string> {
  await ensureConfigDir(configDir);
  const path = join(configDir, 'token');
  try {
    const existing = (await readFile(path, 'utf8')).trim();
    if (/^[0-9a-f]{64}$/.test(existing)) return existing;
  } catch {
    // No token yet.
  }
  const token = randomBytes(32).toString('hex');
  await unlink(path).catch(() => {});
  const fh = await open(path, 'wx', 0o600);
  try {
    await fh.writeFile(`${token}\n`);
    await fh.sync();
  } finally {
    await fh.close();
  }
  return token;
}

/**
 * A new token for this core run (32 random bytes, hex), swapped in atomically at mode 0600 so a
 * reader never sees half a token, and a token that leaked from an earlier run opens nothing.
 */
export async function newToken(configDir: string): Promise<string> {
  await ensureConfigDir(configDir);
  const token = randomBytes(32).toString('hex');
  await writeFileAtomic(join(configDir, 'token'), `${token}\n`, 0o600);
  return token;
}

export async function readToken(configDir: string): Promise<string> {
  return (await readFile(join(configDir, 'token'), 'utf8')).trim();
}

export interface CoreInfo {
  port: number;
  pid: number;
}

export async function writeCoreInfo(configDir: string, info: CoreInfo): Promise<void> {
  await ensureConfigDir(configDir);
  await writeFileAtomic(join(configDir, 'core.json'), `${JSON.stringify(info)}\n`);
}

export async function readCoreInfo(configDir: string): Promise<CoreInfo | null> {
  try {
    const raw = JSON.parse(await readFile(join(configDir, 'core.json'), 'utf8')) as CoreInfo;
    return typeof raw.port === 'number' ? raw : null;
  } catch {
    return null;
  }
}

/** Removes core.json if it still names this process. */
export async function removeCoreInfo(configDir: string, pid: number): Promise<void> {
  const info = await readCoreInfo(configDir);
  if (info?.pid === pid) await unlink(join(configDir, 'core.json')).catch(() => {});
}

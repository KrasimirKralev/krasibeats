// The sound devices of this PC, read from PipeWire's object list (`pw-dump`), and for each one the
// text that makes the engine take it.
//
// The engine knows a device only by its JACK port names, `<node.description>:<port.name>`: it takes
// the hardware ports that a text means, sorts them without case and uses the first two
// (engine/src/JackDriver.cpp, OutputRouting.h). So a device is offered only when it has hardware
// ports, and its text is tried against every port of this PC before it is used. An output may also
// be a sink made of others, like two screens that play the same: the engine takes it by its whole
// name.
import { execFile } from 'node:child_process';
import { UserError } from '../errors.ts';

export interface AudioDevice {
  /** Stays the same when the device is plugged in again. */
  id: string;
  name: string;
  /** For the status bar and its menu; no two devices of a list have the same. */
  short: string;
  /** Channels; the engine uses the first two. */
  channels: number;
  /** The desktop uses this one unless told otherwise. */
  isDefault: boolean;
}

/** A device with what it takes to find it again and to point the engine at it. */
export interface FoundDevice extends AudioDevice {
  /** For `--input-match` or `--output-match`. */
  match: string;
  /** The client part of its JACK port names, as the engine reports them. */
  clients: string[];
  /** Every node name it goes by. */
  nodes: string[];
  /** The sound card's name, the same in every profile of the card. */
  card?: string;
  /** The desktop's own ranking. */
  priority: number;
  /** Another device has the same port names: the engine may take one channel of each. */
  twin?: true;
}

export interface AudioGraph {
  inputs: FoundDevice[];
  outputs: FoundDevice[];
  /** The desktop's default output, also when it is not hardware (it plays through AUTOMATIC). */
  defaultOutputName?: string;
}

/** What `settings.json` remembers of a chosen device. */
export interface SavedDevice {
  id: string;
  name: string;
  /** Only where the name does not tell it: a screen's own name. */
  short?: string;
  match: string;
  card?: string;
}

/** `settings.audio`: a missing device means automatic. */
export interface AudioSettings {
  input?: SavedDevice;
  output?: SavedDevice;
  bufferSize?: number;
}

export const BUFFER_SIZES = [64, 128, 256, 512, 1024] as const;
export const DEFAULT_BUFFER_SIZE = 256;

/** With no input on this PC. An empty text would match every input there is. */
export const NO_INPUT_MATCH = 'no input device';

type Props = Record<string, unknown>;
type Direction = 'input' | 'output';

interface Raw {
  id?: unknown;
  type?: unknown;
  info?: { props?: Props; params?: Record<string, unknown> } | null;
  props?: Props;
  metadata?: { key?: unknown; value?: unknown }[];
}

interface Card {
  name?: string;
  description?: string;
  nick?: string;
}

interface Node {
  name: string;
  description: string;
  nick?: string;
  /** The client part of its JACK port names. */
  client: string;
  props: Props;
  /** Not shown by desktop apps. */
  hidden: boolean;
  /** The names of its hardware ports. */
  ports: string[];
  /** The names of its other ports for sound, without the monitors. */
  softPorts: string[];
  priority: number;
  card?: Card;
}

/** One piece of hardware: the nodes with its ports, then the names it also goes by. */
interface Group {
  nodes: Node[];
  aliases: Node[];
}

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;
const yes = (value: unknown): boolean => value === true || value === 'true';
const byName = (a: string, b: string): number => {
  const [x, y] = [a.toUpperCase(), b.toUpperCase()];
  return x < y ? -1 : x > y ? 1 : 0;
};

function objectsOf(dump: unknown, kind: string): Raw[] {
  if (!Array.isArray(dump)) return [];
  return (dump as unknown[]).filter(
    (o): o is Raw =>
      typeof o === 'object' && o !== null && String((o as Raw).type).endsWith(`:${kind}`),
  );
}

function defaultNode(dump: unknown, key: string): string | undefined {
  for (const object of objectsOf(dump, 'Metadata')) {
    if (object.props?.['metadata.name'] !== 'default') continue;
    for (const entry of object.metadata ?? []) {
      if (entry.key !== key) continue;
      let value = entry.value;
      try {
        if (typeof value === 'string') value = JSON.parse(value) as unknown;
      } catch {
        return undefined;
      }
      return text((value as Props | null)?.name);
    }
  }
  return undefined;
}

function cardsOf(dump: unknown): Map<number, Card> {
  const cards = new Map<number, Card>();
  for (const object of objectsOf(dump, 'Device')) {
    const props = object.info?.props ?? {};
    const card: Card = {};
    for (const key of ['name', 'description', 'nick'] as const) {
      const value = text(props[`device.${key}`]);
      if (value) card[key] = value;
    }
    cards.set(Number(object.id), card);
  }
  return cards;
}

/** Nodes that take sound in (`Audio/Source…`) or play it (`Audio/Sink…`), with their ports. */
function nodesOf(dump: unknown, direction: Direction): Node[] {
  const cards = cardsOf(dump);
  const kind = direction === 'input' ? /^Audio\/(Source|Duplex)/ : /^Audio\/(Sink|Duplex)/;
  const nodes = new Map<number, Node>();
  for (const object of objectsOf(dump, 'Node')) {
    const props = object.info?.props;
    const mediaClass = text(props?.['media.class']) ?? '';
    const name = text(props?.['node.name']);
    if (!props || !name || !kind.test(mediaClass)) continue;
    const nick = text(props['node.nick']);
    const description = text(props['node.description']) ?? nick ?? name;
    const app = text(props['application.name']);
    const card = cards.get(Number(props['device.id']));
    nodes.set(Number(object.id), {
      name,
      description,
      ...(nick ? { nick } : {}),
      client: app && app !== description ? `${app}/${description}` : description,
      props,
      hidden: mediaClass.endsWith('/Internal'),
      ports: [],
      softPorts: [],
      priority: Number(props['priority.session']) || 0,
      ...(card ? { card } : {}),
    });
  }
  const wanted = direction === 'input' ? 'out' : 'in';
  for (const object of objectsOf(dump, 'Port')) {
    const props = object.info?.props ?? {};
    const name = text(props['port.name']);
    if (!name || props['port.direction'] !== wanted || yes(props['port.monitor'])) continue;
    if (!/audio/.test(text(props['format.dsp']) ?? '')) continue;
    // Loopbacks, filters and sinks made of others do not carry the flag.
    const node = nodes.get(Number(props['node.id']));
    (yes(props['port.physical']) ? node?.ports : node?.softPorts)?.push(name);
  }
  return [...nodes.values()];
}

/** `quad_mono_in:Quad,0,1` (card, device, channels): one input of a card ALSA itself split. */
function splitPcm(node: Node): string | undefined {
  const path = text(node.props['api.alsa.path']) ?? '';
  return /^(?:_ucm\w+\.)?([^:,]+:[^,]+,\d+)(?:,\d+)+$/.exec(path)?.[1];
}

/**
 * The nodes with hardware ports, each with the names it also goes by. An interface with many inputs
 * is often shown as one node per input: loopbacks without hardware ports in front of a hidden node
 * that has them all (newer PipeWire), or one ALSA node each (older). It is still one device.
 */
function groupsOf(nodes: Node[]): Group[] {
  const groups: Group[] = [];
  for (const node of nodes.filter((n) => n.ports.length > 0)) {
    const pcm = splitPcm(node);
    const known = groups.find(
      ({ nodes: [first] }) => pcm && first!.card === node.card && splitPcm(first!) === pcm,
    );
    if (known) known.nodes.push(node);
    else groups.push({ nodes: [node], aliases: [] });
  }
  for (const front of nodes.filter((n) => n.ports.length === 0)) {
    const parent = text(front.props['api.alsa.split.name']);
    const behind = groups.filter(({ nodes: [first] }) =>
      parent ? first!.name === parent : first!.hidden && first!.card && first!.card === front.card,
    );
    if (behind.length === 1) behind[0]!.aliases.push(front);
  }
  return groups;
}

/**
 * The sinks made of others that a player can choose. Not the fronts of a split interface, which are
 * its own names, and not the silent one the session manager makes while there is no sound card.
 */
function madeSinksOf(nodes: Node[], groups: Group[]): Node[] {
  const fronts = new Set(groups.flatMap((g) => g.aliases));
  return nodes.filter(
    (n) =>
      n.ports.length === 0 &&
      n.softPorts.length > 0 &&
      !n.hidden &&
      !fronts.has(n) &&
      n.props['api.alsa.split.name'] === undefined &&
      n.name !== 'auto_null',
  );
}

const firstChannel = (node: Node): number =>
  Number(/\d+/.exec(text(node.props['api.alsa.split.position']) ?? '')?.[0] ?? 0);

function commonStart(names: string[]): string {
  const [first = '', ...rest] = names;
  let length = first.length;
  for (const name of rest) {
    let i = 0;
    while (i < length && first[i] === name[i]) i++;
    length = i;
  }
  return first.slice(0, length);
}

const jackPorts = (nodes: Node[]): string[] =>
  nodes.flatMap((n) => n.ports.map((port) => `${n.client}:${port}`)).sort(byName);

/**
 * Whether `match` means this JACK port, as the engine reads it (`matchesPort` in OutputRouting.h).
 * A text that ends like a client's name is that whole name, letter for letter: "Audio:" is neither
 * "Acme Audio:" nor "AUDIO:".
 */
export function matchesPort(port: string, match: string): boolean {
  return match.endsWith(':')
    ? port.startsWith(match)
    : port.toUpperCase().includes(match.toUpperCase());
}

/** Whether the engine, given `match`, takes ports of this device only. */
function picksOnly(match: string, own: string[], others: string[]): boolean {
  const hits = (name: string) => matchesPort(name, match);
  const taken = own.filter(hits).slice(0, 2);
  if (match.trim() === '' || taken.length < Math.min(2, own.length)) return false;
  const last = taken[taken.length - 1]!;
  return !others.some((name) => hits(name) && (taken.length < 2 || byName(name, last) <= 0));
}

function chooseMatch(group: Group, groups: Group[]): { match: string; twin?: true } {
  const own = jackPorts(group.nodes);
  const others = groups.filter((g) => g !== group).flatMap((g) => jackPorts(g.nodes));
  const first = `${group.nodes[0]!.client}:`;
  const candidates = [first, commonStart(own.slice(0, 2))];
  const match = candidates.find((candidate) => picksOnly(candidate, own, others));
  return match === undefined ? { match: first, twin: true } : { match };
}

function nameOf(group: Group, groups: Group[]): { name: string; short: string } {
  const node = group.nodes[0]!;
  const { card, nick } = node;
  const plain = (name: string) => ({ name, short: shortDeviceName(name) });
  const onCard = groups.filter((g) => card && g.nodes[0]!.card === card).length;
  if (onCard === 1 && card?.description) return plain(card.description);
  const shared = commonStart(group.nodes.map((n) => n.description)).trim();
  const name = shared || node.description;
  // The ports of a graphics card carry the name of the screen that is plugged in.
  const screen = nick && nick !== card?.nick && !name.toUpperCase().includes(nick.toUpperCase());
  return screen ? { name: `${name} (${nick})`, short: shortDeviceName(nick) } : plain(name);
}

/**
 * The second and every later device of the same name gets a number, one that no name has yet. The
 * status bar writes them in capitals: "Mix" and "MIX" are the same there.
 */
function numbered(devices: FoundDevice[], key: 'name' | 'short'): void {
  const taken = new Set(devices.map((d) => d[key].toUpperCase()));
  const seen = new Set<string>();
  for (const device of devices) {
    const name = device[key];
    if (seen.has(name.toUpperCase())) {
      let count = 2;
      while (taken.has(`${name} (${count})`.toUpperCase())) count += 1;
      device[key] = `${name} (${count})`;
      taken.add(device[key].toUpperCase());
    }
    seen.add(name.toUpperCase());
  }
}

/** A sink made of others: the engine knows it by its whole client name only. */
function madeSink(node: Node, nodes: Node[], chosen: string | undefined): FoundDevice {
  const twin = nodes.some((n) => n !== node && n.client === node.client);
  return {
    id: node.name,
    name: node.description,
    short: shortDeviceName(node.description),
    channels: node.softPorts.length,
    isDefault: node.name === chosen,
    match: `${node.client}:`,
    ...(twin ? { twin } : {}),
    clients: [node.client],
    nodes: [node.name],
    priority: node.priority,
  };
}

function devicesOf(dump: unknown, direction: Direction): FoundDevice[] {
  const nodes = nodesOf(dump, direction);
  const groups = groupsOf(nodes);
  const chosen = defaultNode(dump, `default.audio.${direction === 'input' ? 'source' : 'sink'}`);
  const devices = groups.map((group): FoundDevice => {
    const fronts = [...group.aliases].sort((a, b) => firstChannel(a) - firstChannel(b));
    const all = [...fronts, ...group.nodes];
    const card = group.nodes[0]!.card?.name;
    return {
      id: all[0]!.name,
      ...nameOf(group, groups),
      channels: jackPorts(group.nodes).length,
      isDefault: all.some((n) => n.name === chosen),
      ...chooseMatch(group, groups),
      clients: group.nodes.map((n) => n.client),
      nodes: all.map((n) => n.name),
      ...(card ? { card } : {}),
      priority: Math.max(...all.map((n) => n.priority)),
    };
  });
  if (direction === 'output')
    devices.push(...madeSinksOf(nodes, groups).map((node) => madeSink(node, nodes, chosen)));
  numbered(devices, 'name');
  numbered(devices, 'short');
  return devices.sort(
    (a, b) => Number(b.isDefault) - Number(a.isDefault) || b.priority - a.priority,
  );
}

/** The devices the engine can use, the default first. A list it cannot read gives none. */
export function readAudioGraph(dump: unknown): AudioGraph {
  const outputs = devicesOf(dump, 'output');
  const sink = defaultNode(dump, 'default.audio.sink');
  const defaultOutputName =
    outputs.find((d) => d.isDefault)?.name ??
    nodesOf(dump, 'output').find((n) => n.name === sink)?.description;
  return {
    inputs: devicesOf(dump, 'input'),
    outputs,
    ...(defaultOutputName ? { defaultOutputName } : {}),
  };
}

/** The version of the PipeWire that made this list. */
export function pipewireVersion(dump: unknown): string | undefined {
  const info = objectsOf(dump, 'Core')[0]?.info as { version?: unknown } | null | undefined;
  return text(info?.version);
}

/** Whether a session manager has taken over any sound card, be it switched off. */
export function hasSoundCards(dump: unknown): boolean {
  return objectsOf(dump, 'Device').some((o) => o.info?.props?.['media.class'] === 'Audio/Device');
}

export function savedDevice(device: FoundDevice): SavedDevice {
  const { id, name, short, match, card } = device;
  const told = short === shortDeviceName(name);
  return { id, name, ...(told ? {} : { short }), match, ...(card ? { card } : {}) };
}

/** What the status bar calls a chosen device, also while it is away. */
export function shortSavedName({ name, short }: SavedDevice): string {
  return short ?? shortDeviceName(name);
}

/** The saved device among those here now: by its node, or by its card when that has only one. */
export function findDevice(devices: FoundDevice[], saved: SavedDevice): FoundDevice | undefined {
  const exact = devices.find((d) => d.id === saved.id || d.nodes.includes(saved.id));
  if (exact) return exact;
  const sameCard = devices.filter((d) => saved.card !== undefined && d.card === saved.card);
  return sameCard.length === 1 ? sameCard[0] : undefined;
}

/** The desktop's default input; when that is not hardware, the input it ranks highest. */
export function automaticInput(graph: AudioGraph | null): FoundDevice | undefined {
  return graph?.inputs[0];
}

export function bufferSizeOf(audio: AudioSettings | undefined): number {
  return BUFFER_SIZES.find((size) => size === audio?.bufferSize) ?? DEFAULT_BUFFER_SIZE;
}

function savedPart(raw: unknown): SavedDevice | undefined {
  const { id, name, short, match, card } = (raw ?? {}) as Record<string, unknown>;
  if (typeof id !== 'string' || typeof name !== 'string' || typeof match !== 'string') return;
  return {
    id,
    name,
    ...(typeof short === 'string' ? { short } : {}),
    match,
    ...(typeof card === 'string' ? { card } : {}),
  };
}

/** `settings.audio` as it can be used: a part somebody broke by hand counts as automatic. */
export function audioSettings(raw: unknown): AudioSettings {
  const all = (raw ?? {}) as Record<string, unknown>;
  const [input, output] = [savedPart(all.input), savedPart(all.output)];
  return {
    ...(input ? { input } : {}),
    ...(output ? { output } : {}),
    ...(typeof all.bufferSize === 'number' ? { bufferSize: all.bufferSize } : {}),
  };
}

/**
 * The text that takes the engine's outputs to the saved choice; an empty one follows the desktop's
 * default. The same for an engine that starts and for one that runs.
 */
export function outputMatchOf(
  audio: AudioSettings | undefined,
  graph: Pick<AudioGraph, 'outputs'> | null,
): string {
  const { output } = audio ?? {};
  if (!output) return '';
  const match = findDevice(graph?.outputs ?? [], output)?.match ?? output.match;
  return match.trim() ? match : '';
}

/**
 * The engine's arguments for the saved choice. A chosen device that is not here keeps its saved
 * text, so it connects when it is plugged in: sound never moves to another device by itself.
 * Without `--output-match` the engine follows the desktop's default output.
 */
export function engineArguments(
  audio: AudioSettings | undefined,
  graph: AudioGraph | null,
): string[] {
  const { input } = audio ?? {};
  const inputMatch = input
    ? (findDevice(graph?.inputs ?? [], input)?.match ?? input.match)
    : automaticInput(graph)?.match;
  const outputMatch = outputMatchOf(audio, graph);
  return [
    '--input-match',
    inputMatch?.trim() ? inputMatch : NO_INPUT_MATCH,
    ...(outputMatch ? ['--output-match', outputMatch] : []),
    '--block-size',
    String(bufferSizeOf(audio)),
  ];
}

const SHORT_NAME = 24;

/** Short enough for the status bar: without the model's generation, cut at a word. */
export function shortDeviceName(name: string): string {
  let plain = name
    .replace(/\s*\(?\b\d+(st|nd|rd|th) gen\b\)?/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length > SHORT_NAME) plain = plain.replace(/\s*\([^()]*\)$/, '') || plain;
  if (plain.length <= SHORT_NAME) return plain || name;
  const cut = plain.slice(0, SHORT_NAME + 1);
  const space = cut.lastIndexOf(' ');
  return cut.slice(0, space > 0 ? space : SHORT_NAME).trim();
}

interface Latency {
  direction?: unknown;
  maxQuantum?: unknown;
  maxRate?: unknown;
  maxNs?: unknown;
}

/**
 * Milliseconds from the interface's input back to its output, as PipeWire reports it on the
 * engine's own ports. Undefined unless exactly one engine is in the list.
 */
export function roundTripMs(
  dump: unknown,
  blockSize: number,
  sampleRate: number,
): number | undefined {
  const engines = objectsOf(dump, 'Node').filter((o) => {
    const props = o.info?.props ?? {};
    return props['client.api'] === 'jack' && /^KrasiBeats/.test(text(props['node.name']) ?? '');
  });
  if (engines.length !== 1) return undefined;
  const id = Number(engines[0]!.id);
  const side = (portName: string, direction: string): number => {
    const port = objectsOf(dump, 'Port').find((o) => {
      const props = o.info?.props ?? {};
      return Number(props['node.id']) === id && props['port.name'] === portName;
    });
    const latencies = port?.info?.params?.Latency as Latency[] | undefined;
    const latency = latencies?.find((l) => l.direction === direction);
    if (!latency) return NaN;
    const frames = Number(latency.maxQuantum) * blockSize + Number(latency.maxRate);
    return (frames / sampleRate) * 1000 + Number(latency.maxNs) / 1e6;
  };
  // What reaches our input has come the "Output" way; what leaves us still has the "Input" way.
  const total = side('in_1', 'Output') + side('out_L', 'Input');
  return total > 0 ? total : undefined;
}

/** PipeWire's object list. Rejects with what to do about it when PipeWire does not answer. */
export function pwDump(env: NodeJS.ProcessEnv = process.env): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // A busy desktop's list runs to megabytes.
    const options = { env, timeout: 5000, maxBuffer: 64 * 1024 * 1024 };
    execFile('pw-dump', options, (error, stdout) => {
      if (error) {
        const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
        const message = missing
          ? 'The program pw-dump is missing: install the PipeWire tools (package pipewire-bin or pipewire-utils)'
          : 'PipeWire does not answer: start it with "systemctl --user start pipewire"';
        reject(new UserError(message));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new UserError('PipeWire answered something KrasiBeats cannot read'));
      }
    });
  });
}

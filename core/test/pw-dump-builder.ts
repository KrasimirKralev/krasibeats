// Small made-up PipeWire object lists in the shape `pw-dump` prints, and the engine's own rule for
// picking ports from one, written a second time here so the tests have something to check against.

type Props = Record<string, unknown>;
type Direction = 'input' | 'output';

interface NodeOptions {
  /** `Audio/Source`, `Audio/Sink`, or with `/Internal` for a node desktop apps do not show. */
  mediaClass: string;
  name: string;
  description?: string;
  nick?: string;
  card?: number;
  /** One per port: AUX0, FL, MONO… */
  channels: string[];
  /** Hardware ports carry the physical flag; loopbacks, filters and combined sinks do not. */
  physical?: boolean;
  priority?: number;
  props?: Props;
}

export class DumpBuilder {
  private readonly objects: object[] = [];
  private id = 30;
  private serial = 100;

  private add(type: string, body: object): number {
    this.id += 1;
    this.serial += 1;
    this.objects.push({
      id: this.id,
      type: `PipeWire:Interface:${type}`,
      version: 3,
      permissions: ['r', 'w', 'x', 'm'],
      ...body,
    });
    return this.id;
  }

  /** A sound card as the session manager lists it. */
  card(description: string, name: string, props: Props = {}): number {
    return this.add('Device', {
      info: {
        props: {
          'device.api': 'alsa',
          'device.name': name,
          'device.description': description,
          'device.nick': description,
          'media.class': 'Audio/Device',
          'object.serial': this.serial + 1,
          ...props,
        },
      },
    });
  }

  /** A node with its ports; a sink also gets the monitor ports every sink has. */
  node(options: NodeOptions): number {
    const { mediaClass, name, channels, physical = true } = options;
    const isSink = mediaClass.includes('Sink');
    const node = this.add('Node', {
      info: {
        state: 'suspended',
        props: {
          'media.class': mediaClass,
          'node.name': name,
          ...(options.description === undefined ? {} : { 'node.description': options.description }),
          ...(options.nick === undefined ? {} : { 'node.nick': options.nick }),
          ...(options.card === undefined ? {} : { 'device.id': options.card }),
          'client.id': 40,
          'object.serial': this.serial + 1,
          'priority.session': options.priority ?? 1000,
          'audio.channels': channels.length,
          ...options.props,
        },
      },
    });
    channels.forEach((channel, i) => {
      this.port(node, i, `${isSink ? 'playback' : 'capture'}_${channel}`, isSink ? 'in' : 'out', {
        'audio.channel': channel,
        ...(physical ? { 'port.physical': true, 'port.terminal': true } : {}),
      });
    });
    if (isSink) {
      channels.forEach((channel, i) => {
        this.port(node, i, `monitor_${channel}`, 'out', { 'port.monitor': true });
      });
    }
    return node;
  }

  port(node: number, index: number, name: string, direction: 'in' | 'out', props: Props): number {
    return this.add('Port', {
      info: {
        direction: direction === 'in' ? 'input' : 'output',
        props: {
          'format.dsp': '32 bit float mono audio',
          'node.id': node,
          'object.serial': this.serial + 1,
          'port.direction': direction,
          'port.id': index,
          'port.name': name,
          ...props,
        },
      },
    });
  }

  /** The desktop's default devices, by node name. */
  defaults({ source, sink }: { source?: string; sink?: string }): this {
    const entry = (key: string, name: string) => ({
      subject: 0,
      key,
      type: 'Spa:String:JSON',
      value: { name },
    });
    this.add('Metadata', {
      props: { 'metadata.name': 'default' },
      metadata: [
        ...(source ? [entry('default.audio.source', source)] : []),
        ...(sink ? [entry('default.audio.sink', sink)] : []),
      ],
    });
    return this;
  }

  build(): unknown[] {
    return JSON.parse(JSON.stringify(this.objects)) as unknown[];
  }
}

interface Raw {
  id: number;
  type: string;
  info?: { props?: Props };
}

/**
 * What the engine connects for a text, as `<node.name> <port.name>`: the physical ports whose
 * JACK name contains it, sorted without case, the first two (JackDriver::connectAll,
 * chooseOutputs). For the output a whole client name may also be a sink made of others, which has
 * no physical port. JACK names as PipeWire's library makes them: the node's description, and a
 * port whose full name is already taken gets `-<serial>` at its end.
 */
export function enginePicks(dump: unknown[], direction: Direction, match: string): string[] {
  const objects = dump as Raw[];
  const nodes = new Map(
    objects.filter((o) => o.type.endsWith(':Node')).map((o) => [o.id, o.info?.props ?? {}]),
  );
  const taken = new Set<string>();
  const ports: { jack: string; shown: string }[] = [];
  const made: { jack: string; shown: string }[] = [];
  for (const object of objects) {
    if (!object.type.endsWith(':Port')) continue;
    const props = object.info?.props ?? {};
    if (props['format.dsp'] !== '32 bit float mono audio') continue;
    const node = nodes.get(Number(props['node.id'])) ?? {};
    const client = node['node.description'] ?? node['node.nick'] ?? node['node.name'];
    const app = node['application.name'];
    const plain = `${app && app !== client ? `${app}/` : ''}${client}:${props['port.name']}`;
    const jack = taken.has(plain) ? `${plain}-${props['object.serial']}` : plain;
    taken.add(jack);
    const wanted = direction === 'input' ? 'out' : 'in';
    if (props['port.direction'] !== wanted) continue;
    const port = { jack, shown: `${node['node.name']} ${props['port.name']}` };
    (props['port.physical'] === true ? ports : made).push(port);
  }
  const upper = match.toUpperCase();
  const whole = match.endsWith(':');
  const hits = ({ jack }: { jack: string }) =>
    whole ? jack.toUpperCase().startsWith(upper) : jack.toUpperCase().includes(upper);
  const physical = ports.filter(hits);
  return (physical.length > 0 || !whole || direction === 'input' ? physical : made.filter(hits))
    .sort((a, b) => (a.jack.toUpperCase() < b.jack.toUpperCase() ? -1 : 1))
    .slice(0, 2)
    .map((p) => p.shown);
}

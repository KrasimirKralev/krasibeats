// What KrasiBeats needs, under the name each family of Linux gives it.

export type Family = 'debian' | 'fedora' | 'arch' | 'other';
type Known = Exclude<Family, 'other'>;

const COMMANDS: Record<Known, string> = {
  debian: 'sudo apt install',
  fedora: 'sudo dnf install',
  arch: 'sudo pacman -S',
};

const NEEDS = {
  'pw-dump': {
    debian: 'pipewire-bin',
    fedora: 'pipewire-utils',
    arch: 'pipewire',
    other: 'the PipeWire tools',
  },
  // The session manager, and PipeWire in the place of PulseAudio.
  'sound cards': {
    debian: 'pipewire-audio',
    fedora: 'wireplumber pipewire-pulseaudio',
    arch: 'wireplumber pipewire-pulse',
    other: 'WirePlumber and the PulseAudio service of PipeWire',
  },
  jack: {
    debian: 'pipewire-jack',
    fedora: 'pipewire-jack-audio-connection-kit',
    arch: 'pipewire-jack',
    other: "PipeWire's JACK library",
  },
  ffmpeg: { debian: 'ffmpeg', fedora: 'ffmpeg-free', arch: 'ffmpeg', other: 'ffmpeg' },
} satisfies Record<string, Record<Family, string>>;

/** By the start of the file's name; the version behind it differs. */
const LIBRARIES: Record<string, Record<Known, string>> = {
  libasound: { debian: 'libasound2t64', fedora: 'alsa-lib', arch: 'alsa-lib' },
  libfontconfig: { debian: 'libfontconfig1', fedora: 'fontconfig', arch: 'fontconfig' },
  libfreetype: { debian: 'libfreetype6', fedora: 'freetype', arch: 'freetype2' },
  libatomic: { debian: 'libatomic1', fedora: 'libatomic', arch: 'libatomic' },
  'libstdc++': { debian: 'libstdc++6', fedora: 'libstdc++', arch: 'libstdc++' },
};

export function howToInstall(family: Family, need: keyof typeof NEEDS): string {
  const name = NEEDS[need][family];
  // A new session manager takes over only with the next session.
  const after = need === 'sound cards' ? ', then log out and in' : '';
  return family === 'other'
    ? `Install ${name} with your package manager${after}`
    : `Install ${need === 'sound cards' ? 'what is missing' : 'it'}: ${COMMANDS[family]} ${name}${after}`;
}

/** The packages that bring these library files. */
export function packagesWith(family: Family, libraries: string[]): string {
  const names = libraries.map((file) =>
    family === 'other' ? undefined : LIBRARIES[file.split('.so')[0]!]?.[family],
  );
  if (family === 'other' || names.includes(undefined)) {
    return `Install the package${libraries.length > 1 ? 's that have' : ' that has'} ${libraries.join(', ')}`;
  }
  const command = `${COMMANDS[family]} ${[...new Set(names)].join(' ')}`;
  return `Install ${libraries.length > 1 ? 'them' : 'it'}: ${command}`;
}

/** From /etc/os-release: the system's name for people, and whose packages it uses. */
export function readSystem(osRelease: string): { name: string; family: Family } {
  const value = (key: string) =>
    new RegExp(`^${key}=(["']?)(.*)\\1$`, 'm').exec(osRelease)?.[2] ?? '';
  const ids = [value('ID'), ...value('ID_LIKE').split(' ')];
  const family = ids.some((id) => id === 'debian' || id === 'ubuntu')
    ? 'debian'
    : ids.some((id) => id === 'fedora' || id === 'rhel')
      ? 'fedora'
      : ids.includes('arch')
        ? 'arch'
        : 'other';
  return { name: value('PRETTY_NAME') || value('NAME') || 'Linux', family };
}

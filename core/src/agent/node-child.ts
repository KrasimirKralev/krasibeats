/**
 * What the environment of a child must hold so that `process.execPath` is a Node there. A packaged
 * copy brings no Node of its own: the core runs on its Electron, which is one only with this set.
 */
export function nodeChildEnv(
  versions: { electron?: string } & NodeJS.Dict<string> = process.versions,
): Record<string, string> {
  return versions.electron === undefined ? {} : { ELECTRON_RUN_AS_NODE: '1' };
}

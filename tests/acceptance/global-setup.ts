import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { ENGINE_BIN, ELECTRON, assertXvfb } from './stack.ts';
import { sweep } from './sweep.ts';

/** Every run tests the screen as built from the current source, on the real binaries. */
export default async function globalSetup(): Promise<() => Promise<void>> {
  if (!existsSync(ENGINE_BIN)) throw new Error(`no engine binary at ${ENGINE_BIN} (KB_ENGINE_BIN)`);
  if (!existsSync(ELECTRON)) throw new Error('no Electron: node node_modules/electron/install.js');
  assertXvfb();
  sweep('before the run');
  await build({
    configFile: fileURLToPath(new URL('../../screen/vite.config.ts', import.meta.url)),
    logLevel: 'warn',
  });
  return async () => {
    sweep('after the run');
  };
}

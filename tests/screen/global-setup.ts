import { fileURLToPath } from 'node:url';
import { build } from 'vite';

/** Every run tests the screen as built from the current source. */
export default async function globalSetup(): Promise<void> {
  await build({
    configFile: fileURLToPath(new URL('../../screen/vite.config.ts', import.meta.url)),
    logLevel: 'warn',
  });
}

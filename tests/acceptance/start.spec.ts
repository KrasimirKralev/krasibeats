// A packaged copy on a computer without Node: the core, the tool server it gives the agent and the
// hearing's worker all run on the program's own Electron.
import { readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from './fixture.ts';
import { ELECTRON, FAKE_CLAUDE } from './stack.ts';

test('without Node the core, the agent and a hearing run on our own Electron', async ({
  stack,
}) => {
  await stack.stopCore();
  // The only node the start script finds is too old. The fake claude is a TypeScript file, so it
  // gets the real one, by its path.
  const script = async (name: string, line: string) => {
    const file = join(stack.binDir, name);
    await writeFile(file, `#!/bin/sh\n${line}\n`);
    await chmod(file, 0o755);
    return file;
  };
  await script('node', 'echo false');
  const claudePath = await script('claude', `exec '${process.execPath}' '${FAKE_CLAUDE}' "$@"`);
  await writeFile(
    join(stack.configDir, 'settings.json'),
    JSON.stringify({ agent: { claudePath } }),
  );
  await stack.startCore();
  await stack.waitEngine();
  expect(readlinkSync(`/proc/${stack.core!.pid}/exe`)).toBe(realpathSync(ELECTRON));

  const { song } = await stack.song();
  const guitar = song.tracks.find((t) => t.kind === 'audio')!;
  await stack.placeTone(guitar.id, 0, 8, { hz: 110 });
  const heard = await stack.cmd<{ text: string }>('analysis.listen', { trackId: guitar.id });
  expect(heard.text).toMatch(new RegExp(guitar.name, 'i'));

  const since = stack.mark();
  await stack.cmd('agent.send', { text: 'mark the verse and the chorus' });
  await stack.waitEvent('agent', (e) => e.kind === 'done', { since, timeoutMs: 30_000 });
  expect((await stack.song()).song.markers.map((m) => m.name)).toEqual(['VERSE', 'CHORUS']);
  const server = readFileSync(join(stack.logDir, 'fake-claude.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as { event: string; config?: any })
    .find((entry) => entry.event === 'start')!.config.mcpServers.krasibeats;
  expect(server.command).toBe(realpathSync(ELECTRON));
  expect(server.env.ELECTRON_RUN_AS_NODE).toBe('1');
});

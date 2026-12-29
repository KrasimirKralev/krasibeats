// kb against a real core (FakeEngine) and HTTP server in throwaway dirs: status, call, and the MCP
// server spoken to over stdio JSON-RPC the way Claude Code does.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { UserError } from '../core/src/errors.ts';
import { startServer } from '../core/src/server/http.ts';
import type { CoreServer } from '../core/src/server/http.ts';
import { ensureToken, writeCoreInfo } from '../core/src/store/settings.ts';
import { holdRequest, startHarness } from '../core/test/core-harness.ts';
import type { Harness } from '../core/test/core-harness.ts';
import { makeTestEnv, waitFor } from '../core/test/helpers.ts';
import { JsonRpcClient } from '../core/test/json-rpc.ts';
import type { ToolCallResult } from '../core/test/json-rpc.ts';
import { KB, runNode } from '../core/test/spawn.ts';

let h: Harness;
let server: CoreServer;
let token: string;

beforeAll(async () => {
  const env = await makeTestEnv('kb');
  h = await startHarness({}, true, env);
  token = await ensureToken(env.configDir);
  server = await startServer({
    core: h.core,
    token,
    port: 0,
    distDir: join(env.root, 'no-dist'),
    configDir: env.configDir,
  });
});

afterAll(async () => {
  await server?.close();
  await h?.close();
});

const kb = (args: string[], input?: string) =>
  runNode(KB, args, h.env.env, input === undefined ? {} : { input });

describe('kb status and kb call', () => {
  it('status shows the core, the engine and the song without printing the token', async () => {
    const r = await kb(['status']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`KrasiBeats core: running (pid ${process.pid}`);
    expect(r.stdout).toContain('Sound engine: connected (virtual), device ok, 48000 Hz');
    expect(r.stdout).toContain('\nInput: Virtual input\nOutput: Virtual output\n');
    expect(r.stdout).toContain('Song: New Song');
    expect(r.stdout).toContain(`Folder: ${h.core.songDir}`);
    expect(r.stdout + r.stderr).not.toContain(token);
    const json = JSON.parse((await kb(['status', '--json'])).stdout) as Record<string, unknown>;
    expect(json).toMatchObject({
      core: { port: server.port },
      song: { name: 'New Song', tracks: 3 },
    });
  });

  it('status says that there is no sound: the chosen output is away, or there is none', async () => {
    const plugged = (on: boolean) =>
      h.engine.request({ type: 'virtual.output', match: h.engine.outputMatch, on });
    await plugged(false);
    try {
      expect((await kb(['status'])).stdout).toContain('\nOutput: none\n');
      h.core.settings.audio = { output: { id: 'tv', name: 'Acme TV', match: 'Acme TV' } };
      expect((await kb(['status'])).stdout).toContain('\nOutput: Acme TV (not connected)\n');
      const json = JSON.parse((await kb(['status', '--json'])).stdout) as Record<string, unknown>;
      expect(json).toMatchObject({ engine: { output: 'Acme TV', outputOk: false } });
    } finally {
      delete h.core.settings.audio;
      await plugged(true);
    }
  });

  it('status without a running core says so and exits 1', async () => {
    const env = await makeTestEnv('kb-none');
    try {
      const r = await runNode(KB, ['status'], env.env);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/core is not running/);
    } finally {
      await env.cleanup();
    }
  });

  it('busy tells a script what it would cut off: a song that plays, an export', async () => {
    const quiet = { code: 1, stdout: '', stderr: '' };
    expect(await kb(['busy'])).toEqual(quiet);
    await h.run('transport.play', { from: 0 });
    expect(await kb(['busy'])).toEqual({ code: 0, stdout: 'playing\n', stderr: '' });
    await h.run('transport.stop');
    let finish!: () => void;
    const exported = h.core.runExport(() => new Promise<void>((done) => (finish = done)));
    expect(await kb(['busy'])).toEqual({ code: 0, stdout: 'exporting\n', stderr: '' });
    finish();
    await exported;
    expect(await kb(['busy'])).toEqual(quiet);
    const env = await makeTestEnv('kb-idle');
    expect(await runNode(KB, ['busy'], env.env)).toEqual(quiet);
    await env.cleanup();
  });

  it('busy knows a take before the engine has answered, and asks an older core too', async () => {
    const trackId = h.core.song.tracks[0]!.id;
    await h.run('track.arm', { trackId, on: true });
    const { reached, release } = holdRequest(h.engine, 'record.start');
    const rec = h.run('transport.record', { from: 0 });
    await reached;
    const starting = await kb(['busy']);
    release();
    await rec;
    // The version before does not know this command: only its transport tells.
    const older = vi.spyOn(h.core, 'appInfo').mockRejectedValue(new UserError('Unknown command'));
    const running = await kb(['busy']);
    await h.run('transport.stop');
    const quiet = await kb(['busy']);
    older.mockRestore();
    await h.run('track.arm', { trackId, on: false });
    expect([starting, running, quiet].map(({ code, stdout }) => [code, stdout])).toEqual([
      [0, 'recording\n'],
      [0, 'recording\n'],
      [1, ''],
    ]);
  });

  it('call runs a command and prints its result; bad args exit 1 with the reason', async () => {
    const r = await kb(['call', 'marker.add', '{"beat": 4, "name": "INTRO"}']);
    expect(r.code).toBe(0);
    const { markerId } = JSON.parse(r.stdout) as { markerId: string };
    expect(h.core.song.markers).toEqual([{ id: markerId, beat: 4, name: 'INTRO' }]);
    const fromStdin = await kb(
      ['call', 'marker.rename', '-'],
      JSON.stringify({ markerId, name: 'A' }),
    );
    expect(fromStdin.code).toBe(0);
    expect(h.core.song.markers[0]!.name).toBe('A');
    const bad = await kb(['call', 'song.setTempo', '{"bpm": 1000}']);
    expect(bad.code).toBe(1);
    expect(bad.stderr).toMatch(/Error: args\.bpm must be between 40 and 300/);
    expect((await kb(['call', 'song.setTempo', '{bpm'])).code).toBe(2);
    expect((await kb(['nonsense'])).code).toBe(2);
  });

  it('call joins the agent undo group named by KB_AGENT_GROUP', async () => {
    h.core.beginGroup('group-kb-call', 'Agent: tempo');
    const env = { ...h.env.env, KB_AGENT_GROUP: 'group-kb-call' };
    for (const bpm of [100, 101]) {
      const r = await runNode(KB, ['call', 'song.setTempo', JSON.stringify({ bpm })], env);
      expect(r.code).toBe(0);
    }
    expect(h.core.endGroup('group-kb-call').changed).toBe(true);
    expect(h.core.undo.history().undo.at(-1)).toEqual({
      label: 'Agent: tempo',
      group: 'group-kb-call',
    });
  });
});

describe('kb and a port its core does not own', () => {
  it('status, call and mcp send no token to a listener that is not the core', async () => {
    const env = await makeTestEnv('kb-squatter');
    // Another program on the port of a crashed core: it records what reaches it.
    const reached: string[] = [];
    const squatter = createServer((req, res) => {
      reached.push(`${req.method} ${req.url} ${req.headers.authorization ?? 'no auth'}`);
      res.writeHead(500).end();
    });
    await new Promise<void>((resolve) => squatter.listen(0, '127.0.0.1', resolve));
    const port = (squatter.address() as AddressInfo).port;
    const crashed = spawn(process.execPath, ['-e', '']);
    await new Promise((resolve) => crashed.on('close', resolve));
    const idle = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)']);
    try {
      const secret = await ensureToken(env.configDir);
      // core.json of a dead core, then of a live process of ours that does not hold the port.
      for (const pid of [crashed.pid!, idle.pid!]) {
        await writeCoreInfo(env.configDir, { port, pid });
        const status = await runNode(KB, ['status'], env.env);
        expect(reached).toEqual([]);
        expect(status.code).toBe(1);
        expect(status.stderr).toMatch(/core is not running/);
        const call = await runNode(KB, ['call', 'song.get'], env.env);
        expect(call.code).toBe(1);
        expect(call.stderr + call.stdout).not.toContain(secret);
        const child = spawn(process.execPath, [KB, 'mcp'], {
          env: env.env,
          stdio: ['pipe', 'pipe', 'inherit'],
        });
        const mcp = new JsonRpcClient(child);
        try {
          await mcp.handshake('kb-test');
          const tool = await mcp.request<ToolCallResult>('tools/call', {
            name: 'song_summary',
            arguments: {},
          });
          expect(tool).toMatchObject({
            isError: true,
            content: [{ text: expect.stringMatching(/core is not running/) }],
          });
        } finally {
          child.kill();
        }
      }
      expect(reached).toEqual([]);
    } finally {
      idle.kill();
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
      await env.cleanup();
    }
  });
});

describe('kb mcp', () => {
  function startMcp(group?: string): JsonRpcClient {
    const env = { ...h.env.env, ...(group ? { KB_AGENT_GROUP: group } : {}) };
    const child = spawn(process.execPath, [KB, 'mcp'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    return new JsonRpcClient(child);
  }

  it('lists tools with schemas, runs them in the agent group, keeps stdout pure', async () => {
    const mcp = startMcp('group-kb-test');
    try {
      const init = await mcp.handshake('kb-test');
      expect(init).toMatchObject({
        serverInfo: { name: 'krasibeats' },
        capabilities: { tools: {} },
      });
      const { tools } = await mcp.request<{
        tools: { name: string; inputSchema: { type: string } }[];
      }>('tools/list');
      const names = tools.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(['song_summary', 'clip_move', 'marker_add']));
      expect(names).toEqual(expect.arrayContaining(['effect_set', 'drums_addNote', 'export_mp3']));
      for (const hidden of [
        'undo',
        'redo',
        'song_new',
        'song_open',
        'agent_send',
        'transport_record',
      ]) {
        expect(names).not.toContain(hidden);
      }
      expect(tools.every((t) => t.inputSchema.type === 'object')).toBe(true);
      expect(tools.find((t) => t.name === 'clip_move')!.inputSchema).toMatchObject({
        required: ['clipIds', 'delta'],
        properties: { delta: { type: 'number' } },
      });

      const undoBefore = h.core.undo.history().undo.length;
      h.core.beginGroup('group-kb-test', 'Agent: two markers');
      const call = (name: string, args: unknown) =>
        mcp.request<ToolCallResult>('tools/call', { name, arguments: args });
      const a = await call('marker_add', { beat: 8, name: 'VERSE' });
      expect(a.isError).toBeFalsy();
      expect(JSON.parse(a.content[0]!.text)).toMatchObject({ markerId: expect.any(String) });
      expect((await call('marker_add', { beat: 16, name: 'CHORUS' })).isError).toBeFalsy();
      const bad = await call('song_setTempo', { bpm: 1000 });
      expect(bad).toMatchObject({
        isError: true,
        content: [{ text: expect.stringMatching(/40 and 300/) }],
      });
      const summary = await call('song_summary', {});
      expect(summary.content[0]!.text).toContain('"VERSE"');
      expect(summary.content[0]!.text).toContain('at bar 3 (beat 8)');
      expect(h.core.endGroup('group-kb-test')).toMatchObject({
        changed: true,
        focus: { start: 8, end: 16 },
      });

      const undo = h.core.undo.history().undo;
      expect(undo.length).toBe(undoBefore + 1);
      expect(undo.at(-1)).toEqual({ label: 'Agent: two markers', group: 'group-kb-test' });
      await h.run('undo');
      expect(h.core.song.markers.map((m) => m.name)).not.toContain('VERSE');
      expect(mcp.badLines).toEqual([]);
    } finally {
      mcp.child.kill();
    }
  });

  it("another program's agent counts as an agent without any setting: it cannot stop a take", async () => {
    const mcp = startMcp();
    const call = (name: string, args: unknown = {}) =>
      mcp.request<ToolCallResult>('tools/call', { name, arguments: args });
    try {
      await mcp.handshake('kb-test');
      const guitar = h.core.song.tracks[0]!.id;
      await h.run('track.arm', { trackId: guitar, on: true });
      await h.run('countIn.set', { bars: 0 });
      await h.run('transport.record', { from: 0 });
      const stop = await call('transport_stop');
      expect({ stop, stillRecording: h.core.recorder.isRecording }).toMatchObject({
        stop: {
          isError: true,
          content: [{ text: expect.stringMatching(/only they can stop it/) }],
        },
        stillRecording: true,
      });
      await h.run('transport.stop');

      // Its edits are ordinary steps, one per call: it has no turn that could hold them together.
      const undoBefore = h.core.undo.history().undo.length;
      await call('marker_add', { beat: 4, name: 'ONE' });
      await call('marker_add', { beat: 8, name: 'TWO' });
      expect(h.core.undo.history().undo.length).toBe(undoBefore + 2);
    } finally {
      mcp.child.kill();
    }
  });

  it('exits when its stdin closes (a killed agent leaves no orphan)', async () => {
    const mcp = startMcp();
    await mcp.handshake('kb-test');
    const exited = new Promise<number | null>((resolve) => mcp.child.on('close', resolve));
    mcp.child.stdin.end();
    await waitFor(() => mcp.child.exitCode !== null, { timeout: 5000, what: 'kb mcp exit' });
    expect(await exited).toBe(0);
  });
});

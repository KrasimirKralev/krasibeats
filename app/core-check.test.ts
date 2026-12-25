import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

interface CoreInfo {
  origin: string;
  port: number;
  pid: number;
  token: string;
}

interface FakeWindow {
  webContents: { getURL: () => string; reload: () => void };
  loadURL: (url: string) => void;
}

const { coreChange, freshLoad, ownsPort } = createRequire(import.meta.url)('./core-check.cjs') as {
  coreChange: (current: CoreInfo | null, found: CoreInfo | null) => 'same' | 'pid' | 'moved';
  freshLoad: (win: FakeWindow, url: string) => void;
  ownsPort: (pid: number, port: number) => boolean;
};

describe('ownsPort', () => {
  it('accepts the process that listens on the port and refuses everything else', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      expect(ownsPort(process.pid, port)).toBe(true);
      expect(ownsPort(process.pid, port === 65535 ? 65534 : port + 1)).toBe(false);
      expect(ownsPort(1, port)).toBe(false); // pid 1 is not us and does not own it
      expect(ownsPort(Number.NaN, port)).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    expect(ownsPort(process.pid, port)).toBe(false); // closed: nobody listens
  });
});

describe('coreChange (how the window follows core.json)', () => {
  it('a core restarted on the same port is adopted, so kb:getToken answers again', async () => {
    // The restarted core: this process listens on the port core.json names.
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const crashed = spawn(process.execPath, ['-e', '']);
    await new Promise((resolve) => crashed.on('close', resolve));
    try {
      const origin = `http://127.0.0.1:${port}`;
      const token = 'a'.repeat(64);
      const before: CoreInfo = { origin, port, pid: crashed.pid!, token };
      const now: CoreInfo = { origin, port, pid: process.pid, token };
      // kb:getToken checks ownsPort(core.pid, core.port): the old pid can never pass again.
      expect(ownsPort(before.pid, port)).toBe(false);
      expect(coreChange(before, now)).toBe('pid');
      expect(ownsPort(now.pid, now.port)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('a new port or token is a move (reload the pages); nothing new is no change', () => {
    const core: CoreInfo = { origin: 'http://127.0.0.1:47800', port: 47800, pid: 10, token: 'a' };
    expect(coreChange(core, null)).toBe('same');
    expect(coreChange(core, { ...core })).toBe('same');
    expect(coreChange(core, { ...core, token: 'b', pid: 11 })).toBe('moved');
    expect(coreChange(core, { ...core, origin: 'http://127.0.0.1:47801', port: 47801 })).toBe(
      'moved',
    );
    expect(coreChange(null, core)).toBe('moved');
  });
});

describe('freshLoad (a page reloads for a new token)', () => {
  const windowOn = (shown: string) => {
    const calls: string[] = [];
    const win: FakeWindow = {
      webContents: { getURL: () => shown, reload: () => calls.push('reload') },
      loadURL: (url) => calls.push(`load ${url}`),
    };
    return { win, calls };
  };

  it('reloads a window already on the URL: the same #view=agent would be an in-page jump', () => {
    // Chromium keeps the page (and its old token) for a same-document hash navigation.
    const agent = windowOn('http://127.0.0.1:47800/#view=agent');
    freshLoad(agent.win, 'http://127.0.0.1:47800/#view=agent');
    expect(agent.calls).toEqual(['reload']);
    const main = windowOn('http://127.0.0.1:47800/');
    freshLoad(main.win, 'http://127.0.0.1:47800/');
    expect(main.calls).toEqual(['reload']);
  });

  it('loads a window on another URL (the core moved to another port)', () => {
    const agent = windowOn('http://127.0.0.1:47800/#view=agent');
    freshLoad(agent.win, 'http://127.0.0.1:47801/#view=agent');
    expect(agent.calls).toEqual(['load http://127.0.0.1:47801/#view=agent']);
  });
});

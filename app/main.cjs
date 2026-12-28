// KrasiBeats window (Electron main). Sound lives in the engine and core units: closing or
// crashing this window never stops playback or a recording.
'use strict';

const { app, BrowserWindow, dialog, ipcMain, session, shell } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { coreChange, freshLoad, ownsPort } = require('./core-check.cjs');

const APP_ID = 'krasibeats-app';
const TITLE = 'KrasiBeats';
const CONFIG_DIR = path.join(
  process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
  'krasibeats',
);
const CREAM = '#f3ead8';
/** What the picker of Ctrl+I lists first; the core reads more (a video's sound): All files. */
const SOUND_FILES = [
  'wav',
  'mp3',
  'flac',
  'ogg',
  'oga',
  'opus',
  'm4a',
  'aac',
  'aif',
  'aiff',
  'wma',
];

// Wayland takes the app id from the desktop file name; X11 from the window class.
process.env.CHROME_DESKTOP = `${APP_ID}.desktop`;
app.setName(TITLE);
app.setDesktopName(`${APP_ID}.desktop`);
app.commandLine.appendSwitch('class', APP_ID);

let mainWindow = null;
let agentWindow = null;
let core = null; // { origin, port, pid, token }

function log(...args) {
  console.log('[krasibeats-app]', ...args);
}

function startUnits() {
  if (process.env.KB_NO_UNITS === '1') return Promise.resolve();
  return new Promise((resolve) => {
    execFile(
      'systemctl',
      ['--user', 'start', 'krasibeats-engine.service', 'krasibeats-core.service'],
      (err, _out, stderr) => {
        if (err) log('could not start the sound units:', stderr.trim() || err.message);
        resolve();
      },
    );
  });
}

/** The core's address and token, once it has written them and answers. */
function readCore() {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'core.json'), 'utf8'));
    const token = fs.readFileSync(path.join(CONFIG_DIR, 'token'), 'utf8').trim();
    if (!Number.isInteger(info.port) || !/^[0-9a-f]{64}$/.test(token)) return null;
    // Only a listener that really is the core's pid is trusted (no port squatting).
    if (!ownsPort(info.pid, info.port)) return null;
    return { origin: `http://127.0.0.1:${info.port}`, port: info.port, pid: info.pid, token };
  } catch {
    return null;
  }
}

async function answers(origin) {
  try {
    const res = await fetch(`${origin}/`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForCore(timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const found = readCore();
    if (found && (await answers(found.origin))) return found;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

function sameOrigin(url) {
  try {
    return core !== null && new URL(url).origin === core.origin;
  } catch {
    return false;
  }
}

function lockDown(win) {
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  win.webContents.on('will-navigate', (event, url) => {
    if (!sameOrigin(url)) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (sameOrigin(url) && url.includes('#view=agent')) openAgentWindow();
    else if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

function windowOptions(width, height) {
  return {
    width,
    height,
    title: TITLE,
    backgroundColor: CREAM,
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  };
}

function loadMain() {
  if (!mainWindow || !core) return;
  // No token in the URL: the page asks kbShell.getToken(), answered only after a fresh check
  // that the core still owns the port (a squatter that slipped in meanwhile gets nothing).
  mainWindow.loadURL(`${core.origin}/`);
}

function openAgentWindow() {
  if (!core) return;
  if (agentWindow && !agentWindow.isDestroyed()) {
    agentWindow.focus();
    return;
  }
  agentWindow = new BrowserWindow({ ...windowOptions(520, 760), title: `${TITLE} — agent` });
  lockDown(agentWindow);
  agentWindow.loadURL(`${core.origin}/#view=agent`);
  agentWindow.on('closed', () => {
    agentWindow = null;
  });
}

function showNoCore() {
  const text = encodeURIComponent(
    '<body style="font:16px sans-serif;background:#f3ead8;color:#2b2118;padding:40px">' +
      '<h2>KrasiBeats could not reach its sound.</h2>' +
      '<p>Close this window and open it again. If that does not help, run ' +
      '<code>krasibeats doctor</code> in a terminal: it says what to do.</p></body>',
  );
  mainWindow.loadURL(`data:text/html,${text}`);
}

// The core may restart on another port: follow it so the window keeps working.
function watchCore() {
  setInterval(async () => {
    const found = readCore();
    const change = coreChange(core, found);
    if (change === 'same') return;
    if (change === 'pid') {
      // kb:getToken checks core.pid: a dead pid would refuse every later page start.
      core = found;
      return;
    }
    if (!(await answers(found.origin))) return;
    log('core moved to', found.origin);
    core = found;
    // Both pages start over so each asks for the new token.
    if (mainWindow) freshLoad(mainWindow, `${core.origin}/`);
    if (agentWindow && !agentWindow.isDestroyed()) {
      freshLoad(agentWindow, `${core.origin}/#view=agent`);
    }
  }, 2000);
}

async function start() {
  // Electron grants every browser permission unless told otherwise; the screen needs none
  // (the engine records, not the page), and the window may run without the OS sandbox.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  // With a language to check, Chromium fetches its dictionary from a server at the first start, also
  // where spellcheck is off for the window. Nothing here asks the internet for anything.
  session.defaultSession.setSpellCheckerLanguages([]);
  mainWindow = new BrowserWindow(windowOptions(1440, 900));
  mainWindow.maximize();
  lockDown(mainWindow);
  mainWindow.on('closed', () => {
    mainWindow = null;
    app.quit();
  });
  await startUnits();
  core = await waitForCore(20000);
  if (!core) {
    showNoCore();
    return;
  }
  loadMain();
  watchCore();
}

ipcMain.on('kb:popOutAgent', () => openAgentWindow());

ipcMain.handle('kb:getToken', (event) => {
  const frameUrl = event.senderFrame ? event.senderFrame.url : '';
  if (!core || !sameOrigin(frameUrl) || !ownsPort(core.pid, core.port)) return '';
  return core.token;
});

ipcMain.on('kb:showItem', (_event, target) => {
  // Only files of the songs: the window never reveals anything else on disk.
  if (typeof target !== 'string') return;
  let songsDir = path.join(os.homedir(), 'Music', 'KrasiBeats');
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'settings.json'), 'utf8'));
    if (typeof settings.songsDir === 'string') songsDir = settings.songsDir;
  } catch {
    // no settings yet: the default folder
  }
  const full = path.resolve(target);
  if (full.startsWith(path.resolve(songsDir) + path.sep)) shell.showItemInFolder(full);
});

ipcMain.handle('kb:pickProject', async (event) => {
  // The page only learns the one path the user picks; the core reads the project, not the page.
  const frameUrl = event.senderFrame ? event.senderFrame.url : '';
  if (!sameOrigin(frameUrl)) return '';
  const options = {
    title: 'Import a MAGDA project',
    defaultPath: app.getPath('documents'),
    properties: ['openFile'],
    filters: [{ name: 'MAGDA projects', extensions: ['mgd'] }],
  };
  const parent = BrowserWindow.fromWebContents(event.sender);
  const picked = await (parent
    ? dialog.showOpenDialog(parent, options)
    : dialog.showOpenDialog(options));
  return picked.canceled || !picked.filePaths[0] ? '' : picked.filePaths[0];
});

ipcMain.handle('kb:pickAudio', async (event, one) => {
  // As for a project: the page learns the paths the user picks, the core reads the files. `one` is
  // for DRUMS FROM A LINK, which reads one record at a time.
  const frameUrl = event.senderFrame ? event.senderFrame.url : '';
  if (!sameOrigin(frameUrl)) return [];
  const options = {
    title: one ? 'Drums from a sound file' : 'Import audio',
    defaultPath: app.getPath('music'),
    properties: one ? ['openFile'] : ['openFile', 'multiSelections'],
    filters: [
      // The desktop's dialog tells .wav from .WAV.
      { name: 'Sound files', extensions: SOUND_FILES.flatMap((e) => [e, e.toUpperCase()]) },
      { name: 'All files', extensions: ['*'] },
    ],
  };
  const parent = BrowserWindow.fromWebContents(event.sender);
  const picked = await (parent
    ? dialog.showOpenDialog(parent, options)
    : dialog.showOpenDialog(options));
  return picked.canceled ? [] : picked.filePaths;
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(start);
  app.on('window-all-closed', () => app.quit());
}

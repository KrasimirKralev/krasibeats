// Before the window or kb (core/src/client) hands the token to 127.0.0.1:<port>, prove the listener
// is the core named in core.json: same user, and that pid owns the listening socket. A squatter on
// the port gets nothing.
'use strict';

const fs = require('node:fs');

function listeningInodes(port) {
  const want = port.toString(16).toUpperCase().padStart(4, '0');
  const inodes = new Set();
  // Only the IPv4 loopback listener counts: that is the one 127.0.0.1:<port> connects to.
  for (const table of ['/proc/net/tcp']) {
    let text = '';
    try {
      text = fs.readFileSync(table, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n').slice(1)) {
      const cols = line.trim().split(/\s+/);
      if (cols.length < 10) continue;
      const [localAddr, localPort] = cols[1].split(':');
      // 0100007F = 127.0.0.1 (little-endian hex), 0A = LISTEN
      if (localAddr === '0100007F' && localPort === want && cols[3] === '0A') inodes.add(cols[9]);
    }
  }
  return inodes;
}

/** True when process `pid` (running as us) owns the socket listening on `port`. */
function ownsPort(pid, port) {
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(port) || port <= 0 || port > 65535)
    return false;
  try {
    if (fs.statSync(`/proc/${pid}`).uid !== process.getuid()) return false;
    const inodes = listeningInodes(port);
    if (inodes.size === 0) return false;
    for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) {
      let target = '';
      try {
        target = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
      } catch {
        continue;
      }
      const m = /^socket:\[(\d+)\]$/.exec(target);
      if (m && inodes.has(m[1])) return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * How the core core.json names now (`found`) differs from the one the window uses (`current`):
 * 'same', 'pid' (restarted on the same port with the same token: the pages keep working, but the
 * owner check must use the new pid) or 'moved' (another port or token: the pages reload).
 */
function coreChange(current, found) {
  if (!found) return 'same';
  if (!current || found.origin !== current.origin || found.token !== current.token) return 'moved';
  return found.pid === current.pid ? 'same' : 'pid';
}

/**
 * Shows `url` in `win` as a new page, so it asks kb:getToken again. A window already on that URL
 * is reloaded: for the agent's `#view=agent` loadURL would be an in-page hash jump in Chromium,
 * keeping the old page and the token it holds.
 */
function freshLoad(win, url) {
  if (win.webContents.getURL() === url) win.webContents.reload();
  else win.loadURL(url);
}

module.exports = { coreChange, freshLoad, ownsPort };

#!/usr/bin/env node
/**
 * Pegboard Mesh Console - macOS launcher (node side).
 *
 * Started by the PegboardLauncher shell stub, which guarantees a working
 * Node runtime (bundled first, so the app runs on a clean Mac). This script
 * spawns the GUI server, waits until it actually answers, then opens the
 * dashboard. If anything fails it shows a native alert instead of dying
 * silently — a quiet "app won't open" is the worst possible outcome.
 */

import { spawn, execSync } from 'child_process';
import net from 'net';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESOURCES = __dirname; // installed at Contents/Resources/launcher.mjs
const port = parseInt(process.env.GUI_PORT || '4173', 10);
const host = process.env.GUI_HOST || '127.0.0.1';

// Bundled layout: Contents/Resources/app/src/gui/server.mjs. Dev checkout:
// packaging/macos/launcher.mjs -> <repo>/src/gui/server.mjs.
const BUNDLED_SERVER = path.join(RESOURCES, 'app', 'src', 'gui', 'server.mjs');
const DEV_SERVER = path.resolve(__dirname, '..', '..', 'src', 'gui', 'server.mjs');
const SERVER = fs.existsSync(BUNDLED_SERVER) ? BUNDLED_SERVER : DEV_SERVER;

let serverExited = false;
let serverCode = 0;
let stderrBuf = '';
let opened = false;

// Show a native macOS alert; never let alerting itself break the app.
function alert(title, message) {
  try {
    const appleStr = (s) => `"${String(s).replace(/["\\]/g, '\\$&')}"`;
    const shellQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
    const script = `display alert ${appleStr(title)} message ${appleStr(message)} as critical`;
    execSync(`/usr/bin/osascript -e ${shellQuote(script)}`, { stdio: 'ignore' });
  } catch { /* headless or denied; nothing else we can do */ }
}

function openBrowser() {
  if (opened) return;
  opened = true;
  try { execSync(`open "http://${host}:${port}"`, { stdio: 'ignore' }); } catch { /* ignore */ }
}

function serverHealthy() {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port }, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => resolve(false));
    socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
  });
}

async function waitForHealthy(deadlineMs) {
  const start = Date.now();
  while (Date.now() - start < deadlineMs) {
    if (serverExited) return false;
    if (await serverHealthy()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const server = spawn(process.execPath, [SERVER], {
  cwd: path.dirname(SERVER),
  env: { ...process.env, GUI_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});

server.stdout.on('data', (d) => process.stdout.write(d));
server.stderr.on('data', (d) => {
  stderrBuf += d;
  if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
  process.stderr.write(d);
});

server.on('exit', (code) => {
  serverExited = true;
  serverCode = code ?? 0;
});

(async () => {
  const ok = await waitForHealthy(20000);
  if (ok) {
    openBrowser();
  } else if (serverExited) {
    // Server died before it ever listened — explain why instead of vanishing.
    const detail = /EADDRINUSE/i.test(stderrBuf)
      ? `Port ${port} is already in use. Another Pegboard instance may be running — check http://127.0.0.1:${port} or restart your Mac.`
      : (stderrBuf.trim().split('\n').slice(-3).join('\n') || `server exited with code ${serverCode}`);
    alert('Pegboard can\'t start', `The console server failed to start.\n\n${detail}`);
    process.exit(serverCode || 1);
  } else {
    // Still not listening after 20s with the process alive.
    alert('Pegboard can\'t start', `The console server did not respond on port ${port} in time. Try relaunching the app.`);
    try { server.kill('SIGTERM'); } catch {}
    setTimeout(() => process.exit(1), 500);
  }
})();

function shutdown() {
  if (!serverExited) {
    try { server.kill('SIGTERM'); } catch {}
  }
  setTimeout(() => process.exit(0), 300);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
server.on('exit', (code) => {
  // Only exit once when the server stops after a successful start; early
  // exits are handled in the health-check flow above.
  if (opened) process.exit(code ?? 0);
});

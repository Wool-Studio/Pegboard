#!/usr/bin/env node
/**
 * Pegboard Mesh Console - macOS .app launcher.
 * Runs the GUI server, opens the dashboard in the default browser, and quits
 * cleanly when the app is closed. Bundled Node runtime path is injected at
 * build time via __NODE__; falls back to PATH lookup for dev runs.
 */

import { spawn, execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..'); // Pegboard.app/Contents
const RESOURCES = path.join(APP_ROOT, 'Resources');
const SERVER = path.join(RESOURCES, 'app', 'src', 'gui', 'server.mjs');
const NODE_BIN = process.env.WOOL_NODE || '/opt/homebrew/bin/node';

function findNode() {
  if (fs.existsSync(NODE_BIN)) return NODE_BIN;
  try {
    return execSync('command -v node', { encoding: 'utf8' }).trim();
  } catch {
    console.error('Pegboard needs Node.js. Install it from https://nodejs.org and relaunch.');
    process.exit(1);
  }
}

const node = findNode();
const port = process.env.GUI_PORT || '4173';

// Start the GUI server as a child process.
const server = spawn(node, [SERVER], {
  cwd: path.join(RESOURCES, 'app'),
  env: { ...process.env, GUI_PORT: port },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let opened = false;
function openBrowser() {
  if (opened) return;
  opened = true;
  execSync(`open "http://127.0.0.1:${port}"`);
}

server.stdout.on('data', (d) => {
  const line = String(d);
  process.stdout.write(line);
  if (/listening on/.test(line)) setTimeout(openBrowser, 300);
});
server.stderr.on('data', (d) => process.stderr.write(d));

// Fallback: open the browser even if we missed the log line.
setTimeout(openBrowser, 2500);

function shutdown() {
  try { server.kill('SIGTERM'); } catch {}
  setTimeout(() => process.exit(0), 300);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
server.on('exit', (code) => process.exit(code ?? 0));
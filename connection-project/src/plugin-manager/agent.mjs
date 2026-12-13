#!/usr/bin/env node
/**
 * Plugin Manager - discovers routing plugins and manages which ones are
 * enabled for the mesh. A plugin declares how a service (VNC, SSH, etc.)
 * is routed through the tinc mesh. State lives in config/plugins.json.
 */

import fs from 'fs';
import path from 'path';
import net from 'net';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const PLUGINS_DIR = process.env.PLUGINS_DIR || path.join(ROOT, 'plugins');
const STATE_FILE = path.join(ROOT, 'config', 'plugins.json');

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { enabled: {} };
  }
}

function saveState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n');
}

function readManifests() {
  if (!fs.existsSync(PLUGINS_DIR)) return [];
  return fs.readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const manifestPath = path.join(PLUGINS_DIR, d.name, 'plugin.json');
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        return { dir: d.name, manifest };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function tcpProbe(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port, ttl: 2500 });
    const done = (ok) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
  });
}

async function cmdList(json = false) {
  const state = loadState();
  const plugins = readManifests().map(({ dir, manifest }) => ({
    name: manifest.name || dir,
    displayName: manifest.displayName || manifest.name || dir,
    description: manifest.description || '',
    protocol: manifest.protocol || 'tcp',
    defaultPort: manifest.defaultPort ?? null,
    enabled: Boolean(state.enabled[manifest.name || dir]),
  }));

  if (json) {
    console.log(JSON.stringify({ plugins }, null, 2));
    return;
  }

  console.log('=== Plugin Registry ===');
  if (!plugins.length) {
    console.log('(no plugins found in ./plugins/)');
    return;
  }
  for (const p of plugins) {
    console.log(`${p.enabled ? '[on] ' : '[off]'} ${p.name} — ${p.displayName}${p.defaultPort ? ` (tcp/${p.defaultPort})` : ''}`);
    if (p.description) console.log(`     ${p.description}`);
  }
}

function findPlugin(name) {
  return readManifests().find(({ manifest }) => (manifest.name || '') === name);
}

async function cmdEnable(name) {
  const found = findPlugin(name);
  if (!found) {
    console.error(`[PluginManager] Unknown plugin: ${name}`);
    process.exit(1);
  }
  const state = loadState();
  state.enabled[name] = { enabledAt: new Date().toISOString() };
  saveState(state);
  console.log(`[PluginManager] Enabled plugin: ${name}`);
  if (found.manifest.usage) console.log(`  Usage: ${found.manifest.usage}`);
}

function cmdDisable(name) {
  const state = loadState();
  if (!state.enabled[name]) {
    console.error(`[PluginManager] Plugin not enabled: ${name}`);
    process.exit(1);
  }
  delete state.enabled[name];
  saveState(state);
  console.log(`[PluginManager] Disabled plugin: ${name}`);
}

async function cmdStatus() {
  const state = loadState();
  const names = Object.keys(state.enabled);
  console.log('=== Enabled Plugins ===');
  if (!names.length) {
    console.log('(none enabled)');
    return;
  }
  for (const name of names) {
    const found = findPlugin(name);
    const manifest = found?.manifest || {};
    let line = `${name}: enabled`;
    if (manifest.check?.type === 'tcp-port' && manifest.check.host) {
      const ok = await tcpProbe(manifest.check.host, manifest.defaultPort);
      line += ` · target ${manifest.check.host}:${manifest.defaultPort} ${ok ? 'reachable' : 'unreachable'}`;
    }
    console.log(line);
  }
}

function parseArgs(args) {
  const result = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('--')) { result[key] = next; i++; }
      else result[key] = true;
    } else positional.push(args[i]);
  }
  return { opts: result, positional };
}

async function main() {
  const { opts, positional } = parseArgs(process.argv.slice(2));
  const command = positional[0];

  switch (command) {
    case 'list':
      return cmdList(Boolean(opts.json));
    case 'enable':
      if (!positional[1]) { console.error('Usage: enable <name>'); process.exit(1); }
      return cmdEnable(positional[1]);
    case 'disable':
      if (!positional[1]) { console.error('Usage: disable <name>'); process.exit(1); }
      return cmdDisable(positional[1]);
    case 'status':
      return cmdStatus();
    default:
      console.log('Usage: pegboard <command> [options]');
      console.log('Commands: list [--json], enable <name>, disable <name>, status');
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
#!/usr/bin/env node
/**
 * Plugin Manager - discovers routing plugins and manages which ones are
 * enabled for the mesh. A plugin declares how a service (VNC, SSH, etc.)
 * is routed through the tinc mesh. State lives in config/plugins.json.
 */

import fs from 'fs';
import path from 'path';
import net from 'net';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const PLUGINS_DIR = process.env.PLUGINS_DIR || path.join(ROOT, 'plugins');
const CUSTOM_DIR = process.env.PEGBOARD_CUSTOM_PLUGINS || path.join(ROOT, 'config', 'plugins.d');
const STATE_FILE = path.join(ROOT, 'config', 'plugins.json');
const FORWARDS_DIR = path.join(ROOT, 'config', 'forwards');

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

function readDirManifests(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const manifestPath = path.join(dir, d.name, 'plugin.json');
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        return { dir: d.name, manifest };
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function readManifests() {
  // Built-in plugins ship in ./plugins; user-added custom services live in
  // config/plugins.d/<name>/plugin.json so they are easy to add/remove.
  return [
    ...readDirManifests(PLUGINS_DIR),
    ...readDirManifests(CUSTOM_DIR).map((entry) => ({ ...entry, custom: true })),
  ];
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
  const plugins = readManifests().map(({ dir, manifest, custom }) => ({
    name: manifest.name || dir,
    displayName: manifest.displayName || manifest.name || dir,
    description: manifest.description || '',
    protocol: manifest.protocol || 'tcp',
    defaultPort: manifest.defaultPort ?? null,
    enabled: Boolean(state.enabled[manifest.name || dir]),
    custom: Boolean(custom),
    defaultTargetHost: manifest.defaultTargetHost || manifest.check?.host || null,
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

// ---------------------------------------------------------------------------
// Custom service plugins (issue #5): let users forward any service they run
// (openclaw, ollama, a VS Code tunnel, ...) through the mesh like it's local.
// ---------------------------------------------------------------------------

function cmdAdd(name, opts = {}) {
  if (!name || !/^[a-z0-9][a-z0-9_-]*$/i.test(name)) {
    console.error('Usage: add <name> --port <targetPort> [--listen-port N] [--display "Name"] [--host H] [--description "..."]');
    console.error('Example: pegboard plugins add ollama --port 11434');
    process.exit(1);
  }

  const targetPort = parseInt(opts.port ?? opts['target-port'], 10);
  if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    console.error('✗ --port must be a TCP port between 1 and 65535');
    process.exit(1);
  }

  const listenPort = opts['listen-port'] ? parseInt(opts['listen-port'], 10) : targetPort;
  if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
    console.error('✗ --listen-port must be a TCP port between 1 and 65535');
    process.exit(1);
  }

  const existing = findPlugin(name);
  if (existing) {
    console.error(`✗ Plugin already exists: ${name}`);
    process.exit(1);
  }

  const dir = path.join(CUSTOM_DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    name,
    displayName: opts.display || opts['display-name'] || name,
    description: opts.description || `Custom service forwarding for ${name}.`,
    protocol: 'tcp',
    defaultPort: targetPort,
    custom: true,
    usage: `pegboard plugins enable ${name}   # then: pegboard plugins forward ${name} [--host <peer-tinc-ip>]`,
    forward: {
      kind: 'tcp-forward',
      listenPort,
      targetPort,
      note: 'Point target host at the peer\'s tinc IP (see `pegboard daemon interface --peer <name>`).',
    },
  };
  if (opts.host) manifest.defaultTargetHost = opts.host;

  fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`✓ Added custom plugin: ${name} (tcp/${targetPort}, local port ${listenPort})`);
  console.log(`  Manifest: ${path.join(dir, 'plugin.json')}`);
  console.log('');
  console.log('Next steps:');
  console.log(`  pegboard plugins enable ${name}`);
  console.log(`  pegboard plugins forward ${name} [--host <peer-tinc-ip>]`);
}

function cmdRemove(name) {
  if (!name) { console.error('Usage: remove <name>'); process.exit(1); }
  const dir = path.join(CUSTOM_DIR, name);
  if (!fs.existsSync(dir)) {
    console.error(`✗ No custom plugin named: ${name} (built-ins are removed by deleting plugins/${name}/)`);
    process.exit(1);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  const state = loadState();
  delete state.enabled[name];
  saveState(state);
  console.log(`✓ Removed custom plugin: ${name}`);
}

// ---------------------------------------------------------------------------
// TCP forwarding (issue #5): make a remote service reachable like it's local.
// ---------------------------------------------------------------------------

function forwardTarget(manifest, opts) {
  return opts.host || manifest.defaultTargetHost || manifest.check?.host || '127.0.0.1';
}

function loadForwards() {
  try {
    return JSON.parse(fs.readFileSync(path.join(FORWARDS_DIR, 'active.json'), 'utf8'));
  } catch {
    return {};
  }
}

function saveForwards(active) {
  fs.mkdirSync(FORWARDS_DIR, { recursive: true });
  fs.writeFileSync(path.join(FORWARDS_DIR, 'active.json'), JSON.stringify(active, null, 2) + '\n');
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

async function cmdForward(name, opts = {}) {
  const found = findPlugin(name);
  if (!found) {
    console.error(`✗ Unknown plugin: ${name} (add one with: pegboard plugins add ${name} --port <port>)`);
    process.exit(1);
  }
  const manifest = found.manifest;
  const fwd = manifest.forward || {};
  const listenPort = parseInt(opts['listen-port'] ?? fwd.listenPort ?? manifest.defaultPort, 10);
  const targetPort = parseInt(opts.port ?? fwd.targetPort ?? manifest.defaultPort, 10);
  const targetHost = forwardTarget(manifest, opts);

  if (!Number.isInteger(listenPort) || !Number.isInteger(targetPort)) {
    console.error('✗ --port and --listen-port must be TCP ports');
    process.exit(1);
  }

  if (opts.background) {
    // Detach a background forwarder so it outlives this CLI call (GUI-friendly).
    fs.mkdirSync(FORWARDS_DIR, { recursive: true });
    const script = path.join(__dirname, 'forward.mjs');
    const log = fs.openSync(path.join(FORWARDS_DIR, `${name}.log`), 'a');
    const child = spawn(
      process.execPath,
      [script, name, '--target-host', targetHost, '--target-port', String(targetPort), '--listen-port', String(listenPort)],
      { detached: true, stdio: ['ignore', log, log], env: process.env },
    );
    child.unref();
    fs.closeSync(log);

    const active = loadForwards();
    active[name] = {
      pid: child.pid,
      listenPort,
      targetHost,
      targetPort,
      startedAt: new Date().toISOString(),
    };
    saveForwards(active);
    console.log(`✓ Forwarding ${name}: localhost:${listenPort} → ${targetHost}:${targetPort}`);
    console.log(`  PID ${child.pid} · log: config/forwards/${name}.log`);
    console.log(`  Stop with: pegboard plugins forward-stop ${name}`);
    return;
  }

  // Foreground forwarder.
  const server = net.createServer((client) => {
    const upstream = net.connect({ host: targetHost, port: targetPort }, () => {
      client.pipe(upstream);
      upstream.pipe(client);
    });
    const cleanup = () => { client.destroy(); upstream.destroy(); };
    client.on('error', cleanup);
    upstream.on('error', cleanup);
  });
  server.on('error', (e) => {
    console.error(`✗ Could not listen on localhost:${listenPort} — ${e.message}`);
    process.exit(1);
  });
  server.listen(listenPort, '127.0.0.1', () => {
    console.log(`Forwarding localhost:${listenPort} → ${targetHost}:${targetPort} (Ctrl-C to stop)`);
  });
}

function cmdForwardStop(name) {
  const active = loadForwards();
  const entry = active[name];
  if (!entry) {
    console.log(`No background forward running for "${name}".`);
    return;
  }
  if (pidAlive(entry.pid)) {
    try { process.kill(entry.pid, 'SIGTERM'); } catch {}
  }
  delete active[name];
  saveForwards(active);
  console.log(`✓ Stopped forward for ${name} (was localhost:${entry.listenPort} → ${entry.targetHost}:${entry.targetPort})`);
}

function cmdForwardList() {
  const active = loadForwards();
  const names = Object.keys(active);
  console.log('=== Active Forwards ===');
  if (!names.length) {
    console.log('(none)');
    return;
  }
  for (const name of names) {
    const e = active[name];
    console.log(`[on] ${name}: localhost:${e.listenPort} → ${e.targetHost}:${e.targetPort} (pid ${e.pid}${pidAlive(e.pid) ? '' : ', stale'})`);
  }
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
    case 'add':
      return cmdAdd(positional[1], opts);
    case 'remove':
      return cmdRemove(positional[1]);
    case 'forward':
      if (!positional[1]) { console.error('Usage: forward <name> [--host H] [--port N] [--listen-port N] [--background]'); process.exit(1); }
      return cmdForward(positional[1], opts);
    case 'forward-stop':
      return cmdForwardStop(positional[1]);
    case 'forward-list':
      return cmdForwardList();
    case 'status':
      return cmdStatus();
    default:
      console.log('Usage: pegboard <command> [options]');
      console.log('Commands: list [--json], enable <name>, disable <name>, status');
      console.log('          add <name> --port N [--listen-port N] [--display X] [--host H]');
      console.log('          remove <name>');
      console.log('          forward <name> [--host H] [--background] · forward-stop <name> · forward-list');
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
#!/usr/bin/env node
/**
 * pegboard-mcp — local MCP server exposing the Pegboard mesh to any
 * MCP-capable app (Claude Desktop, OpenClaw, IDE agents, scripts, …).
 *
 * Treats your mesh like a self-hosted tailscale: list peers, create invites,
 * join meshes, forward ports, check dependencies — all over the Model
 * Context Protocol.
 *
 * Transport: stdio with newline-delimited JSON-RPC 2.0 (the MCP stdio
 * transport). Zero dependencies — Node built-ins only, per project policy.
 *
 * Usage:
 *   pegboard mcp                        # via the unified CLI
 *   node src/mcp-agent/agent.mjs        # directly
 *
 * Example MCP client config (Claude Desktop / any stdio client):
 *   {
 *     "mcpServers": {
 *       "pegboard": {
 *         "command": "node",
 *         "args": ["/path/to/pegboard/src/mcp-agent/agent.mjs"]
 *       }
 *     }
 *   }
 */

import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import readline from 'readline';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const SERVER_NAME = 'pegboard';
const SERVER_VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.0.0'; }
  catch { return '0.0.0'; }
})();

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';

const INSTRUCTIONS = [
  'Pegboard mesh control. This server manages a tinc-based mesh VPN on this machine,',
  'like a self-hosted tailscale: check mesh status, start/stop the daemon, list or scan',
  'peers, create join invites for other devices, join remote meshes, manage routing',
  'plugins (SSH/VNC/custom services), start/stop port forwards through the mesh,',
  'set VNC quality profiles, check/install dependencies, and check for updates.',
  'All tools run commands on this machine with the user\'s privileges.',
].join(' ');

// ---------------------------------------------------------------------------
// Agent invocation (same pattern as the GUI server: spawn agent scripts)
// ---------------------------------------------------------------------------
function runAgent(agentDir, args = [], timeoutMs = 20000) {
  return new Promise((resolve) => {
    const script = path.join(ROOT, 'src', agentDir, 'agent.mjs');
    if (!fs.existsSync(script)) {
      resolve({ ok: false, error: `agent not found: ${agentDir}`, output: '', durationMs: 0 });
      return;
    }
    const started = Date.now();
    let out = '';
    let err = '';
    let settled = false;

    const proc = spawn(process.execPath, [script, ...args], {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill('SIGKILL'); } catch {}
      resolve({ ok: false, error: `timeout after ${timeoutMs}ms`, output: out + err, durationMs: Date.now() - started });
    }, timeoutMs);

    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      resolve({ ok: false, error: String(e.message || e), output: out + err, durationMs: Date.now() - started });
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      const text = (out + (err ? `\n${err}` : '')).trim();
      resolve({ ok: code === 0, exitCode: code, output: text.slice(0, 40000), durationMs: Date.now() - started });
    });
  });
}

function netOf(network) {
  return String(network || process.env.MESH_NETWORK || 'pegboard').trim() || 'pegboard';
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;

// Decode an invite code (base64url, optionally zlib-deflated) — mirrors the
// web console's client-side decoder so MCP clients get structured data.
async function decodeInvite(code) {
  const { inflateSync } = await import('zlib');
  const raw = Buffer.from(code, 'base64url');
  const text = Buffer.from(raw).toString('utf8');
  if (text.startsWith('{')) return JSON.parse(text);
  return JSON.parse(inflateSync(raw).toString('utf8'));
}

// ---------------------------------------------------------------------------
// Tool implementations
// ---------------------------------------------------------------------------
const TOOLS = [
  {
    name: 'mesh_status',
    description: 'Full Pegboard mesh dashboard: tinc daemon state, peers, sync agent, tunnels, dependencies, routing plugins, and VNC quality profile. Returns a text report.',
    inputSchema: {
      type: 'object',
      properties: {
        network: { type: 'string', description: 'Mesh network name (default: pegboard)' },
      },
      additionalProperties: false,
    },
    timeoutMs: 25000,
    async run(args = {}) {
      const net = netOf(args.network);
      const [tinc, peers, sync, tunnels, deps, plugins, quality] = await Promise.all([
        runAgent('tinc-client', ['status', '--network', net], 8000),
        runAgent('peer-discovery', ['list'], 8000),
        runAgent('network-sync', ['status'], 8000),
        runAgent('tunnel-manager', ['status', '--network', net], 8000),
        runAgent('auto-install', ['check', '--json'], 5000),
        runAgent('plugin-manager', ['list', '--json'], 5000),
        runAgent('vnc-quality', ['get'], 5000),
      ]);
      let depList = []; try { depList = JSON.parse(deps.output || '[]'); } catch {}
      let pluginList = []; try { pluginList = JSON.parse(plugins.output || '{}').plugins || []; } catch {}
      let vnc = null; try { vnc = JSON.parse(quality.output || 'null'); } catch {}
      const missing = depList.filter((d) => !d.installed);
      const lines = [
        `=== Pegboard mesh status (network: ${net}) ===`,
        '',
        `--- tinc daemon ---`, tinc.output || tinc.error || 'no output',
        '',
        `--- peers ---`, peers.output || peers.error || 'no output',
        '',
        `--- sync agent ---`, sync.output || sync.error || 'no output',
        '',
        `--- tunnels ---`, tunnels.output || tunnels.error || 'no output',
        '',
        `--- dependencies ---`, missing.length
          ? `${missing.length} missing: ${missing.map((d) => d.name).join(', ')} (use deps_install)`
          : 'all present',
        '',
        `--- routing plugins ---`, pluginList.length
          ? pluginList.map((p) => `${p.name}${p.defaultPort ? `:${p.defaultPort}` : ''} [${p.enabled ? 'enabled' : 'disabled'}]`).join('\n')
          : 'none',
        '',
        `--- vnc quality ---`, vnc ? `${vnc.profile} (${vnc.fps} fps target)` : 'unknown',
      ];
      return { text: lines.join('\n') };
    },
  },
  {
    name: 'mesh_start',
    description: 'Start the tinc daemon for a mesh network. May require sudo for the tun interface; the result reports what happened.',
    inputSchema: {
      type: 'object',
      properties: { network: { type: 'string', description: 'Mesh network name (default: pegboard)' } },
      additionalProperties: false,
    },
    timeoutMs: 20000,
    async run(args = {}) {
      const net = netOf(args.network);
      if (!NAME_RE.test(net)) return { text: `invalid network name: ${net}`, isError: true };
      const r = await runAgent('tinc-client', ['start', '--network', net], 15000);
      return { text: r.output || r.error || 'done', isError: !r.ok };
    },
  },
  {
    name: 'mesh_stop',
    description: 'Stop the tinc daemon for a mesh network.',
    inputSchema: {
      type: 'object',
      properties: { network: { type: 'string', description: 'Mesh network name (default: pegboard)' } },
      additionalProperties: false,
    },
    timeoutMs: 20000,
    async run(args = {}) {
      const net = netOf(args.network);
      if (!NAME_RE.test(net)) return { text: `invalid network name: ${net}`, isError: true };
      const r = await runAgent('tinc-client', ['stop', '--network', net], 15000);
      return { text: r.output || r.error || 'done', isError: !r.ok };
    },
  },
  {
    name: 'peers_list',
    description: 'List known mesh peers (the peer registry).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 10000,
    async run() {
      const r = await runAgent('peer-discovery', ['list'], 8000);
      return { text: r.output || r.error || 'no peers', isError: !r.ok };
    },
  },
  {
    name: 'peers_scan',
    description: 'Scan the local network for new peers to join the mesh.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 30000,
    async run() {
      const r = await runAgent('peer-discovery', ['scan'], 25000);
      return { text: r.output || r.error || 'no peers found', isError: !r.ok };
    },
  },
  {
    name: 'invite_create',
    description: 'Create a join invite for a mesh network. Returns the pairing code, a pegboard:// URL, and decoded invite metadata (address, expiry). Share the code or QR with another device so it can join.',
    inputSchema: {
      type: 'object',
      properties: {
        network: { type: 'string', description: 'Mesh network name (default: pegboard)' },
        host_name: { type: 'string', description: "This node's name (default: hostname)" },
        expires_days: { type: 'number', description: 'Invite lifetime in days (default 7; 0 = never expires)' },
        port: { type: 'number', description: 'Mesh port override (default 655; use e.g. 443 on blocked networks)' },
      },
      additionalProperties: false,
    },
    timeoutMs: 40000,
    async run(args = {}) {
      const net = netOf(args.network);
      if (!NAME_RE.test(net)) return { text: `invalid network name: ${net}`, isError: true };
      const cliArgs = ['create', net];
      if (args.host_name) cliArgs.push('--host-name', String(args.host_name));
      if (args.expires_days !== undefined) {
        const days = parseInt(args.expires_days, 10);
        if (!Number.isInteger(days) || days < 0) return { text: 'expires_days must be a non-negative integer', isError: true };
        cliArgs.push('--expires-days', String(days));
      }
      if (args.port !== undefined) {
        const port = parseInt(args.port, 10);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return { text: 'port must be 1-65535', isError: true };
        cliArgs.push('--port', String(port));
      }
      const r = await runAgent('join-agent', cliArgs, 30000);
      if (!r.ok) return { text: r.output || r.error || 'invite creation failed', isError: true };
      const m = (r.output || '').match(/pegboard:\/\/join\?i=([A-Za-z0-9_-]+)/);
      if (!m) return { text: `could not parse invite code from output:\n${r.output}`, isError: true };
      const code = m[1];
      let invite = null;
      try { invite = await decodeInvite(code); } catch { /* optional */ }
      const result = {
        network: net,
        code,
        url: `pegboard://join?i=${code}`,
        invite,
      };
      return { text: JSON.stringify(result, null, 2) };
    },
  },
  {
    name: 'mesh_join',
    description: "Join a mesh network using an invite code (raw code or a pegboard://join?i=… URL).",
    inputSchema: {
      type: 'object',
      properties: {
        invite: { type: 'string', description: 'Invite code or pegboard://join URL' },
        name: { type: 'string', description: "This device's name (default: hostname)" },
      },
      required: ['invite'],
      additionalProperties: false,
    },
    timeoutMs: 70000,
    async run(args = {}) {
      const invite = String(args.invite || '').trim();
      if (!invite) return { text: 'invite code or pegboard:// URL required', isError: true };
      const cliArgs = ['join', invite];
      if (args.name) cliArgs.push('--name', String(args.name));
      const r = await runAgent('join-agent', cliArgs, 60000);
      return { text: r.output || r.error || 'join failed', isError: !r.ok };
    },
  },
  {
    name: 'join_status',
    description: 'Show mesh + daemon status for a network (join-agent view).',
    inputSchema: {
      type: 'object',
      properties: { network: { type: 'string' } },
      additionalProperties: false,
    },
    timeoutMs: 15000,
    async run(args = {}) {
      const r = await runAgent('join-agent', ['status', '--network', netOf(args.network)], 10000);
      return { text: r.output || r.error || 'no status', isError: !r.ok };
    },
  },
  {
    name: 'plugins_list',
    description: 'List routing plugins (SSH, VNC, custom services) with enabled state and ports.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 10000,
    async run() {
      const r = await runAgent('plugin-manager', ['list', '--json'], 8000);
      if (!r.ok) return { text: r.output || r.error || 'plugin list failed', isError: true };
      try {
        const data = JSON.parse(r.output);
        return { text: JSON.stringify(data, null, 2) };
      } catch {
        return { text: r.output };
      }
    },
  },
  {
    name: 'plugin_enable',
    description: 'Enable a routing plugin by name.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Plugin name (e.g. ssh, vnc, custom service name)' } },
      required: ['name'],
      additionalProperties: false,
    },
    timeoutMs: 15000,
    async run(args = {}) {
      const name = String(args.name || '').trim();
      if (!/^[a-z0-9_-]+$/i.test(name)) return { text: 'invalid plugin name', isError: true };
      const r = await runAgent('plugin-manager', ['enable', name]);
      return { text: r.output || r.error || 'done', isError: !r.ok };
    },
  },
  {
    name: 'plugin_disable',
    description: 'Disable a routing plugin by name.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    },
    timeoutMs: 15000,
    async run(args = {}) {
      const name = String(args.name || '').trim();
      if (!/^[a-z0-9_-]+$/i.test(name)) return { text: 'invalid plugin name', isError: true };
      const r = await runAgent('plugin-manager', ['disable', name]);
      return { text: r.output || r.error || 'done', isError: !r.ok };
    },
  },
  {
    name: 'plugin_add',
    description: 'Register a custom service as a routing plugin (e.g. forward an arbitrary TCP port through the mesh).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Plugin name (a-z, 0-9, -, _)' },
        port: { type: 'number', description: 'Service port (1-65535)' },
        listen_port: { type: 'number', description: 'Local listen port override (defaults to port)' },
        display: { type: 'string', description: 'Human-readable name (optional)' },
        host: { type: 'string', description: 'Target host on the mesh (optional)' },
      },
      required: ['name', 'port'],
      additionalProperties: false,
    },
    timeoutMs: 15000,
    async run(args = {}) {
      const name = String(args.name || '').trim();
      const port = parseInt(args.port, 10);
      if (!NAME_RE.test(name)) return { text: 'invalid plugin name (a-z, 0-9, -, _)', isError: true };
      if (!Number.isInteger(port) || port < 1 || port > 65535) return { text: 'port must be 1-65535', isError: true };
      const cliArgs = ['add', name, '--port', String(port)];
      const lp = parseInt(args.listen_port, 10);
      if (Number.isInteger(lp) && lp >= 1 && lp <= 65535) cliArgs.push('--listen-port', String(lp));
      if (args.display) cliArgs.push('--display', String(args.display).slice(0, 80));
      if (args.host) cliArgs.push('--host', String(args.host).slice(0, 100));
      const r = await runAgent('plugin-manager', cliArgs);
      return { text: r.output || r.error || 'done', isError: !r.ok };
    },
  },
  {
    name: 'plugin_remove',
    description: 'Remove a custom service plugin.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    },
    timeoutMs: 15000,
    async run(args = {}) {
      const name = String(args.name || '').trim();
      if (!/^[a-z0-9_-]+$/i.test(name)) return { text: 'invalid plugin name', isError: true };
      const r = await runAgent('plugin-manager', ['remove', name]);
      return { text: r.output || r.error || 'done', isError: !r.ok };
    },
  },
  {
    name: 'forward_start',
    description: 'Start a port forward through the mesh for a plugin (background). Forwards a local port to the service on a mesh peer.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Plugin name to forward' },
        host: { type: 'string', description: 'Target host on the mesh (blank = local)' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    timeoutMs: 20000,
    async run(args = {}) {
      const name = String(args.name || '').trim();
      const host = String(args.host || '').trim();
      if (!/^[a-z0-9_-]+$/i.test(name)) return { text: 'invalid plugin name', isError: true };
      if (host && !/^[\w.\-:]+$/.test(host)) return { text: 'invalid target host', isError: true };
      const cliArgs = ['forward', name, '--background'];
      if (host) cliArgs.push('--host', host);
      const r = await runAgent('plugin-manager', cliArgs);
      return { text: r.output || r.error || 'forward started', isError: !r.ok };
    },
  },
  {
    name: 'forward_stop',
    description: 'Stop a port forward started with forward_start.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
      required: ['name'],
      additionalProperties: false,
    },
    timeoutMs: 15000,
    async run(args = {}) {
      const name = String(args.name || '').trim();
      if (!/^[a-z0-9_-]+$/i.test(name)) return { text: 'invalid plugin name', isError: true };
      const r = await runAgent('plugin-manager', ['forward-stop', name]);
      return { text: r.output || r.error || 'done', isError: !r.ok };
    },
  },
  {
    name: 'forward_list',
    description: 'List active port forwards.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 15000,
    async run() {
      const r = await runAgent('plugin-manager', ['forward-list']);
      return { text: r.output || r.error || 'no forwards', isError: !r.ok };
    },
  },
  {
    name: 'vnc_quality_get',
    description: 'Get the current VNC quality profile (low/medium/max) and fps target.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 8000,
    async run() {
      const r = await runAgent('vnc-quality', ['get'], 5000);
      return { text: r.output || r.error || 'unknown', isError: !r.ok };
    },
  },
  {
    name: 'vnc_quality_set',
    description: 'Set the VNC quality profile: low (~30fps), medium (~60fps), or max (device maximum).',
    inputSchema: {
      type: 'object',
      properties: { profile: { type: 'string', enum: ['low', 'medium', 'max'] } },
      required: ['profile'],
      additionalProperties: false,
    },
    timeoutMs: 8000,
    async run(args = {}) {
      const profile = String(args.profile || '');
      if (!['low', 'medium', 'max'].includes(profile)) {
        return { text: 'profile must be one of: low, medium, max', isError: true };
      }
      const r = await runAgent('vnc-quality', ['set', profile], 5000);
      return { text: r.output || r.error || `set to ${profile}`, isError: !r.ok };
    },
  },
  {
    name: 'deps_check',
    description: 'Check which dependencies (tinc etc.) are installed and missing.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 10000,
    async run() {
      const r = await runAgent('auto-install', ['check', '--json'], 8000);
      return { text: r.output || r.error || 'check failed', isError: !r.ok };
    },
  },
  {
    name: 'deps_install',
    description: 'Install missing dependencies (may take a few minutes; e.g. installs tinc via Homebrew).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 310000,
    async run() {
      const r = await runAgent('auto-install', ['install'], 300000);
      return { text: r.output || r.error || 'install finished', isError: !r.ok };
    },
  },
  {
    name: 'update_check',
    description: 'Check whether a newer Pegboard version is available on GitHub Releases.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 20000,
    async run() {
      const r = await runAgent('updater', ['check', '--json'], 15000);
      return { text: r.output || r.error || 'check failed', isError: !r.ok };
    },
  },
  {
    name: 'net_probe',
    description: 'Diagnose outbound connectivity from this node (ports blocked? which mesh transport will work?). Useful when a firewall or captive network is suspected.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    timeoutMs: 30000,
    async run() {
      const r = await runAgent('net-probe', ['probe'], 25000);
      return { text: r.output || r.error || 'probe failed', isError: !r.ok };
    },
  },
];

// ---------------------------------------------------------------------------
// JSON-RPC 2.0 / MCP stdio plumbing
// ---------------------------------------------------------------------------
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function result(id, value) {
  send({ jsonrpc: '2.0', id, result: value });
}

function error(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function toolResult(payload) {
  return {
    content: [{ type: 'text', text: String(payload.text ?? '') }],
    ...(payload.isError ? { isError: true } : {}),
  };
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion;
      const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
      result(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: INSTRUCTIONS,
      });
      return;
    }
    case 'ping': {
      if (!isNotification) result(id, {});
      return;
    }
    case 'tools/list': {
      result(id, {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
      return;
    }
    case 'tools/call': {
      const name = params?.name;
      const tool = TOOLS.find((t) => t.name === name);
      if (!tool) {
        error(id, -32602, `Unknown tool: ${name}`);
        return;
      }
      const args = params?.arguments || {};
      try {
        const payload = await tool.run(args);
        result(id, toolResult(payload));
      } catch (e) {
        // Tool-level failures are reported as isError content, not protocol errors.
        result(id, toolResult({ text: `Tool error: ${e?.message || e}`, isError: true }));
      }
      return;
    }
    default: {
      if (isNotification) return; // unknown notifications are ignored
      error(id, -32601, `Method not found: ${method}`);
    }
  }
}

function main() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  // Track in-flight tool calls so the process doesn't exit before async work
  // completes when stdin closes (e.g. piped input from a test harness).
  let pending = 0;
  let closing = false;
  const maybeExit = () => { if (closing && pending === 0) process.exit(0); };

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      error(null, -32700, 'Parse error');
      return;
    }
    if (msg.method === 'tools/call' && msg.id !== undefined && msg.id !== null) pending++;
    handleRequest(msg).finally(() => {
      if (msg.method === 'tools/call' && msg.id !== undefined && msg.id !== null) pending--;
      maybeExit();
    }).catch((e) => {
      // Last-resort guard: never crash the server on a single bad request.
      if (msg?.id !== undefined && msg?.id !== null) {
        error(msg.id, -32603, `Internal error: ${e?.message || e}`);
      }
    });
  });
  rl.on('close', () => {
    closing = true;
    maybeExit();
  });
  process.stderr.write(`pegboard-mcp v${SERVER_VERSION} ready (stdio)\n`);
}

main();

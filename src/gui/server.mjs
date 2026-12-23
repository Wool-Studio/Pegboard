#!/usr/bin/env node
/**
 * Pegboard Mesh Console server - zero-dependency web dashboard for the mesh network.
 * Serves a static UI and exposes read-only agent status endpoints plus a few
 * safe actions (peer scan, sync list). All agent calls run with timeouts so a
 * hung agent can never wedge the server.
 */

import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { encodeInvite } from '../join-agent/agent.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.GUI_PORT || 4173);
const HOST = process.env.GUI_HOST || '127.0.0.1';
const AGENT_TIMEOUT_MS = 8000;

// ---------------------------------------------------------------------------
// Agent runner
// ---------------------------------------------------------------------------

// Agents interleave human logs (stdout+stderr) with an optional trailing JSON
// result line; find the last parseable JSON object in the output.
function parseAgentJson(output) {
  const lines = String(output || '').trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch { /* keep looking upward */ }
  }
  return null;
}

// GUI apps launched from Finder get a minimal PATH; make sure agents can find
// Homebrew tools (tincd lives in <prefix>/sbin) regardless of how we were started.
const EXTRA_PATH_DIRS = [
  '/opt/homebrew/bin', '/opt/homebrew/sbin',
  '/usr/local/bin', '/usr/local/sbin', '/sbin',
  `${os.homedir()}/.local/bin`,
];
function agentEnv() {
  return { ...process.env, PATH: [process.env.PATH || '', ...EXTRA_PATH_DIRS].join(':') };
}

/** Configured tinc networks = directories under the tinc root that hold a tinc.conf. */
function tincConfigRoot() {
  if (process.env.TINC_ETC) return process.env.TINC_ETC;
  for (const c of ['/etc/tinc', '/usr/local/etc/tinc', '/opt/homebrew/etc/tinc']) {
    try { if (fs.existsSync(c)) return c; } catch {}
  }
  return path.join(os.homedir(), '.config', 'tinc');
}

function listNetworks() {
  const root = tincConfigRoot();
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .filter((n) => fs.existsSync(path.join(root, n, 'tinc.conf')))
      .sort();
  } catch { return []; }
}

function runAgent(agentDir, args = [], timeoutMs = AGENT_TIMEOUT_MS) {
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
      env: agentEnv(),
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
      resolve({ ok: code === 0, exitCode: code, output: text.slice(0, 20000), durationMs: Date.now() - started });
    });
  });
}

// ---------------------------------------------------------------------------
// Status collection (read-only)
// ---------------------------------------------------------------------------

async function collectStatus(network) {
  const net = network || process.env.MESH_NETWORK || 'pegboard';
  const [tinc, peers, sync, tunnels, deps, plugins, vncQuality] = await Promise.all([
    runAgent('tinc-client', ['status', '--network', net]),
    runAgent('peer-discovery', ['list']),
    runAgent('network-sync', ['status']),
    runAgent('tunnel-manager', ['status', '--network', net]),
    runAgent('auto-install', ['check', '--json'], 5000),
    runAgent('plugin-manager', ['list', '--json'], 5000),
    runAgent('vnc-quality', ['get'], 5000),
  ]);

  let depList = [];
  try { depList = JSON.parse(deps.output || '[]'); } catch {}
  let pluginList = [];
  try { pluginList = (JSON.parse(plugins.output || '{}').plugins) || []; } catch {}
  let quality = null;
  try { quality = JSON.parse(vncQuality.output || 'null'); } catch {}

  return { network: net, tinc, peers, sync, tunnels, deps: depList, plugins: pluginList, vncQuality: quality };
}

// ---------------------------------------------------------------------------
// HTTP plumbing
// ---------------------------------------------------------------------------

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    // The console server is local/mesh-only and unauthenticated; allow any
    // origin so the hosted web console (e.g. github.io) can talk to a node.
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  });
  res.end(body);
}

// Handle CORS preflight for API routes.
function handlePreflight(res) {
  res.writeHead(204, {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
  });
  res.end();
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.join(__dirname, 'public', path.normalize(rel));
  if (!filePath.startsWith(path.join(__dirname, 'public'))) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

async function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => resolve(data));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
    handlePreflight(res);
    return;
  }

  // --- API routes -----------------------------------------------------------
  if (url.pathname === '/api/status') {
    try {
      const network = url.searchParams.get('network');
      sendJson(res, 200, await collectStatus(network));
    } catch (e) {
      sendJson(res, 500, { error: String(e.message || e) });
    }
    return;
  }

  // Networks this machine has actually joined (so the dashboard can default to
  // a real one instead of the hard-coded "pegboard" placeholder).
  if (url.pathname === '/api/networks' && req.method === 'GET') {
    sendJson(res, 200, { networks: listNetworks() });
    return;
  }

  // --- Join / pairing API (QR + pairing-code flow) --------------------------

  if (url.pathname === '/api/join/create' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch {}
    const network = String(body.network || '').trim();
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(network)) {
      sendJson(res, 400, { ok: false, error: 'invalid network name (a-z, 0-9, -, _)' });
      return;
    }
    const hostName = String(body.hostName || '').trim();
    const args = ['create', network];
    if (hostName) args.push('--host-name', hostName);
    const expiresDays = parseInt(body.expiresDays, 10);
    if (Number.isInteger(expiresDays) && expiresDays >= 0) {
      args.push('--expires-days', String(expiresDays));
    }
    const result = await runAgent('join-agent', args, 30000);
    if (!result.ok) {
      sendJson(res, 200, { ok: false, error: result.error || 'invite creation failed', output: result.output });
      return;
    }
    // cmdCreate prints the invite; extract the code from the pegboard:// URL line.
    const m = (result.output || '').match(/pegboard:\/\/join\?i=([A-Za-z0-9_-]+)/);
    if (!m) {
      sendJson(res, 200, { ok: false, error: 'could not parse invite code from join-agent output', output: result.output });
      return;
    }
    const code = m[1];
    // Decode the invite (may be zlib-deflated base64url) so the UI can show
    // network/expiry and derive a reachable node URL without re-parsing.
    let invite = null;
    try {
      const { inflateSync } = await import('zlib');
      const raw = Buffer.from(code, 'base64url');
      const text = Buffer.from(raw).toString('utf8');
      if (text.startsWith('{')) {
        invite = JSON.parse(text);
      } else {
        invite = JSON.parse(inflateSync(raw).toString('utf8'));
      }
    } catch { /* leave invite null */ }
    // NOTE: invite.port is the tinc mesh port, not the console port. The web
    // console lives on the GUI port (4173 by default); let the caller override
    // it via ?guiPort= or default to 4173.
    const guiPort = parseInt(url.searchParams.get('guiPort') || '4173', 10);
    const nodeUrl = invite?.address
      ? `http://${invite.address}:${guiPort}`
      : null;
    sendJson(res, 200, {
      ok: true,
      network,
      code,
      url: `pegboard://join?i=${code}`,
      invite,
      nodeUrl,
      output: result.output,
    });
    return;
  }

  if (url.pathname === '/api/join/join' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch {}
    const invite = String(body.invite || '').trim();
    if (!invite) {
      sendJson(res, 400, { ok: false, error: 'invite code or pegboard:// URL required' });
      return;
    }
    const name = String(body.name || '').trim();
    const args = ['join', invite];
    if (name) args.push('--name', name);
    if (body.json) args.push('--json');
    const result = await runAgent('join-agent', args, 60000);
    if (body.json && result.ok) {
      // join-agent prints its result object as a JSON line with --json.
      const parsed = parseAgentJson(result.output);
      if (parsed) {
        sendJson(res, 200, { ...result, result: parsed });
        return;
      }
    }
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/mesh/start' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch {}
    const network = String(body.network || '').trim() || 'pegboard';
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(network)) {
      sendJson(res, 400, { ok: false, error: 'invalid network name' });
      return;
    }
    // tincd needs root for the tun interface; the agent elevates via the
    // macOS authorization dialog (or sudo on Linux) and verifies the daemon
    // came up. --json makes the outcome machine-readable.
    const result = await runAgent('tinc-client', ['start', '--network', network, '--json'], 180000);
    const daemon = parseAgentJson(result.output);
    sendJson(res, 200, { ...result, daemon });
    return;
  }

  if (url.pathname === '/api/vnc-quality' && req.method === 'GET') {
    const result = await runAgent('vnc-quality', ['get'], 5000);
    let profile = null;
    try { profile = JSON.parse(result.output); } catch {}
    sendJson(res, 200, { ok: result.ok, profile });
    return;
  }

  if (url.pathname === '/api/vnc-quality/set' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch {}
    const profile = String(body.profile || '');
    if (!/^(low|medium|max)$/.test(profile)) {
      sendJson(res, 400, { ok: false, error: 'profile must be low, medium, or max' });
      return;
    }
    const result = await runAgent('vnc-quality', ['set', profile], 5000);
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/update/check' && req.method === 'GET') {
    const result = await runAgent('updater', ['check', '--json'], 15000);
    let info = null;
    try { info = JSON.parse(result.output); } catch {}
    sendJson(res, 200, { ok: result.ok, info });
    return;
  }

  if (url.pathname === '/api/update/run' && req.method === 'POST') {
    await readBody(req); // drain
    const result = await runAgent('updater', ['update'], 600000);
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/peers' && req.method === 'POST') {
    await readBody(req); // drain
    const result = await runAgent('peer-discovery', ['scan']);
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/sync/list' && req.method === 'POST') {
    await readBody(req); // drain
    const result = await runAgent('network-sync', ['list']);
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/deps/install' && req.method === 'POST') {
    await readBody(req); // drain
    const result = await runAgent('auto-install', ['install', '--json'], 300000);
    const deps = parseAgentJson(result.output);
    sendJson(res, 200, { ...result, deps });
    return;
  }

  if (url.pathname === '/api/plugins/toggle' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch {}
    const name = String(body.name || '');
    const enable = Boolean(body.enable);
    if (!/^[a-z0-9_-]+$/i.test(name)) {
      sendJson(res, 400, { ok: false, error: 'invalid plugin name' });
      return;
    }
    const result = await runAgent('plugin-manager', [enable ? 'enable' : 'disable', name]);
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/plugins/add' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch {}
    const name = String(body.name || '').trim();
    const port = parseInt(body.port, 10);
    if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) {
      sendJson(res, 400, { ok: false, error: 'invalid plugin name (a-z, 0-9, -, _)' });
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      sendJson(res, 400, { ok: false, error: 'port must be 1-65535' });
      return;
    }
    const args = ['add', name, '--port', String(port)];
    const listenPort = parseInt(body.listenPort, 10);
    if (Number.isInteger(listenPort) && listenPort >= 1 && listenPort <= 65535) {
      args.push('--listen-port', String(listenPort));
    }
    if (body.display) args.push('--display', String(body.display).slice(0, 80));
    if (body.description) args.push('--description', String(body.description).slice(0, 200));
    if (body.host) args.push('--host', String(body.host).slice(0, 100));
    const result = await runAgent('plugin-manager', args);
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/plugins/remove' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch {}
    const name = String(body.name || '');
    if (!/^[a-z0-9_-]+$/i.test(name)) {
      sendJson(res, 400, { ok: false, error: 'invalid plugin name' });
      return;
    }
    const result = await runAgent('plugin-manager', ['remove', name]);
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/plugins/forward' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch {}
    const name = String(body.name || '');
    const host = String(body.host || '').trim();
    if (!/^[a-z0-9_-]+$/i.test(name)) {
      sendJson(res, 400, { ok: false, error: 'invalid plugin name' });
      return;
    }
    if (host && !/^[\w.\-:]+$/.test(host)) {
      sendJson(res, 400, { ok: false, error: 'invalid target host' });
      return;
    }
    const args = ['forward', name, '--background'];
    if (host) args.push('--host', host);
    const result = await runAgent('plugin-manager', args);
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname === '/api/plugins/forward-stop' && req.method === 'POST') {
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch {}
    const name = String(body.name || '');
    if (!/^[a-z0-9_-]+$/i.test(name)) {
      sendJson(res, 400, { ok: false, error: 'invalid plugin name' });
      return;
    }
    const result = await runAgent('plugin-manager', ['forward-stop', name]);
    sendJson(res, 200, result);
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: 'unknown endpoint' });
    return;
  }

  // --- static UI -------------------------------------------------------------
  serveStatic(res, url.pathname);
});

// ---------------------------------------------------------------------------
// First-run dependency setup
//
// "It just works": on first launch, check for tinc and install it
// automatically (Homebrew on macOS). Runs in the background so the dashboard
// loads immediately; the outcome lands in the Dependencies card. The flag is
// only written once deps are present or the remaining step genuinely needs a
// human (missing Homebrew) — transient failures retry on the next launch.
// ---------------------------------------------------------------------------

function firstRunFlagPaths() {
  return [
    path.join(ROOT, 'config', '.first-run-setup-done'),
    path.join(os.homedir(), '.config', 'pegboard', '.first-run-setup-done'),
  ];
}

function markFirstRunDone() {
  for (const p of firstRunFlagPaths()) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, new Date().toISOString());
      return;
    } catch { /* try next location */ }
  }
}

function firstRunDone() {
  return firstRunFlagPaths().some((p) => { try { return fs.existsSync(p); } catch { return false; } });
}

async function firstRunSetup() {
  if (firstRunDone()) return;
  let deps = [];
  try {
    const r = await runAgent('auto-install', ['check', '--json'], 10000);
    deps = JSON.parse(r.output.trim());
  } catch { /* treat as unknown; install attempt below is idempotent */ }
  if (Array.isArray(deps) && deps.length && deps.every((d) => d.installed)) {
    markFirstRunDone();
    return;
  }
  console.log('[Pegboard GUI] Missing dependencies detected — installing automatically (can take a few minutes)…');
  const r = await runAgent('auto-install', ['install', '--json'], 900000);
  let results = null;
  try { results = JSON.parse(r.output.trim().split('\n').pop()); } catch {}
  const unresolved = (results || []).filter((x) => x.status !== 'installed' && x.status !== 'already-installed');
  const needsHuman = unresolved.some((x) => x.status === 'brew-missing' || x.status === 'no-install-method');
  if (needsHuman) {
    const hint = (unresolved.find((x) => x.hint) || {}).hint || '';
    console.log(`[Pegboard GUI] Auto-install needs a one-time manual step: ${hint}`);
    console.log('[Pegboard GUI] Marking first run done; use the Install button to retry after that.');
    markFirstRunDone();
  } else if (!unresolved.length) {
    markFirstRunDone();
    console.log('[Pegboard GUI] Dependencies installed automatically.');
  } else {
    console.log('[Pegboard GUI] Auto-install incomplete; will retry on next launch.');
  }
}

server.listen(PORT, HOST, () => {
  console.log(`[Pegboard GUI] listening on http://${HOST}:${PORT}`);
  console.log(`[Pegboard GUI] project root: ${ROOT}`);
  firstRunSetup().catch((e) => console.error('[Pegboard GUI] first-run setup error:', e.message));
});
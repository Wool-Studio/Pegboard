#!/usr/bin/env node
/**
 * Pegboard Mesh Console server - zero-dependency web dashboard for the mesh network.
 * Serves a static UI and exposes read-only agent status endpoints plus a few
 * safe actions (peer scan, sync list). All agent calls run with timeouts so a
 * hung agent can never wedge the server.
 */

import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.GUI_PORT || 4173);
const HOST = process.env.GUI_HOST || '127.0.0.1';
const AGENT_TIMEOUT_MS = 8000;

// ---------------------------------------------------------------------------
// Agent runner
// ---------------------------------------------------------------------------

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
      resolve({ ok: code === 0, exitCode: code, output: text.slice(0, 20000), durationMs: Date.now() - started });
    });
  });
}

// ---------------------------------------------------------------------------
// Status collection (read-only)
// ---------------------------------------------------------------------------

async function collectStatus(network) {
  const net = network || process.env.MESH_NETWORK || 'pegboard';
  const [tinc, peers, sync, tunnels, deps, plugins] = await Promise.all([
    runAgent('tinc-client', ['status', '--network', net]),
    runAgent('peer-discovery', ['list']),
    runAgent('network-sync', ['status']),
    runAgent('tunnel-manager', ['status', '--network', net]),
    runAgent('auto-install', ['check', '--json'], 5000),
    runAgent('plugin-manager', ['list', '--json'], 5000),
  ]);

  let depList = [];
  try { depList = JSON.parse(deps.output || '[]'); } catch {}
  let pluginList = [];
  try { pluginList = (JSON.parse(plugins.output || '{}').plugins) || []; } catch {}

  return { network: net, tinc, peers, sync, tunnels, deps: depList, plugins: pluginList };
}

// ---------------------------------------------------------------------------
// HTTP plumbing
// ---------------------------------------------------------------------------

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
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
    const result = await runAgent('auto-install', ['install'], 300000);
    sendJson(res, 200, result);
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

  if (url.pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: 'unknown endpoint' });
    return;
  }

  // --- static UI -------------------------------------------------------------
  serveStatic(res, url.pathname);
});

server.listen(PORT, HOST, () => {
  console.log(`[Pegboard GUI] listening on http://${HOST}:${PORT}`);
  console.log(`[Pegboard GUI] project root: ${ROOT}`);
});
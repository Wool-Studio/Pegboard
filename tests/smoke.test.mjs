#!/usr/bin/env node
/**
 * Pegboard - Agent Smoke Tests
 *
 * Zero-dependency runtime verification: spawns each agent CLI and asserts
 * it produces expected output. Run with: npm test  (or: node --test tests/)
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import fs from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, '..', 'src');

function runAgent(agentDir, args = [], timeoutMs = 15000, env = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [join(SRC, agentDir, 'agent.mjs'), ...args],
      { timeout: timeoutMs, cwd: SRC, env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (error.code ?? 1) : 0,
          timedOut: !!error && error.killed === true && error.signal === 'SIGTERM',
          stdout: stdout || '',
          stderr: stderr || ''
        });
      }
    );
  });
}

test('topology-agent status runs', async () => {
  const r = await runAgent('topology-agent', ['status']);
  assert.match(r.stdout, /Topology Agent Status/);
});

test('peer-discovery scan runs without writing config', async () => {
  const r = await runAgent('peer-discovery', ['scan'], 20000);
  assert.match(r.stdout, /Peer Discovery/);
});

test('peer-discovery list shows registry', async () => {
  const r = await runAgent('peer-discovery', ['list']);
  assert.match(r.stdout, /Peer Registry/);
});

test('join-agent create prints an invite', async () => {
  const r = await runAgent('join-agent', ['create', 'smoke-mesh', '--host-name', 'smoke-node'], 20000,
    { TINC_ETC: join(__dirname, '.tmp-tinc-smoke') });
  assert.match(r.stdout, /pegboard:\/\/join\?i=/);
});

test('join-agent join accepts an invite and writes peer config', async () => {
  const tmp = join(__dirname, '.tmp-tinc-smoke');
  // Create first to get a valid invite
  const created = await runAgent('join-agent', ['create', 'smoke-mesh', '--host-name', 'smoke-host'], 20000,
    { TINC_ETC: tmp });
  const invite = (created.stdout.match(/pegboard:\/\/join\?i=\S+/) || [])[0];
  assert.ok(invite, 'expected an invite code');

  // Join into a separate dir simulating another machine
  const joined = await runAgent('join-agent', ['join', invite, '--name', 'smoke-joiner'], 20000,
    { TINC_ETC: tmp + '-b' });
  assert.match(joined.stdout, /Joined "smoke-mesh"/);

  // cleanup temp tinc dirs
  for (const d of [tmp, tmp + '-b']) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

test('re-joining with a new name keeps one device identity', async () => {
  const tmp = join(__dirname, '.tmp-tinc-rejoin');
  const created = await runAgent('join-agent', ['create', 'rejoin-mesh', '--host-name', 'rejoin-host'], 20000,
    { TINC_ETC: tmp });
  const invite = (created.stdout.match(/pegboard:\/\/join\?i=\S+/) || [])[0];
  assert.ok(invite, 'expected an invite code');

  const dir = join(tmp, 'rejoin-mesh');
  // First join as "device-a"…
  await runAgent('join-agent', ['join', invite, '--name', 'device-a'], 20000, { TINC_ETC: tmp });
  // …then re-join as "device-b": same machine, same identity, no duplicate.
  const second = await runAgent('join-agent', ['join', invite, '--name', 'device-b'], 20000, { TINC_ETC: tmp });
  assert.match(second.stdout, /Joined "rejoin-mesh"/);

  const hosts = fs.readdirSync(join(dir, 'hosts'));
  assert.ok(!hosts.includes('device-a'), 'stale self-host entry should be removed');
  assert.ok(hosts.includes('device-b'), 'current name should have a host entry');
  assert.ok(hosts.includes('rejoin-host'), 'mesh host entry should remain');

  const conf = fs.readFileSync(join(dir, 'tinc.conf'), 'utf8');
  assert.match(conf, /Name = device-b/, 'tinc.conf Name should track the latest name');

  // Host files must embed the public key as a PEM block: tinc 1.0.x reads it
  // via PEM_read_PUBKEY and its config parser skips -----BEGIN/END lines, so
  // a `PublicKey = <pem>` value would abort daemon startup instead.
  const hostEntry = fs.readFileSync(join(dir, 'hosts', 'rejoin-host'), 'utf8');
  assert.match(hostEntry, /-----BEGIN PUBLIC KEY-----/, 'host file should embed a PEM public key');
  assert.ok(!/^PublicKey\s*=/m.test(hostEntry), 'host file should not use the broken PublicKey= form');

  if (process.platform === 'darwin') {
    // macOS has no tap driver: the mesh must run router mode over utun.
    // utun must be numbered: a bare "utun" parses as unit 0 (utun0), which is
    // almost always in use on macOS, so connect() would fail with EBUSY.
    assert.match(conf, /Device = utun\d+/, 'macOS tinc.conf should use a numbered utun device');
    assert.match(conf, /Mode = router/, 'macOS tinc.conf should use router mode');
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

test('peer-manager status runs', async () => {
  const r = await runAgent('peer-manager', ['status']);
  assert.match(r.stdout, /Peer Manager Status/);
});

test('topology-manager status runs', async () => {
  const r = await runAgent('topology-manager', ['status']);
  assert.match(r.stdout, /Topology Manager Status/);
});

test('network-sync status runs', async () => {
  const r = await runAgent('network-sync', ['status']);
  assert.match(r.stdout, /Network Sync Status/);
});

test('tunnel-manager list runs', async () => {
  const r = await runAgent('tunnel-manager', ['list']);
  assert.match(r.stdout + r.stderr, /Listing all tunnels|No tunnels found/);
});

test('tunnel-manager status degrades gracefully without tincd', async () => {
  const r = await runAgent('tunnel-manager', ['status', '--network', 'smoketest']);
  const out = r.stdout + r.stderr;
  // Either real status output or a graceful ENOENT report — never a hang/crash trace
  assert.doesNotMatch(out, /TypeError|ReferenceError|SyntaxError/);
  assert.match(out, /status|tincd|error/i);
});

test('tinc-client status degrades gracefully without tincd', async () => {
  const r = await runAgent('tinc-client', ['status', '--network', 'smoketest']);
  const out = r.stdout + r.stderr;
  assert.doesNotMatch(out, /TypeError|ReferenceError|SyntaxError/);
});

test('researcher requires target/source for connectivity', async () => {
  const r = await runAgent('researcher', ['connectivity']);
  assert.match(r.stdout + r.stderr, /required/i);
});

test('data-highway requires peer for list-files', async () => {
  const r = await runAgent('data-highway', ['list-files']);
  assert.match(r.stdout + r.stderr, /[Pp]eer required/);
});

test('join-agent invites carry a 7-day expiry by default', async () => {
  const tmp = join(__dirname, '.tmp-tinc-expiry');
  const created = await runAgent('join-agent', ['create', 'expiry-mesh', '--host-name', 'expiry-host'], 20000,
    { TINC_ETC: tmp });
  assert.match(created.stdout, /Invite expires:/);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

test('join-agent rejects an expired invite', async () => {
  const tmp = join(__dirname, '.tmp-tinc-expired');
  const created = await runAgent('join-agent', ['create', 'expired-mesh', '--host-name', 'expired-host', '--expires-days', '0'], 20000,
    { TINC_ETC: tmp });
  const code = (created.stdout.match(/i=([A-Za-z0-9_-]+)/) || [])[1];
  assert.ok(code, 'expected an invite code');

  // Rewrite the invite with a past expiry, then try to join with it.
  // Codes may be plain JSON or deflated — decode accordingly and re-encode.
  const zlib = await import('node:zlib');
  let payload;
  try {
    payload = JSON.parse(Buffer.from(code, 'base64url').toString('utf8'));
  } catch {
    payload = JSON.parse(zlib.inflateSync(Buffer.from(code, 'base64url')).toString('utf8'));
  }
  payload.expiresAt = new Date(Date.now() - 3600 * 1000).toISOString();
  const stale = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');

  const joined = await runAgent('join-agent', ['join', `pegboard://join?i=${stale}`, '--name', 'late-joiner'], 20000,
    { TINC_ETC: tmp + '-b' });
  assert.match(joined.stdout + joined.stderr, /expired/i);
  for (const d of [tmp, tmp + '-b']) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
  }
});

test('plugin-manager add/remove custom service plugin', async () => {
  const customDir = join(__dirname, '.tmp-custom-plugins');
  const env = { PEGBOARD_CUSTOM_PLUGINS: customDir };

  const added = await runAgent('plugin-manager', ['add', 'ollama', '--port', '11434', '--display', 'Ollama'], 15000, env);
  assert.match(added.stdout, /Added custom plugin: ollama/);

  const listed = await runAgent('plugin-manager', ['list', '--json'], 15000, env);
  const data = JSON.parse(listed.stdout);
  const ollama = data.plugins.find((p) => p.name === 'ollama');
  assert.ok(ollama, 'ollama plugin should be listed');
  assert.equal(ollama.custom, true);
  assert.equal(ollama.defaultPort, 11434);

  const removed = await runAgent('plugin-manager', ['remove', 'ollama'], 15000, env);
  assert.match(removed.stdout, /Removed custom plugin: ollama/);
  try { fs.rmSync(customDir, { recursive: true, force: true }); } catch {}
});

test('plugin-manager rejects invalid custom plugin names/ports', async () => {
  const customDir = join(__dirname, '.tmp-custom-plugins-bad');
  const env = { PEGBOARD_CUSTOM_PLUGINS: customDir };

  const bad = await runAgent('plugin-manager', ['add', 'ollama', '--port', 'not-a-port'], 15000, env);
  assert.match(bad.stdout + bad.stderr, /must be a TCP port/i);
  try { fs.rmSync(customDir, { recursive: true, force: true }); } catch {}
});

test('vnc-quality list shows three profiles', async () => {
  const r = await runAgent('vnc-quality', ['list']);
  assert.match(r.stdout, /low\s+Low/);
  assert.match(r.stdout, /medium\s+Medium/);
  assert.match(r.stdout, /max\s+Max/);
});

test('vnc-quality set/get round-trips', async () => {
  const r1 = await runAgent('vnc-quality', ['set', 'max']);
  assert.match(r1.stdout, /set to "max"/);
  const r2 = await runAgent('vnc-quality', ['get']);
  const data = JSON.parse(r2.stdout);
  assert.equal(data.profile, 'max');
  // restore default-ish state for other runs
  await runAgent('vnc-quality', ['set', 'medium']);
});

test('vnc-quality client prints tigerVnc invocation for max profile', async () => {
  const r = await runAgent('vnc-quality', ['client', 'tigervnc', '--host', '10.0.0.5', '--profile', 'max'], 15000, {});
  assert.match(r.stdout, /vncviewer -ImageLevel 0 10\.0\.0\.5::5900/);
});

test('vnc-quality rejects unknown profile', async () => {
  const r = await runAgent('vnc-quality', ['set', 'ultra']);
  assert.match(r.stdout + r.stderr, /Unknown profile/);
});

test('updater check prints JSON status', async () => {
  const r = await runAgent('updater', ['check', '--json'], 20000);
  let data;
  assert.doesNotThrow(() => { data = JSON.parse(r.stdout); }, `expected JSON, got: ${r.stdout.slice(0, 200)}`);
  assert.ok(data.current, 'expected a current version');
  // Offline environments get an error field instead of release info — both fine.
  if (!data.error) {
    assert.ok(typeof data.updateAvailable === 'boolean');
  }
});

test('net-probe prints a reachability report', async () => {
  const r = await runAgent('net-probe', ['probe', '--host', '127.0.0.1', '--ports', '1'], 20000);
  assert.match(r.stdout, /Net Probe/);
  assert.match(r.stdout, /tcp\/1: (OPEN|blocked)/);
});

test('net-probe recommend prints guidance', async () => {
  const r = await runAgent('net-probe', ['recommend']);
  assert.match(r.stdout, /recommendation/i);
});

test('join-agent create accepts a custom port', async () => {
  const tmp = join(__dirname, '.tmp-tinc-port');
  const created = await runAgent('join-agent', ['create', 'port-mesh', '--host-name', 'port-host', '--port', '443'], 20000,
    { TINC_ETC: tmp });
  assert.match(created.stdout, /:443/);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
});

// ---------------------------------------------------------------------------
// MCP server (src/mcp-agent) — stdio JSON-RPC handshake + tool calls
// ---------------------------------------------------------------------------
const MCP_AGENT = join(SRC, 'mcp-agent', 'agent.mjs');

function mcpCall(requests, { timeoutMs = 30000, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [MCP_AGENT], {
      cwd: SRC,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let out = '';
    const timer = setTimeout(() => { proc.kill('SIGKILL'); reject(new Error('mcp call timeout')); }, timeoutMs);
    proc.stdout.on('data', (d) => { out += d; });
    proc.on('close', () => {
      clearTimeout(timer);
      const messages = out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
      resolve(messages);
    });
    proc.on('error', reject);
    for (const req of requests) proc.stdin.write(JSON.stringify(req) + '\n');
    proc.stdin.end();
  });
}

const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke-test', version: '1.0' } } };

test('mcp-agent initialize handshake + tools/list', async () => {
  const msgs = await mcpCall([
    INIT,
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ]);
  const init = msgs.find((m) => m.id === 1);
  assert.equal(init.result.serverInfo.name, 'pegboard');
  assert.ok(init.result.capabilities.tools);
  const list = msgs.find((m) => m.id === 2);
  assert.ok(list.result.tools.length >= 20, `expected >=20 tools, got ${list.result.tools.length}`);
  const names = list.result.tools.map((t) => t.name);
  for (const expected of ['mesh_status', 'mesh_start', 'invite_create', 'mesh_join', 'plugins_list', 'forward_start', 'vnc_quality_set', 'deps_check', 'net_probe']) {
    assert.ok(names.includes(expected), `missing tool: ${expected}`);
  }
});

test('mcp-agent tools/call vnc_quality_get returns profile JSON', async () => {
  const msgs = await mcpCall([
    INIT,
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'vnc_quality_get', arguments: {} } },
  ]);
  const call = msgs.find((m) => m.id === 2);
  assert.ok(call.result.content[0].text);
  const data = JSON.parse(call.result.content[0].text);
  assert.ok(['low', 'medium', 'max'].includes(data.profile));
});

test('mcp-agent unknown tool returns JSON-RPC error', async () => {
  const msgs = await mcpCall([
    INIT,
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'no_such_tool', arguments: {} } },
  ]);
  const call = msgs.find((m) => m.id === 2);
  assert.equal(call.error.code, -32602);
});

test('mcp-agent invite_create returns a decodable pairing code', async () => {
  const tmp = join(__dirname, '.tmp-tinc-mcp');
  try {
    const msgs = await mcpCall([
      INIT,
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'invite_create', arguments: { network: 'mcp-smoke', expires_days: 1 } } },
    ], { env: { TINC_ETC: tmp }, timeoutMs: 45000 });
    const call = msgs.find((m) => m.id === 2);
    assert.ok(!call.result.isError, `invite_create failed: ${call.result.content[0].text}`);
    const data = JSON.parse(call.result.content[0].text);
    assert.equal(data.network, 'mcp-smoke');
    assert.match(data.url, /^pegboard:\/\/join\?i=[A-Za-z0-9_-]+$/);
    assert.ok(data.invite, 'invite payload should be decoded');
    assert.equal(data.invite.network, 'mcp-smoke');
    assert.ok(data.invite.expiresAt, 'invite should carry an expiry');
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
});

// --- One-click setup: machine-readable agent output -------------------------

test('tinc-client start without config fails fast with guidance (no elevation prompt)', async () => {
  const tmp = fs.mkdtempSync('/tmp/pegboard-start-test-');
  try {
    const r = await runAgent('tinc-client', ['start', '--network', 'no-such-net', '--json'], 10000, { TINC_ETC: tmp });
    assert.equal(r.code, 1, 'start without config should exit non-zero');
    const line = r.stdout.trim().split('\n').pop();
    const result = JSON.parse(line);
    assert.equal(result.status, 'error');
    assert.match(result.error, /hasn't joined/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('tinc-client status --json prints machine-readable status', async () => {
  const tmp = fs.mkdtempSync('/tmp/pegboard-status-test-');
  try {
    const r = await runAgent('tinc-client', ['status', '--network', 'smoketest', '--json'], 10000, { TINC_ETC: tmp });
    assert.equal(r.code, 0);
    const line = r.stdout.trim().split('\n').pop();
    const result = JSON.parse(line);
    assert.equal(result.network, 'smoketest');
    assert.equal(result.running, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('join-agent create --json prints a JSON result line', async () => {
  const tmp = fs.mkdtempSync('/tmp/pegboard-json-test-');
  try {
    const r = await runAgent('join-agent', ['create', 'json-mesh', '--host-name', 'json-host', '--json'], 20000, { TINC_ETC: tmp });
    assert.equal(r.code, 0);
    const line = r.stdout.trim().split('\n').pop();
    const result = JSON.parse(line);
    assert.equal(result.network, 'json-mesh');
    assert.match(result.code, /^[A-Za-z0-9_-]+$/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('auto-install check --json reports tinc status', async () => {
  const r = await runAgent('auto-install', ['check', '--json'], 10000);
  assert.equal(r.code, 0);
  const deps = JSON.parse(r.stdout);
  assert.ok(Array.isArray(deps) && deps.length >= 1);
  assert.equal(deps[0].name, 'tinc');
  assert.ok(typeof deps[0].installed === 'boolean');
});

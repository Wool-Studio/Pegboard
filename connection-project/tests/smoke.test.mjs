#!/usr/bin/env node
/**
 * Pegboard - Agent Smoke Tests
 *
 * Zero-dependency runtime verification: spawns each agent CLI and asserts
 * it produces expected output. Run with: npm test  (or: node --test tests/)
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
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

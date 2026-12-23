#!/usr/bin/env node
/**
 * Join Agent — "join a group chat" style mesh onboarding.
 *
 * Instead of hand-editing tinc configs, nodes join with a short-lived invite:
 *
 *   Host (creates the group):  pegboard join create <group> [--host-name X]
 *   Guest (joins):             pegboard join <invite-code-or-url> [--name X]
 *
 * The invite is a base64url payload containing: network name, host tinc public
 * key, host LAN address + port. Joining writes the peer's host file into the
 * local tinc config dir and (when run as root / with sudo) starts tincd.
 *
 * Zero dependencies. Works on macOS and Linux.
 */

import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { renderQrTerminal } from '../vendor/qr.mjs';
import zlib from 'zlib';

// GUI apps launch with a minimal PATH; make sure Homebrew locations (tincd
// lives in <prefix>/sbin) are visible no matter how we were started.
process.env.PATH = [
  process.env.PATH || '',
  '/opt/homebrew/bin', '/opt/homebrew/sbin',
  '/usr/local/bin', '/usr/local/sbin', '/sbin',
  `${os.homedir()}/.local/bin`,
].join(':');

const DEFAULT_NETWORK = process.env.MESH_NETWORK || 'pegboard';
const TINC_PORT = parseInt(process.env.MESH_PORT || '655', 10);
const DEFAULT_INVITE_TTL_DAYS = 7;
// Where tinc keeps per-network config. On macOS brew installs to /usr/local/etc or
// /opt/homebrew/etc; we prefer an explicit override, then the standard paths.
function tincEtcRoot() {
  if (process.env.TINC_ETC) return process.env.TINC_ETC;
  const candidates = [
    '/etc/tinc',
    '/usr/local/etc/tinc',
    '/opt/homebrew/etc/tinc'
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch {}
  }
  // Fall back to user-writable location so non-root testing works.
  const local = path.join(os.homedir(), '.config', 'tinc');
  fs.mkdirSync(local, { recursive: true });
  return local;
}

function networkDir(network) {
  return path.join(tincEtcRoot(), network);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function run(cmd, args = [], opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, stdout: out.trim(), stderr: err.trim() }));
    p.on('error', (e) => resolve({ code: -1, stdout: '', stderr: e.message }));
  });
}

function localIPv4s() {
  const out = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  return out;
}

function hostname() {
  return os.hostname().split('.')[0].toLowerCase();
}

// Resolve tincd's absolute path: sudo looks commands up in root's secure_path,
// which usually lacks /opt/homebrew/sbin, so "sudo tincd" alone can fail with
// "command not found" even when tinc is installed.
function findTincd() {
  for (const d of process.env.PATH.split(':')) {
    const p = path.join(d, 'tincd');
    try { if (fs.existsSync(p)) return p; } catch { /* keep looking */ }
  }
  return 'tincd';
}

// Base tinc.conf lines. macOS has no tap driver, so switch mode is impossible
// there: the mesh runs in router mode over a utun interface (created via the
// system control socket, which needs root — the tunnel manager elevates for
// that). Linux keeps the classic tun0/switch setup.
// Note: utun must be numbered. tinc parses a bare "Device = utun" as unit 0,
// i.e. utun0 — which is nearly always taken on macOS (system services, VPN
// apps), so connect() fails with EBUSY ("Resource busy"). utun9 is free by
// default and leaves room for the system's own interfaces.
function baseConfLines(nodeName, port) {
  if (process.platform === 'darwin') {
    return [
      `Name = ${nodeName}`,
      `AddressFamily = ipv4`,
      `Device = utun9`,
      `Port = ${port}`,
      `Mode = router`,
    ];
  }
  return [
    `Name = ${nodeName}`,
    `AddressFamily = ipv4`,
    `Interface = tun0`,
    `Port = ${port}`,
    `Mode = switch`,
  ];
}

// Host-file lines. tinc reads a host file's embedded PEM block directly
// (PEM_read_PUBKEY) and its config parser skips -----BEGIN/-----END lines;
// a `PublicKey = <pem>` value would break the line-based parser instead.
function hostFileLines(address, port, pubKey) {
  return [
    `Address = ${address}`,
    `Port = ${port}`,
    pubKey ? pubKey.trim() : '# PublicKey pending',
    '',
  ];
}

// tinc key handling: prefer tinc's own keygen, fall back to openssl.
async function ensureKey(networkDirPath, nodeName) {
  const keyPath = path.join(networkDirPath, 'rsa_key.priv');
  if (fs.existsSync(keyPath)) return keyPath;

  // Identity is the key, not the name: reuse any private key already present
  // so re-joining with a different name doesn't mint a second identity.
  try {
    const existing = fs.readdirSync(networkDirPath).find((f) => f.endsWith('.key'));
    if (existing) return path.join(networkDirPath, existing);
  } catch { /* dir doesn't exist yet */ }

  fs.mkdirSync(networkDirPath, { recursive: true });

  // Let tinc generate its own key (ed25519 on tinc 1.1+, RSA on 1.0.x).
  // -c points tinc at this network's config dir so the key lands there;
  // tinc auto-loads rsa_key.priv / ed25519_key.priv by those exact names.
  let r = await run('tincd', ['-c', networkDirPath, '--generate-keys']);
  const edPriv = path.join(networkDirPath, 'ed25519_key.priv');
  if (r.code === 0 && (fs.existsSync(keyPath) || fs.existsSync(edPriv))) {
    return fs.existsSync(keyPath) ? keyPath : edPriv;
  }

  // Fallback: openssl RSA, written under the name tinc actually reads
  // (tinc's PEM_read_PrivateKey accepts any PEM private-key format).
  r = await run('openssl', ['genrsa', '-out', keyPath, '4096']);
  if (r.code !== 0) {
    throw new Error(`Could not generate keys: ${r.stderr || 'no key generator available'}`);
  }
  fs.chmodSync(keyPath, 0o600);
  return keyPath;
}

async function readPublicKey(networkDirPath) {
  // tinc stores the public half alongside; try common locations.
  const candidates = [
    path.join(networkDirPath, 'rsa_key.pub'),
    path.join(networkDirPath, 'ed25519_public_key')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return fs.readFileSync(c, 'utf8').trim();
  }
  // Derive the public half from any private key present (tinc's rsa_key.priv
  // from `tincd --generate-keys`, or a legacy <name>.key).
  let files = [];
  try { files = fs.readdirSync(networkDirPath); } catch {}
  const privCandidates = ['rsa_key.priv', ...files.filter((f) => f.endsWith('.key'))];
  for (const f of privCandidates) {
    const r = await run('openssl', ['rsa', '-in', path.join(networkDirPath, f), '-pubout']);
    if (r.code === 0 && r.stdout.includes('BEGIN PUBLIC KEY')) return r.stdout.trim();
  }
  return null;
}

// ---------------------------------------------------------------------------
// Invite encoding
// ---------------------------------------------------------------------------

function encodeInvite(payload) {
  const json = JSON.stringify(payload);
  const raw = Buffer.from(json, 'utf8').toString('base64url');
  // Keep the QR small: if deflating helps (it does once a PEM key is in the
  // payload), ship the compressed form. decodeInvite falls back to plain JSON.
  const deflated = Buffer.from(zlib.deflateSync(Buffer.from(json, 'utf8'), { level: 9 })).toString('base64url');
  return deflated.length < raw.length ? deflated : raw;
}

function decodeInvite(code) {
  // Accept raw code or a join URL like pegboard://join?i=<code>
  let c = code.trim();
  const m = c.match(/[?&]i=([^&\s]+)/);
  if (m) c = m[1];
  let payload;
  try {
    payload = JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
  } catch {
    // Not plain JSON — try the deflated v2 encoding.
    try {
      payload = JSON.parse(zlib.inflateSync(Buffer.from(c, 'base64url')).toString('utf8'));
    } catch {
      throw new Error('Invalid invite code');
    }
  }

  // Issue #2: invites expire (default 7 days) so leaked codes stop working.
  if (payload.expiresAt) {
    const expiresAt = new Date(payload.expiresAt).getTime();
    if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
      throw new Error('Invite expired — ask the host for a new one');
    }
  }
  return payload;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function cmdCreate(groupName, opts = {}) {
  const network = groupName || DEFAULT_NETWORK;
  const nodeName = opts['host-name'] || hostname();
  const dir = networkDir(network);
  // Allow overriding the mesh port (e.g. 443 when 655 is blocked by a firewall).
  const port = parseInt(opts.port || process.env.MESH_PORT || '655', 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('✗ --port must be a TCP port between 1 and 65535');
    process.exit(1);
  }

  console.log(`=== Creating mesh group "${network}" ===`);

  // 1. Ensure tinc config dir + keys
  await ensureKey(dir, nodeName);
  const pubKey = await readPublicKey(dir);

  // 2. Write base tinc.conf for this node
  const confPath = path.join(dir, 'tinc.conf');
  if (!fs.existsSync(confPath)) {
    fs.writeFileSync(confPath, baseConfLines(nodeName, port).join('\n') + '\n');
  }

  // 3. Write our own host file
  const hostsDir = path.join(dir, 'hosts');
  fs.mkdirSync(hostsDir, { recursive: true });
  const lanIp = localIPv4s()[0] || '127.0.0.1';
  fs.writeFileSync(path.join(hostsDir, nodeName), hostFileLines(lanIp, port, pubKey).join('\n'));

  // 4. Build the invite for others to join (expires after TTL days)
  const ttlDays = opts['expires-days'] !== undefined
    ? Math.max(0, parseInt(opts['expires-days'], 10) || 0)
    : DEFAULT_INVITE_TTL_DAYS;
  const payload = {
    v: 1,
    network,
    hostName: nodeName,
    publicKey: pubKey,          // may be null until keys exist; joiner will still get config
    address: lanIp,
    port,
    createdAt: new Date().toISOString(),
    expiresAt: ttlDays > 0
      ? new Date(Date.now() + ttlDays * 86400 * 1000).toISOString()
      : null
  };
  const code = encodeInvite(payload);

  console.log('');
  console.log(`Group "${network}" is ready.`);
  console.log(`This node: ${nodeName} @ ${lanIp}:${port}`);
  if (payload.expiresAt) {
    console.log(`Invite expires: ${payload.expiresAt} (${ttlDays} day${ttlDays === 1 ? '' : 's'})`);
  } else {
    console.log('Invite expiry: disabled (--expires-days 0)');
  }
  console.log('');
  console.log('Share this invite so others can join (like a group-chat link):');
  console.log('');
  console.log(`  pegboard://join?i=${code}`);
  console.log('');
  console.log('Or the raw code:');
  console.log(`  ${code}`);
  console.log('');
  const showQr = opts.qr || process.stdout.isTTY;
  if (showQr) {
    try {
      console.log('Scan to join:');
      console.log('');
      for (const line of renderQrTerminal(`pegboard://join?i=${code}`)) {
        console.log('  ' + line);
      }
      console.log('');
    } catch (e) {
      console.log(`(QR rendering failed: ${e.message})`);
    }
  }
  console.log('On this machine, start the mesh with:');
  console.log(`  sudo ${findTincd()} -n ${network} -c ${dir}   (or: pegboard daemon start --network ${network})`);

  return { network, nodeName, code };
}

async function cmdJoin(inviteCode, opts = {}) {
  if (!inviteCode) {
    console.error('Usage: join <invite-code-or-url> [--name X]');
    process.exit(1);
  }

  let payload;
  try {
    payload = decodeInvite(inviteCode);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  }

  const network = payload.network || DEFAULT_NETWORK;
  const nodeName = opts.name || hostname();
  const dir = networkDir(network);

  console.log(`=== Joining mesh group "${network}" ===`);
  console.log(`Host: ${payload.hostName} @ ${payload.address}:${payload.port}`);
  console.log('');

  // 1. Ensure our own keys + config dir
  await ensureKey(dir, nodeName);
  const myPub = await readPublicKey(dir);

  // 2. Write tinc.conf if missing; keep Name in sync with the current name so
  //    the mesh shows the right label after a rename/re-join.
  const confPath = path.join(dir, 'tinc.conf');
  if (!fs.existsSync(confPath)) {
    fs.writeFileSync(confPath, baseConfLines(nodeName, TINC_PORT).join('\n') + '\n');
  } else {
    try {
      const lines = fs.readFileSync(confPath, 'utf8').split('\n');
      const wanted = `Name = ${nodeName}`;
      const idx = lines.findIndex((l) => /^Name\s*=/.test(l));
      if (idx >= 0) {
        if (lines[idx].trim() !== wanted) { lines[idx] = wanted; fs.writeFileSync(confPath, lines.join('\n')); }
      } else {
        lines.unshift(wanted);
        fs.writeFileSync(confPath, lines.join('\n'));
      }
    } catch { /* keep the existing config as-is */ }
  }

  // 3. Write the host's file so we know how to reach it
  const hostsDir = path.join(dir, 'hosts');
  fs.mkdirSync(hostsDir, { recursive: true });
  fs.writeFileSync(
    path.join(hostsDir, payload.hostName),
    hostFileLines(payload.address, payload.port || TINC_PORT, payload.publicKey).join('\n')
  );

  // 4. Write our own host file (so the network can reach us back)
  const lanIp = localIPv4s()[0] || '127.0.0.1';
  fs.writeFileSync(path.join(hostsDir, nodeName), hostFileLines(lanIp, TINC_PORT, myPub).join('\n'));

  // 4b. Drop stale self-entries: same public key under a different file name.
  //     Re-joining with a changed name used to leave phantom duplicate devices
  //     in the mesh (identity is the key, not the file name).
  if (myPub) {
    try {
      for (const f of fs.readdirSync(hostsDir)) {
        if (f === nodeName || f === payload.hostName) continue;
        let content = '';
        try { content = fs.readFileSync(path.join(hostsDir, f), 'utf8'); } catch { continue; }
        if (content.includes(myPub)) fs.unlinkSync(path.join(hostsDir, f));
      }
    } catch { /* best effort */ }
  }

  console.log(`✓ Joined "${network}" as ${nodeName} (${lanIp})`);
  console.log(`✓ Wrote peer config for host "${payload.hostName}" into ${dir}/hosts/`);
  console.log('');
  console.log('To connect now:');
  console.log(`  sudo ${findTincd()} -n ${network} -c ${dir}`);
  console.log('Or let the tunnel-manager agent bring it up.');

  return { network, nodeName, host: payload.hostName };
}

async function cmdStatus(network) {
  const net = network || DEFAULT_NETWORK;
  const dir = networkDir(net);
  console.log(`=== Mesh status: ${net} ===`);
  console.log(`Config dir: ${dir} (${fs.existsSync(dir) ? 'exists' : 'not set up'})`);

  if (fs.existsSync(dir)) {
    const hostsDir = path.join(dir, 'hosts');
    if (fs.existsSync(hostsDir)) {
      const peers = fs.readdirSync(hostsDir).filter((f) => !f.startsWith('.'));
      console.log(`Known peers: ${peers.length ? peers.join(', ') : '(none yet)'}`);
    }
  }

  // Is tincd running?
  const r = await run('pgrep', ['-f', `tincd.*${net}`]);
  console.log(`Daemon: ${r.code === 0 ? 'running' : 'not running'}`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function parseArgs(args) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2);
      // boolean flag or value?
      const next = args[i + 1];
      if (next && !next.startsWith('--')) { opts[key] = next; i++; }
      else opts[key] = true;
    } else positional.push(args[i]);
  }
  return { opts, positional };
}

async function main() {
  const { opts, positional } = parseArgs(process.argv.slice(2));
  const command = positional[0];

  let result = null;
  switch (command) {
    case 'create':
      result = await cmdCreate(positional[1], opts);
      break;
    case 'join':
      result = await cmdJoin(positional[1], opts);
      break;
    case 'status':
      await cmdStatus(opts.network || positional[1]);
      break;
    default:
      console.log('Usage: join <command> [args]');
      console.log('');
      console.log('Commands:');
      console.log('  create <group> [--host-name X]   Create a group and print a join invite');
      console.log('                                    [--expires-days N (default 7, 0=never)] [--qr]');
      console.log('  join <code-or-url> [--name X]    Join a group with an invite code');
      console.log('  status [--network X]             Show mesh + daemon status');
      console.log('');
      console.log('Example:');
      console.log('  pegboard join create my-mesh        # prints pegboard://join?i=... + QR (expires in 7 days)');
      console.log('  pegboard join "pegboard://join?i=..." --name laptop');
  }

  // Machine-readable output for the GUI server (one JSON line at the end).
  if (opts.json && result) console.log(JSON.stringify(result));
}

// Only run the CLI when executed directly (not when imported by the GUI server).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[join] Fatal:', err.message);
    process.exit(1);
  });
}

export { cmdCreate, cmdJoin, encodeInvite, decodeInvite };

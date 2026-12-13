#!/usr/bin/env node
/**
 * Network Sync Agent
 *
 * Basic file synchronization between tinc peers. Files are staged in a local
 * outbox/inbox under config/sync/. When a tunnel to the peer is up, transfers
 * happen over scp via the tinc interface; otherwise files stay staged and are
 * reported as pending.
 */

import { spawn } from 'child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, copyFileSync, unlinkSync } from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join, resolve, basename } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const CONFIG_DIR = resolve(__dirname, '..', 'config');
const SYNC_DIR = join(CONFIG_DIR, 'sync');
const OUTBOX_DIR = join(SYNC_DIR, 'outbox');
const INBOX_DIR = join(SYNC_DIR, 'inbox');
const MANIFEST_PATH = join(SYNC_DIR, 'manifest.json');

function parseArgs(args) {
  const result = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2);
      result[key] = args[i + 1];
      i++;
    } else if (!result.command) {
      result.command = args[i];
    } else if (!result.file) {
      result.file = args[i];
    }
  }
  return result;
}

function loadManifest() {
  if (!existsSync(MANIFEST_PATH)) {
    return { entries: [] };
  }
  try {
    return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  } catch {
    return { entries: [] };
  }
}

function saveManifest(manifest) {
  mkdirSync(SYNC_DIR, { recursive: true });
  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
}

function ensureDirs() {
  mkdirSync(OUTBOX_DIR, { recursive: true });
  mkdirSync(INBOX_DIR, { recursive: true });
}

/**
 * Stage a local file for push to a peer.
 */
async function pushFile(filePath, peerName) {
  if (!existsSync(filePath)) {
    console.error(`[NetworkSync] File not found: ${filePath}`);
    return { success: false, error: 'file_not_found' };
  }

  ensureDirs();
  const dest = join(OUTBOX_DIR, `${peerName}__${basename(filePath)}`);
  copyFileSync(filePath, dest);

  const manifest = loadManifest();
  manifest.entries.push({
    file: basename(filePath),
    peer: peerName,
    direction: 'out',
    stagedAt: new Date().toISOString(),
    status: 'pending'
  });
  saveManifest(manifest);

  console.log(`[NetworkSync] Staged ${basename(filePath)} for peer ${peerName}`);
  const transferred = await tryTransfer(dest, peerName, 'out');
  return { success: true, staged: dest, transferred };
}

/**
 * Attempt scp transfer over the tinc link; graceful when no tunnel exists.
 */
function tryTransfer(localPath, peerName, direction) {
  return new Promise((resolve) => {
    const remotePath = `/tmp/${basename(localPath)}`;
    const args = direction === 'out'
      ? [localPath, `${peerName}:${remotePath}`]
      : [`${peerName}:${remotePath}`, localPath];

    const scp = spawn('scp', ['-o', 'ConnectTimeout=5', '-o', 'BatchMode=yes', ...args]);

    scp.on('close', (code) => {
      if (code === 0) {
        console.log(`[NetworkSync] ✓ Transferred to ${peerName}`);
        resolve(true);
      } else {
        console.log(`[NetworkSync] Transfer pending — no tunnel to ${peerName} yet`);
        resolve(false);
      }
    });

    scp.on('error', () => {
      console.log(`[NetworkSync] scp unavailable — file staged locally for ${peerName}`);
      resolve(false);
    });
  });
}

/**
 * List pending and completed sync entries.
 */
async function listSync() {
  const manifest = loadManifest();
  console.log('[NetworkSync] Sync manifest:');
  if (manifest.entries.length === 0) {
    console.log('  (empty — no files staged)');
    return { entries: [] };
  }
  for (const e of manifest.entries) {
    console.log(`  [${e.status}] ${e.direction} ${e.file} -> ${e.peer} (${e.stagedAt})`);
  }
  return manifest;
}

/**
 * Show sync agent status.
 */
async function showStatus() {
  ensureDirs();
  const manifest = loadManifest();
  const pending = manifest.entries.filter(e => e.status === 'pending').length;
  const done = manifest.entries.filter(e => e.status === 'completed').length;

  console.log('=== Network Sync Status ===');
  console.log(`Time: ${new Date().toISOString()}`);
  console.log(`Sync dir: ${SYNC_DIR}`);
  console.log(`Outbox files: ${readdirSync(OUTBOX_DIR).length}`);
  console.log(`Inbox files: ${readdirSync(INBOX_DIR).length}`);
  console.log(`Pending transfers: ${pending}`);
  console.log(`Completed transfers: ${done}`);

  return { syncDir: SYNC_DIR, pending, completed: done };
}

async function main() {
  const args = process.argv.slice(2);
  const options = parseArgs(args);

  switch (options.command) {
    case 'push':
      if (!options.file || !options.peer) {
        console.error('[NetworkSync] Usage: push <file> --peer <name>');
        process.exit(1);
      }
      return show(await pushFile(options.file, options.peer));

    case 'list':
      return show(await listSync());

    case 'status':
      return show(await showStatus());

    default:
      console.log('Usage: pegboard <command> [options]');
      console.log('Commands: push, list, status');
      console.log('');
      console.log('  push <file> --peer <name>   Stage a file for transfer to a peer');
      console.log('  list                        Show sync manifest');
      console.log('  status                      Show sync agent status');
      return null;
  }
}

function show(result) {
  if (result !== null && result !== undefined && typeof result === 'object') {
    console.log(JSON.stringify(result, null, 2));
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error('[NetworkSync] Fatal error:', err);
    process.exit(1);
  });
}

export { pushFile, listSync, showStatus };

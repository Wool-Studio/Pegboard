#!/usr/bin/env node
/**
 * VNC Quality profiles — issue #3.
 *
 * VNC image quality is negotiated in the RFB protocol between the client and
 * server, so a TCP forwarder can't change it directly. What Pegboard *can* do
 * is manage quality profiles and hand the right client settings to whatever
 * viewer the user runs (TigerVNC, macOS Screen Sharing, noVNC, ...).
 *
 * Profiles:
 *   low    — ~30 fps target, heavy compression (ImageLevel 2 / quality 2)
 *   medium — ~60 fps target, balanced   (ImageLevel 1 / quality 5)
 *   max    — device-maximum, no throttling (ImageLevel 0 / quality 9)
 *
 * Commands:
 *   pegboard vnc-quality list
 *   pegboard vnc-quality get
 *   pegboard vnc-quality set <low|medium|max>
 *   pegboard vnc-quality client <tigerVnc|novnc|screen-sharing> [--host H]
 *       Print the exact client invocation for the current profile.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const QUALITY_FILE = path.join(ROOT, 'config', 'vnc-quality.json');

const PROFILES = {
  low: {
    label: 'Low (~30 fps)',
    fps: 30,
    description: 'Heavy compression, best for slow links or battery saving.',
    tigerVnc: { imageLevel: 2, encodings: 'tight,hextile,raw', jpegQuality: 4 },
    novnc: { compression: 6, quality: 2 },
    screenSharing: { quality: 'low' },
  },
  medium: {
    label: 'Medium (~60 fps)',
    fps: 60,
    description: 'Balanced compression and framerate for everyday use.',
    tigerVnc: { imageLevel: 1, encodings: 'tight,zeep,rle,hextile,raw', jpegQuality: 6 },
    novnc: { compression: 4, quality: 5 },
    screenSharing: { quality: 'medium' },
  },
  max: {
    label: 'Max (device maximum)',
    fps: null,
    description: 'No throttling or compression caps — as much as the device allows.',
    tigerVnc: { imageLevel: 0, encodings: 'copyq,tight,zeep,hextile,raw', jpegQuality: 9 },
    novnc: { compression: 0, quality: 9 },
    screenSharing: { quality: 'high' },
  },
};

function loadQuality() {
  try {
    const state = JSON.parse(fs.readFileSync(QUALITY_FILE, 'utf8'));
    if (PROFILES[state.profile]) return state;
  } catch {}
  return { profile: 'medium' };
}

function saveQuality(state) {
  fs.mkdirSync(path.dirname(QUALITY_FILE), { recursive: true });
  fs.writeFileSync(QUALITY_FILE, JSON.stringify(state, null, 2) + '\n');
}

function currentProfile() {
  return loadQuality().profile;
}

function cmdList() {
  const current = currentProfile();
  console.log('=== VNC Quality Profiles ===');
  for (const [name, p] of Object.entries(PROFILES)) {
    const marker = name === current ? ' (current)' : '';
    console.log(`${name.padEnd(7)} ${p.label}${marker}`);
    console.log(`        ${p.description}`);
  }
}

function cmdGet() {
  const profile = currentProfile();
  const p = PROFILES[profile];
  console.log(JSON.stringify({ profile, ...p }, null, 2));
}

function cmdSet(name) {
  if (!PROFILES[name]) {
    console.error(`✗ Unknown profile: ${name} (choose: ${Object.keys(PROFILES).join(', ')})`);
    process.exit(1);
  }
  saveQuality({ profile: name, updatedAt: new Date().toISOString() });
  console.log(`✓ VNC quality set to "${name}" — ${PROFILES[name].label}`);
  console.log(`  ${PROFILES[name].description}`);
}

function cmdClient(client, opts) {
  const profile = opts.profile || currentProfile();
  const p = PROFILES[profile];
  if (!p) {
    console.error(`✗ Unknown profile: ${profile}`);
    process.exit(1);
  }
  const host = opts.host || '<peer-tinc-ip>';
  const port = opts.port || 5900;

  switch (client) {
    case 'tigervnc':
    case 'tiger': {
      const t = p.tigerVnc;
      // TigerVNC viewer: -ImageLevel 0..2, plus encoding hints via -Encoding.
      console.log(`vncviewer -ImageLevel ${t.imageLevel} ${host}::${port}`);
      console.log('');
      console.log('# With explicit encoding order:');
      console.log(`vncviewer -ImageLevel ${t.imageLevel} -Encoding ${t.encodings} ${host}::${port}`);
      break;
    }
    case 'novnc': {
      const n = p.novnc;
      console.log(`noVNC settings for profile "${profile}":`);
      console.log(JSON.stringify({
        host, port,
        compressLevel: n.compression,
        quality: n.quality,
        // 0 = adaptive; otherwise a fixed target framerate hint
        drawBandwidth: n.compression === 0 ? 0 : undefined,
      }, null, 2));
      console.log('');
      console.log('# In noVNC connect():');
      console.log(`RFB.connect(url, { compressLevel: ${n.compression}, quality: ${n.quality} })`);
      break;
    }
    case 'screen-sharing':
    case 'mac': {
      console.log(`macOS Screen Sharing (profile "${profile}"):`);
      console.log(`open vnc://${host}:${port}`);
      console.log('');
      console.log(`# Quality hint: ${p.screenSharing.quality} (set in Screen Sharing > View > Adaptive Quality)`);
      break;
    }
    default:
      console.error('✗ Unknown client (choose: tigervnc, novnc, screen-sharing)');
      process.exit(1);
  }
}

function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  const opts = {};
  const positional = [];
  for (let i = 1; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('--')) { opts[key] = next; i++; }
      else opts[key] = true;
    } else positional.push(args[i]);
  }

  switch (command) {
    case 'list': return cmdList();
    case 'get': return cmdGet();
    case 'set':
      if (!positional[0]) { console.error('Usage: set <low|medium|max>'); process.exit(1); }
      return cmdSet(positional[0]);
    case 'client':
      return cmdClient(positional[0], opts);
    default:
      console.log('Usage: pegboard vnc-quality <command>');
      console.log('');
      console.log('Commands:');
      console.log('  list                                  Show quality profiles');
      console.log('  get                                   Current profile as JSON');
      console.log('  set <low|medium|max>                  Set the quality profile');
      console.log('  client <tigervnc|novnc|screen-sharing> [--host H] [--port N]');
      console.log('                                        Print client invocation for current profile');
  }
}

main();

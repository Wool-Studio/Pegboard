#!/usr/bin/env node
/**
 * Updater — keeps the desktop app from going out of date.
 *
 * Checks the GitHub Releases API for a newer version of Pegboard and,
 * on request, downloads the new DMG and opens it for installation.
 *
 * Commands:
 *   pegboard update check [--json]   Compare installed vs latest version
 *   pegboard update update           Download + open the latest DMG
 *   pegboard update run              Alias for update
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const REPO = process.env.PEGBOARD_REPO || 'Wool-Studio/Pegboard';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;

function currentVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}

function isNewer(candidate, current) {
  const a = String(candidate).replace(/^v/, '').split('.').map(Number);
  const b = String(current).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return false;
}

async function fetchLatest() {
  const res = await fetch(API, {
    headers: { 'accept': 'application/vnd.github+json', 'user-agent': 'pegboard-updater' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`GitHub API returned ${res.status}`);
  return res.json();
}

function findDmgAsset(release) {
  return (release.assets || []).find((a) => /\.dmg$/i.test(a.name || a.browser_download_url)) || null;
}

async function cmdCheck(json) {
  const current = currentVersion();
  try {
    const release = await fetchLatest();
    const latest = (release.tag_name || '').replace(/^v/, '') || release.name;
    const updateAvailable = isNewer(latest, current);
    const result = {
      current,
      latest,
      updateAvailable,
      releaseUrl: release.html_url,
      asset: findDmgAsset(release)?.browser_download_url || null,
      checkedAt: new Date().toISOString(),
    };
    if (json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (updateAvailable) {
      console.log(`Update available: ${current} → ${latest}`);
      console.log(`  ${release.html_url}`);
      console.log('Install with: pegboard update update');
    } else {
      console.log(`Up to date (v${current}).`);
    }
  } catch (e) {
    if (json) {
      console.log(JSON.stringify({ current, error: String(e.message || e), checkedAt: new Date().toISOString() }, null, 2));
      process.exit(1);
    }
    console.error(`✗ Could not check for updates: ${e.message}`);
    process.exit(1);
  }
}

function openPath(p) {
  spawn('open', [p], { detached: true, stdio: 'ignore' }).unref();
}

async function cmdUpdate() {
  console.log('Checking for updates…');
  let release;
  try {
    release = await fetchLatest();
  } catch (e) {
    console.error(`✗ Could not reach GitHub: ${e.message}`);
    process.exit(1);
  }
  const current = currentVersion();
  const latest = (release.tag_name || '').replace(/^v/, '');
  if (!isNewer(latest, current)) {
    console.log(`Already up to date (v${current}).`);
    return;
  }
  const asset = findDmgAsset(release);
  if (!asset) {
    console.error('✗ No .dmg asset on the latest release.');
    console.error(`  Open manually: ${release.html_url}`);
    openPath(release.html_url);
    process.exit(1);
  }

  const dest = path.join(os.homedir(), 'Downloads', asset.name);
  console.log(`Downloading ${asset.name} (${(asset.size / 1048576).toFixed(1)} MB)…`);
  const res = await fetch(asset.browser_download_url, { signal: AbortSignal.timeout(600000) });
  if (!res.ok || !res.body) {
    console.error(`✗ Download failed: HTTP ${res.status}`);
    process.exit(1);
  }
  const chunks = [];
  for await (const c of res.body) chunks.push(c);
  fs.writeFileSync(dest, Buffer.concat(chunks));
  console.log(`✓ Saved to ${dest}`);
  console.log('Opening installer — drag the app to Applications when it opens.');
  openPath(dest);
}

function main() {
  const args = process.argv.slice(2);
  const command = args[0] || 'check';
  const json = args.includes('--json');
  switch (command) {
    case 'check': return cmdCheck(json);
    case 'update':
    case 'run': return cmdUpdate();
    default:
      console.log('Usage: pegboard update <check|update>');
      console.log('  check [--json]  Compare installed vs latest release');
      console.log('  update          Download + open the latest DMG');
  }
}

main().catch((e) => { console.error(e); process.exit(1); });

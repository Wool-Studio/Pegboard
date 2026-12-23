#!/usr/bin/env node
/**
 * Auto-installer agent - checks for and installs required dependencies.
 * Currently handles: tinc (the mesh transport). Designed to be extended
 * with more dependency checks as the project grows.
 */

import { spawn, execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const DEPS = [
  {
    name: 'tinc',
    check: () => which('tincd') || which('tinc'),
    install: {
      darwin: ['brew', 'install', 'tinc'],
      linux: null, // handled per-distro below
    },
    description: 'tinc VPN daemon - the mesh transport layer',
  },
];

const EXTRA_BIN_DIRS = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  `${os.homedir()}/.local/bin`,
];

function which(bin) {
  try {
    const found = execSync(`command -v ${bin}`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (found) return found;
  } catch {}
  // Fall back to well-known install locations (GUI apps often have a minimal PATH).
  for (const dir of EXTRA_BIN_DIRS) {
    const candidate = path.join(dir, bin);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { stdio: 'inherit', ...opts });
    proc.on('close', (code) => resolve(code ?? 1));
    proc.on('error', () => resolve(127));
  });
}

function linuxInstallCommands() {
  // Best-effort per-distro install for tinc.
  const distro = (() => {
    try { return fs.readFileSync('/etc/os-release', 'utf8'); } catch { return ''; }
  })();
  if (/debian|ubuntu/i.test(distro)) return [['apt-get', ['install', '-y', 'tinc']]];
  if (/fedora|rhel|centos/i.test(distro)) return [['dnf', ['install', '-y', 'tinc']]];
  if (/arch/i.test(distro)) return [['pacman', ['-S', '--noconfirm', 'tinc']]];
  return null;
}

async function checkAll() {
  const results = [];
  for (const dep of DEPS) {
    const found = dep.check();
    results.push({ name: dep.name, installed: Boolean(found), path: found, description: dep.description });
  }
  return results;
}

const BREW_INSTALL_HINT =
  'Homebrew is not installed. Install it first: /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" — then run Install again.';

async function installAll() {
  const platform = os.platform();
  const results = [];
  for (const dep of DEPS) {
    if (dep.check()) {
      results.push({ name: dep.name, status: 'already-installed', path: dep.check() });
      continue;
    }
    let cmds = dep.install[platform];
    if (!cmds && platform === 'linux') cmds = linuxInstallCommands();
    if (!cmds || !cmds.length) {
      results.push({ name: dep.name, status: 'no-install-method', hint: `install ${dep.name} manually` });
      continue;
    }

    // brew needs a friendly pre-check: without it the install step dies with a
    // cryptic "command not found" and no guidance.
    if (platform === 'darwin' && cmds[0][0] === 'brew' && !which('brew')) {
      results.push({ name: dep.name, status: 'brew-missing', hint: BREW_INSTALL_HINT });
      continue;
    }

    // Each entry in cmds is [program, ...args]; some need sudo (apt/dnf/pacman).
    let code = 0;
    for (const [program, ...args] of cmds) {
      const resolved = which(program) || program;
      const needsSudo = ['apt-get', 'dnf', 'pacman'].includes(program);
      const env = program === 'brew'
        ? { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_INSTALL_CLEANUP: '1' }
        : undefined;
      console.log(`[AutoInstall] Installing ${dep.name}: ${needsSudo ? 'sudo ' : ''}${resolved} ${args.join(' ')}`);
      code = needsSudo ? await run('sudo', [resolved, ...args], { env }) : await run(resolved, args, { env });
      if (code !== 0) break;
    }
    const found = code === 0 ? dep.check() : null;
    results.push({
      name: dep.name,
      status: code === 0 ? 'installed' : 'failed',
      exitCode: code,
      path: found || undefined,
      hint: code === 0 ? undefined : `install ${dep.name} manually, then run Install again`,
    });
  }
  return results;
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
    case 'check': {
      const results = await checkAll();
      if (opts.json) { console.log(JSON.stringify(results, null, 2)); return; }
      console.log('=== Dependency Check ===');
      for (const r of results) {
        console.log(`${r.installed ? '[ok]  ' : '[MISSING]'} ${r.name} — ${r.description}${r.path ? ` (${r.path})` : ''}`);
      }
      const missing = results.filter((r) => !r.installed);
      if (missing.length) console.log(`\nRun "pegboard install" to install: ${missing.map((m) => m.name).join(', ')}`);
      return;
    }

    case 'install': {
      const results = await installAll();
      if (opts.json) {
        console.log(JSON.stringify(results));
        if (results.some((r) => r.status === 'failed' || r.status === 'brew-missing' || r.status === 'no-install-method')) {
          process.exitCode = 1;
        }
        return;
      }
      console.log('\n=== Install Results ===');
      for (const r of results) {
        console.log(`${r.name}: ${r.status}${r.path ? ` (${r.path})` : ''}${r.hint ? ` — ${r.hint}` : ''}`);
      }
      return;
    }

    default:
      console.log('Usage: pegboard <command>');
      console.log('Commands: check [--json], install');
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
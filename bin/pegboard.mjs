#!/usr/bin/env node
/**
 * pegboard - unified CLI for the Pegboard mesh console.
 *
 * One command wraps every agent in src/ so you don't have to remember which
 * script does what:
 *
 *   pegboard status            Overall dashboard (tinc, peers, sync, tunnels, deps, plugins)
 *   pegboard daemon <cmd>      tinc daemon control (start/stop/status/peers/connect/...)
 *   pegboard tunnels <cmd>     Tunnel lifecycle (create/start/stop/status/list/add-peer/remove-peer)
 *   pegboard peers <cmd>       Peer discovery & management (discover/scan/add/remove/list/validate/health-check)
 *   pegboard sync <cmd>        Network sync (push/list/status)
 *   pegboard plugins <cmd>     Routing plugins (list/enable/disable/status)
 *   pegboard join <cmd>        Onboarding (create/join/status)
 *   pegboard deps <cmd>        Dependency check & install (check/install)
 *   pegboard topology <cmd>    Topology analysis & management (analyze/set/health-check/auto-optimize/status)
 *   pegboard data <cmd>        Data highway file transfer (copy-file/download-file/list-files/...)
 *   pegboard research <cmd>    Researcher agent (discover/connectivity/topology/validate)
 *   pegboard docs <cmd>        Writer agent (generate/setup/architecture/troubleshooting)
 *   pegboard gui               Launch the web dashboard
 *   pegboard mcp               Run the local MCP server (stdio) for MCP-capable apps
 *   pegboard help [domain]     Show help for a domain or overall usage
 */

import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ---------------------------------------------------------------------------
// Domain registry: maps CLI domain -> agent dir + description + usage hints
// ---------------------------------------------------------------------------
const DOMAINS = {
  daemon:    { agent: 'tinc-client',   desc: 'Tinc daemon control (start/stop/status/peers/connect/disconnect/reconnect/interface)' },
  tunnels:   { agent: 'tunnel-manager', desc: 'Tunnel lifecycle (create/start/stop/status/list/add-peer/remove-peer)' },
  peers:     { agent: 'peer-discovery', desc: 'Peer discovery & management (discover/scan/add/remove/list/validate)' },
  sync:      { agent: 'network-sync',   desc: 'Network sync (push <file> --peer <name> / list / status)' },
  plugins:   { agent: 'plugin-manager', desc: 'Routing plugins & custom forwarding (list/enable/disable/add/remove/forward)' },
  'vnc-quality': { agent: 'vnc-quality', desc: 'VNC quality profiles (list/get/set/client)' },
  update:      { agent: 'updater',          desc: 'Self-update (check / update)' },
  'net-probe': { agent: 'net-probe',        desc: 'Diagnose outbound connectivity (probe / recommend)' },
  join:      { agent: 'join-agent',     desc: 'Onboarding (create <group> / join <invite> / status)' },
  deps:      { agent: 'auto-install',   desc: 'Dependency check & install (check/install)' },
  topology:  { agent: 'topology-agent', desc: 'Topology analysis (analyze/set <type>/health-check/status)' },
  data:      { agent: 'data-highway',   desc: 'Data highway file transfer (copy-file/download-file/list-files/...)' },
  research:  { agent: 'researcher',     desc: 'Researcher (discover/connectivity/topology/validate)' },
  docs:      { agent: 'writer',         desc: 'Doc generation (generate/setup/architecture/troubleshooting)' },
};

const SPECIAL = ['status', 'gui', 'mcp', 'help'];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function runAgent(agentDir, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const script = path.join(ROOT, 'src', agentDir, 'agent.mjs');
    if (!fs.existsSync(script)) {
      resolve({ ok: false, error: `agent not found: ${agentDir}`, output: '' });
      return;
    }
    const started = Date.now();
    let out = '', err = '';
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
      resolve({ ok: false, error: `timeout after ${timeoutMs}ms`, output: out + err });
    }, timeoutMs);
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      resolve({ ok: false, error: String(e.message || e), output: out + err });
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      const text = (out + (err ? `\n${err}` : '')).trim();
      resolve({ ok: code === 0, exitCode: code, output: text });
    });
  });
}

function printHelp(domain) {
  if (!domain || domain === 'help') {
    console.log(`pegboard - unified CLI for the Pegboard mesh console

Usage: pegboard <command> [args...]

Commands:
  status           Overall dashboard (tinc, peers, sync, tunnels, deps, plugins)
  gui              Launch the web dashboard at http://127.0.0.1:4173/
  mcp              Run the local MCP server (stdio) for MCP-capable apps
  help [domain]    Show help for a domain or overall usage

Domain commands (pass args through to the agent):`);
    for (const [name, { desc }] of Object.entries(DOMAINS)) {
      console.log(`  ${name.padEnd(12)} ${desc}`);
    }
    console.log('');
    console.log('Examples:');
    console.log('  pegboard status');
    console.log('  pegboard daemon status --network pegboard');
    console.log('  pegboard peers scan');
    console.log('  pegboard plugins enable ssh');
    console.log('  pegboard join create my-mesh');
    return;
  }
  const d = DOMAINS[domain];
  if (!d) {
    console.error(`Unknown domain: ${domain}\nRun "pegboard help" for the full list.`);
    process.exit(1);
  }
  console.log(`pegboard ${domain} - ${d.desc}\n`);
  console.log('Usage: pegboard ' + domain + ' <subcommand> [args...]');
  console.log('');
  // Show the agent's own usage by running it with no args (best-effort, short timeout)
  runAgent(d.agent, [], 3000).then(r => {
    if (r.output && !r.error) console.log(r.output);
  });
}

async function cmdStatus() {
  const net = process.env.MESH_NETWORK || 'pegboard';
  console.log(`\n=== Pegboard Status (network: ${net}) ===\n`);

  const [tinc, peers, sync, tunnels, deps, plugins] = await Promise.all([
    runAgent('tinc-client', ['status', '--network', net], 8000),
    runAgent('peer-discovery', ['list'], 8000),
    runAgent('network-sync', ['status'], 8000),
    runAgent('tunnel-manager', ['status', '--network', net], 8000),
    runAgent('auto-install', ['check', '--json'], 5000),
    runAgent('plugin-manager', ['list', '--json'], 5000),
  ]);

  const section = (title, result) => {
    console.log(`--- ${title} ---`);
    if (result.error && !result.output) {
      console.log(`  error: ${result.error}`);
    } else {
      const lines = result.output.split('\n').slice(0, 12);
      for (const line of lines) console.log(`  ${line}`);
      if (result.output.split('\n').length > 12) console.log('  ...');
    }
    console.log('');
  };

  section('Tinc Daemon', tinc);
  section('Peers', peers);
  section('Sync Agent', sync);
  section('Tunnels', tunnels);
  section('Dependencies', deps);
  section('Routing Plugins', plugins);
}

async function cmdGui() {
  const serverScript = path.join(ROOT, 'src', 'gui', 'server.mjs');
  console.log('Starting Pegboard dashboard...');
  const proc = spawn(process.execPath, [serverScript], { stdio: 'inherit', cwd: ROOT });
  proc.on('exit', (code) => process.exit(code ?? 0));
}

async function cmdMcp() {
  // MCP speaks JSON-RPC over stdio — nothing must be printed to stdout.
  const mcpScript = path.join(ROOT, 'src', 'mcp-agent', 'agent.mjs');
  const proc = spawn(process.execPath, [mcpScript], { stdio: 'inherit', cwd: ROOT });
  proc.on('exit', (code) => process.exit(code ?? 0));
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === 'help') { printHelp(args[1]); return; }

  if (cmd === 'status') { await cmdStatus(); return; }
  if (cmd === 'gui') { await cmdGui(); return; }
  if (cmd === 'mcp') { await cmdMcp(); return; }
  if (cmd === 'update') {
    const passArgs = args.slice(1);
    const script = path.join(ROOT, 'src', 'updater', 'agent.mjs');
    const proc = spawn(process.execPath, [script, ...passArgs], { stdio: 'inherit', cwd: ROOT });
    proc.on('exit', (code) => process.exit(code ?? 0));
    return;
  }

  const domain = DOMAINS[cmd];
  if (!domain) {
    console.error(`Unknown command: ${cmd}\nRun "pegboard help" for the full list.`);
    process.exit(1);
  }

  // Pass through to the agent with remaining args
  const passArgs = args.slice(1);
  const script = path.join(ROOT, 'src', domain.agent, 'agent.mjs');
  if (!fs.existsSync(script)) {
    console.error(`Agent not found: ${domain.agent}`);
    process.exit(1);
  }
  const proc = spawn(process.execPath, [script, ...passArgs], { stdio: 'inherit', cwd: ROOT });
  proc.on('exit', (code) => process.exit(code ?? 0));
}

main().catch(err => { console.error(err); process.exit(1); });

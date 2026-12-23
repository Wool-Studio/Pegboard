#!/usr/bin/env node
/**
 * Tinc Client Agent
 * 
 * Manages Tinc daemon client operations for mesh VPN connections.
 */

import { spawn, execFileSync } from 'child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'fs';
import os from 'os';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join, relative } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Network configuration file path
const TINC_CONF_PATH = '/etc/tinc/pegboard/tinc.conf';

/**
 * Parse command line arguments
 */
function parseArgs(args) {
  const result = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) { result[key] = next; i++; }
      else result[key] = true;
    } else if (!result.command) {
      result.command = args[i];
    }
  }
  return result;
}

/**
 * Check if tincd is running
 */
function checkTincd(network) {
  return new Promise((resolve, reject) => {
    const tincd = spawn('pgrep', ['-f', `tincd.*${network}`]);
    
    tincd.stdout.on('data', (data) => {
      if (data.toString().trim()) {
        tincd.kill();
        resolve(true);
      }
    });
    
    tincd.stderr.on('data', () => {});
    
    tincd.on('close', (code) => {
      resolve(code === 0);
    });
    
    tincd.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// Privileged daemon launch
//
// tincd needs root to create the tun interface, so "start" has to elevate:
// on macOS we go through osascript so the user gets the native password
// prompt (one click, no Terminal); on Linux we use sudo.
// ---------------------------------------------------------------------------

// Homebrew puts daemons like tincd in <prefix>/sbin, which GUI apps (and the
// elevated shell osascript uses) often leave off PATH.
const EXTRA_BIN_DIRS = [
  '/opt/homebrew/bin', '/opt/homebrew/sbin',
  '/usr/local/bin', '/usr/local/sbin', '/sbin',
  `${os.homedir()}/.local/bin`,
];

/** Resolve a binary, including brew locations GUI apps often miss. */
function resolveBin(name) {
  try {
    const out = execFileSync('/bin/sh', ['-c', `command -v ${name}`], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (out) return out;
  } catch {}
  for (const dir of EXTRA_BIN_DIRS) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

// Cached per process (the GUI spawns a fresh agent per call, so a late
// install is picked up naturally).
let _tincdBin;
function tincdBin() {
  if (_tincdBin === undefined) _tincdBin = resolveBin('tincd');
  return _tincdBin;
}

/** Same resolution join-agent uses, so the daemon reads exactly what join wrote. */
function tincEtcRoot() {
  if (process.env.TINC_ETC) return process.env.TINC_ETC;
  for (const c of ['/etc/tinc', '/usr/local/etc/tinc', '/opt/homebrew/etc/tinc']) {
    try { if (existsSync(c)) return c; } catch {}
  }
  return join(os.homedir(), '.config', 'tinc');
}

function networkDir(network) {
  return join(tincEtcRoot(), network);
}

/** Single-quote a value for /bin/sh. */
function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** Wrap a value as an AppleScript string literal. */
function asQuote(s) {
  return `"${String(s).replace(/["\\]/g, '\\$&')}"`;
}

/** Run a command with output capture and a hard timeout (never hangs). */
function runCapture(cmd, args, timeoutMs = 150000) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { proc.kill('SIGKILL'); } catch {}
      resolve({ code: 124, stdout: out, stderr: `${err}\nTimed out after ${Math.round(timeoutMs / 1000)}s.` });
    }, timeoutMs);
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => {
      if (done) return;
      done = true; clearTimeout(timer);
      resolve({ code: -1, stdout: out, stderr: String(e.message) });
    });
    proc.on('close', (code) => {
      if (done) return;
      done = true; clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: out, stderr: err });
    });
  });
}

/** Elevate a command with root via the macOS authorization dialog.
 * 60s cap: long enough to walk to the keyboard, short enough that a prompt
 * nobody can see (headless session) doesn't hang the UI forever. */
async function elevateOnMacos(cmd, prompt) {
  const script =
    `do shell script ${asQuote(cmd)} with administrator privileges ` +
    `with prompt ${asQuote(prompt)}`;
  return runCapture('osascript', ['-e', script], 60000);
}

/**
 * Start the Tinc daemon for a network.
 * Elevates as needed, passes the config dir explicitly, and verifies the
 * daemon actually came up before reporting success.
 */
async function startDaemon(network) {
  const safeNetwork = String(network || '').replace(/[^A-Za-z0-9_-]/g, '');
  if (!safeNetwork) {
    return { network, status: 'error', error: 'invalid network name' };
  }
  console.log(`[TincClient] Starting tincd for network: ${safeNetwork}`);

  const existing = await findTincdProcess(safeNetwork);
  if (existing) {
    console.log(`[TincClient] tincd already running for ${safeNetwork} (pid ${existing.pid})`);
    return { network: safeNetwork, status: 'running', pid: existing.pid, already: true };
  }

  const tincd = resolveBin('tincd');
  if (!tincd) {
    console.error('[TincClient] tincd not found — install dependencies first (e.g. brew install tinc).');
    return { network: safeNetwork, status: 'error', error: 'tincd not found; run Install dependencies first' };
  }

  const confDir = networkDir(safeNetwork);
  // Don't waste the user's password prompt if there's no config to run yet.
  if (!existsSync(join(confDir, 'tinc.conf'))) {
    console.error(`[TincClient] No tinc config for "${safeNetwork}" in ${confDir}`);
    return {
      network: safeNetwork,
      status: 'error',
      error: `This machine hasn't joined the "${safeNetwork}" mesh yet — paste a pairing code in Connect first`,
    };
  }

  const args = ['-n', safeNetwork, '-c', confDir];

  let launch;
  if (process.platform === 'darwin') {
    const cmd = [tincd, ...args].map(shQuote).join(' ');
    console.log('[TincClient] Elevating via macOS authorization prompt…');
    launch = await elevateOnMacos(cmd, 'Pegboard needs administrator access to start the mesh VPN (tincd).');
    if (launch.code !== 0) {
      const detail = (launch.stderr || launch.stdout || '').trim().split('\n').pop() || `exit ${launch.code}`;
      const timedOut = launch.code === 124;
      const cancelled = /user canceled|cancelled|-128|not allowed|interaction error/i.test(detail);
      console.error(`[TincClient] ✗ Elevated start failed: ${detail}`);
      return {
        network: safeNetwork,
        status: 'failed',
        error: timedOut
          ? 'The admin prompt got no answer in time. If this machine has no screen (or you are on a remote session), start the mesh from the machine itself: sudo ' + tincd + ' -n ' + safeNetwork + ' -c ' + confDir
          : cancelled
            ? 'Administrator access was not granted. The mesh needs it to create the tunnel interface — try again and approve the prompt.'
            : detail,
        cancelled,
      };
    }
  } else {
    console.log('[TincClient] Starting tincd via sudo…');
    launch = await runCapture('sudo', ['-n', tincd, ...args], 30000);
    if (launch.code !== 0) {
      const detail = (launch.stderr || '').trim().split('\n').pop() || `exit ${launch.code}`;
      console.error(`[TincClient] ✗ sudo start failed: ${detail}`);
      return {
        network: safeNetwork,
        status: 'failed',
        error: /password|sudo:/i.test(detail)
          ? `sudo needs a password and this session is not interactive. Run: sudo tincd -n ${safeNetwork} in a terminal, or enable passwordless sudo.`
          : detail,
      };
    }
  }

  // tincd detaches after forking; give it a moment and confirm it is really up.
  for (let i = 0; i < 12; i++) {
    const proc = await findTincdProcess(safeNetwork);
    if (proc) {
      console.log(`[TincClient] ✓ Daemon running for ${safeNetwork} (pid ${proc.pid})`);
      return { network: safeNetwork, status: 'running', pid: proc.pid };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  console.error(`[TincClient] ✗ tincd did not stay running for ${safeNetwork}`);
  return {
    network: safeNetwork,
    status: 'failed',
    error: 'tincd exited immediately — make sure you joined the mesh first (config must exist) and that a tun device is allowed',
  };
}

/**
 * Stop the Tinc daemon for a network (scoped to that network, elevated on
 * macOS because the daemon usually runs as root).
 */
async function stopDaemon(network) {
  const safeNetwork = String(network || '').replace(/[^A-Za-z0-9_-]/g, '');
  console.log(`[TincClient] Stopping tincd for network: ${safeNetwork || '(any)'}`);

  const existing = await findTincdProcess(safeNetwork || '.*');
  if (!existing) {
    console.log('[TincClient] tincd is not running.');
    return { network: safeNetwork, status: 'stopped', already: false };
  }

  const pattern = safeNetwork ? `tincd.*-n[= ]${safeNetwork}` : 'tincd';
  let launch;
  if (process.platform === 'darwin') {
    const cmd = `pkill -f ${shQuote(pattern)}`;
    console.log('[TincClient] Elevating via macOS authorization prompt…');
    launch = await elevateOnMacos(cmd, 'Pegboard needs administrator access to stop the mesh VPN (tincd).');
  } else {
    launch = await runCapture('sudo', ['-n', 'pkill', '-f', pattern], 30000);
  }

  if (launch.code !== 0) {
    const detail = (launch.stderr || '').trim().split('\n').pop() || `exit ${launch.code}`;
    console.error(`[TincClient] ✗ Failed to stop daemon: ${detail}`);
    return { network: safeNetwork, status: 'failed', error: detail };
  }
  console.log(`[TincClient] ✓ Stopped tincd for ${safeNetwork || 'network'}`);
  return { network: safeNetwork, status: 'stopped' };
}

/**
 * Get connection status for a network
 */
/**
 * Detect a running tincd for the given network via pgrep (portable across
 * tinc versions; `tincd -status` only exists in newer releases).
 */
function findTincdProcess(network) {
  return new Promise((resolve) => {
    const pgrep = spawn('pgrep', ['-f', `tincd.*-n[= ]${network}`]);
    let out = '';
    pgrep.stdout.on('data', (d) => { out += d; });
    pgrep.on('error', () => resolve(null));
    pgrep.on('close', (code) => {
      if (code !== 0) return resolve(null);
      const pids = out.trim().split('\n').filter(Boolean);
      resolve(pids.length ? { pid: pids[0], pids } : null);
    });
  });
}

async function getStatus(network) {
  console.log(`[TincClient] Getting status for network: ${network}`);

  const proc = await findTincdProcess(network);
  if (!proc) {
    console.log(`[TincClient] tincd is NOT running for network "${network}"`);
    return { network, running: false };
  }

  // Try the modern status command; fall back to process info on older tinc.
  const status = await new Promise((resolve) => {
    const tincd = spawn(tincdBin() || 'tincd', ['-n', network, '-status']);
    let stdout = '';
    let stderr = '';
    tincd.stdout.on('data', (d) => { stdout += d; });
    tincd.stderr.on('data', (d) => { stderr += d; });
    tincd.on('error', () => resolve(null));
    tincd.on('close', (code) => resolve(code === 0 ? stdout : null));
  });

  if (status && status.trim()) {
    console.log(status.trim());
    return { network, running: true, pid: proc.pid, status };
  }

  console.log(`[TincClient] tincd IS running for network "${network}" (pid ${proc.pid})`);
  console.log('[TincClient] Note: this tinc version does not support "tincd -status"; peer details require the daemon to be started with --status or use "peers" command.');
  return { network, running: true, pid: proc.pid };
}

/**
 * Check peer connections for a network
 */
async function checkPeers(network) {
  console.log(`[TincClient] Checking peer connections for network: ${network}`);

  const proc = await findTincdProcess(network);
  if (!proc) {
    console.log('[TincClient] tincd is not running; no peers to report.');
    return { network, peers: [], running: false };
  }

  return new Promise((resolve) => {
    const tincd = spawn(tincdBin() || 'tincd', ['-n', network, '-status']);

    let stdout = '';
    tincd.stdout.on('data', (data) => {
      stdout += data.toString();
    });

    tincd.stderr.on('data', () => {});

    tincd.on('close', (code) => {
      if (code !== 0 || !stdout.trim()) {
        console.log(`[TincClient] Daemon running (pid ${proc.pid}) but "tincd -status" unavailable on this tinc version.`);
        resolve({ network, peers: [], running: true, pid: proc.pid });
        return;
      }
      const peers = [];
      let currentPeer = '';

      stdout.split('\n').forEach(line => {
        if (line.match(/^Peer[:\ ]+/)) {
          currentPeer = line.replace(/^Peer[:\ ]+/, '').trim();
        } else if (line.match(/^State[:\ ]+/)) {
          const state = line.replace(/^State[:\ ]+/, '').trim();
          peers.push({ peer: currentPeer, state });
        }
      });

      resolve({ network, peers, exitCode: code, running: true });
    });

    tincd.on('error', (err) => {
      resolve({ network, peers: [], error: err.message });
    });
  });
}

/**
 * Establish connection to a peer
 */
async function connectToPeer(network, peerName) {
  console.log(`[TincClient] Connecting to peer: ${peerName} in network: ${network}`);
  
  return new Promise((resolve) => {
    const tincd = spawn(tincdBin() || 'tincd', ['-n', network, '-connect', peerName]);
    
    let stderr = '';
    tincd.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    
    tincd.on('close', (code) => {
      console.log(`[TincClient] Connection attempt to ${peerName}: exit code ${code}`);
      resolve({ network, peer: peerName, exitCode: code, stderr });
    });
    
    tincd.on('error', (err) => {
      console.error(`[TincClient] ✗ Failed to connect: ${err.message}`);
      resolve({ network, peer: peerName, exitCode: -1, error: err.message });
    });
    
    // Wait for connection to be established (timeout after 30 seconds)
    setTimeout(() => {
      tincd.kill();
      resolve({ network, peer: peerName, exitCode: -1, error: 'timeout', timeout: true });
    }, 30000);
  });
}

/**
 * Disconnect from a peer
 */
async function disconnectPeer(network, peerName) {
  console.log(`[TincClient] Disconnecting from peer: ${peerName} in network: ${network}`);
  
  return new Promise((resolve) => {
    const tincd = spawn(tincdBin() || 'tincd', ['-n', network, '-disconnect', peerName]);
    
    tincd.on('close', (code) => {
      console.log(`[TincClient] ✓ Disconnected from ${peerName}`);
      resolve({ network, peer: peerName, exitCode: code });
    });
    
    tincd.on('error', (err) => {
      console.error(`[TincClient] ✗ Failed to disconnect: ${err.message}`);
      resolve({ network, peer: peerName, exitCode: -1, error: err.message });
    });
  });
}

/**
 * Reconnect all peers in a network
 */
async function reconnectAll(network) {
  console.log(`[TincClient] Reconnecting all peers in network: ${network}`);
  
  // First, stop the daemon
  await stopDaemon(network);
  
  // Then start it again (tincd will auto-reconnect based on peer config)
  return await startDaemon(network);
}

/**
 * Reconnect a specific peer
 */
async function reconnectPeer(network, peerName) {
  console.log(`[TincClient] Reconnecting peer: ${peerName} in network: ${network}`);
  
  // Remove connection to that peer
  await disconnectPeer(network, peerName);
  
  // Start daemon (will attempt to reconnect)
  return await startDaemon(network);
}

/**
 * Validate configuration file
 */
function validateConfig(filePath) {
  console.log(`[TincClient] Validating config: ${filePath}`);
  
  return new Promise((resolve, reject) => {
    const tincd = spawn(tincdBin() || 'tincd', ['-C', filePath, '-u', 'root']);
    
    tincd.stderr.on('data', (data) => {
      const output = data.toString();
      
      if (output.includes('error') || output.includes('ERROR')) {
        console.error(`[TincClient] ⚠ Error in ${filePath}:`, output);
      } else if (output.includes('OK') || output.includes('Loaded')) {
        console.log(`[TincClient] ✓ Configuration valid: ${filePath}`);
      }
    });
    
    tincd.on('close', (code) => {
      resolve({ filePath, valid: code === 0 });
    });
    
    tincd.on('error', (err) => {
      resolve({ filePath, valid: false, error: err.message });
    });
  });
}

/**
 * Get interface IP address for a peer
 */
function getPeerInterface(network, peerName) {
  console.log(`[TincClient] Getting interface for: ${peerName} in network: ${network}`);
  
  const hostsFile = '/etc/tinc/pegboard/hosts';
  
  // Read the host configuration file
  const hostFile = `${hostsFile}/${peerName}`;
  
  if (!existsSync(hostFile)) {
    console.error(`[TincClient] Host file not found: ${hostFile}`);
    return null;
  }
  
  const content = readFileSync(hostFile, 'utf8');
  
  // Parse the HostName field to find peer's interface
  const hostnameMatch = content.match(/^HostName\s*=\s*(.+)$/m);
  
  if (hostnameMatch && hostnameMatch[1].includes(network)) {
    // The peer references this network as its own HostName
    const peerHostName = hostnameMatch[1].split(',')[0]; // Get first hostname
    
    console.log(`[TincClient] Peer ${peerName} has host: ${peerHostName}`);
    
    // Find the interface associated with this host
    const ifconfig = spawn('ip', ['addr', 'show']);
    
    return new Promise((resolve) => {
      let output = '';
      ifconfig.stdout.on('data', (data) => {
        output += data.toString();
      });
      
      ifconfig.on('close', () => {
        // Parse to find IP for our peer's hostname
        const lines = output.split('\n');
        let currentHost = '';
        let ip = null;
        
        lines.forEach(line => {
          if (line.includes(`label "in.tinc.${peerName}"`)) {
            currentHost = peerHostName;
          } else if (currentHost && line.match(/^\d+\.\d+\.\d+\.\d+$/)) {
            ip = line.trim();
            currentHost = null; // Reset
          }
        });
        
        resolve({ peer: peerName, hostname: peerHostName, ip });
      });
      
      ifconfig.on('error', () => {
        resolve({ peer: peerName, hostname: peerHostName, ip: null });
      });
    });
  } else {
    console.error(`[TincClient] Could not determine host for peer: ${peerName}`);
    return null;
  }
}

/**
 * Main command handler
 */
async function main() {
  const args = process.argv.slice(2);
  const options = parseArgs(args);
  
  const needsNetwork = ['start','stop','status','peers','connect','disconnect','reconnect','interface'].includes(options.command);
  if (needsNetwork && !options.network) {
    console.error('[TincClient] Network required: --network <name>');
    process.exit(1);
  }

  let result;
  switch (options.command) {
    case 'start':
      result = await startDaemon(options.network);
      break;
    
    case 'stop':
      result = await stopDaemon(options.network);
      break;
    
    case 'status':
      result = await getStatus(options.network);
      break;
    
    case 'peers':
      result = await checkPeers(options.network);
      break;
    
    case 'connect':
      if (!options.peer) {
        console.error('[TincClient] Peer required for connect');
        process.exit(1);
      }
      result = await connectToPeer(options.network, options.peer);
      break;
    
    case 'disconnect':
      if (!options.peer) {
        console.error('[TincClient] Peer required for disconnect');
        process.exit(1);
      }
      result = await disconnectPeer(options.network, options.peer);
      break;
    
    case 'reconnect':
      result = await reconnectAll(options.network);
      break;
    
    case 'reconnect-peer':
      if (!options.peer) {
        console.error('[TincClient] Peer required for reconnect-peer');
        process.exit(1);
      }
      result = await reconnectPeer(options.network, options.peer);
      break;
    
    case 'validate':
      if (!options.config) {
        console.error('[TincClient] Config file required for validate');
        process.exit(1);
      }
      result = await validateConfig(options.config);
      break;
    
    case 'interface':
      if (!options.peer) {
        console.error('[TincClient] Peer required for interface');
        process.exit(1);
      }
      result = await getPeerInterface(options.network, options.peer);
      break;
    
    default:
      console.log('Usage: pegboard <command> [options]');
      console.log('Commands: start, stop, status, peers, connect, disconnect, reconnect, validate, interface');
      return null;
  }

  // Machine-readable output for the GUI server; --json prints the result and
  // a non-zero exit code on failure so callers can't mistake it for success.
  if (result && typeof result === 'object') {
    if (options.json) console.log(JSON.stringify(result));
    const failed = result.status === 'failed' || result.status === 'error' || result.valid === false;
    if (failed) process.exitCode = 1;
  }
}

// Run if executed directly
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    if (err && err.code === 'ENOENT') {
      console.error('[TincClient] tincd not found on this machine. Install tinc first (e.g. brew install tinc), then retry.');
      process.exit(1);
    }
    console.error('[TincClient] Fatal error:', err);
    process.exit(1);
  });
}

export { 
  startDaemon, 
  stopDaemon, 
  getStatus, 
  checkPeers,
  connectToPeer,
  disconnectPeer,
  reconnectAll,
  reconnectPeer,
  validateConfig,
  getPeerInterface
};

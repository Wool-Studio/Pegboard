#!/usr/bin/env node
/**
 * Tinc Client Agent
 * 
 * Manages Tinc daemon client operations for mesh VPN connections.
 */

import { spawn } from 'child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'fs';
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
      result[key] = args[i + 1];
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

/**
 * Start the Tinc daemon for a network
 */
async function startDaemon(network) {
  console.log(`[TincClient] Starting tincd for network: ${network}`);
  
  return new Promise((resolve, reject) => {
    const tincd = spawn('tincd', ['-n', network]);
    
    tincd.stdout.on('data', (data) => {
      const output = data.toString();
      
      // Log startup messages
      if (output.includes('Started daemon') || output.includes('Starting')) {
        console.log(`[TincClient] ✓ Daemon starting for ${network}`);
      }
      
      // Log startup warnings/errors
      if (output.includes('Error') || output.includes('Failed')) {
        console.error(`[TincClient] ⚠ Error in ${network}:`, output);
      }
    });
    
    tincd.stderr.on('data', (data) => {
      console.error(`[TincClient] stderr: ${data.toString()}`);
    });
    
    tincd.on('close', (code) => {
      if (code === 0 || code === null) {
        console.log(`[TincClient] ✓ Daemon started for ${network}`);
        resolve({ network, status: 'running', pid: tincd.pid });
      } else {
        console.error(`[TincClient] ✗ Failed to start daemon for ${network}`);
        resolve({ network, status: 'failed', error: `tincd exited with code ${code}` });
      }
    });
    
    tincd.on('error', (err) => {
      console.error(`[TincClient] ✗ Failed to start daemon: ${err.message}`);
      resolve({ network, status: 'error', error: err.message });
    });
  });
}

/**
 * Stop the Tinc daemon for a network
 */
async function stopDaemon(network) {
  console.log(`[TincClient] Stopping tincd for network: ${network}`);
  
  return new Promise((resolve) => {
    const tincd = spawn('pkill', ['tincd']);
    
    tincd.on('close', (code) => {
      console.log(`[TincClient] ✓ Stopped tincd for ${network}`);
      resolve({ network, status: 'stopped', exitCode: code });
    });
    
    tincd.on('error', (err) => {
      console.error(`[TincClient] ✗ Failed to stop daemon: ${err.message}`);
      resolve({ network, status: 'error', error: err.message });
    });
  });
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
    const tincd = spawn('tincd', ['-n', network, '-status']);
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
    const tincd = spawn('tincd', ['-n', network, '-status']);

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
    const tincd = spawn('tincd', ['-n', network, '-connect', peerName]);
    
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
    const tincd = spawn('tincd', ['-n', network, '-disconnect', peerName]);
    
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
    const tincd = spawn('tincd', ['-C', filePath, '-u', 'root']);
    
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

  switch (options.command) {
    case 'start':
      return await startDaemon(options.network);
    
    case 'stop':
      return await stopDaemon(options.network);
    
    case 'status':
      return await getStatus(options.network);
    
    case 'peers':
      return await checkPeers(options.network);
    
    case 'connect':
      if (!options.peer) {
        console.error('[TincClient] Peer required for connect');
        process.exit(1);
      }
      return await connectToPeer(options.network, options.peer);
    
    case 'disconnect':
      if (!options.peer) {
        console.error('[TincClient] Peer required for disconnect');
        process.exit(1);
      }
      return await disconnectPeer(options.network, options.peer);
    
    case 'reconnect':
      return await reconnectAll(options.network);
    
    case 'reconnect-peer':
      if (!options.peer) {
        console.error('[TincClient] Peer required for reconnect-peer');
        process.exit(1);
      }
      return await reconnectPeer(options.network, options.peer);
    
    case 'validate':
      if (!options.config) {
        console.error('[TincClient] Config file required for validate');
        process.exit(1);
      }
      return await validateConfig(options.config);
    
    case 'interface':
      if (!options.peer) {
        console.error('[TincClient] Peer required for interface');
        process.exit(1);
      }
      return await getPeerInterface(options.network, options.peer);
    
    default:
      console.log('Usage: pegboard <command> [options]');
      console.log('Commands: start, stop, status, peers, connect, disconnect, reconnect, validate, interface');
      return null;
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

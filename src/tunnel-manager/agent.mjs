#!/usr/bin/env node
/**
 * Tunnel Manager Agent
 * 
 * Manages Tinc tunnel lifecycle, peer connections, and mesh network topology.
 */

import { spawn } from 'child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync } from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join, relative, resolve } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Base configuration paths
const CONFIG_DIR = resolve(__dirname, '..', 'config');
const TINC_CONF_TEMPLATE = join(CONFIG_DIR, 'tinc.conf.template');
const HOST_CONF_TEMPLATE = join(CONFIG_DIR, 'host.conf.template');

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
 * Parse network configuration template to extract parameters
 */
function parseNetworkConfig(configPath) {
  const content = readFileSync(configPath, 'utf8');
  
  return {
    networkName: extractValue(content, /^NetworkName\s*=\s*(.+)/m),
    interfaceName: extractValue(content, /^InterfaceName\s*=\s*(.+)/m),
    privateKeyPath: extractValue(content, /^PrivateKey\s*=\s*(.+)/m),
    startPort: extractValue(content, /^StartPort\s*=\s*(.+)/m),
    numPorts: extractValue(content, /^NumPorts\s*=\s*(.+)/m),
    maxNeighbors: extractValue(content, /^MaxNeighbors\s*=\s*(.+)/m),
    maxBytes: extractValue(content, /^MaxBytes\s*=\s*(.+)/m),
    minMTU: extractValue(content, /^MinMTU\s*=\s*(.+)/m),
    maxMTU: extractValue(content, /^MaxMTU\s*=\s*(.+)/m),
    compression: extractValue(content, /^Compression\s*=\s*(\w+)/m),
    autoStart: extractValue(content, /^AutoStart\s*=\s*(\w+)/m),
    persistent: extractValue(content, /^Persistent\s*=\s*(\w+)/m),
    logFile: extractValue(content, /^LogFile\s*=\s*(.+)/m)
  };
}

function extractValue(content, regex) {
  const match = content.match(regex);
  return match ? match[1].trim() : null;
}

/**
 * Parse host configuration to extract peer information
 */
function parseHostConfig(hostPath) {
  const content = readFileSync(hostPath, 'utf8');
  
  return {
    peerName: extractValue(content, /^HostName\s*=\s*(.+)/m),
    peers: extractPeers(content),
    interfaceName: extractValue(content, /^InterfaceName\s*=\s*(.+)/m),
    privateKeyPath: extractValue(content, /^PrivateKey\s*=\s*(.+)/m),
    certificatePath: extractValue(content, /^Certificate\s*=\s*(.+)/m),
    localPort: extractValue(content, /^LocalPort\s*=\s*(.+)/m),
    autoStart: extractValue(content, /^AutoStart\s*=\s*(\w+)/m),
    persistent: extractValue(content, /^Persistent\s*=\s*(\w+)/m)
  };
}

function extractPeers(content) {
  const match = content.match(/Peers\s*=\s*(.+)/);
  return match ? match[1].split(',').map(p => p.trim()).filter(p => p) : [];
}

/**
 * Create a new network configuration
 */
async function createNetwork(networkName, peerNames, options = {}) {
  console.log(`[TunnelManager] Creating network: ${networkName}`);
  
  const configDir = join(CONFIG_DIR, 'tinc', networkName);
  const keysDir = join(configDir, 'keys');
  const hostsDir = join(configDir, 'hosts');
  
  // Use default config if no template exists
  const tincConfPath = join(configDir, 'tinc.conf');
  
  if (!existsSync(TINC_CONF_TEMPLATE)) {
    const defaultConfig = generateDefaultNetworkConfig(networkName, peerNames);
    writeFileSync(tincConfPath, defaultConfig);
  } else {
    // Copy template and customize
    const content = readFileSync(TINC_CONF_TEMPLATE, 'utf8');
    let config = content;
    
    // Replace NetworkName
    if (options.networkName) {
      config = content.replace(/NetworkName\s*=\s*\S+/m, `NetworkName=${options.networkName}`);
    } else {
      config = content.replace(/NetworkName\s*=\s*\S+/m, `NetworkName=${networkName}`);
    }
    
    writeFileSync(tincConfPath, config);
  }
  
  // Create directories
  mkdirSync(keysDir, { recursive: true });
  mkdirSync(hostsDir, { recursive: true });
  
  console.log(`[TunnelManager] Created network directory: ${configDir}`);
  
  // Generate keys for each peer
  for (const peerName of peerNames) {
    await generatePeerKeys(peerName, configDir);
    
    // Add to hosts directory
    const hostFile = join(hostsDir, `${peerName}`);
    await generateHostConfig(peerName, networkName, peerNames.filter(p => p !== peerName), configDir);
    
    console.log(`[TunnelManager] Created peer: ${peerName}`);
  }
  
  return { configDir, networkName, peerNames };
}

function generateDefaultNetworkConfig(networkName, peerNames) {
  const config = `# Tinc Network Configuration
NetworkName=${networkName}

# Interface configuration
Interface=tinc0
PrivateKeys=4096

# Peer connections
`;
  
  // Add peer entries
  for (const peerName of peerNames) {
    config += `Peer=${peerName}\n`;
  }
  
  return config;
}

function generatePeerKeys(peerName, keysDir) {
  return new Promise((resolve, reject) => {
    const keyFile = join(keysDir, `${peerName}.key`);
    const certFile = join(keysDir, `${peerName}.pem`);
    
    const opensslGenrsa = spawn('openssl', ['genrsa', '-out', keyFile, '4096']);
    
    opensslGenrsa.stdout.on('data', (data) => {
      // Suppress output
    });
    
    opensslGenrsa.stderr.on('data', (data) => {
      // Log any errors
    });
    
    opensslGenrsa.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Failed to generate key for ${peerName}`));
        return;
      }
      
      // Generate certificate from private key
      const opensslRsa = spawn('openssl', ['rsa', '-in', keyFile, '-pubout', '-out', certFile]);
      
      opensslRsa.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`Failed to generate certificate for ${peerName}`));
          return;
        }
        
        // Set permissions
        execSync(`chmod 600 ${keyFile}`);
        execSync(`chmod 644 ${certFile}`);
        
        resolve({ key: keyFile, cert: certFile });
      });
    });
  });
}

function generateHostConfig(peerName, networkName, peers, keysDir) {
  return new Promise((resolve, reject) => {
    const hostFile = join(keysDir, 'hosts', peerName);
    
    const content = `# Tinc Host Configuration for ${peerName}
HostName=${peerName}

# Interface configuration
Interface=tinc0
PrivateKey=/etc/tinc/${networkName}/keys/${peerName}.key
Certificate=/etc/tinc/${networkName}/hosts/${peerName}

# Peer connections
Peers=${peers.join(',')}
`;
    
    writeFileSync(hostFile, content);
    resolve({ file: hostFile });
  });
}

async function generateNetworkConfig(networkName, peerNames, options = {}) {
  console.log(`[TunnelManager] Generating config for network: ${networkName}`);
  
  return {
    ...await createNetwork(networkName, peerNames, options),
    options: options,
    timestamp: new Date().toISOString()
  };
}

/**
 * Start a tunnel for a network
 */
async function startTunnel(networkName, options = {}) {
  console.log(`[TunnelManager] Starting tunnel for network: ${networkName}`);
  
  const tincdPath = resolve(__dirname, '..', 'tinc-client');
  
  return new Promise((resolve) => {
    const tincd = spawn('tincd', ['-n', networkName, '-C', join(tincdPath, 'pegboard/tinc.conf')]);
    
    tincd.stdout.on('data', (data) => {
      const output = data.toString();
      
      if (output.includes('Started daemon') || output.includes('Starting')) {
        console.log(`[TunnelManager] ✓ Tunnel starting for ${networkName}`);
      }
    });
    
    tincd.stderr.on('data', (data) => {
      const output = data.toString();
      
      if (output.includes('Connected:')) {
        // Parse connected peers
        const connections = [];
        output.split('\n').forEach(line => {
          if (line.match(/^(Connected|Peer):/)) {
            const peer = line.split(':').map(s => s.trim()).filter(s => s).join(':');
            connections.push(peer);
          }
        });
        
        resolve({ network: networkName, status: 'running', connections, pid: tincd.pid });
      } else if (output.includes('Error') || output.includes('Failed')) {
        console.error(`[TunnelManager] ⚠ Error starting tunnel for ${networkName}:`, output);
        resolve({ network: networkName, status: 'failed', error: output });
      }
    });
    
    tincd.on('close', (code) => {
      if (code === 0 || code === null) {
        resolve({ network: networkName, status: 'running', pid: tincd.pid });
      } else {
        resolve({ network: networkName, status: 'failed', exitCode: code });
      }
    });
    
    tincd.on('error', (err) => {
      resolve({ network: networkName, status: 'error', error: err.message });
    });
  });
}

/**
 * Stop a tunnel for a network
 */
async function stopTunnel(networkName) {
  console.log(`[TunnelManager] Stopping tunnel for network: ${networkName}`);
  
  return new Promise((resolve) => {
    const tincd = spawn('pkill', ['-f', `tincd.*${networkName}`]);
    
    tincd.on('close', () => {
      console.log(`[TunnelManager] ✓ Stopped tunnel for ${networkName}`);
      resolve({ network: networkName, status: 'stopped' });
    });
    
    tincd.on('error', (err) => {
      resolve({ network: networkName, status: 'not_found' });
    });
  });
}

/**
 * Get tunnel status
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

async function getTunnelStatus(networkName) {
  console.log(`[TunnelManager] Getting status for network: ${networkName}`);

  const proc = await findTincdProcess(networkName);
  if (!proc) {
    return { network: networkName, status: 'stopped', detail: `no tincd process for "${networkName}"` };
  }

  // Try modern status output; fall back to process info on older tinc.
  const status = await new Promise((resolve) => {
    const tincd = spawn('tincd', ['-n', networkName, '-status']);
    let stdout = '';
    tincd.stdout.on('data', (d) => { stdout += d; });
    tincd.stderr.on('data', () => {});
    tincd.on('error', () => resolve(null));
    tincd.on('close', (code) => resolve(code === 0 ? stdout : null));
  });

  if (status && status.trim()) {
    return { network: networkName, status: 'running', pid: proc.pid, detail: status.trim() };
  }
  return { network: networkName, status: 'running', pid: proc.pid, detail: `tincd running (pid ${proc.pid}); "tincd -status" unavailable on this tinc version` };
}

/**
 * List all tunnels
 */
async function listTunnels() {
  console.log('[TunnelManager] Listing all tunnels');
  
  const results = [];
  
  // Read config directory structure
  const tincRoot = resolve(__dirname, '..', 'config', 'tinc');
  
  if (!existsSync(tincRoot)) {
    console.log('[TunnelManager] No tunnels found');
    return [];
  }
  
  const networks = readdirSync(tincRoot).filter(d => !d.startsWith('.') && d !== 'config');
  
  for (const network of networks) {
    const configPath = join(tincRoot, network, 'tinc.conf');
    
    if (!existsSync(configPath)) {
      continue;
    }
    
    const status = await getTunnelStatus(network);
    
    results.push({
      network: network,
      status: status.status,
      exitCode: status.exitCode,
      peers: [],
      configPath
    });
  }
  
  return results;
}

/**
 * Add a peer to an existing network
 */
async function addPeerToNetwork(networkName, peerName) {
  console.log(`[TunnelManager] Adding peer ${peerName} to network: ${networkName}`);
  
  const configDir = join(CONFIG_DIR, 'tinc', networkName);
  
  if (!existsSync(configDir)) {
    console.error(`[TunnelManager] Network not found: ${networkName}`);
    return { success: false, error: 'network_not_found' };
  }
  
  const hostsDir = join(configDir, 'hosts');
  const keysDir = join(configDir, 'keys');
  
  // Generate keys for new peer if not exists
  const keyFile = join(keysDir, `${peerName}.key`);
  if (!existsSync(keyFile)) {
    await generatePeerKeys(peerName, keysDir);
  }
  
  // Add to hosts directory
  const hostFile = join(hostsDir, `${peerName}`);
  if (!existsSync(hostFile)) {
    const peers = [];
    // Read existing hosts to get peer list
    const hostContents = readdirSync(hostsDir).filter(f => !f.endsWith('.backup'));
    for (const h of hostContents) {
      if (h !== peerName && !peers.includes(h)) {
        peers.push(h);
      }
    }
    
    await generateHostConfig(peerName, networkName, peers, configDir);
  }
  
  console.log(`[TunnelManager] Added peer: ${peerName}`);
  return { success: true, peer: peerName };
}

/**
 * Remove a peer from a network
 */
async function removePeerFromNetwork(networkName, peerName) {
  console.log(`[TunnelManager] Removing peer ${peerName} from network: ${networkName}`);
  
  const configDir = join(CONFIG_DIR, 'tinc', networkName);
  
  if (!existsSync(configDir)) {
    console.error(`[TunnelManager] Network not found: ${networkName}`);
    return { success: false, error: 'network_not_found' };
  }
  
  const hostsDir = join(configDir, 'hosts');
  const keysDir = join(configDir, 'keys');
  
  // Remove from hosts directory
  const hostFile = join(hostsDir, `${peerName}`);
  if (existsSync(hostFile)) {
    rmSync(hostFile);
    console.log(`[TunnelManager] Removed host file for ${peerName}`);
  }
  
  // Remove keys for this peer
  const keyFile = join(keysDir, `${peerName}.key`);
  if (existsSync(keyFile)) {
    rmSync(keyFile);
  }
  
  // Update other peers' peer lists
  const hosts = readdirSync(hostsDir).filter(f => !f.endsWith('.backup'));
  
  const updatedHosts = [];
  for (const host of hosts) {
    if (host !== peerName) {
      const content = readFileSync(join(hostsDir, host), 'utf8');
      
      // Remove peer from this host's peer list
      const newContent = content.replace(
        new RegExp(`Peer=${peerName}`, 'g'),
        (match) => match.replace(peerName, '')
      );
      
      if (newContent !== content) {
        writeFileSync(join(hostsDir, host), newContent);
      }
      
      updatedHosts.push(host);
    }
  }
  
  console.log(`[TunnelManager] Removed peer: ${peerName}`);
  return { success: true, removedPeer: peerName };
}

/**
 * Print non-null object results so CLI users see output
 */
function show(result) {
  if (result !== null && result !== undefined && typeof result === 'object') {
    console.log(JSON.stringify(result, null, 2));
  }
  return result;
}

/**
 * Main command handler
 */
async function main() {
  const args = process.argv.slice(2);
  const options = parseArgs(args);
  
  const needsNetwork = ['start','stop','status'].includes(options.command);
  if (needsNetwork && !options.network) {
    console.error('[TunnelManager] Network required: --network <name>');
    process.exit(1);
  }

  switch (options.command) {
    case 'create':
      if (!options.network || !options.peers) {
        console.error('[TunnelManager] Network and peers required for create');
        process.exit(1);
      }
      return show(await generateNetworkConfig(options.network, options.peers.split(',')));
    
    case 'start':
      return show(await startTunnel(options.network));
    
    case 'stop':
      return show(await stopTunnel(options.network));
    
    case 'status':
      return show(await getTunnelStatus(options.network));
    
    case 'list':
      return show(await listTunnels());
    
    case 'add-peer':
      if (!options.network || !options.peer) {
        console.error('[TunnelManager] Network and peer required for add-peer');
        process.exit(1);
      }
      return show(await addPeerToNetwork(options.network, options.peer));
    
    case 'remove-peer':
      if (!options.network || !options.peer) {
        console.error('[TunnelManager] Network and peer required for remove-peer');
        process.exit(1);
      }
      return show(await removePeerFromNetwork(options.network, options.peer));
    
    default:
      console.log('Usage: pegboard <command> [options]');
      console.log('Commands: create, start, stop, status, list, add-peer, remove-peer');
      return null;
  }
}

// Run if executed directly
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    if (err && err.code === 'ENOENT') {
      console.error('[TunnelManager] tincd not found on this machine. Install tinc first (e.g. brew install tinc), then retry.');
      process.exit(1);
    }
    console.error('[TunnelManager] Fatal error:', err);
    process.exit(1);
  });
}

export { 
  parseNetworkConfig,
  parseHostConfig,
  extractValue,
  createNetwork,
  startTunnel,
  stopTunnel,
  getTunnelStatus,
  listTunnels,
  addPeerToNetwork,
  removePeerFromNetwork
};

#!/usr/bin/env node
/**
 * Researcher Agent
 * 
 * Gathers peer information, validates connectivity endpoints, and collects evidence for mesh network decisions.
 */

import { exec } from 'child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync } from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join, relative } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Configuration paths
const TINC_CONF_TEMPLATE = '/Users/woolington/Workspace/connection-project/config/tinc.conf.template';
const HOST_CONF_TEMPLATE = '/Users/woolington/Workspace/connection-project/config/host.conf.template';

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
 * Discover available nodes in the network
 */
async function discoverNodes() {
  console.log('[Researcher] Discovering nodes in mesh network...');
  
  const results = [];
  
  try {
    // Try to discover nodes via status command
    const tincd = exec('tincd -n pegboard -status');
    
    let stdout = '';
    tincd.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    
    tincd.stderr.on('data', () => {});
    
    await new Promise((resolve, reject) => {
      tincd.on('close', (code) => {
        resolve(code === 0);
      });
      tincd.on('error', reject);
    });
    
    // Parse peer connections from status output
    const lines = stdout.split('\n');
    let currentPeer = '';
    
    lines.forEach(line => {
      if (line.match(/^(Connected|Peer):/)) {
        currentPeer = line.split(':').map(s => s.trim()).filter(s => s).join(':');
        results.push({ node: currentPeer, status: 'connected' });
      }
    });
    
  } catch (err) {
    console.error('[Researcher] Failed to discover nodes:', err.message);
  }
  
  return results;
}

/**
 * Check connectivity to a specific peer
 */
async function checkConnectivity(targetNode, sourceNode) {
  console.log(`[Researcher] Checking connectivity from ${sourceNode} to ${targetNode}...`);
  
  const results = {
    target: targetNode,
    source: sourceNode,
    reachable: false,
    latency: null,
    rtt: null,
    hops: 0,
    details: []
  };
  
  try {
    // Check if peer is in our network status
    const tincd = exec(`tincd -n pegboard -status`);
    
    let stdout = '';
    tincd.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    
    tincd.stderr.on('data', () => {});
    
    await new Promise((resolve, reject) => {
      tincd.on('close', (code) => {
        resolve(code === 0);
      });
      tincd.on('error', reject);
    });
    
    // Check for peer in status
    if (stdout.includes(`Connected:\n  ${targetNode}`)) {
      results.reachable = true;
      results.status = 'connected';
      
      // Extract peer status details
      const peerMatch = stdout.match(new RegExp(`^Peer:\\s*${targetNode}\\s*$`, 'm'));
      if (peerMatch) {
        results.details.push({ type: 'connection', value: peerMatch[0] });
      }
    } else {
      results.status = 'disconnected';
    }
    
  } catch (err) {
    results.error = err.message;
  }
  
  return results;
}

/**
 * Check network topology - list all peers and their connections
 */
async function getTopology() {
  console.log('[Researcher] Analyzing network topology...');
  
  const results = {
    nodes: [],
    connections: [],
    hubNodes: [],
    leafNodes: [],
    depth: 0,
    diameter: 0
  };
  
  try {
    // Get all network status information
    const tincd = exec('tincd -n pegboard -status');
    
    let stdout = '';
    tincd.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    
    tincd.stderr.on('data', () => {});
    
    await new Promise((resolve, reject) => {
      tincd.on('close', (code) => {
        resolve(code === 0);
      });
      tincd.on('error', reject);
    });
    
    // Parse status output to build topology
    const allPeers = new Set();
    const connections = [];
    
    // Extract all peer names from the status
    stdout.split('\n').forEach(line => {
      if (line.match(/^(Peer:|Connected:)/)) {
        const peersLine = line.split(':').map(s => s.trim()).filter(s => s);
        peersLine.forEach(peer => {
          allPeers.add(peer);
        });
      }
    });
    
    // Build connection matrix
    allPeers.forEach(peer => {
      results.nodes.push({ name: peer });
      
      // Check each other peer for connection
      allPeers.forEach(otherPeer => {
        if (peer !== otherPeer) {
          const isConnected = stdout.includes(`${peer} Connected: ${otherPeer}`) ||
                             stdout.includes(`${otherPeer} Connected: ${peer}`);
          
          if (isConnected) {
            results.connections.push({ from: peer, to: otherPeer });
          }
        }
      });
    });
    
    // Calculate graph metrics (simplified)
    if (results.connections.length > 0) {
      results.depth = 1; // All nodes connected to at least one other node
    }
    
  } catch (err) {
    console.error('[Researcher] Failed to get topology:', err.message);
  }
  
  return results;
}

/**
 * Validate configuration for a network
 */
async function validateConfig(networkName) {
  console.log(`[Researcher] Validating configuration for network: ${networkName}`);
  
  const configDir = `/etc/tinc/${networkName}`;
  
  const results = {
    network: networkName,
    valid: false,
    issues: [],
    warnings: [],
    recommendations: []
  };
  
  try {
    // Check if network directory exists
    if (!existsSync(configDir)) {
      results.issues.push(`Network directory not found: ${configDir}`);
      return results;
    }
    
    // Validate tinc.conf
    const tincConfPath = join(configDir, 'tinc.conf');
    if (existsSync(tincConfPath)) {
      const content = readFileSync(tincConfPath, 'utf8');
      
      // Check for required fields
      if (!content.includes('NetworkName=')) {
        results.issues.push('Missing NetworkName directive');
      } else if (!content.includes(`NetworkName=${networkName}`)) {
        results.warnings.push('NetworkName does not match expected value');
      }
      
      if (!content.includes('Interface=')) {
        results.issues.push('Missing Interface directive');
      }
      
      if (!content.includes('MacAlgorithm=')) {
        results.warnings.push('Consider setting MacAlgorithm for security');
      }
      
      if (content.includes('MacAlgorithm=sha1')) {
        results.issues.push('Using weak SHA1 MAC algorithm; consider upgrading to SHA256');
      }
      
      results.valid = results.issues.length === 0;
    } else {
      results.issues.push('tinc.conf not found');
    }
    
    // Validate host configurations
    const hostsDir = join(configDir, 'hosts');
    if (existsSync(hostsDir)) {
      const hostFiles = readdirSync(hostsDir);
      
      hostFiles.forEach(hostFile => {
        const hostPath = join(hostsDir, hostFile);
        
        if (!existsSync(hostPath)) {
          return;
        }
        
        const hostContent = readFileSync(hostPath, 'utf8');
        
        // Check for required fields
        if (!hostContent.includes('HostName=')) {
          results.issues.push(`Host ${hostFile} missing HostName directive`);
        }
        
        if (!hostContent.includes('PrivateKey=')) {
          results.issues.push(`Host ${hostFile} missing PrivateKey directive`);
        }
        
        if (!hostContent.includes('Certificate=')) {
          results.issues.push(`Host ${hostFile} missing Certificate directive`);
        }
        
        // Check if peer exists when referenced
        const peers = hostContent.match(/Peers=([^,\n]+)/);
        if (peers) {
          const peerList = peers[1].split(',').map(p => p.trim());
          peerList.forEach(peer => {
            if (!hostFiles.includes(peer) && !existsSync(join(hostsDir, peer))) {
              results.issues.push(`Host ${hostFile} references non-existent peer: ${peer}`);
            }
          });
        }
        
        // Validate key files exist
        const expectedKey = join(hostsDir, `${hostFile}.key`);
        if (!existsSync(expectedKey)) {
          results.issues.push(`Missing private key for host: ${hostFile}`);
        }
        
      });
    }
    
  } catch (err) {
    results.error = err.message;
  }
  
  return results;
}

/**
 * Main command handler
 */
async function main() {
  const args = process.argv.slice(2);
  const options = parseArgs(args);
  
  switch (options.command) {
    case 'discover':
      return await discoverNodes();
    
    case 'connectivity':
      if (!options.target || !options.source) {
        console.error('[Researcher] Target and source required for connectivity check');
        process.exit(1);
      }
      return await checkConnectivity(options.target, options.source);
    
    case 'topology':
      return await getTopology();
    
    case 'validate':
      if (!options.network) {
        console.error('[Researcher] Network required for validation');
        process.exit(1);
      }
      return await validateConfig(options.network);
    
    default:
      console.log('Usage: pegboard <command> [options]');
      console.log('Commands: discover, connectivity, topology, validate');
      return null;
  }
}

// Run if executed directly
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error('[Researcher] Fatal error:', err);
    process.exit(1);
  });
}

export { 
  discoverNodes, 
  checkConnectivity,
  getTopology,
  validateConfig
};
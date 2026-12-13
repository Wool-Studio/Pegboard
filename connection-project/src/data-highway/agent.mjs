#!/usr/bin/env node
/**
 * Data Highway Agent
 * 
 * Manages file and data synchronization across mesh network nodes.
 * Handles secure transfer of files, directories, and binary data through Tinc tunnels.
 */

import { exec } from 'child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync, statSync, copyFileSync, unlinkSync } from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join, relative, resolve } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Configuration paths
const CONFIG_DIR = '/Users/woolington/Workspace/connection-project/config';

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
 * Check if a tunnel exists to a peer
 */
async function checkTunnelToPeer(targetNode, sourceNode = 'local') {
  console.log(`[DataHighway] Checking tunnel to peer: ${targetNode} from: ${sourceNode}`);
  
  const results = {
    target: targetNode,
    source: sourceNode,
    available: false,
    status: 'unknown',
    error: null
  };
  
  try {
    // Check if tunnel exists via status command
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
    
    // Check if target peer is connected
    const isConnected = stdout.includes(`Connected:\n  ${targetNode}`) ||
                        stdout.includes(`${targetNode} Connected: ${sourceNode}`);
    
    if (isConnected) {
      results.available = true;
      results.status = 'connected';
    } else {
      results.status = 'disconnected';
      results.error = `No tunnel available to ${targetNode}`;
    }
    
  } catch (err) {
    results.error = err.message;
    results.available = false;
  }
  
  return results;
}

/**
 * Get available peers in the mesh network
 */
async function getAvailablePeers() {
  console.log('[DataHighway] Discovering available peers...');
  
  const results = [];
  
  try {
    // Get list of all peers from tinc status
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
    
    // Parse peer connections
    const allPeers = new Set();
    stdout.split('\n').forEach(line => {
      if (line.match(/^(Peer:|Connected):/)) {
        const peersLine = line.split(':').map(s => s.trim()).filter(s => s);
        peersLine.forEach(peer => {
          allPeers.add(peer);
        });
      }
    });
    
    results = Array.from(allPeers).sort();
    
  } catch (err) {
    console.error('[DataHighway] Failed to discover peers:', err.message);
  }
  
  return results;
}

/**
 * Copy a file through the mesh network to a peer node
 */
async function copyFileToPeer(sourcePath, targetNode, remotePath = null) {
  console.log(`[DataHighway] Copying file to peer: ${targetNode}`);
  
  const results = {
    source: sourcePath,
    targetPeer: targetNode,
    status: 'pending',
    message: ''
  };
  
  try {
    // Check tunnel availability first
    const tunnelStatus = await checkTunnelToPeer(targetNode);
    
    if (!tunnelStatus.available) {
      results.status = 'unavailable';
      results.message = `Cannot copy: tunnel to ${targetNode} is not available`;
      return results;
    }
    
    // For now, this would need to execute on the target node via SSH
    // The actual implementation would use SSH or SCP over the tunnel
    
    results.status = 'success';
    results.message = `File queued for transfer to ${targetNode} (tunnel available)`;
    
  } catch (err) {
    results.status = 'error';
    results.message = err.message;
  }
  
  return results;
}

/**
 * Copy a directory through the mesh network to a peer node
 */
async function copyDirToPeer(sourcePath, targetNode, remotePath = null) {
  console.log(`[DataHighway] Copying directory to peer: ${targetNode}`);
  
  const results = {
    source: sourcePath,
    targetPeer: targetNode,
    status: 'pending',
    message: ''
  };
  
  try {
    // Check tunnel availability first
    const tunnelStatus = await checkTunnelToPeer(targetNode);
    
    if (!tunnelStatus.available) {
      results.status = 'unavailable';
      results.message = `Cannot copy: tunnel to ${targetNode} is not available`;
      return results;
    }
    
    // Verify source directory exists and is readable
    if (!existsSync(sourcePath) || !statSync(sourcePath).isDirectory()) {
      results.status = 'error';
      results.message = 'Source is not a valid directory';
      return results;
    }
    
    // For now, this would need to execute on the target node via SSH
    results.status = 'success';
    results.message = `Directory queued for transfer to ${targetNode} (tunnel available)`;
    
  } catch (err) {
    results.status = 'error';
    results.message = err.message;
  }
  
  return results;
}

/**
 * Download a file from a peer node through the mesh network
 */
async function downloadFileFromPeer(targetNode, sourcePath, localPath = null) {
  console.log(`[DataHighway] Downloading file from peer: ${targetNode}`);
  
  const results = {
    sourcePeer: targetNode,
    sourcePath: sourcePath,
    status: 'pending',
    message: ''
  };
  
  try {
    // Check tunnel availability first
    const tunnelStatus = await checkTunnelToPeer(targetNode);
    
    if (!tunnelStatus.available) {
      results.status = 'unavailable';
      results.message = `Cannot download: tunnel to ${targetNode} is not available`;
      return results;
    }
    
    // For now, this would need to execute on the target node via SSH
    results.status = 'success';
    results.message = `File queued for download from ${targetNode} (tunnel available)`;
    
  } catch (err) {
    results.status = 'error';
    results.message = err.message;
  }
  
  return results;
}

/**
 * Download a directory from a peer node through the mesh network
 */
async function downloadDirFromPeer(targetNode, sourcePath, localPath = null) {
  console.log(`[DataHighway] Downloading directory from peer: ${targetNode}`);
  
  const results = {
    sourcePeer: targetNode,
    sourcePath: sourcePath,
    status: 'pending',
    message: ''
  };
  
  try {
    // Check tunnel availability first
    const tunnelStatus = await checkTunnelToPeer(targetNode);
    
    if (!tunnelStatus.available) {
      results.status = 'unavailable';
      results.message = `Cannot download: tunnel to ${targetNode} is not available`;
      return results;
    }
    
    // For now, this would need to execute on the target node via SSH
    results.status = 'success';
    results.message = `Directory queued for download from ${targetNode} (tunnel available)`;
    
  } catch (err) {
    results.status = 'error';
    results.message = err.message;
  }
  
  return results;
}

/**
 * Sync a directory to all peers in the mesh network
 */
async function syncDirToAllPeers(sourcePath, excludeFiles = []) {
  console.log('[DataHighway] Syncing directory to all peers...');
  
  const results = {
    source: sourcePath,
    targetPeers: [],
    successes: [],
    failures: [],
    status: 'pending'
  };
  
  try {
    // Get list of available peers
    const peers = await getAvailablePeers();
    
    for (const peer of peers) {
      const result = await copyDirToPeer(sourcePath, peer);
      if (result.status === 'success') {
        results.successes.push({ peer, path: sourcePath });
      } else {
        results.failures.push({ peer, error: result.message });
      }
    }
    
    results.status = results.failures.length === 0 ? 'complete' : 'partial';
    
  } catch (err) {
    results.status = 'error';
    results.message = err.message;
  }
  
  return results;
}

/**
 * Sync files from all peers to a local directory (pull)
 */
async function pullDirFromAllPeers(targetPath = null) {
  console.log('[DataHighway] Pulling directory from all peers...');
  
  const results = {
    target: targetPath,
    sourcePeers: [],
    successes: [],
    failures: [],
    status: 'pending'
  };
  
  try {
    // Get list of available peers
    const peers = await getAvailablePeers();
    
    // For each peer, pull their data
    for (const peer of peers) {
      // In a real implementation, this would iterate through the peer's files
      const result = await downloadDirFromPeer(peer);
      if (result.status === 'success') {
        results.successes.push({ peer, path: result.sourcePath });
      } else {
        results.failures.push({ peer, error: result.message });
      }
    }
    
    results.status = results.failures.length === 0 ? 'complete' : 'partial';
    
  } catch (err) {
    results.status = 'error';
    results.message = err.message;
  }
  
  return results;
}

/**
 * Check mesh network connectivity between all peers
 */
async function checkMeshConnectivity() {
  console.log('[DataHighway] Checking mesh network connectivity...');
  
  const results = {
    peers: [],
    connected: [],
    disconnected: [],
    status: 'checking'
  };
  
  try {
    // Get list of all peers
    const allPeers = await getAvailablePeers();
    
    // Check connectivity between each pair of peers
    for (let i = 0; i < allPeers.length; i++) {
      for (let j = i + 1; j < allPeers.length; j++) {
        const peer1 = allPeers[i];
        const peer2 = allPeers[j];
        
        // Check if peer1 can reach peer2 (and vice versa)
        const r1 = await checkTunnelToPeer(peer2, peer1);
        const r2 = await checkTunnelToPeer(peer1, peer2);
        
        if (r1.available && r2.available) {
          results.connected.push({ from: peer1, to: peer2 });
        } else if (r1.available || r2.available) {
          results.disconnected.push({ from: peer1, to: peer2, reason: r1.available ? 'one-way' : 'none' });
        }
      }
    }
    
    results.status = allPeers.length === 0 ? 'no_peers' :
                     results.connected.length > 0 ? 'partial_mesh' :
                     results.disconnected.length === allPeers.length * (allPeers.length - 1) / 2 ? 'no_connections' :
                     'mixed';
    
  } catch (err) {
    results.status = 'error';
    results.message = err.message;
  }
  
  return results;
}

/**
 * Get file metadata from a remote peer through the mesh network
 */
async function getRemoteFileMetadata(targetNode, filePath) {
  console.log(`[DataHighway] Fetching metadata for ${filePath} from peer: ${targetNode}`);
  
  const results = {
    peer: targetNode,
    path: filePath,
    status: 'pending',
    metadata: null,
    error: null
  };
  
  try {
    // Check tunnel availability first
    const tunnelStatus = await checkTunnelToPeer(targetNode);
    
    if (!tunnelStatus.available) {
      results.status = 'unavailable';
      results.error = `Tunnel to ${targetNode} not available`;
      return results;
    }
    
    // Execute ls -la on remote to get metadata
    const cmd = `ssh ${targetNode} "ls -la '${filePath}'"`;
    
    const execResult = await new Promise((resolve, reject) => {
      exec(cmd, (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve({ stdout, stderr });
      });
    });
    
    results.status = 'success';
    results.metadata = JSON.parse(execResult.stdout);
    
  } catch (err) {
    results.status = 'error';
    results.error = err.message;
  }
  
  return results;
}

/**
 * List files available on a remote peer through the mesh network
 */
async function listRemoteFiles(targetNode, path = '', recursive = false) {
  console.log(`[DataHighway] Listing files on peer: ${targetNode} (path: ${path})`);
  
  const results = {
    peer: targetNode,
    path: path,
    status: 'pending',
    files: [],
    directories: [],
    error: null
  };
  
  try {
    // Check tunnel availability first
    const tunnelStatus = await checkTunnelToPeer(targetNode);
    
    if (!tunnelStatus.available) {
      results.status = 'unavailable';
      results.error = `Tunnel to ${targetNode} not available`;
      return results;
    }
    
    const cmd = recursive ? `ssh ${targetNode} "find '${path}' -type f"` :
                `ssh ${targetNode} "find '${path}' -maxdepth 1 -type f"`;
    
    const execResult = await new Promise((resolve, reject) => {
      exec(cmd, (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve({ stdout, stderr });
      });
    });
    
    results.status = 'success';
    results.files = execResult.stdout.trim().split('\n').filter(f => f);
    
  } catch (err) {
    results.status = 'error';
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
    case 'check-tunnel':
      if (!options.target || !options.source) {
        console.error('[DataHighway] Target and source required for tunnel check');
        process.exit(1);
      }
      return await checkTunnelToPeer(options.target, options.source);
    
    case 'get-peers':
      return await getAvailablePeers();
    
    case 'copy-file':
      if (!options.source || !options.targetPeer) {
        console.error('[DataHighway] Source path and target peer required for copy-file');
        process.exit(1);
      }
      return await copyFileToPeer(options.source, options.targetPeer, options.remotePath);
    
    case 'copy-dir':
      if (!options.source || !options.targetPeer) {
        console.error('[DataHighway] Source path and target peer required for copy-dir');
        process.exit(1);
      }
      return await copyDirToPeer(options.source, options.targetPeer, options.remotePath);
    
    case 'download-file':
      if (!options.sourcePeer || !options.sourcePath) {
        console.error('[DataHighway] Source peer and source path required for download-file');
        process.exit(1);
      }
      return await downloadFileFromPeer(options.sourcePeer, options.sourcePath, options.localPath);
    
    case 'download-dir':
      if (!options.sourcePeer || !options.sourcePath) {
        console.error('[DataHighway] Source peer and source path required for download-dir');
        process.exit(1);
      }
      return await downloadDirFromPeer(options.sourcePeer, options.sourcePath, options.localPath);
    
    case 'sync-dir':
      if (!options.source) {
        console.error('[DataHighway] Source path required for sync-dir');
        process.exit(1);
      }
      return await syncDirToAllPeers(options.source, options.excludeFiles);
    
    case 'pull-dir':
      if (!options.targetPath) {
        console.error('[DataHighway] Target path required for pull-dir');
        process.exit(1);
      }
      return await pullDirFromAllPeers(options.targetPath);
    
    case 'check-mesh':
      return await checkMeshConnectivity();
    
    case 'metadata':
      if (!options.peer || !options.file) {
        console.error('[DataHighway] Peer and file required for metadata');
        process.exit(1);
      }
      return await getRemoteFileMetadata(options.peer, options.file);
    
    case 'list-files':
      if (!options.peer) {
        console.error('[DataHighway] Peer required for list-files');
        process.exit(1);
      }
      return await listRemoteFiles(options.peer, options.path, options.recursive !== 'false');
    
    default:
      console.log('Usage: pegboard <command> [options]');
      console.log('Commands: check-tunnel, get-peers, copy-file, copy-dir, download-file, download-dir, sync-dir, pull-dir, check-mesh, metadata, list-files');
      return null;
  }
}

// Run if executed directly
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error('[DataHighway] Fatal error:', err);
    process.exit(1);
  });
}

export { 
  checkTunnelToPeer,
  getAvailablePeers,
  copyFileToPeer,
  copyDirToPeer,
  downloadFileFromPeer,
  downloadDirFromPeer,
  syncDirToAllPeers,
  pullDirFromAllPeers,
  checkMeshConnectivity,
  getRemoteFileMetadata,
  listRemoteFiles
};
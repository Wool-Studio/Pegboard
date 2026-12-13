#!/usr/bin/env node
/**
 * Peer Manager Agent - Dynamic peer management for mesh network
 * Handles peer addition, removal, health checks, and topology optimization
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

const CONFIG_DIR = process.env.CONFIG_DIR || './config';
const PEER_REGISTRY = process.env.PEER_REGISTRY || '/tmp/tinc-peer-registry.json';
const TINC_CONF = process.env.TINC_CONF || `${CONFIG_DIR}/tinc.conf`;
const HOST_CONF = process.env.HOST_CONF || `${CONFIG_DIR}/host.conf`;

// Load peer registry
function loadPeerRegistry() {
    if (!fs.existsSync(PEER_REGISTRY)) {
        return {
            self: null,
            peers: [],
            lastUpdated: new Date().toISOString()
        };
    }
    
    return JSON.parse(fs.readFileSync(PEER_REGISTRY, 'utf-8'));
}

// Save peer registry
function savePeerRegistry(registry) {
    fs.writeFileSync(PEER_REGISTRY, JSON.stringify(registry, null, 2));
}

// Get hostname (self)
function getSelf() {
    return execCommand('hostname -s');
}

// Parse host.conf for peer list
function parseHostConfig() {
    if (!fs.existsSync(HOST_CONF)) {
        return [];
    }
    
    const peers = [];
    const content = fs.readFileSync(HOST_CONF, 'utf-8');
    const lines = content.split('\n');
    
    for (const line of lines) {
        const trimmed = line.trim();
        
        if (trimmed.startsWith('#') || trimmed === '') continue;
        
        // Parse "Host: peername" or "host = 'peername'"
        const match1 = trimmed.match(/^(Host|host):\s*['"]?([^"'\n]+)['"]?\s*$/);
        const match2 = trimmed.match(/^(Host|host)\s*=\s*['"]?([^"'\n]+)['"]?\s*$/);
        
        if (match1 || match2) {
            const peerName = match1 ? match1[2] : match2[2];
            if (peerName.toLowerCase() !== 'self') {
                peers.push(peerName);
            }
        }
    }
    
    return peers;
}

// Check if Tinc daemon is running for a peer
function checkDaemonRunning(peerName) {
    const pidFile = `/var/run/tinc/${peerName}/daemon.pid`;
    
    if (!fs.existsSync(pidFile)) {
        return { running: false, pid: null };
    }
    
    const pid = fs.readFileSync(pidFile, 'utf-8').trim();
    
    try {
        if (process.kill(parseInt(pid), 0) === 0) {
            return { running: true, pid };
        } else {
            // Stale PID file
            fs.unlinkSync(pidFile);
            return { running: false, pid };
        }
    } catch (err) {
        fs.unlinkSync(pidFile);
        return { running: false, pid };
    }
}

// Check if peer is reachable (ping)
async function checkReachability(peerName) {
    try {
        await execCommand(`ping -c 1 -W 2 ${peerName}`);
        return true;
    } catch {
        return false;
    }
}

// Check Tinc connection status between two peers
async function checkTincConnection(peer1, peer2) {
    try {
        const output = await execCommand(`tinc-client -h ${peer1} --list 2>/dev/null | grep "${peer2}"`);
        
        if (output.includes(peer2) && output.includes('ESTABLISHED')) {
            return { established: true, details: parseConnectionOutput(output) };
        } else if (output.includes(peer2)) {
            return { established: false, status: output.split('\n').find(l => l.includes(peer2)) };
        }
        
        return { established: false, status: 'unknown' };
    } catch (err) {
        return { established: false, error: err.message };
    }
}

// Parse Tinc connection output
function parseConnectionOutput(output) {
    const lines = output.split('\n');
    
    return {
        local: lines.find(l => l.includes('Client')).match(/Client\s+(\S+)/)?.[1] || 'unknown',
        remote: lines.find(l => l.includes('Peer')).match(/Peer\s+(\S+)/)?.[1] || 'unknown',
        mode: lines.find(l => l.includes('Mode')).match(/Mode:\s*(\S+)/)?.[1] || 'unknown',
        keys: lines.find(l => l.includes('Keys')).match(/Keys:\s*(\S+)/)?.[1] || 'unknown',
        lastContact: lines.find(l => l.includes('Last Contact')).match(/Last Contact:\s*(\S+)/)?.[1] || 'unknown'
    };
}

// Add a new peer to the network
async function addPeer(peerName, options = {}) {
    console.log(`Adding peer: ${peerName}`);
    
    // Check if peer already exists in registry
    const registry = loadPeerRegistry();
    const existingIndex = registry.peers.findIndex(p => p.name === peerName);
    
    if (existingIndex !== -1) {
        console.log(`Peer ${peerName} already exists in registry`);
        return 'already_exists';
    }
    
    // Add to host.conf
    fs.writeFileSync(HOST_CONF, HOST_CONF + `${peerName}\n`, { flag: 'a' });
    console.log(`Added to host.conf`);
    
    // Update registry
    const status = options.initialStatus || 'unknown';
    registry.peers.push({
        name: peerName,
        ip: null,
        status: status,
        reachable: false,
        registeredAt: new Date().toISOString(),
        lastSeen: null
    });
    
    registry.lastUpdated = new Date().toISOString();
    savePeerRegistry(registry);
    
    // Check if Tinc is running and bring up the new peer
    if (options.startTinc) {
        await startTincPeer(peerName);
    }
    
    return 'added';
}

// Remove a peer from the network
async function removePeer(peerName) {
    console.log(`Removing peer: ${peerName}`);
    
    // Check if peer exists in registry
    const registry = loadPeerRegistry();
    const index = registry.peers.findIndex(p => p.name === peerName);
    
    if (index === -1) {
        console.log(`Peer ${peerName} not found in registry`);
        return 'not_found';
    }
    
    // Check if Tinc is running for this peer
    const daemonStatus = checkDaemonRunning(peerName);
    
    if (daemonStatus.running) {
        // Stop Tinc for this peer
        await stopTincPeer(peerName);
    }
    
    // Remove from registry
    registry.peers.splice(index, 1);
    registry.lastUpdated = new Date().toISOString();
    savePeerRegistry(registry);
    
    console.log(`Removed peer ${peerName} from registry`);
    
    return 'removed';
}

// Start Tinc for a peer
async function startTincPeer(peerName) {
    console.log(`Starting Tinc for peer: ${peerName}`);
    
    // Check if peer config exists
    const peerConfFile = `${CONFIG_DIR}/${peerName}.conf`;
    
    if (!fs.existsSync(peerConfFile)) {
        // Generate default config for new peer
        await generatePeerConfig(peerName);
    }
    
    // Start Tinc daemon for the peer
    try {
        const output = await execCommand(`tinc ${peerName}`);
        
        if (output.includes('started')) {
            console.log(`✓ Tinc started for peer ${peerName}`);
            
            // Update registry status
            const registry = loadPeerRegistry();
            const peerIndex = registry.peers.findIndex(p => p.name === peerName);
            if (peerIndex !== -1) {
                registry.peers[peerIndex].status = 'starting';
                registry.lastUpdated = new Date().toISOString();
                savePeerRegistry(registry);
            }
            
            return 'started';
        } else {
            console.log(`✗ Failed to start Tinc for peer ${peerName}`);
            return 'failed';
        }
    } catch (err) {
        console.log(`✗ Error starting Tinc for peer ${peerName}: ${err.message}`);
        return 'error';
    }
}

// Stop Tinc for a peer
async function stopTincPeer(peerName) {
    console.log(`Stopping Tinc for peer: ${peerName}`);
    
    try {
        const output = await execCommand(`tinc-down ${peerName}`);
        
        if (output.includes('stopped') || output.includes('down')) {
            console.log(`✓ Tinc stopped for peer ${peerName}`);
            
            // Update registry status
            const registry = loadPeerRegistry();
            const peerIndex = registry.peers.findIndex(p => p.name === peerName);
            if (peerIndex !== -1) {
                registry.peers[peerIndex].status = 'stopped';
                registry.lastUpdated = new Date().toISOString();
                savePeerRegistry(registry);
            }
            
            return 'stopped';
        } else {
            console.log(`⚠ Could not confirm Tinc stop for peer ${peerName}`);
            return 'unknown';
        }
    } catch (err) {
        console.log(`⚠ Error stopping Tinc for peer ${peerName}: ${err.message}`);
        return 'error';
    }
}

// Generate default Tinc config for a new peer
async function generatePeerConfig(peerName) {
    console.log(`Generating default config for peer: ${peerName}`);
    
    const template = `# Tinc configuration for ${peerName}
# Generated: ${new Date().toISOString()}

# Interface settings
Interface = 192.168.0.1

# Logging
Log = /var/log/tinc/${peerName}/tinc.log
Debug = 0

# Compression and packet handling
Ciphers = aes256-ctr, aes128-ctr, blowfish-ctr
MAC = hmac-md5

# Certificate (will be generated by deploy-keys.sh)
Certificate = ${peerName}.pem

# Pre-shared keys (will be generated by deploy-keys.sh)
PreSharedKey1 = to_be_replaced_1
PreSharedKey2 = to_be_replaced_2
PreSharedKey3 = to_be_replaced_3

# Tunnel options
Persistent = 1
MaxConnections = 256
MaxConnectionsPerIP = 64

# Startup and shutdown behavior
AutoStartDaemon = no

# Tunnel startup command (can be customized)
OnStartup = tinc-up ${peerName}

# Tunnel shutdown command
OnShutdown = tinc-down ${peerName}`;
    
    fs.writeFileSync(`${CONFIG_DIR}/${peerName}.conf`, template);
    console.log(`Config written to ${CONFIG_DIR}/${peerName}.conf`);
    
    return 'generated';
}

// Health check for all peers
async function healthCheck() {
    console.log('=== Peer Health Check ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const registry = loadPeerRegistry();
    const results = [];
    
    // Check self
    console.log('Checking self...');
    const selfStatus = checkDaemonRunning(registry.self);
    
    results.push({
        name: registry.self,
        type: 'self',
        daemonRunning: selfStatus.running,
        pid: selfStatus.pid,
        reachable: true, // Self is always reachable
        lastChecked: new Date().toISOString()
    });
    
    console.log(`  ${selfStatus.running ? '✓' : '✗'} Tinc daemon: ${selfStatus.running ? 'running' : 'not running'}`);
    
    if (selfStatus.running) {
        console.log(`  PID: ${selfStatus.pid}`);
    }
    
    // Check all registered peers
    for (const peer of registry.peers) {
        console.log(`\nChecking peer: ${peer.name}`);
        
        const daemonStatus = checkDaemonRunning(peer.name);
        const reachable = await checkReachability(peer.name);
        
        results.push({
            name: peer.name,
            type: 'peer',
            daemonRunning: daemonStatus.running,
            pid: daemonStatus.pid,
            reachable: reachable,
            lastChecked: new Date().toISOString()
        });
        
        console.log(`  ${daemonStatus.running ? '✓' : '✗'} Tinc daemon: ${daemonStatus.running ? 'running' : 'not running'}`);
        console.log(`  ${reachable ? '✓' : '✗'} Reachable: ${reachable}`);
        
        if (daemonStatus.running && !reachable) {
            console.log('  ⚠ WARNING: Peer daemon running but not reachable!');
        }
    }
    
    // Summary
    console.log('\n=== Health Check Summary ===');
    const self = results.find(r => r.type === 'self');
    const peers = results.filter(r => r.type === 'peer');
    
    const totalPeers = peers.length;
    const activePeers = peers.filter(p => p.daemonRunning).length;
    
    console.log(`Self: ${self.daemonRunning ? 'running' : 'not running'}`);
    console.log(`Peers: ${activePeers}/${totalPeers} running`);
    
    if (self.daemonRunning && totalPeers > 0) {
        const percentage = Math.round(activePeers * 100 / totalPeers);
        console.log(`Network Health: ${percentage}%`);
    }
    
    // Check for problematic peers (running but not reachable)
    const issues = [];
    for (const peer of peers) {
        if (peer.daemonRunning && !peer.reachable) {
            issues.push(`Peer ${peer.name}: Running but not reachable`);
        }
    }
    
    if (issues.length > 0) {
        console.log('\n⚠ Issues detected:');
        for (const issue of issues) {
            console.log(`  - ${issue}`);
        }
    } else {
        console.log('\n✓ All peers healthy');
    }
    
    return results;
}

// Check Tinc connections between all peer pairs
async function checkConnections() {
    console.log('=== Connection Status Check ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const registry = loadPeerRegistry();
    const results = [];
    
    // Get all peers (excluding self)
    const peerList = registry.peers.filter(p => p.name !== registry.self);
    
    // Check connections between all pairs
    for (const peer1 of peerList) {
        for (const peer2 of peerList) {
            if (peer1.name > peer2.name) continue; // Avoid duplicate checks
            
            console.log(`Checking connection: ${peer1.name} <-> ${peer2.name}`);
            
            const status = await checkTincConnection(peer1.name, peer2.name);
            
            results.push({
                peer1: peer1.name,
                peer2: peer2.name,
                established: status.established,
                lastChecked: new Date().toISOString()
            });
            
            console.log(`  ${status.established ? '✓' : '✗'} Connection: ${status.established ? 'ESTABLISHED' : status.status || 'unknown'}`);
        }
    }
    
    // Summary
    console.log('\n=== Connection Summary ===');
    const totalPairs = peerList.length * (peerList.length - 1) / 2;
    const establishedPairs = results.filter(r => r.established).length;
    
    console.log(`Total peer pairs: ${totalPairs}`);
    console.log(`Established connections: ${establishedPairs}/${totalPairs}`);
    
    if (totalPairs === 0) {
        console.log('⚠ No peer pairs to check (only one peer registered)');
    } else {
        const percentage = Math.round(establishedPairs * 100 / totalPairs);
        console.log(`Connection Health: ${percentage}%`);
    }
    
    return results;
}

// Validate peer configuration files
async function validateConfig() {
    console.log('=== Configuration Validation ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const registry = loadPeerRegistry();
    const errors = [];
    
    // Validate host.conf
    if (!fs.existsSync(HOST_CONF)) {
        errors.push('host.conf not found');
    } else {
        const content = fs.readFileSync(HOST_CONF, 'utf-8');
        
        // Check for duplicate hosts
        const hosts = [];
        for (const line of content.split('\n')) {
            if (line.startsWith('#') || line === '') continue;
            
            const match = line.match(/^(Host|host):\s*['"]?([^"'\n]+)['"]?\s*$/);
            if (match) {
                const host = match[2];
                if (hosts.includes(host)) {
                    errors.push(`Duplicate host: ${host}`);
                } else {
                    hosts.push(host);
                }
            }
        }
    }
    
    // Validate peer configs
    const peers = registry.peers;
    
    for (const peer of peers) {
        const configPath = `${CONFIG_DIR}/${peer.name}.conf`;
        
        if (!fs.existsSync(configPath)) {
            errors.push(`Peer ${peer.name}: Config file not found`);
        } else {
            const content = fs.readFileSync(configPath, 'utf-8');
            
            // Check for required fields
            if (!content.includes('Certificate =') || !content.includes('PreSharedKey1 =')) {
                errors.push(`Peer ${peer.name}: Missing certificate or pre-shared key`);
            }
        }
    }
    
    // Output results
    if (errors.length === 0) {
        console.log('✓ All configurations valid');
    } else {
        console.log('Issues found:');
        for (const error of errors) {
            console.log(`  - ${error}`);
        }
    }
    
    return { errors };
}

// Main execution based on command line args
function execCommand(cmd) {
    return new Promise((resolve, reject) => {
        const proc = spawn('bash', ['-c', cmd], { stdio: ['pipe', 'pipe', 'pipe'] });
        let output = '';

        proc.stdout.on('data', (data) => {
            output += data.toString();
        });

        proc.stderr.on('data', () => {});

        proc.on('close', (code) => {
            if (code === 0) {
                resolve(output.trim());
            } else {
                reject(new Error(`Command failed with code ${code}`));
            }
        });

        proc.on('error', reject);
    });
}

function main() {
    const args = process.argv.slice(2);
    const mode = args[0]; // add, remove, health-check, check-connections, validate, status
    
    if (!mode) {
        console.error('Usage: pegboard peers [add|remove|health-check|check-connections|validate|status]');
        console.error('');
        console.error('Arguments:');
        console.error('  add <peername>     - Add a new peer to the network');
        console.error('  remove <peername>  - Remove a peer from the network');
        console.error('  health-check       - Check health of all peers and Tinc daemons');
        console.error('  check-connections   - Check Tinc connections between all peer pairs');
        console.error('  validate           - Validate configuration files');
        console.error('  status             - Show current peer manager status');
        return 1;
    }
    
    if (mode === 'add') {
        if (args[1] === undefined) {
            console.error('Usage: pegboard peers add <peername>');
            return 1;
        }
        const peerName = args[1];
        
        // Check if peer already exists
        const registry = loadPeerRegistry();
        if (registry.peers.find(p => p.name === peerName)) {
            console.error(`Peer ${peerName} already exists`);
            return 1;
        }
        
        return addPeer(peerName, { startTinc: true });
    } 
    else if (mode === 'remove') {
        if (args[1] === undefined) {
            console.error('Usage: pegboard peers remove <peername>');
            return 1;
        }
        const peerName = args[1];
        return removePeer(peerName);
    } 
    else if (mode === 'health-check') {
        return healthCheck();
    } 
    else if (mode === 'check-connections') {
        return checkConnections();
    } 
    else if (mode === 'validate') {
        return validateConfig();
    } 
    else if (mode === 'status') {
        return showStatus();
    } 
    else {
        console.error(`Unknown mode: ${mode}`);
        return 1;
    }
}

// Show current peer manager status
async function showStatus() {
    console.log('=== Peer Manager Status ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const registry = loadPeerRegistry();
    
    console.log('Self:');
    console.log(`  Hostname: ${registry.self || 'unknown'}`);
    
    console.log('\nPeers:');
    for (const peer of registry.peers) {
        console.log(`  - ${peer.name}`);
    }
    
    if (registry.peers.length === 0) {
        console.log('  (none)');
    }
    
    console.log(`\nTotal: ${registry.peers.length + 1} (including self)`);
    console.log(`Last Updated: ${registry.lastUpdated}`);
    
    // Check daemon status
    console.log('\nDaemon Status:');
    for (const peer of registry.peers) {
        const status = checkDaemonRunning(peer.name);
        console.log(`  ${peer.name}: ${status.running ? 'running' : 'not running'}`);
    }
    
    // Check self daemon status
    const selfStatus = checkDaemonRunning(registry.self);
    console.log(`  ${registry.self}: ${selfStatus.running ? 'running' : 'not running'}`);
}

// Execute main
main();

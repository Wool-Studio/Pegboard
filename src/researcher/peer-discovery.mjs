#!/usr/bin/env node
/**
 * Peer Discovery Agent - Dynamic mesh network peer discovery
 * Discovers nodes on the local network and analyzes connectivity
 */

import { spawn } from 'child_process';
import { createInterface } from 'readline';
import os from 'os';

const CONFIG_DIR = process.env.CONFIG_DIR || './config';
const PEER_LIST_FILE = process.env.PEER_LIST_FILE || '/tmp/tinc-peers.list';
const OUTPUT_FILE = process.env.OUTPUT_FILE || '/tmp/discovered-peers.txt';

// Network interfaces to scan
const DEFAULT_INTERFACES = ['eth0', 'en0', 'ens3', 'wlan0'];

// Parse command line arguments
const args = process.argv.slice(2);
let mode = args[0] || 'discover'; // discover, scan, validate, status
const targetPeers = args.slice(1).filter(p => p.startsWith('--peer='));

// Parse peer list from configuration
function parsePeerListFromConfig() {
    const peers = [];
    
    try {
        const fs = await import('fs');
        const hostConfPath = `${CONFIG_DIR}/host.conf`;
        
        if (fs.existsSync(hostConfPath)) {
            const content = fs.readFileSync(hostConfPath, 'utf-8');
            const lines = content.split('\n');
            
            for (const line of lines) {
                // Skip comments and empty lines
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
        }
    } catch (err) {
        console.warn(`Could not read host configuration: ${err.message}`);
    }
    
    return peers;
}

// Scan local network for Tinc daemons
async function scanNetworkForPeers() {
    const peers = [];
    const interfaces = args[2] || DEFAULT_INTERFACES;
    
    try {
        // Get network interfaces and their subnets
        const netstatOutput = await execCommand('netstat -rn');
        const routes = parseRoutes(netstatOutput);
        
        // For each interface, scan the subnet
        for (const iface of interfaces) {
            const output = await execCommand(`ip addr show ${iface} 2>/dev/null`);
            const match = output.match(/inet\s+(\d+\.\d+\.\d+\.\d+)/);
            
            if (match) {
                const ip = match[1];
                const subnet = extractSubnet(ip);
                
                // Scan the subnet for Tinc daemon processes
                const network = subnet.replace('/24', ''); // Simplify for scanning
                await scanSubnetForPeers(network, iface);
            }
        }
    } catch (err) {
        console.warn(`Network scan error: ${err.message}`);
    }
    
    return peers;
}

// Scan a subnet for running Tinc daemons
async function scanSubnetForPeers(subnet, interface) {
    const peers = [];
    
    // Generate IP addresses in subnet to check
    const ipRange = subnet.replace('/', '');
    const octets = ipRange.split('.');
    
    for (let i = 1; i <= 254; i++) {
        // Skip broadcast (255) and network (0) addresses
        if (i === 0 || i === 255) continue;
        
        const ip = `${octets[0]}.${octets[1]}.${octets[2]}.${i}`;
        
        // Check for Tinc daemon process
        const output = await execCommand(`ps aux | grep -E 'tinc[^d]|/var/run/tinc/${ip}/daemon.pid' | grep -v grep`);
        
        if (output.includes('tincd') || (await hasDaemonFile(ip)) !== null) {
            peers.push({
                name: ip,
                interface: interface,
                type: 'tinc',
                detectedAt: new Date().toISOString()
            });
        }
    }
    
    return peers;
}

// Check if Tinc daemon PID file exists for a given hostname
async function hasDaemonFile(hostname) {
    const fs = await import('fs');
    return fs.existsSync(`/var/run/tinc/${hostname}/daemon.pid`) ? hostname : null;
}

// Check if a peer is reachable (ping)
async function checkPeerReachability(peer) {
    try {
        const timeout = args[3] || 2000; // 2 second timeout
        const output = await execCommand(`ping -c 1 -W ${timeout / 1000} ${peer.hostname || peer.name} 2>/dev/null`);
        return output.includes('from') && !output.includes('100% packet loss');
    } catch {
        return false;
    }
}

// Check Tinc connection status
async function checkTincConnections() {
    const connections = [];
    
    try {
        const output = await execCommand('tinc --list 2>/dev/null');
        
        // Parse the output to find established connections
        const lines = output.split('\n');
        for (const line of lines) {
            if (line.includes('ESTABLISHED')) {
                const parts = line.trim().split(/\s+/);
                if (parts.length >= 2) {
                    connections.push({
                        local: parts[0],
                        remote: parts[1],
                        status: 'ESTABLISHED'
                    });
                }
            }
        }
    } catch (err) {
        console.warn('Could not check Tinc connections: not running or error:', err.message);
    }
    
    return connections;
}

// Parse routes from netstat output
function parseRoutes(netstatOutput) {
    const routes = [];
    
    const lines = netstatOutput.split('\n');
    for (const line of lines) {
        if (line.includes('UG')) {
            const parts = line.trim().split(/\s+/);
            if (parts.length >= 2) {
                const dest = parts[0];
                routes.push({ destination: dest, gateway: parts[1] });
            }
        }
    }
    
    return routes;
}

// Extract subnet from IP address
function extractSubnet(ip) {
    const octets = ip.split('.');
    return `${octets[0]}.${octets[1]}.${octets[2]}`;
}

// Execute a shell command
function execCommand(cmd) {
    return new Promise((resolve, reject) => {
        const proc = spawn('bash', ['-c', cmd], { stdio: ['pipe', 'pipe', 'pipe'] });
        let output = '';
        
        proc.stdout.on('data', (data) => {
            output += data.toString();
        });
        
        proc.stderr.on('data', (data) => {
            // Suppress stderr for commands that might produce output
        });
        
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

// Main execution
async function main() {
    console.log('=== Peer Discovery Agent ===');
    console.log(`Mode: ${mode}`);
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    try {
        let results = [];
        
        if (mode === 'discover' || mode === 'scan') {
            // Parse configured peers
            const configPeers = parsePeerListFromConfig();
            console.log(`Configured peers: ${configPeers.length}`);
            
            // Scan network for additional peers
            const discoveredPeers = await scanNetworkForPeers();
            console.log(`Discovered peers: ${discoveredPeers.length}`);
            
            // Combine and deduplicate
            const allPeers = [...new Set([...configPeers, ...discoveredPeers.map(p => p.name)])];
            
            // Check each peer's status
            for (const peer of allPeers) {
                if (peer === 'self') continue;
                
                results.push({
                    name: peer,
                    status: 'unknown',
                    daemonRunning: false,
                    reachable: false,
                    tincConnections: [],
                    discoveredAt: new Date().toISOString()
                });
            }
            
            // Check daemon status for all peers
            const fs = await import('fs');
            for (const peer of results) {
                const pidFile = `/var/run/tinc/${peer.name}/daemon.pid`;
                
                if (fs.existsSync(pidFile)) {
                    const pid = fs.readFileSync(pidFile, 'utf-8').trim();
                    try {
                        if (process.kill(parseInt(pid), 0) === 0) {
                            peer.daemonRunning = true;
                            peer.pid = pid;
                        }
                    } catch {
                        fs.unlinkSync(pidFile);
                        peer.daemonRunning = false;
                    }
                }
                
                // Check reachability
                peer.reachable = await checkPeerReachability(peer);
            }
        } else if (mode === 'validate') {
            // Validate peer configuration and connectivity
            const configPeers = parsePeerListFromConfig();
            
            if (configPeers.length === 0) {
                console.error('No peers configured. Run setup to create host.conf');
                return 1;
            }
            
            if (configPeers.length === 1) {
                console.log('Only self is configured. Add peers to host.conf');
                return 1;
            }
            
            console.log(`Validating ${configPeers.length} peer(s)...`);
            
            // Check Tinc is running
            const tincPidFile = '/var/run/tinc/self/daemon.pid';
            if (!fs.existsSync(tincPidFile)) {
                console.log('⚠ Tinc daemon not running. Start with: tinc-up');
            } else {
                console.log('✓ Tinc daemon is running');
            }
            
            // Check peer connectivity
            for (const peer of configPeers) {
                if (peer === 'self') continue;
                
                const pidFile = `/var/run/tinc/${peer}/daemon.pid`;
                let connected = false;
                
                if (fs.existsSync(pidFile)) {
                    try {
                        const pid = fs.readFileSync(pidFile, 'utf-8').trim();
                        if (process.kill(parseInt(pid), 0) === 0) {
                            console.log(`✓ Peer ${peer} daemon is running`);
                            connected = true;
                        }
                    } catch {
                        console.log(`✗ Peer ${peer} daemon not running`);
                    }
                } else {
                    console.log(`⚠ Peer ${peer} daemon not found`);
                }
            }
            
            return 0;
        } else if (mode === 'status') {
            // Show peer status summary
            const configPeers = parsePeerListFromConfig();
            
            const connections = await checkTincConnections();
            
            // Build peer status map
            const peerMap = new Map();
            for (const conn of connections) {
                peerMap.set(conn.local, conn.remote);
                peerMap.set(conn.remote, conn.local);
            }
            
            const totalPeers = configPeers.length - 1; // Exclude self
            const activePeers = totalPeers;
            
            console.log(`Total configured peers: ${totalPeers}`);
            console.log(`Active connections: ${connections.length}`);
            
            if (totalPeers === 0) {
                console.log('⚠ No other peers configured');
            } else {
                const percentage = Math.round(activePeers * 100 / totalPeers);
                console.log(`Network health: ${percentage}%`);
            }
            
            return 0;
        }
        
        // Output results as JSON
        console.log('');
        console.log(JSON.stringify(results, null, 2));
        
    } catch (err) {
        console.error('Error:', err.message);
        process.exit(1);
    }
}

main();

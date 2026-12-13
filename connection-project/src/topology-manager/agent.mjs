#!/usr/bin/env node
/**
 * Topology Manager Agent - Dynamic topology management and optimization
 * Automatically adjusts network topology based on conditions
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

const CONFIG_DIR = process.env.CONFIG_DIR || './config';
const PEER_REGISTRY = process.env.PEER_REGISTRY || '/tmp/tinc-peer-registry.json';
const HOST_CONF = process.env.HOST_CONF || `${CONFIG_DIR}/host.conf`;

// Topology types
const TOPOLOGY_TYPES = {
    mesh: 'mesh',
    hub_spoke: 'hub_and_spoke',
    hybrid: 'hybrid'
};

// Load peer registry
function loadPeerRegistry() {
    if (!fs.existsSync(PEER_REGISTRY)) {
        return {
            self: null,
            peers: [],
            topology: TOPOLOGY_TYPES.mesh,
            hub: null,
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
            fs.unlinkSync(pidFile);
            return { running: false, pid };
        }
    } catch (err) {
        fs.unlinkSync(pidFile);
        return { running: false, pid };
    }
}

// Calculate network health score (0-100)
function calculateHealthScore() {
    const registry = loadPeerRegistry();
    let score = 100;
    
    // Check self daemon status (-30 if not running)
    const selfStatus = checkDaemonRunning(registry.self);
    if (!selfStatus.running) {
        score -= 30;
    }
    
    // Check peer daemon status (-5 per non-running peer, max -50)
    const peerIssues = registry.peers.filter(p => !checkDaemonRunning(p.name).running);
    const peerPenalty = Math.min(peerIssues.length * 5, 50);
    score -= peerPenalty;
    
    // Check network reachability (-10 per unreachable peer, max -30)
    const unreachableCount = registry.peers.filter(p => !p.reachable || !p.lastSeen).length;
    const reachabilityPenalty = Math.min(unreachableCount * 10, 30);
    score -= reachabilityPenalty;
    
    // Bonus for high connectivity (up to +20)
    const peerCount = registry.peers.length;
    if (peerCount >= 5) {
        // More peers = better resilience in mesh topology
        score += Math.min((peerCount - 5) * 2, 20);
    }
    
    // Penalty for topology issues (-15 per issue)
    if (registry.topology === TOPOLOGY_TYPES.hub_spoke || registry.topology === TOPOLOGY_TYPES.hybrid) {
        // Check if hub is running and has enough spokes
        const hub = Object.entries(registry.peers)
            .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 });
        
        if (hub && hub[1] < Math.max(3, registry.peers.length / 2)) {
            score -= 15; // Hub has too few spokes
        }
    }
    
    return Math.max(0, Math.min(score, 100));
}

// Determine optimal topology based on current conditions
function determineOptimalTopology() {
    const registry = loadPeerRegistry();
    
    if (registry.peers.length < 2) {
        return TOPOLOGY_TYPES.mesh; // Default for small networks
    }
    
    // Calculate peer metrics
    const peerStats = registry.peers.map(peer => ({
        name: peer.name,
        degree: registry.peers.reduce((sum, p) => sum + 
            (p.connections && p.connections.includes(peer.name) ? 1 : 0), 0),
        status: peer.status || 'unknown'
    }));
    
    // Find the hub (peer with highest degree)
    const hub = peerStats.reduce((max, curr) => curr.degree > max.degree ? curr : max);
    const hubDegree = hub.degree;
    
    // Calculate average degree
    const avgDegree = peerStats.reduce((sum, curr) => sum + curr.degree, 0) / peerStats.length;
    
    // Network health score
    const healthScore = calculateHealthScore();
    
    // Determine optimal topology
    if (hubDegree > avgDegree * 2 && healthScore > 70) {
        return TOPOLOGY_TYPES.hub_spoke;
    } else if (healthScore > 60) {
        return TOPOLOGY_TYPES.mesh;
    } else if (registry.peers.length > 4) {
        return TOPOLOGY_TYPES.hybrid;
    } else {
        return TOPOLOGY_TYPES.mesh; // Default fallback
    }
}

// Automatically adjust topology to optimal
async function autoAdjustTopology() {
    console.log('=== Automatic Topology Adjustment ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const registry = loadPeerRegistry();
    
    if (registry.peers.length < 2) {
        console.log('Insufficient peers. Cannot determine optimal topology.');
        return null;
    }
    
    const currentTopology = registry.topology || 'none';
    const optimalTopology = determineOptimalTopology();
    
    console.log('Current Topology: ' + currentTopology);
    console.log('Optimal Topology: ' + optimalTopology);
    
    if (currentTopology === optimalTopology) {
        console.log('✓ Current topology is optimal. No action needed.');
        return currentTopology;
    } else {
        console.log(`⚠ Topology change recommended: ${currentTopology} -> ${optimalTopology}`);
        
        // Calculate reason for change
        const peerCount = registry.peers.length + 1;
        let reason = '';
        
        if (optimalTopology === TOPOLOGY_TYPES.mesh) {
            reason = `Network has ${peerCount} peers. Mesh provides better resilience.`;
        } else if (optimalTopology === TOPOLOGY_TYPES.hub_spoke) {
            const hub = Object.entries(registry.peers)
                .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 });
            reason = `Peer ${hub[0]} has high connectivity (${hub[1]} connections). Hub-and-spoke is more efficient.`;
        } else if (optimalTopology === TOPOLOGY_TYPES.hybrid) {
            reason = 'Balanced network with ${peerCount} peers benefits from hybrid topology.';
        }
        
        console.log(`Reason: ${reason}`);
        console.log('');
        console.log('To apply this change, run: tinc-down, then pegboard peers add <peer>, then tinc-up');
    }
    
    return optimalTopology;
}

// Manually set topology
function setTopology(topologyType) {
    if (!TOPOLOGY_TYPES[topologyType]) {
        console.error(`Invalid topology type: ${topologyType}`);
        console.log('Valid types:', Object.values(TOPOLOGY_TYPES).join(', '));
        return false;
    }
    
    const registry = loadPeerRegistry();
    
    if (registry.topology === topologyType) {
        console.log(`Topology already set to: ${topologyType}`);
    } else {
        console.log(`Changing topology from ${registry.topology} to: ${topologyType}`);
    }
    
    registry.topology = topologyType;
    registry.lastUpdated = new Date().toISOString();
    
    // Set hub if this is hub_spoke or hybrid
    if (topologyType === TOPOLOGY_TYPES.hub_spoke || topologyType === TOPOLOGY_TYPES.hybrid) {
        const hub = Object.entries(registry.peers)
            .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 });
        registry.hub = hub ? hub[0] : null;
    } else {
        registry.hub = null;
    }
    
    savePeerRegistry(registry);
    
    console.log(`✓ Topology set to: ${topologyType}`);
    return true;
}

// Optimize topology connections
async function optimizeTopology() {
    console.log('=== Topology Optimization ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const registry = loadPeerRegistry();
    
    if (!registry.topology) {
        console.log('⚠ No topology configured. Set one first with "set" command.');
        return false;
    }
    
    console.log(`Current Topology: ${registry.topology}`);
    
    // Get current peer connections
    const currentConnections = [];
    
    for (const peer of registry.peers) {
        // In real implementation, get actual Tinc connections
        // For now, use registry connections if available
        const connections = peer.connections || [];
        currentConnections.push(...connections.map(c => ({ from: peer.name, to: c })));
    }
    
    // Remove duplicate connections
    const uniqueConnections = currentConnections.filter(
        (conn, i) => currentConnections.indexOf(conn) === i
    );
    
    // Determine required connections based on topology
    let targetConnections = [];
    
    if (registry.topology === TOPOLOGY_TYPES.mesh) {
        // All peers connected to all other peers
        for (const peer of registry.peers) {
            for (const otherPeer of registry.peers) {
                if (peer.name < otherPeer.name) {
                    targetConnections.push({ from: peer.name, to: otherPeer.name });
                }
            }
        }
    } else if (registry.topology === TOPOLOGY_TYPES.hub_spoke) {
        // Hub connected to all spokes
        const hub = Object.entries(registry.peers)
            .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 });
        
        for (const peer of registry.peers) {
            if (peer.name !== hub[0] && !uniqueConnections.some(c => c.from === peer.name || c.to === peer.name)) {
                targetConnections.push({ from: hub[0], to: peer.name });
            }
        }
    } else if (registry.topology === TOPOLOGY_TYPES.hybrid) {
        // Hub with mesh cluster
        const hub = Object.entries(registry.peers)
            .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 });
        
        // Hub connects to all peers
        for (const peer of registry.peers) {
            if (peer.name !== hub[0] && !uniqueConnections.some(c => c.from === peer.name || c.to === peer.name)) {
                targetConnections.push({ from: hub[0], to: peer.name });
            }
        }
        
        // Add mesh connections for close peers
        const hubNeighbors = uniqueConnections.filter(c => c.from === hub[0] || c.to === hub[0])
            .map(c => c.from === hub[0] ? c.to : c.from);
        
        for (let i = 0; i < hubNeighbors.length - 1; i++) {
            for (let j = i + 1; j < hubNeighbors.length; j++) {
                targetConnections.push({ 
                    from: hubNeighbors[i], 
                    to: hubNeighbors[j] 
                });
            }
        }
    }
    
    // Compare current vs target connections
    const diff = [];
    
    // Find connections to add
    for (const target of targetConnections) {
        if (!uniqueConnections.some(c => 
            (c.from === target.from && c.to === target.to) ||
            (c.from === target.to && c.to === target.from)
        )) {
            diff.push({ type: 'add', ...target });
        }
    }
    
    // Find connections to remove (if in excess)
    const targetSet = new Set(targetConnections.map(c => `${c.from}-${c.to}`));
    for (const current of uniqueConnections) {
        const key = `${current.from}-${current.to}`;
        if (!targetSet.has(key)) {
            diff.push({ type: 'remove', ...current });
        }
    }
    
    console.log('Connection Diff:');
    console.log(`  Add: ${diff.filter(d => d.type === 'add').length}`);
    console.log(`  Remove: ${diff.filter(d => d.type === 'remove').length}`);
    
    if (diff.length === 0) {
        console.log('✓ No changes needed. Topology is optimized.');
        return true;
    }
    
    console.log('\nTo apply changes:');
    for (const change of diff) {
        if (change.type === 'add') {
            console.log(`  tinc-up ${change.to} --add-peer ${change.from}`);
        } else {
            console.log(`  tinc-down ${change.from}`);
        }
    }
    
    return diff;
}

// Show topology status
function showStatus() {
    console.log('=== Topology Manager Status ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const registry = loadPeerRegistry();
    
    console.log('Topology Configuration:');
    console.log(`  Current: ${registry.topology || 'not set'}`);
    console.log(`  Hub: ${registry.hub || 'none'}`);
    console.log(`  Last Updated: ${registry.lastUpdated}`);
    
    if (registry.topology) {
        console.log('\nTopology Details:');
        
        const peerCount = registry.peers.length + 1; // Include self
        
        if (registry.topology === TOPOLOGY_TYPES.mesh) {
            console.log(`  Type: Mesh`);
            const maxConnections = peerCount * (peerCount - 1) / 2;
            console.log(`  Max connections: ${maxConnections}`);
        } else if (registry.topology === TOPOLOGY_TYPES.hub_spoke) {
            console.log(`  Type: Hub-and-Spoke`);
            const hub = Object.entries(registry.peers)
                .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 });
            console.log(`  Hub: ${hub ? hub[0] : 'none'}`);
            console.log(`  Spokes: ${registry.peers.length - (hub ? 1 : 0)}`);
        } else if (registry.topology === TOPOLOGY_TYPES.hybrid) {
            console.log(`  Type: Hybrid`);
            const hub = Object.entries(registry.peers)
                .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 });
            console.log(`  Hub: ${hub ? hub[0] : 'none'}`);
            console.log(`  Mesh cluster: ${hub ? hub[1] : 'none'}`);
        }
    } else {
        console.log('  ⚠ No topology configured');
    }
    
    // Health assessment
    const healthScore = calculateHealthScore();
    console.log('\nNetwork Health Score:');
    console.log(`  Score: ${healthScore}/100`);
    
    let healthStatus = 'excellent';
    if (healthScore < 90) healthStatus = 'good';
    if (healthScore < 75) healthStatus = 'fair';
    if (healthScore < 50) healthStatus = 'poor';
    
    console.log(`  Status: ${healthStatus}`);
    
    // Recommendations
    const optimalTopology = determineOptimalTopology();
    const currentTopology = registry.topology || 'none';
    
    if (currentTopology !== optimalTopology && currentTopology !== 'none') {
        console.log('\n🔧 Recommendation:');
        console.log(`  Consider changing to topology: ${optimalTopology}`);
    } else if (healthScore < 75) {
        console.log('\n⚠ Health Warning:');
        console.log(`  Network health is low (${healthScore}/100).`);
        console.log('  Check peer connections and daemon status.');
    } else {
        console.log('\n✓ Network is healthy');
    }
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
    const mode = args[0]; // auto-optimze, set, check-health, status
    
    if (!mode) {
        console.error('Usage: pegboard topology [auto-optimize|set <type>|check-health|status]');
        console.error('');
        console.error('Commands:');
        console.error('  auto-optimize    - Automatically adjust topology to optimal');
        console.error('  set <type>       - Manually set the desired topology type');
        console.error('  check-health     - Check and display network health score');
        console.error('  status           - Show topology manager status');
        return 1;
    }
    
    if (mode === 'auto-optimize') {
        return autoAdjustTopology();
    } else if (mode === 'set') {
        const topologyType = args[1];
        return setTopology(topologyType);
    } else if (mode === 'check-health') {
        return checkHealth();
    } else if (mode === 'status') {
        return showStatus();
    } else {
        console.error(`Unknown command: ${mode}`);
        return 1;
    }
}

// Check network health
function checkHealth() {
    const registry = loadPeerRegistry();
    
    if (!registry.topology) {
        console.log('⚠ No topology configured. Cannot calculate health score.');
        return { score: 0, issues: ['No topology configured'] };
    }
    
    const healthScore = calculateHealthScore();
    return { score: healthScore, issues: getIssuesFromHealth(healthScore) };
}

// Get specific issues from health score
function getIssuesFromHealth(score) {
    const issues = [];
    
    if (score < 50) {
        issues.push('Critical: Very low network health');
    } else if (score < 75) {
        issues.push('Warning: Low network health');
    }
    
    // Check specific components
    const registry = loadPeerRegistry();
    
    if (!checkDaemonRunning(registry.self).running) {
        issues.push('Self daemon not running');
    }
    
    const nonRunningPeers = registry.peers.filter(p => !checkDaemonRunning(p.name).running);
    if (nonRunningPeers.length > registry.peers.length * 0.3) {
        issues.push(`Many peers offline: ${nonRunningPeers.length} of ${registry.peers.length}`);
    }
    
    return issues;
}

// Execute main
main();

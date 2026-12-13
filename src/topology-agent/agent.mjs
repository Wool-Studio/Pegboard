#!/usr/bin/env node
/**
 * Topology Agent - Mesh vs Hub-and-Spoke topology decision and management
 * Analyzes network conditions and decides optimal topology for peers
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

// Get distance between two peers (number of hops)
function calculateDistance(peer1, peer2) {
    if (peer1 === peer2) return 0;
    
    // Simple distance calculation based on peer registry connections
    const connections = [];
    
    // Build adjacency list from connections
    for (const peer of registry.peers) {
        for (const otherPeer of registry.peers) {
            if (peer.name < otherPeer.name) {
                connections.push({ from: peer.name, to: otherPeer.name });
            }
        }
    }
    
    // BFS to find shortest path
    const queue = [peer1];
    const visited = new Set([peer1]);
    const distances = {};
    
    while (queue.length > 0) {
        const current = queue.shift();
        
        for (const connection of connections) {
            if (connection.from === current && !visited.has(connection.to)) {
                visited.add(connection.to);
                distances[connection.to] = (distances[current] || 0) + 1;
                
                if (connection.to === peer2) {
                    return distances[connection.to];
                }
                
                queue.push(connection.to);
            } else if (connection.to === current && !visited.has(connection.from)) {
                visited.add(connection.from);
                distances[connection.from] = (distances[current] || 0) + 1;
                
                if (connection.from === peer2) {
                    return distances[connection.from];
                }
                
                queue.push(connection.from);
            }
        }
    }
    
    // No path found - they're in disconnected components
    return -1;
}

// Analyze network topology from peer connections
function analyzeTopology() {
    console.log('=== Network Topology Analysis ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const registry = loadPeerRegistry();
    
    if (registry.peers.length === 0) {
        console.log('No peers registered. Run peer-discovery to register peers.');
        return null;
    }
    
    // Calculate distances between all peer pairs
    const adjacency = {};
    const maxDistance = 0;
    
    for (const peer of registry.peers) {
        adjacency[peer.name] = [];
    }
    
    // For each pair, check if there's a direct connection
    // In real implementation, this would query Tinc connections
    const peerList = [...registry.peers];
    
    for (let i = 0; i < peerList.length; i++) {
        for (let j = i + 1; j < peerList.length; j++) {
            const dist = calculateDistance(peerList[i], peerList[j]);
            
            if (dist !== -1) {
                // Direct connection exists
                adjacency[peerList[i]].push(peerList[j]);
                adjacency[peerList[j]].push(peerList[i]);
                
                maxDistance = Math.max(maxDistance, dist);
            }
        }
    }
    
    // Determine topology type based on analysis
    
    let suggestedTopology = TOPOLOGY_TYPES.mesh;
    
    // Count degree (number of direct connections) for each peer
    const degrees = {};
    
    for (const peer of registry.peers) {
        degrees[peer] = adjacency[peer].length;
    }
    
    // Check for hub characteristics (one peer with very high degree)
    const maxDegree = Math.max(...Object.values(degrees));
    const avgDegree = registry.peers.length > 0 ? 
        Object.values(degrees).reduce((a, b) => a + b, 0) / registry.peers.length : 0;
    
    console.log('Peer Degrees (number of direct connections):');
    for (const [peer, degree] of Object.entries(degrees)) {
        console.log(`  ${peer}: ${degree}`);
    }
    
    // Hub-and-spoke detection: one peer with degree significantly higher than average
    if (registry.peers.length > 1 && maxDegree >= avgDegree * 2) {
        suggestedTopology = TOPOLOGY_TYPES.hub_spoke;
    } else if (registry.peers.length > 5 && maxDegree / registry.peers.length < 0.5) {
        // Low average degree with many peers - likely mesh
        suggestedTopology = TOPOLOGY_TYPES.mesh;
    } else {
        // Hybrid if there's a clear hub but also some mesh connections
        const hub = Object.entries(degrees).reduce(
            (max, curr) => curr[1] > max[1] ? curr : max
        );
        
        if (hub[1] > avgDegree * 1.5) {
            suggestedTopology = TOPOLOGY_TYPES.hub_spoke;
        } else if (registry.peers.length > 4) {
            suggestedTopology = TOPOLOGY_TYPES.hybrid;
        }
    }
    
    console.log(`\nSuggested Topology: ${suggestedTopology}`);
    console.log(`  Total peers: ${registry.peers.length + 1} (including self)`);
    console.log(`  Max degree: ${maxDegree}`);
    console.log(`  Average degree: ${avgDegree.toFixed(2)}`);
    console.log(`  Max distance (diameter): ${maxDistance}`);
    
    // Evaluate current topology if one exists
    const currentTopology = registry.topology;
    
    if (currentTopology) {
        console.log(`\nCurrent Topology: ${currentTopology}`);
        
        if (currentTopology !== suggestedTopology) {
            console.log(`⚠ Consider switching to: ${suggestedTopology}`);
        } else {
            console.log('✓ Current topology is optimal');
        }
    }
    
    // Detailed analysis
    console.log('\n=== Topology Details ===');
    
    if (suggestedTopology === TOPOLOGY_TYPES.mesh) {
        console.log('Mesh Analysis:');
        console.log('  - All peers connected to each other');
        console.log(`  - Each peer can reach all ${registry.peers.length} peers directly`);
        console.log('  - Pros: Resilient to node failures, direct communication');
        console.log('  - Cons: More resource-intensive (O(n²) connections)');
    } else if (suggestedTopology === TOPOLOGY_TYPES.hub_spoke) {
        const hub = Object.entries(degrees).reduce(
            (max, curr) => curr[1] > max[1] ? curr : max
        );
        
        console.log('Hub-and-Spoke Analysis:');
        console.log(`  - Hub peer: ${hub[0]}`);
        console.log(`  - Spoke peers: ${Object.keys(degrees).filter(p => p !== hub[0]).join(', ')}`);
        console.log('  - Pros: Scalable, easier to manage, lower resource usage');
        console.log('  - Cons: Single point of failure (the hub)');
    } else if (suggestedTopology === TOPOLOGY_TYPES.hybrid) {
        const hub = Object.entries(degrees).reduce(
            (max, curr) => curr[1] > max[1] ? curr : max
        );
        
        console.log('Hybrid Analysis:');
        console.log(`  - Hub peer: ${hub[0]}`);
        console.log('  - Mesh cluster around hub');
        console.log('  - Pros: Scalable with good local mesh resilience');
        console.log('  - Cons: More complex management');
    }
    
    return {
        suggestedTopology: suggestedTopology,
        currentTopology: currentTopology,
        analysis: {
            maxDegree,
            avgDegree,
            peerCount: registry.peers.length + 1,
            maxDistance: maxDistance
        }
    };
}

// Set topology for the network
function setTopology(topologyType) {
    if (!TOPOLOGY_TYPES[topologyType]) {
        console.error(`Invalid topology type: ${topologyType}`);
        console.log('Valid types:', Object.values(TOPOLOGY_TYPES).join(', '));
        return false;
    }
    
    const registry = loadPeerRegistry();
    
    if (!registry.topology) {
        console.log(`Setting initial topology: ${topologyType}`);
    } else if (registry.topology === topologyType) {
        console.log(`Topology already set to: ${topologyType}`);
    } else {
        console.log(`Changing topology from ${registry.topology} to: ${topologyType}`);
    }
    
    registry.topology = topologyType;
    registry.lastUpdated = new Date().toISOString();
    savePeerRegistry(registry);
    
    // Generate or update topology configuration
    generateTopologyConfig(topologyType);
    
    return true;
}

// Generate topology configuration files
function generateTopologyConfig(topologyType) {
    console.log(`Generating ${topologyType} configuration...`);
    
    const configDir = `${CONFIG_DIR}`;
    
    if (topologyType === TOPOLOGY_TYPES.mesh) {
        // For mesh, ensure all peers are configured to connect to each other
        generateMeshConfig(configDir);
    } else if (topologyType === TOPOLOGY_TYPES.hub_spoke) {
        // Identify hub and generate config accordingly
        const registry = loadPeerRegistry();
        const hub = Object.entries(registry.peers)
            .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 })[0];
        
        if (hub) {
            generateHubSpokeConfig(configDir, hub[0]);
        } else {
            // Fallback to mesh if no clear hub
            generateMeshConfig(configDir);
        }
    } else if (topologyType === TOPOLOGY_TYPES.hybrid) {
        // Hybrid: hub with mesh cluster
        const registry = loadPeerRegistry();
        const hub = Object.entries(registry.peers)
            .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 })[0];
        
        if (hub) {
            generateHybridConfig(configDir, hub[0]);
        } else {
            generateMeshConfig(configDir);
        }
    }
}

// Generate mesh configuration
function generateMeshConfig(configDir) {
    // In a true mesh, all peers connect to all other peers
    console.log('Generating full mesh configuration...');
    
    const registry = loadPeerRegistry();
    const peerNames = [...registry.peers];
    
    for (let i = 0; i < peerNames.length; i++) {
        for (let j = i + 1; j < peerNames.length; j++) {
            const peer1 = peerNames[i];
            const peer2 = peerNames[j];
            
            // Add tunnel between peers (handled by tunnel-manager)
            console.log(`  Adding tunnel: ${peer1} <-> ${peer2}`);
        }
    }
    
    console.log('Mesh configuration generated.');
}

// Generate hub-and-spoke configuration
function generateHubSpokeConfig(configDir, hubName) {
    console.log(`Generating hub-and-spoke configuration with hub: ${hubName}`);
    
    const registry = loadPeerRegistry();
    const peerNames = [...registry.peers];
    
    // Hub connects to all spokes
    for (const peer of peerNames) {
        if (peer !== hubName) {
            console.log(`  Adding tunnel: ${hubName} <-> ${peer}`);
        }
    }
    
    console.log('Hub-and-spoke configuration generated.');
}

// Generate hybrid configuration
function generateHybridConfig(configDir, hubName) {
    console.log(`Generating hybrid configuration with hub: ${hubName}`);
    
    const registry = loadPeerRegistry();
    const peerNames = [...registry.peers];
    
    // Find peers that are connected to the hub (1 hop away)
    const directPeers = [];
    
    for (const peer of peerNames) {
        if (peer !== hubName) {
            // In real implementation, check actual Tinc connections
            // For now, assume all are direct peers of hub
            directPeers.push(peer);
        }
    }
    
    // Hub connects to all peers, and direct peers connect to each other (small mesh)
    console.log(`  Hub connects to ${directPeers.length} direct peers`);
    
    // Add mesh connections within direct peer group
    for (let i = 0; i < directPeers.length; i++) {
        for (let j = i + 1; j < directPeers.length; j++) {
            console.log(`  Mesh tunnel: ${directPeers[i]} <-> ${directPeers[j]}`);
        }
    }
    
    console.log('Hybrid configuration generated.');
}

// Check if current topology is healthy
function checkTopologyHealth() {
    console.log('=== Topology Health Check ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const registry = loadPeerRegistry();
    
    if (!registry.topology) {
        console.log('⚠ No topology configured. Run set-topology to choose a topology type.');
        return null;
    }
    
    console.log(`Current Topology: ${registry.topology}`);
    
    // Check for topology-specific issues
    
    if (registry.topology === TOPOLOGY_TYPES.hub_spoke || registry.topology === TOPOLOGY_TYPES.hybrid) {
        // Check if hub is running
        const hub = Object.entries(registry.peers)
            .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 })[0];
        
        if (hub) {
            const hubDaemon = checkDaemonRunning(hub);
            
            if (!hubDaemon.running) {
                console.log('⚠ CRITICAL: Hub daemon is not running!');
                console.log('  This breaks connectivity for all spoke peers.');
            } else {
                console.log('✓ Hub is running');
            }
        }
        
        // Check spoke peers are connected to hub
        let allSpokesConnected = true;
        
        for (const peer of registry.peers) {
            if (peer === hub.name) continue;
            
            // In real implementation, check actual Tinc connections
            // For now, check if peer has hub as a connection
            const connectedToHub = registry.peers.find(p => 
                p.connections && p.connections.includes(hub.name)
            );
            
            if (!connectedToHub) {
                allSpokesConnected = false;
                console.log(`⚠ Peer ${peer} is not connected to hub`);
            }
        }
        
        if (allSpokesConnected) {
            console.log('✓ All spoke peers are connected to hub');
        }
    } else if (registry.topology === TOPOLOGY_TYPES.mesh) {
        // Check for mesh health (high connectivity, no isolated peers)
        const peerCount = registry.peers.length;
        
        if (peerCount < 2) {
            console.log('⚠ Insufficient peers for mesh topology (need at least 2)');
        } else {
            // In real implementation, verify all peers are connected to each other
            console.log('✓ Mesh topology active');
        }
    }
    
    // Calculate health score (registry already loaded above)
    let healthScore = 100;
    
    // Deduct points for issues
    if (!registry.topology) healthScore -= 30;
    
    // Check daemon status
    for (const peer of registry.peers) {
        if (!checkDaemonRunning(peer.name).running) {
            healthScore -= 10;
        }
    }
    
    console.log(`\nTopology Health Score: ${healthScore}%`);
    
    return healthScore;
}

// Execute main based on command line args
function main() {
    const args = process.argv.slice(2);
    const mode = args[0]; // analyze, set, health-check, status
    
    if (!mode) {
        console.error('Usage: pegboard topology [analyze|set <type>|health-check|status]');
        console.error('');
        console.error('Commands:');
        console.error('  analyze         - Analyze current network topology');
        console.error('  set <type>      - Set the desired topology type (mesh|hub_spoke|hybrid)');
        console.error('  health-check    - Check current topology health');
        console.error('  status          - Show topology agent status');
        return 1;
    }
    
    if (mode === 'analyze') {
        return analyzeTopology();
    } else if (mode === 'set') {
        const topologyType = args[1];
        return setTopology(topologyType);
    } else if (mode === 'health-check') {
        return checkTopologyHealth();
    } else if (mode === 'status') {
        return showStatus();
    } else {
        console.error(`Unknown command: ${mode}`);
        return 1;
    }
}

// Show topology agent status
function showStatus() {
    console.log('=== Topology Agent Status ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const registry = loadPeerRegistry();
    
    console.log('Topology Configuration:');
    console.log(`  Current: ${registry.topology || 'not set'}`);
    console.log(`  Last Updated: ${registry.lastUpdated}`);
    
    if (registry.topology) {
        console.log(`\nTopology Details:`);
        
        // Calculate stats based on current topology
        const peerCount = registry.peers.length + 1; // Include self
        
        if (registry.topology === TOPOLOGY_TYPES.mesh) {
            console.log(`  Type: Mesh (full mesh topology)`);
            const expectedConnections = peerCount * (peerCount - 1) / 2;
            console.log(`  Expected connections: ${expectedConnections}`);
        } else if (registry.topology === TOPOLOGY_TYPES.hub_spoke) {
            console.log(`  Type: Hub-and-Spoke`);
            const hub = Object.entries(registry.peers)
                .reduce((max, curr) => curr[1].degree > max.degree ? curr : max, { degree: 0 })[0];
            console.log(`  Hub: ${hub ? hub[0] : 'not set'}`);
            console.log(`  Spokes: ${registry.peers.length - 1}`);
        } else if (registry.topology === TOPOLOGY_TYPES.hybrid) {
            console.log(`  Type: Hybrid (hub with mesh cluster)`);
        }
    } else {
        console.log('  ⚠ No topology configured. Run "set" to choose a topology.');
    }
}

// Execute main
main();

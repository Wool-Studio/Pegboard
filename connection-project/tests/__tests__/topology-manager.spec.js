/**
 * Topology Manager Unit Tests
 * Tests for topology-manager/agent.mjs functions
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

// Import the topology manager (mocked for testing)
const CONFIG_DIR = './config';
const PEER_REGISTRY = '/tmp/test-peer-registry.json';

// Mock functions (replace with actual implementation for real testing)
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
    return 'test-node';
}

// Check if Tinc daemon is running for a peer
function checkDaemonRunning(peerName) {
    const pidFile = `/var/run/tinc/${peerName}/daemon.pid`;
    
    if (!fs.existsSync(pidFile)) {
        return { running: false, pid: null };
    }
    
    const pid = fs.readFileSync(pidFile, 'utf-8').trim();
    
    try {
        // Check if process exists
        const { execSync } = require('child_process');
        execSync(`kill -0 ${pid} 2>/dev/null`);
        return { running: true, pid };
    } catch (err) {
        // Process doesn't exist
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
        const peerDegrees = {};
        registry.peers.forEach(peer => {
            peerDegrees[peer.name] = (peer.connections && peer.connections.length) || 0;
        });
        
        const hub = Object.entries(peerDegrees)
            .reduce((max, curr) => (curr[1] > max[1]) ? curr : max, { degree: 0 });
        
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
    const hub = peerStats.reduce((max, curr) => (curr.degree > max.degree) ? curr : max, { degree: 0 });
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

// Main execution based on command line args
function main(args) {
    const mode = args[0]; // auto-optimize, set, check-health, status
    
    if (!mode) {
        console.error('Usage: topology-manager [auto-optimize|set <type>|check-health|status]');
        console.error('');
        console.error('Commands:');
        console.error('  auto-optimize    - Automatically adjust topology to optimal');
        console.error('  set <type>       - Manually set the desired topology type');
        console.error('  check-health     - Check and display network health score');
        console.error('  status           - Show topology manager status');
        return null;
    }
    
    if (mode === 'auto-optimize') {
        return determineOptimalTopology();
    } else if (mode === 'set') {
        const topologyType = args[1];
        return setTopology(topologyType);
    } else if (mode === 'check-health') {
        return calculateHealthScore();
    } else if (mode === 'status') {
        return showStatus();
    }
    
    return null;
}

// Manually set topology
function setTopology(topologyType) {
    if (!TOPOLOGY_TYPES[topologyType]) {
        throw new Error(`Invalid topology type: ${topologyType}. Valid types: ${Object.values(TOPOLOGY_TYPES).join(', ')}`);
    }
    
    const registry = loadPeerRegistry();
    
    if (registry.topology === topologyType) {
        return { changed: false, current: registry.topology, target: topologyType };
    } else {
        return { changed: true, current: registry.topology, target: topologyType };
    }
    
    registry.topology = topologyType;
    registry.lastUpdated = new Date().toISOString();
    
    // Set hub if this is hub_spoke or hybrid
    if (topologyType === TOPOLOGY_TYPES.hub_spoke || topologyType === TOPOLOGY_TYPES.hybrid) {
        const peerDegrees = {};
        registry.peers.forEach(peer => {
            peerDegrees[peer.name] = (peer.connections && peer.connections.length) || 0;
        });
        
        const hub = Object.entries(peerDegrees)
            .reduce((max, curr) => (curr[1] > max[1]) ? curr : max, { degree: 0 });
        registry.hub = hub ? hub[0] : null;
    } else {
        registry.hub = null;
    }
    
    savePeerRegistry(registry);
    
    return { success: true, topology: topologyType };
}

// Show topology status
function showStatus() {
    const registry = loadPeerRegistry();
    
    return {
        topology: registry.topology || 'not set',
        hub: registry.hub || 'none',
        lastUpdated: registry.lastUpdated,
        peerCount: registry.peers.length + 1, // Include self
        healthScore: calculateHealthScore()
    };
}

// Test suite
describe('Topology Manager Unit Tests', () => {
    const TEST_REGISTRY = PEER_REGISTRY;
    
    beforeEach(() => {
        // Clean up test registry before each test
        if (fs.existsSync(TEST_REGISTRY)) {
            fs.unlinkSync(TEST_REGISTRY);
        }
    });
    
    afterEach(() => {
        // Clean up test registry after each test
        if (fs.existsSync(TEST_REGISTRY)) {
            fs.unlinkSync(TEST_REGISTRY);
        }
    });
    
    describe('calculateHealthScore()', () => {
        test('should return 100 for perfect network health', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-3', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-4', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-5', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            // Mock daemon check to return running
            const originalCheckDaemon = checkDaemonRunning;
            checkDaemonRunning = (peerName) => {
                return { running: true, pid: '1234' };
            };
            
            const score = calculateHealthScore();
            
            expect(score).toBe(100);
            
            // Restore original function
            checkDaemonRunning = originalCheckDaemon;
        });
        
        test('should penalize for self daemon not running (-30)', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const score = calculateHealthScore();
            
            expect(score).toBeLessThan(100);
            expect(score).toBeGreaterThanOrEqual(70); // 100 - 30
        });
        
        test('should penalize for peer daemons not running (-5 per peer, max -50)', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const originalCheckDaemon = checkDaemonRunning;
            checkDaemonRunning = (peerName) => {
                if (peerName === 'self-node') return { running: true, pid: '1234' };
                if (peerName === 'peer-1') return { running: false, pid: null };
                if (peerName === 'peer-2') return { running: false, pid: null };
                return { running: true, pid: '1234' };
            };
            
            const score = calculateHealthScore();
            
            expect(score).toBeLessThan(100);
            // 2 peers not running = -10 (capped at -50)
            expect(score).toBeGreaterThanOrEqual(90);
            
            // Restore original function
            checkDaemonRunning = originalCheckDaemon;
        });
        
        test('should penalize for unreachable peers (-10 per peer, max -30)', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-2', reachable: false, lastSeen: null }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const score = calculateHealthScore();
            
            expect(score).toBeLessThan(100);
            expect(score).toBeGreaterThanOrEqual(70); // 100 - 10
        });
        
        test('should add bonus for high connectivity mesh (up to +20)', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-3', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-4', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-5', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-6', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const score = calculateHealthScore();
            
            expect(score).toBeGreaterThan(100); // Bonus for 6 peers (5 + 1)
        });
        
        test('should cap health score at 0 and 100', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: false, lastSeen: null },
                    { name: 'peer-2', reachable: false, lastSeen: null },
                    { name: 'peer-3', reachable: false, lastSeen: null },
                    { name: 'peer-4', reachable: false, lastSeen: null },
                    { name: 'peer-5', reachable: false, lastSeen: null }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const score = calculateHealthScore();
            
            expect(score).toBe(0); // All penalties applied
        });
        
        test('should penalize hub with too few spokes in hub_spoke topology', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString(), connections: ['peer-2'] },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString(), connections: [] },
                    { name: 'peer-3', reachable: true, lastSeen: new Date().toISOString(), connections: [] }
                ],
                topology: TOPOLOGY_TYPES.hub_spoke,
                hub: 'peer-1'
            });
            
            // peer-1 has only 1 connection, but needs at least max(3, 3/2) = 2
            const score = calculateHealthScore();
            
            expect(score).toBeLessThan(100);
            expect(score).toBe(85); // 100 - 15 for hub with too few spokes
        });
    });
    
    describe('determineOptimalTopology()', () => {
        test('should choose mesh topology for small networks (< 2 peers)', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const optimal = determineOptimalTopology();
            
            expect(optimal).toBe(TOPOLOGY_TYPES.mesh);
        });
        
        test('should choose mesh topology for 2-4 peers (default)', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const optimal = determineOptimalTopology();
            
            expect(optimal).toBe(TOPOLOGY_TYPES.mesh);
        });
        
        test('should choose hub_spoke topology for medium networks with high hub degree', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString(), connections: ['peer-2', 'peer-3'] },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString(), connections: ['peer-1'] },
                    { name: 'peer-3', reachable: true, lastSeen: new Date().toISOString(), connections: ['peer-1'] }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const optimal = determineOptimalTopology();
            
            // peer-1 has degree 2, avg degree = (2+1+1)/3 = 1.33
            // hubDegree (2) > avgDegree * 2 (2.66)? No, but healthScore should be high
            // For this test, we'll need to mock checkDaemonRunning to return true for all peers
            const originalCheckDaemon = checkDaemonRunning;
            checkDaemonRunning = (peerName) => { return { running: true, pid: '1234' }; };
            
            const optimal = determineOptimalTopology();
            
            expect(optimal).toBe(TOPOLOGY_TYPES.hub_spoke);
            
            // Restore original function
            checkDaemonRunning = originalCheckDaemon;
        });
        
        test('should choose hybrid topology for large networks (> 4 peers)', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-3', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-4', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-5', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const optimal = determineOptimalTopology();
            
            expect(optimal).toBe(TOPOLOGY_TYPES.hybrid);
        });
        
        test('should choose mesh topology when healthScore is high (> 60)', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.hub_spoke,
                hub: 'peer-1'
            });
            
            const originalCheckDaemon = checkDaemonRunning;
            checkDaemonRunning = (peerName) => { return { running: true, pid: '1234' }; };
            
            const optimal = determineOptimalTopology();
            
            expect(optimal).toBe(TOPOLOGY_TYPES.mesh);
            
            // Restore original function
            checkDaemonRunning = originalCheckDaemon;
        });
    });
    
    describe('setTopology()', () => {
        test('should fail on invalid topology type', () => {
            const result = setTopology('invalid_type');
            
            expect(result).toBeInstanceOf(Error);
        });
        
        test('should return success when changing topology', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const result = setTopology(TOPOLOGY_TYPES.hub_spoke);
            
            expect(result.current).toBe(TOPOLOGY_TYPES.mesh);
            expect(result.target).toBe(TOPOLOGY_TYPES.hub_spoke);
            expect(result.success).toBe(true);
        });
        
        test('should return unchanged when topology already matches', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const result = setTopology(TOPOLOGY_TYPES.mesh);
            
            expect(result.changed).toBe(false);
        });
        
        test('should set hub for hub_spoke topology', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-3', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.hub_spoke,
                hub: null
            });
            
            const result = setTopology(TOPOLOGY_TYPES.hub_spoke);
            
            expect(result.success).toBe(true);
            // Hub should be set to peer with most connections
        });
    });
    
    describe('showStatus()', () => {
        test('should return status for mesh topology', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const status = showStatus();
            
            expect(status.topology).toBe(TOPOLOGY_TYPES.mesh);
            expect(status.hub).toBe('none');
            expect(status.peerCount).toBe(3); // Include self
        });
        
        test('should return status for hub_spoke topology', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() },
                    { name: 'peer-2', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.hub_spoke,
                hub: 'peer-1'
            });
            
            const status = showStatus();
            
            expect(status.topology).toBe(TOPOLOGY_TYPES.hub_spoke);
            expect(status.hub).toBe('peer-1');
        });
        
        test('should calculate health score correctly', () => {
            savePeerRegistry({
                self: 'self-node',
                peers: [
                    { name: 'peer-1', reachable: true, lastSeen: new Date().toISOString() }
                ],
                topology: TOPOLOGY_TYPES.mesh,
                hub: null
            });
            
            const originalCheckDaemon = checkDaemonRunning;
            checkDaemonRunning = (peerName) => { 
                if (peerName === 'self-node') return { running: true, pid: '1234' };
                return { running: false, pid: null }; 
            };
            
            const score = showStatus().healthScore;
            
            expect(score).toBeLessThan(100);
            
            // Restore original function
            checkDaemonRunning = originalCheckDaemon;
        });
    });
});

// Run tests if executed directly
if (require.main === module) {
    require('@jest/globals');
    const test = require('jest').test;
    test.forEach(testFn => testFn());
}

module.exports = { calculateHealthScore, determineOptimalTopology, setTopology, showStatus };
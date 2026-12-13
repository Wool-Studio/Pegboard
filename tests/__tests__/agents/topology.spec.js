/**
 * Topology Agent Unit Tests
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// Mock functions for testing
const mockTopologyAgents = {
  topologyAgent: {
    name: 'Topology Agent',
    role: 'topology-agent',
    capabilities: ['mesh_optimization', 'hub_spoke_analysis', 'topology_generation'],
    trigger: 'optimize_topology|analyze_topology|generate_topology'
  },
  topologyManager: {
    name: 'Topology Manager',
    role: 'topology-manager',
    capabilities: ['dynamic_topology', 'mesh_repair', 'load_balancing'],
    trigger: 'optimize_mesh|repair_topology|analyze_load'
  }
};

describe('Topology Agent', () => {
  let agent;
  const TEST_WORKSPACE = '/Users/woolington/Workspace';

  beforeAll(async () => {
    agent = new TopologyAgent(TEST_WORKSPACE);
    // Initialize with some mock peers
    agent.peers = [
      { id: 'peer-1', name: 'Node1', host: '192.168.1.100', port: 9000, status: 'connected' },
      { id: 'peer-2', name: 'Node2', host: '192.168.1.101', port: 9000, status: 'connected' },
      { id: 'peer-3', name: 'Node3', host: '192.168.1.102', port: 9000, status: 'connected' }
    ];
  });

  describe('determineTopology()', () => {
    test('should choose mesh topology for small networks (< 5 peers)', async () => {
      const peerCount = 3;
      
      const result = await agent.determineTopology(peerCount);
      
      expect(result.type).toBe('mesh');
      expect(result.reason).toContain('low peer count');
    });

    test('should choose hub-and-spoke topology for medium networks (5-10 peers)', async () => {
      const peerCount = 7;
      
      const result = await agent.determineTopology(peerCount);
      
      expect(result.type).toBe('hub-and-spoke');
      expect(result.reason).toContain('optimal for medium networks');
    });

    test('should choose mesh topology for large networks (> 10 peers)', async () => {
      const peerCount = 15;
      
      const result = await agent.determineTopology(peerCount);
      
      expect(result.type).toBe('mesh');
      expect(result.reason).toContain('scalability at high peer count');
    });

    test('should respect user preference when provided', async () => {
      const peerCount = 7;
      const preference = 'mesh';
      
      const result = await agent.determineTopology(peerCount, { force: preference });
      
      expect(result.type).toBe('mesh');
    });
  });

  describe('generateTopology()', () => {
    test('should generate mesh topology with all-to-all connections', async () => {
      const expectedTopology = {
        type: 'mesh',
        peers: [],
        connections: []
      };

      const result = await agent.generateTopology(expectedTopology);
      
      expect(result.type).toBe('mesh');
      expect(result.peers.length).toBe(3);
      // All-to-all connections for 3 peers = C(n,2) = 3 connections
      expect(result.connections.length).toBe(3);
    });

    test('should generate hub-and-spoke topology with designated hub', async () => {
      const expectedTopology = {
        type: 'hub-and-spoke',
        hubId: 'peer-1',
        peers: [],
        connections: []
      };

      const result = await agent.generateTopology(expectedTopology);
      
      expect(result.type).toBe('hub-and-spoke');
      expect(result.hubId).toBe('peer-1');
      // N spokes = N-1 connections (excluding hub)
      expect(result.connections.length).toBe(2);
    });

    test('should handle peer failure in mesh topology', async () => {
      const expectedTopology = {
        type: 'mesh',
        peers: [
          { id: 'peer-1', status: 'connected' },
          { id: 'peer-2', status: 'disconnected' },
          { id: 'peer-3', status: 'connected' }
        ],
        connections: []
      };

      const result = await agent.generateTopology(expectedTopology);
      
      expect(result.peers.length).toBe(3); // Still includes disconnected peer
      expect(result.connections.length).toBeLessThan(3); // Missing connections to failed peer
    });

    test('should assign hub correctly in hub-and-spoke topology', async () => {
      const expectedTopology = {
        type: 'hub-and-spoke',
        peers: [
          { id: 'peer-1', name: 'CentralNode' },
          { id: 'peer-2', name: 'EdgeNode1' },
          { id: 'peer-3', name: 'EdgeNode2' }
        ]
      };

      const result = await agent.generateTopology(expectedTopology);
      
      expect(result.hubId).toBe('peer-1'); // Should pick first peer as hub
      expect(result.peers.length).toBe(3);
    });
  });

  describe('optimizeTopology()', () => {
    test('should add redundant connections for mesh topology', async () => {
      const initialTopology = {
        type: 'mesh',
        peers: [
          { id: 'peer-1' },
          { id: 'peer-2' },
          { id: 'peer-3' }
        ],
        connections: [
          { from: 'peer-1', to: 'peer-2' },
          { from: 'peer-2', to: 'peer-3' }
        ]
      };

      const result = await agent.optimizeTopology(initialTopology);
      
      expect(result.connections.length).toBeGreaterThan(2); // Should add more connections
    });

    test('should remove redundant connections for hub-and-spoke topology', async () => {
      const initialTopology = {
        type: 'hub-and-spoke',
        hubId: 'peer-1',
        peers: [
          { id: 'peer-1' },
          { id: 'peer-2' },
          { id: 'peer-3' }
        ],
        connections: [
          { from: 'peer-1', to: 'peer-2' },
          { from: 'peer-1', to: 'peer-3' },
          { from: 'peer-2', to: 'peer-3' } // Redundant - edge-to-edge
        ]
      };

      const result = await agent.optimizeTopology(initialTopology);
      
      expect(result.connections.length).toBe(2); // Should remove redundant edge-to-edge connection
    });

    test('should prioritize high-bandwidth peers for hub selection', async () => {
      const initialTopology = {
        type: 'hub-and-spoke',
        peers: [
          { id: 'peer-1', bandwidth: 100 },
          { id: 'peer-2', bandwidth: 1000 },
          { id: 'peer-3', bandwidth: 50 }
        ]
      };

      const result = await agent.optimizeTopology(initialTopology);
      
      expect(result.hubId).toBe('peer-2'); // Should pick highest bandwidth peer
    });

    test('should handle peer failures by rerouting', async () => {
      const initialTopology = {
        type: 'mesh',
        peers: [
          { id: 'peer-1', status: 'connected' },
          { id: 'peer-2', status: 'disconnected' },
          { id: 'peer-3', status: 'connected' }
        ],
        connections: [
          { from: 'peer-1', to: 'peer-2' },
          { from: 'peer-2', to: 'peer-3' }
        ]
      };

      const result = await agent.optimizeTopology(initialTopology);
      
      expect(result.connections.length).toBe(1); // Only keep peer-1 to peer-3
      expect(result.connections[0].from).toBe('peer-1');
    });
  });

  describe('analyzeLoad()', () => {
    test('should identify overloaded peers', async () => {
      const load = [
        { peerId: 'peer-1', activeConnections: 5, maxConnections: 4 },
        { peerId: 'peer-2', activeConnections: 3, maxConnections: 10 },
        { peerId: 'peer-3', activeConnections: 8, maxConnections: 4 }
      ];

      const result = await agent.analyzeLoad(load);
      
      expect(result.overloaded.length).toBe(2); // peer-1 and peer-3 are overloaded
    });

    test('should identify underutilized peers', async () => {
      const load = [
        { peerId: 'peer-1', activeConnections: 0, maxConnections: 4 },
        { peerId: 'peer-2', activeConnections: 3, maxConnections: 10 },
        { peerId: 'peer-3', activeConnections: 8, maxConnections: 10 }
      ];

      const result = await agent.analyzeLoad(load);
      
      expect(result.underutilized.length).toBe(1); // peer-1 is underutilized
    });

    test('should calculate load distribution metrics', async () => {
      const load = [
        { peerId: 'peer-1', activeConnections: 4, maxConnections: 10 },
        { peerId: 'peer-2', activeConnections: 5, maxConnections: 10 },
        { peerId: 'peer-3', activeConnections: 6, maxConnections: 10 }
      ];

      const result = await agent.analyzeLoad(load);
      
      expect(result.averageUtilization).toBeGreaterThan(0);
      expect(result.maxUtilization).toBeLessThan(1); // 6/10 = 0.6
    });
  });

  describe('repairTopology()', () => {
    test('should reconnect to nearest available peer when hub fails', async () => {
      const brokenTopology = {
        type: 'hub-and-spoke',
        hubId: 'peer-1',
        peers: [
          { id: 'peer-1', status: 'disconnected' }, // Hub is down
          { id: 'peer-2', status: 'connected' },
          { id: 'peer-3', status: 'connected' }
        ]
      };

      const result = await agent.repairTopology(brokenTopology);
      
      expect(result.hubId).toBe('peer-2'); // Should pick next available peer
      expect(result.peers.length).toBe(3);
    });

    test('should isolate failed peer and maintain remaining connections', async () => {
      const brokenTopology = {
        type: 'mesh',
        peers: [
          { id: 'peer-1', status: 'connected' },
          { id: 'peer-2', status: 'disconnected' },
          { id: 'peer-3', status: 'connected' }
        ],
        connections: [
          { from: 'peer-1', to: 'peer-2' },
          { from: 'peer-2', to: 'peer-3' },
          { from: 'peer-1', to: 'peer-3' }
        ]
      };

      const result = await agent.repairTopology(brokenTopology);
      
      expect(result.peers.length).toBe(2); // peer-2 removed
      expect(result.connections.length).toBe(1); // Only peer-1 to peer-3 remains
    });

    test('should handle cascading failures', async () => {
      const brokenTopology = {
        type: 'mesh',
        peers: [
          { id: 'peer-1', status: 'disconnected' },
          { id: 'peer-2', status: 'disconnected' },
          { id: 'peer-3', status: 'disconnected' }
        ],
        connections: []
      };

      const result = await agent.repairTopology(brokenTopology);
      
      expect(result.peers.length).toBe(1); // Only one peer remains
    });
  });

  describe('validateTopology()', () => {
    test('should validate valid mesh topology', async () => {
      const topology = {
        type: 'mesh',
        peers: [
          { id: 'peer-1' },
          { id: 'peer-2' },
          { id: 'peer-3' }
        ],
        connections: [
          { from: 'peer-1', to: 'peer-2' },
          { from: 'peer-2', to: 'peer-3' },
          { from: 'peer-1', to: 'peer-3' }
        ]
      };

      const result = await agent.validateTopology(topology);
      
      expect(result.valid).toBe(true);
      expect(result.errors.length).toBe(0);
    });

    test('should detect disconnected peers in topology', async () => {
      const topology = {
        type: 'mesh',
        peers: [
          { id: 'peer-1' },
          { id: 'peer-2' } // Not in connections
        ],
        connections: []
      };

      const result = await agent.validateTopology(topology);
      
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    });

    test('should detect invalid connections (non-existent peers)', async () => {
      const topology = {
        type: 'mesh',
        peers: [
          { id: 'peer-1' }
        ],
        connections: [
          { from: 'peer-1', to: 'non-existent-peer' } // Invalid reference
        ]
      };

      const result = await agent.validateTopology(topology);
      
      expect(result.valid).toBe(false);
    });

    test('should detect cycle in hub-and-spoke topology', async () => {
      const topology = {
        type: 'hub-and-spoke',
        hubId: 'peer-1',
        peers: [
          { id: 'peer-1' },
          { id: 'peer-2' },
          { id: 'peer-3' }
        ],
        connections: [
          { from: 'peer-1', to: 'peer-2' },
          { from: 'peer-1', to: 'peer-3' },
          { from: 'peer-2', to: 'peer-1' } // Creates cycle
        ]
      };

      const result = await agent.validateTopology(topology);
      
      expect(result.valid).toBe(false);
      expect(result.errors.some(e => e.type === 'cycle')).toBe(true);
    });
  });

  describe('getTopologyMetrics()', () => {
    test('should calculate mesh topology metrics', async () => {
      const topology = {
        type: 'mesh',
        peers: Array.from({ length: 5 }, (_, i) => ({ id: `peer-${i + 1}` })),
        connections: []
      };

      const result = await agent.getTopologyMetrics(topology);
      
      expect(result.type).toBe('mesh');
      expect(result.totalPeers).toBe(5);
      expect(result.redundancyScore).toBeGreaterThan(0);
    });

    test('should calculate hub-and-spoke topology metrics', async () => {
      const topology = {
        type: 'hub-and-spoke',
        hubId: 'peer-1',
        peers: Array.from({ length: 5 }, (_, i) => ({ id: `peer-${i + 1}` })),
        connections: []
      };

      const result = await agent.getTopologyMetrics(topology);
      
      expect(result.type).toBe('hub-and-spoke');
      expect(result.totalPeers).toBe(5);
      expect(result.hubId).toBe('peer-1');
    });

    test('should calculate resilience metrics for mesh topology', async () => {
      const topology = {
        type: 'mesh',
        peers: Array.from({ length: 5 }, (_, i) => ({ id: `peer-${i + 1}` })),
        connections: []
      };

      const result = await agent.getTopologyMetrics(topology);
      
      expect(result.resilienceScore).toBeGreaterThan(0);
      expect(result.singlePointOfFailure).toBe(false); // Mesh has no single point of failure
    });

    test('should calculate resilience metrics for hub-and-spoke topology', async () => {
      const topology = {
        type: 'hub-and-spoke',
        hubId: 'peer-1',
        peers: Array.from({ length: 5 }, (_, i) => ({ id: `peer-${i + 1}` })),
        connections: []
      };

      const result = await agent.getTopologyMetrics(topology);
      
      expect(result.singlePointOfFailure).toBe(true); // Hub is single point of failure
    });
  });

  afterAll(async () => {
    // Cleanup test artifacts
    if (agent && agent.cleanup) {
      await agent.cleanup();
    }
  });
});

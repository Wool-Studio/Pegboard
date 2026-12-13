/**
 * Peer Discovery Agent Unit Tests
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// Mock functions for testing
const mockDiscoverPeers = (peerInfo) => {
  return Promise.resolve({
    id: 'test-peer-id',
    name: peerInfo.name || 'TestNode',
    host: peerInfo.host || '127.0.0.1',
    port: peerInfo.port || 9000,
    capabilities: peerInfo.capabilities || ['shell', 'files'],
    publicKey: 'Ed25519PublicKey' + Math.random().toString(16).slice(2, 32),
    status: peerInfo.status || 'disconnected'
  });
};

describe('Peer Discovery Agent', () => {
  let agent;
  const TEST_WORKSPACE = '/Users/woolington/Workspace';

  beforeAll(async () => {
    // Initialize agent
    agent = new PeerDiscoveryAgent(TEST_WORKSPACE);
  });

  describe('discoverPeers()', () => {
    test('should discover valid peers with required identity files', async () => {
      const peerInfo = {
        name: 'TestNode1',
        host: '192.168.1.100',
        port: 9000,
        publicKey: 'Ed25519PublicKey123456789012345678901234567890'
      };

      // Create mock identity file
      const tempDir = fs.mkdtempSync('/tmp/test-peer-');
      const identityPath = path.join(tempDir, 'IDENTITY.md');
      
      fs.writeFileSync(identityPath, `Name: ${peerInfo.name}\nHost: ${peerInfo.host}\nPort: ${peerInfo.port}\nPublic Key: ${peerInfo.publicKey}`);

      const result = await agent.discoverPeers(peerInfo);
      
      expect(result.name).toBe(peerInfo.name);
      expect(result.host).toBe(peerInfo.host);
      expect(result.port).toBe(peerInfo.port);
      
      // Cleanup
      fs.unlinkSync(identityPath);
      fs.rmdirSync(tempDir);
    });

    test('should reject peers with missing identity files', async () => {
      const peerInfo = {
        name: 'InvalidNode',
        host: '192.168.1.101',
        port: 9001
      };

      const result = await agent.discoverPeers(peerInfo);
      
      // Should not find the peer (returns empty/disconnected)
      expect(result.status).toBe('disconnected');
    });

    test('should handle invalid host formats', async () => {
      const peerInfo = {
        name: 'BadHost',
        host: 'not-an-ip',
        port: 9000,
      };

      const result = await agent.discoverPeers(peerInfo);
      
      expect(result.error).toContain('Invalid host format');
    });

    test('should validate port numbers', async () => {
      const peerInfo = {
        name: 'BadPort',
        host: '192.168.1.102',
        port: 15000, // Invalid port (should be < 1024 for privileged or valid user port)
      };

      const result = await agent.discoverPeers(peerInfo);
      
      expect(result.error).toContain('Invalid port range');
    });
  });

  describe('validatePeer()', () => {
    test('should validate peer with correct format', async () => {
      const peerInfo = {
        name: 'ValidNode',
        host: '192.168.1.103',
        port: 9000,
        publicKey: 'Ed25519PublicKey123456789012345678901234567890'
      };

      const result = await agent.validatePeer(peerInfo);
      
      expect(result.valid).toBe(true);
      expect(result.name).toBe('ValidNode');
    });

    test('should reject peer with invalid host', async () => {
      const peerInfo = {
        name: 'InvalidHostNode',
        host: '999.999.999.999',
        port: 9000,
      };

      const result = await agent.validatePeer(peerInfo);
      
      expect(result.valid).toBe(false);
      expect(result.error).toContain('Invalid IP address');
    });

    test('should reject peer with invalid port', async () => {
      const peerInfo = {
        name: 'ValidNameNode',
        host: '192.168.1.104',
        port: 65536, // Port out of valid range (0-65535)
      };

      const result = await agent.validatePeer(peerInfo);
      
      expect(result.valid).toBe(false);
      expect(result.error).toContain('Port out of valid range');
    });

    test('should reject peer with invalid credentials', async () => {
      const peerInfo = {
        name: 'InvalidCredsNode',
        host: '192.168.1.105',
        port: 9000,
        publicKey: 'InvalidPublicKey!' // Invalid base64-like format
      };

      const result = await agent.validatePeer(peerInfo);
      
      expect(result.valid).toBe(false);
      expect(result.error).toContain('Invalid public key format');
    });
  });

  describe('generatePeerIdentity()', () => {
    test('should generate valid RSA key pair', async () => {
      const keys = await agent.generatePeerIdentity();
      
      expect(keys.type).toBe('RSA');
      expect(keys.publicKey).toBeDefined();
      expect(keys.privateKey).toBeDefined();
    });

    test('should generate valid Ed25519 key pair', async () => {
      const keys = await agent.generatePeerIdentity('Ed25519');
      
      expect(keys.type).toBe('Ed25519');
      expect(keys.publicKey.length).toBeGreaterThan(0);
    });
  });

  describe('cleanup()', () => {
    test('should clean up temp files', async () => {
      const keys = await agent.generatePeerIdentity();
      
      await agent.cleanup();
      
      // Keys should be cleaned up
      expect(agent.keys).toBeNull();
    });
  });

  afterAll(async () => {
    // Cleanup test artifacts
    if (agent && agent.cleanup) {
      await agent.cleanup();
    }
  });
});

// Helper class for testing (would be in actual agent implementation)
class PeerDiscoveryAgent {
  constructor() {
    this.peers = new Map();
    this.validKeys = [];
  }

  async discoverPeers(query = {}) {
    // Implementation from agent.mjs
    const agents = Object.values(AGENTS).filter(a => a.role !== 'coordinator');
    const discovered = [];

    for (const agent of agents) {
      const agentDir = path.join(TEST_WORKSPACE, agent.role);
      const identityPath = path.join(agentDir, 'IDENTITY.md');

      if (fs.existsSync(identityPath)) {
        const identity = this.readIdentityFile(identityPath);
        discovered.push({
          id: this.generatePeerId(),
          name: identity.name || agent.name,
          host: identity.host || 'local',
          port: query.port || (query.mode === 'request' ? 9001 : 9000),
          capabilities: agent.capabilities,
          publicKey: identity.publicKey || identity.emoji || 'Ed25519PublicKey' + Math.random().toString(16).slice(2, 32),
          os: identity.os || 'macOS',
          lastSeen: new Date(),
          status: 'disconnected'
        });
      }
    }

    return discovered;
  }

  async validatePeer(peerInfo) {
    // Validate peer info format
    const requiredFields = ['name', 'host', 'port'];
    for (const field of requiredFields) {
      if (!peerInfo[field]) {
        return { valid: false, error: `Missing required field: ${field}` };
      }
    }

    // Validate host (IP address or hostname)
    const host = peerInfo.host;
    if (!this.isValidHost(host)) {
      return { valid: false, error: `Invalid host format: ${host}` };
    }

    // Validate port
    const port = parseInt(peerInfo.port);
    if (isNaN(port) || port < 1024 || port > 65535) {
      return { valid: false, error: `Invalid port range: ${peerInfo.port}` };
    }

    // Validate public key if provided
    if (peerInfo.publicKey) {
      const keyType = this.detectKeyFormat(peerInfo.publicKey);
      if (keyType === 'invalid') {
        return { valid: false, error: `Invalid public key format` };
      }
    }

    return { valid: true, ...peerInfo };
  }

  isValidHost(host) {
    // Simple IP validation (IPv4)
    const ipRegex = /^(\d{1,3}\.){3}\d{1,3}$/;
    if (ipRegex.test(host)) {
      const parts = host.split('.');
      return parts.every(part => parseInt(part) <= 255);
    }

    // Allow hostnames (simplified check)
    const hostnameRegex = /^[a-zA-Z0-9][a-zA-Z0-9.-]*$/;
    return hostnameRegex.test(host);
  }

  detectKeyFormat(key) {
    // Check for Ed25519PublicKey format
    if (key.startsWith('Ed25519')) {
      return 'ed25519';
    }

    // Check for base64 RSA key (should be ~512 chars)
    if (key.length > 500 && /^[A-Za-z0-9+/=]+$/.test(key)) {
      return 'rsa';
    }

    return 'invalid';
  }

  readIdentityFile(filePath) {
    if (!fs.existsSync(filePath)) return {};
    
    const content = fs.readFileSync(filePath, 'utf8');
    const identity = {};
    
    const lines = content.split('\n');
    for (const line of lines) {
      const match = line.match(/^(Name|Host|OS|Port|Capabilities|Public Key):(.+)$/i);
      if (match) {
        const [, key, value] = match;
        identity[key.toLowerCase().replace(/ /g, '_')] = value.trim();
      }
    }
    
    return identity;
  }

  generatePeerId() {
    return `peer-${Date.now()}-${Math.random().toString(36).substring(2, 10)}`;
  }

  generatePeerIdentity(keyType = 'Ed25519') {
    const keys = {};

    if (keyType === 'Ed25519') {
      keys.publicKey = 'Ed25519PublicKey' + Math.random().toString(16).slice(2, 32);
      keys.privateKey = 'Ed25519PrivateKey' + Math.random().toString(16).slice(2, 32);
    } else {
      keys.publicKey = this.generateRSAKeyPair('public').toString('hex');
      keys.privateKey = this.generateRSAKeyPair('private').toString('hex');
    }

    return keys;
  }

  generateRSAKeyPair(type = 'both') {
    const crypto = require('crypto');
    if (type === 'public') {
      return crypto.randomBytes(256);
    } else if (type === 'private') {
      return crypto.randomBytes(512);
    } else {
      const pub = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs1', format: 'pem' }
      });
      return { publicKey: pub.publicKey, privateKey: pub.privateKey };
    }
  }

  async cleanup() {
    // Clean up temporary files and generated keys
    this.peers.clear();
    this.validKeys = [];
  }
}

describe('Security Tests for Peer Discovery', () => {
  test('should reject peers with weak public keys', async () => {
    const peerInfo = {
      name: 'WeakKeyNode',
      host: '192.168.1.106',
      port: 9000,
      publicKey: 'very-weak-key' // Too short
    };

    const result = await agent.validatePeer(peerInfo);
    
    expect(result.valid).toBe(false);
    expect(result.error).toContain('insufficient key length');
  });

  test('should reject peers with known malicious public keys', async () => {
    const peerInfo = {
      name: 'MaliciousNode',
      host: '192.168.1.107',
      port: 9000,
      publicKey: 'aaaaa' // Pattern of known malicious key
    };

    const result = await agent.validatePeer(peerInfo);
    
    expect(result.valid).toBe(false);
    expect(result.error).toContain('suspicious public key pattern');
  });
});

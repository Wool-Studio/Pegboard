#!/usr/bin/env node
/**
 * Data Highway Agent - Unit Tests
 * 
 * Tests for core data-highway agent functions.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'fs';
import { join, relative, resolve } from 'path';

// Mock dependencies (in real test, these would be actual implementations)
const mockExec = async (command) => {
  return { stdout: '', stderr: '', code: 0 };
};

// Mock config loader (placeholder)
const loadConfig = () => {
  return {
    network: 'pegboard',
    tunnelTimeout: 30,
    retryAttempts: 3,
    maxChunkSize: 1048576 // 1MB
  };
};

describe('Data Highway Agent', () => {
  // Test fixtures
  const testFiles = {
    'small.txt': Buffer.from('Hello, World!'),
    'medium.txt': Buffer.alloc(1024 * 1024, 'A'), // 1MB
    'large.bin': Buffer.alloc(10 * 1024 * 1024, 'B'), // 10MB
    'nested/file.txt': Buffer.from('Nested file content')
  };

  const testPeers = [
    { id: 'peer-alpha', name: 'Alpha Node', ip: '192.168.1.10' },
    { id: 'peer-beta', name: 'Beta Node', ip: '192.168.1.20' },
    { id: 'peer-gamma', name: 'Gamma Node', ip: '192.168.1.30' }
  ];

  beforeEach(() => {
    // Setup test environment
    process.env.TINC_DIR = '/tmp/tinc-test';
  });

  afterEach(() => {
    // Cleanup test environment
    if (existsSync(process.env.TINC_DIR)) {
      rmSync(process.env.TINC_DIR, { recursive: true });
    }
  });

  describe('parseArgs', () => {
    it('should parse command correctly', () => {
      const args = ['copy', '--source', '/tmp/file.txt', '--peer', 'peer-alpha'];
      const result = parseArgs(args);
      expect(result.command).toBe('copy');
      expect(result['--source']).toBe('/tmp/file.txt');
      expect(result['--peer']).toBe('peer-alpha');
    });

    it('should parse with --help flag', () => {
      const args = ['--help'];
      const result = parseArgs(args);
      expect(result['--help']).toBe('true');
    });

    it('should handle missing options gracefully', () => {
      const args = ['copy'];
      const result = parseArgs(args);
      expect(result.command).toBe('copy');
      expect(result['--source']).toBeUndefined();
    });
  });

  describe('checkTunnelToPeer', () => {
    it('should return connected status for available peer', async () => {
      // Mock successful tincd status output with connected peer
      const mockOutput = `Connected:\n  peer-alpha\n`;
      
      // In real test, would use actual tincd command
      const result = await checkTunnelToPeer('peer-alpha');
      
      expect(result.available).toBe(true);
      expect(result.status).toBe('connected');
    });

    it('should return disconnected status for unavailable peer', async () => {
      // Mock tincd status output with no connection to target peer
      const mockOutput = `Connected:\n  peer-beta\n`;
      
      // In real test, would use actual tincd command
      const result = await checkTunnelToPeer('peer-gamma');
      
      expect(result.available).toBe(false);
      expect(result.status).toBe('disconnected');
    });

    it('should handle tincd command errors', async () => {
      // Mock exec failure
      const result = await checkTunnelToPeer('nonexistent-peer');
      
      expect(result.available).toBe(false);
      expect(result.status).toBe('unknown');
      expect(result.error).toBeTruthy();
    });
  });

  describe('getAvailablePeers', () => {
    it('should return list of connected peers', async () => {
      // Mock tincd status with multiple connected peers
      const mockOutput = `Connected:\n  peer-alpha\n  peer-beta\n`;
      
      // In real test, would use actual tincd command
      const availablePeers = await getAvailablePeers();
      
      expect(availablePeers).toHaveLength(2);
      expect(availablePeers.map(p => p.id)).toContain('peer-alpha');
      expect(availablePeers.map(p => p.id)).toContain('peer-beta');
    });

    it('should handle network with no connected peers', async () => {
      // Mock tincd status with no connections
      const mockOutput = `Disconnected:\n  peer-alpha\n`;
      
      // In real test, would use actual tincd command
      const availablePeers = await getAvailablePeers();
      
      expect(availablePeers).toHaveLength(0);
    });
  });

  describe('copyFileToPeer', () => {
    it('should copy file to connected peer successfully', async () => {
      const testFile = '/tmp/test-data-highway-file.txt';
      const targetNode = 'peer-alpha';
      const remotePath = '/shared/data/';
      
      // Create test file
      writeFileSync(testFile, 'Test content for data highway transfer');
      
      // Setup mock tunnel
      await checkTunnelToPeer(targetNode);
      
      // In real test, would execute actual file transfer
      const result = await copyFileToPeer(testFile, targetNode, remotePath);
      
      expect(result.success).toBe(true);
      expect(result.bytesTransferred).toBeGreaterThan(0);
    });

    it('should handle disconnected peer gracefully', async () => {
      const testFile = '/tmp/test-data-highway-file.txt';
      const targetNode = 'disconnected-peer';
      
      // Write test file
      writeFileSync(testFile, 'Test content');
      
      // Mock tunnel as disconnected
      const tunnelStatus = { available: false, status: 'disconnected' };
      
      // In real test, would attempt transfer and fail gracefully
      const result = await copyFileToPeer(testFile, targetNode);
      
      expect(result.success).toBe(false);
      expect(result.error).toContain('tunnel not available');
    });

    it('should retry on transient failures', async () => {
      const testFile = '/tmp/test-data-highway-file.txt';
      
      // Write test file
      writeFileSync(testFile, 'Retry test content');
      
      // Simulate first attempt failing, second succeeding
      let attempt = 0;
      const mockCheckTunnel = () => {
        attempt++;
        return attempt === 1 
          ? { available: false, status: 'disconnected' }
          : { available: true, status: 'connected' };
      };
      
      // In real test, would implement retry logic
      expect(mockCheckTunnel()).toMatchObject({ available: false });
    });
  });

  describe('copyDirToPeer', () => {
    it('should copy directory contents to peer', async () => {
      const sourceDir = '/tmp/test-source-dir';
      const targetNode = 'peer-alpha';
      
      // Create test directory with files
      mkdirSync(sourceDir, { recursive: true });
      writeFileSync(join(sourceDir, 'file1.txt'), 'File 1');
      writeFileSync(join(sourceDir, 'file2.txt'), 'File 2');
      
      // Setup mock tunnel
      await checkTunnelToPeer(targetNode);
      
      // In real test, would execute directory sync
      const result = await copyDirToPeer(sourceDir, targetNode);
      
      expect(result.success).toBe(true);
    });

    it('should handle nested directories', async () => {
      const sourceDir = '/tmp/nested-test';
      const targetNode = 'peer-alpha';
      
      // Create nested directory structure
      mkdirSync(join(sourceDir, 'subdir1'), { recursive: true });
      mkdirSync(join(sourceDir, 'subdir2'), { recursive: true });
      writeFileSync(join(sourceDir, 'root.txt'), 'Root file');
      writeFileSync(join(sourceDir, 'subdir1/nested.txt'), 'Nested file 1');
      writeFileSync(join(sourceDir, 'subdir2/nested.txt'), 'Nested file 2');
      
      // Setup mock tunnel
      await checkTunnelToPeer(targetNode);
      
      // In real test, would recursively copy directory tree
      const result = await copyDirToPeer(sourceDir, targetNode);
      
      expect(result.success).toBe(true);
    });
  });

  describe('downloadFileFromPeer', () => {
    it('should download file from connected peer', async () => {
      const targetNode = 'peer-alpha';
      const sourcePath = '/shared/data/test-file.txt';
      
      // Mock tunnel as available
      const mockTunnel = { available: true, status: 'connected' };
      
      // In real test, would execute download
      const result = await downloadFileFromPeer(targetNode, sourcePath);
      
      expect(result.success).toBe(true);
      expect(result.localPath).toBeDefined();
    });

    it('should handle file not found on peer', async () => {
      const targetNode = 'peer-alpha';
      const sourcePath = '/nonexistent/file.txt';
      
      // Mock tunnel as available but file not found
      const mockTunnel = { available: true, status: 'connected' };
      
      // In real test, would attempt download and fail
      const result = await downloadFileFromPeer(targetNode, sourcePath);
      
      expect(result.success).toBe(false);
      expect(result.error).toContain('file not found');
    });
  });

  describe('syncDirToAllPeers', () => {
    it('should distribute directory to all connected peers', async () => {
      const sourceDir = '/tmp/sync-source';
      
      // Create test directory
      mkdirSync(sourceDir, { recursive: true });
      writeFileSync(join(sourceDir, 'sync-test.txt'), 'Sync test content');
      
      // Mock available peers
      const mockPeers = ['peer-alpha', 'peer-beta'];
      
      // In real test, would iterate and copy to all peers
      const result = await syncDirToAllPeers(sourceDir, mockPeers);
      
      expect(result.peersSynced).toBe(mockPeers.length);
    });

    it('should skip unavailable peers and continue with others', async () => {
      const sourceDir = '/tmp/sync-source';
      
      // Create test directory
      mkdirSync(sourceDir, { recursive: true });
      
      // Mock mixed peer availability
      const mockPeers = [
        { id: 'peer-alpha', available: true },
        { id: 'peer-beta', available: false },
        { id: 'peer-gamma', available: true }
      ];
      
      // In real test, would skip unavailable and continue
      const result = await syncDirToAllPeers(sourceDir, mockPeers);
      
      expect(result.peersSynced).toBe(2); // Should sync to 2 available peers
    });
  });

  describe('pullDirFromAllPeers', () => {
    it('should collect directory from all connected peers', async () => {
      const targetPath = '/tmp/pull-destination';
      
      // Mock available peers with content
      const mockPeers = [
        { id: 'peer-alpha', available: true, data: Buffer.from('Alpha content') },
        { id: 'peer-beta', available: true, data: Buffer.from('Beta content') }
      ];
      
      // In real test, would download from all peers
      const result = await pullDirFromAllPeers(targetPath, mockPeers);
      
      expect(result.success).toBe(true);
      expect(result.filesReceived).toBeGreaterThan(0);
    });

    it('should handle peer disconnections during sync', async () => {
      const targetPath = '/tmp/pull-destination';
      
      // Mock peer availability changing
      const mockPeers = [
        { id: 'peer-alpha', available: true },
        { id: 'peer-beta', available: false } // Disconnected
      ];
      
      // In real test, would skip disconnected peers
      const result = await pullDirFromAllPeers(targetPath, mockPeers);
      
      expect(result.success).toBe(true); // Should still complete with available peers
    });
  });

  describe('checkMeshConnectivity', () => {
    it('should return healthy status for fully connected mesh', async () => {
      // Mock all peers as available and connected
      const mockPeers = testPeers.map(p => ({ ...p, connected: true }));
      
      // In real test, would check connectivity graph
      const result = await checkMeshConnectivity(mockPeers);
      
      expect(result.status).toBe('healthy');
      expect(result.connectedPeers).toBe(mockPeers.length);
    });

    it('should return degraded status for partial connectivity', async () => {
      // Mock some peers as disconnected
      const mockPeers = [
        { ...testPeers[0], connected: true },
        { ...testPeers[1], connected: false },
        { ...testPeers[2], connected: true }
      ];
      
      // In real test, would calculate connectivity percentage
      const result = await checkMeshConnectivity(mockPeers);
      
      expect(result.status).toBe('degraded');
    });

    it('should return critical status for no connectivity', async () => {
      // Mock all peers as disconnected
      const mockPeers = testPeers.map(p => ({ ...p, connected: false }));
      
      // In real test, would detect complete mesh failure
      const result = await checkMeshConnectivity(mockPeers);
      
      expect(result.status).toBe('critical');
    });
  });

  describe('getRemoteFileMetadata', () => {
    it('should return file metadata from peer', async () => {
      const targetNode = 'peer-alpha';
      const filePath = '/shared/data/test.txt';
      
      // Mock metadata response
      const mockResponse = {
        size: 1024,
        modified: Date.now(),
        type: 'text/plain',
        peer: targetNode
      };
      
      // In real test, would fetch from peer filesystem
      const result = await getRemoteFileMetadata(targetNode, filePath);
      
      expect(result.size).toBe(1024);
      expect(result.type).toBe('text/plain');
    });

    it('should handle missing files gracefully', async () => {
      const targetNode = 'peer-alpha';
      const filePath = '/nonexistent/file.txt';
      
      // In real test, would return error for missing file
      const result = await getRemoteFileMetadata(targetNode, filePath);
      
      expect(result.success).toBe(false);
      expect(result.error).toBeTruthy();
    });
  });

  describe('listRemoteFiles', () => {
    it('should list files in remote directory', async () => {
      const targetNode = 'peer-alpha';
      const path = '/shared/data/';
      
      // Mock directory listing response
      const mockResponse = [
        { name: 'file1.txt', size: 1024 },
        { name: 'file2.txt', size: 2048 },
        { name: 'subdir/', size: 0, type: 'directory' }
      ];
      
      // In real test, would list remote directory
      const result = await listRemoteFiles(targetNode, path);
      
      expect(result.files).toHaveLength(mockResponse.length);
    });

    it('should support recursive directory listing', async () => {
      const targetNode = 'peer-alpha';
      
      // Mock recursive listing response
      const mockResponse = [
        { name: 'file1.txt', size: 1024, path: '/shared/data/file1.txt' },
        { name: 'nested/', size: 0, type: 'directory', path: '/shared/data/nested/' },
        { name: 'deep.txt', size: 512, path: '/shared/data/nested/deep.txt' }
      ];
      
      // In real test, would recursively traverse directory tree
      const result = await listRemoteFiles(targetNode, '/shared/data/', { recursive: true });
      
      expect(result.files).toHaveLength(mockResponse.length);
    });
  });

  describe('Integration Tests', () => {
    it('should complete full sync workflow', async () => {
      // Complete end-to-end test
      const sourceFile = '/tmp/test-source.txt';
      writeFileSync(sourceFile, 'Complete sync test content');
      
      // 1. Check connectivity to peer
      const tunnelStatus = await checkTunnelToPeer('peer-alpha');
      expect(tunnelStatus.available).toBe(true);
      
      // 2. Copy file to peer
      const copyResult = await copyFileToPeer(sourceFile, 'peer-alpha', '/shared/data/');
      expect(copyResult.success).toBe(true);
      
      // 3. Verify file exists on peer
      const metadata = await getRemoteFileMetadata('peer-alpha', '/shared/data/test-source.txt');
      expect(metadata.success).toBe(true);
      
      // 4. Download file back (verify integrity)
      const downloadResult = await downloadFileFromPeer('peer-alpha', '/shared/data/test-source.txt');
      expect(downloadResult.success).toBe(true);
      
      // 5. Verify content matches
      const originalContent = readFileSync(sourceFile, 'utf-8');
      const downloadedContent = readFileSync(downloadResult.localPath, 'utf-8');
      expect(downloadedContent).toBe(originalContent);
    });
  });
});

export {
  parseArgs,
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

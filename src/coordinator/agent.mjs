#!/usr/bin/env node
/**
 * Coordinator Agent - Orchestrates the mesh network system
 * Manages agent lifecycle, session coordination, and peer discovery
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

// Configuration
const CONFIG_DIR = process.env.CONFIG_DIR || './config';
const AGENT_PATH = process.env.AGENT_PATH || './src/';

// Available agents
const AGENTS = {
    coordinator: 'coordinator',
    researcher: 'researcher',
    writer: 'writer',
    data_highway: 'data-highway',
    tunnel_manager: 'tunnel-manager',
    peer_discovery: 'peer-discovery'
};

// Agent modules
const AGENT_MODULES = {
    coordinator: './coordinator/agent.mjs',
    researcher: './researcher/agent.mjs',
    writer: './writer/agent.mjs',
    data_highway: './data-highway/agent.mjs',
    tunnel_manager: './tunnel-manager/agent.mjs',
    peer_discovery: './peer-discovery/agent.mjs'
};

// Load a configured agent
function loadAgent(agentName) {
    const modulePath = AGENT_MODULES[agentName];
    
    if (!modulePath || !fs.existsSync(modulePath)) {
        throw new Error(`Agent "${agentName}" not found. Available: ${Object.keys(AGENTS).join(', ')}`);
    }
    
    return modulePath;
}

// Start an agent with given parameters
function startAgent(agentName, params = {}) {
    const modulePath = loadAgent(agentName);
    
    console.log(`Starting agent: ${agentName}`);
    console.log(`Module: ${modulePath}`);
    console.log('');
    
    const env = { ...process.env, ...params };
    env.NODE_PATH = AGENT_PATH;
    
    // Start the agent in a child process
    const proc = spawn('node', [modulePath, ...Object.keys(params)], {
        env: env,
        stdio: ['pipe', 'pipe', 'pipe']
    });
    
    let agentId = null;
    
    // Capture the agent ID from output
    const stdoutLines = [];
    proc.stdout.on('data', (data) => {
        stdoutLines.push(data.toString());
        
        // Look for "run_id" in output
        const lines = stdoutLines.join('\n');
        const match = lines.match(/run_id\s*[:=]\s*([^,\n]+)/);
        if (match) {
            agentId = match[1].trim();
            console.log(`Agent started with ID: ${agentId}`);
        }
    });
    
    // Wait for agent to start
    const startupTimeout = 30000; // 30 seconds
    let started = false;
    
    const timeout = setTimeout(() => {
        if (!started) {
            console.error('Agent startup timed out');
            proc.kill();
        }
    }, startupTimeout);
    
    proc.on('close', (code) => {
        clearTimeout(timeout);
        
        if (!started && code === 0) {
            started = true;
            console.log('Agent started successfully');
        } else if (code !== 0 && !started) {
            console.error(`Agent failed to start with code ${code}`);
        }
    });
    
    return { proc, agentId };
}

// Stop an agent
function stopAgent(agentName, agentId) {
    console.log(`Stopping agent: ${agentName}`);
    
    // Kill the process
    const proc = getAgentProcess(agentId);
    if (proc) {
        proc.kill('SIGTERM');
        
        // Wait for graceful shutdown
        return new Promise((resolve) => {
            const timeout = setTimeout(() => {
                proc.kill('SIGKILL');
                resolve(true);
            }, 5000);
            
            proc.on('close', () => {
                clearTimeout(timeout);
                resolve(true);
            });
        });
    } else {
        console.log('Agent already stopped');
        return Promise.resolve(true);
    }
}

// Get agent process by ID
function getAgentProcess(agentId) {
    // Try to find the process in /proc or by looking at our stored processes
    try {
        const output = execCommand(`pgrep -f "${agentId}"`);
        
        if (output.trim()) {
            return spawn('kill', ['-TERM'], { stdio: ['pipe', 'pipe', 'pipe'] });
        }
    } catch (err) {
        // Process not found
    }
    
    return null;
}

// Start all configured agents
async function startAllAgents() {
    console.log('=== Starting All Agents ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    const agents = [];
    
    for (const [name, module] of Object.entries(AGENT_MODULES)) {
        if (fs.existsSync(module)) {
            try {
                const agent = await startAgent(name);
                agents.push(agent);
            } catch (err) {
                console.error(`Failed to start ${name}: ${err.message}`);
            }
        }
    }
    
    return agents;
}

// Stop all agents gracefully
async function stopAllAgents() {
    console.log('=== Stopping All Agents ===');
    
    for (const agent of agents) {
        if (agent && agent.proc) {
            await stopAgent(agent.name);
        }
    }
}

// Register agent in peer registry
function registerAgent(agentName, agentId) {
    const registryPath = process.env.PEER_REGISTRY || './tinc-peer-registry.json';
    
    if (!fs.existsSync(registryPath)) {
        const registry = {
            self: hostname(),
            peers: [],
            agents: [],
            lastUpdated: new Date().toISOString()
        };
        fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2));
    }
    
    const registry = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
    
    // Register the agent
    registry.agents.push({
        name: agentName,
        id: agentId,
        registeredAt: new Date().toISOString()
    });
    
    registry.lastUpdated = new Date().toISOString();
    fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2));
}

// Unregister agent from peer registry
function unregisterAgent(agentName) {
    const registryPath = process.env.PEER_REGISTRY || './tinc-peer-registry.json';
    
    if (!fs.existsSync(registryPath)) {
        return 'not_found';
    }
    
    const registry = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
    
    const index = registry.agents.findIndex(a => a.name === agentName);
    if (index !== -1) {
        registry.agents.splice(index, 1);
        
        registry.lastUpdated = new Date().toISOString();
        fs.writeFileSync(registryPath, JSON.stringify(registry, null, 2));
        
        return 'unregistered';
    }
    
    return 'not_found';
}

// Get hostname
function hostname() {
    return execCommand('hostname -s');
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

// Main execution based on command line args
function main() {
    const args = process.argv.slice(2);
    const mode = args[0]; // start, stop, status, register, unregister
    
    if (!mode) {
        console.error('Usage: pegboard coordinator [start|stop|status|register|unregister]');
        console.error('');
        console.error('Agents:');
        for (const [name, module] of Object.entries(AGENT_MODULES)) {
            console.log(`  - ${name}: ${module}`);
        }
        return 1;
    }
    
    if (mode === 'start') {
        return startAllAgents();
    } else if (mode === 'stop') {
        return stopAllAgents();
    } else if (mode === 'status') {
        return showStatus();
    } else if (mode === 'register') {
        if (args[1] === undefined) {
            console.error('Usage: pegboard coordinator register <agentname>');
            return 1;
        }
        const agentName = args[1];
        const agentId = Date.now().toString(36); // Generate a simple ID
        
        console.log(`Registering agent: ${agentName}`);
        registerAgent(agentName, agentId);
        
        console.log('Registered.');
        return 0;
    } else if (mode === 'unregister') {
        if (args[1] === undefined) {
            console.error('Usage: pegboard coordinator unregister <agentname>');
            return 1;
        }
        const agentName = args[1];
        return unregisterAgent(agentName);
    } else {
        console.error(`Unknown mode: ${mode}`);
        return 1;
    }
}

// Show agent status
async function showStatus() {
    console.log('=== Agent Status ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log('');
    
    // Show each agent's status
    for (const [name, module] of Object.entries(AGENT_MODULES)) {
        if (!fs.existsSync(module)) continue;
        
        const agentPath = path.join(process.cwd(), module);
        console.log(`${name}:`);
        console.log(`  Module: ${module}`);
        console.log(`  Path: ${agentPath}`);
        console.log(`  Status: ${fs.existsSync(agentPath) ? 'installed' : 'not installed'}`);
        console.log('');
    }
    
    // Show peer status summary
    await showPeerStatus();
}

// Show peer registry status
async function showPeerStatus() {
    const registryPath = process.env.PEER_REGISTRY || './tinc-peer-registry.json';
    
    if (!fs.existsSync(registryPath)) {
        console.log('No peer registry found. Run peer-discovery to create one.');
        return;
    }
    
    const registry = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
    
    console.log('Peer Registry:');
    console.log(`  Self: ${registry.self}`);
    console.log(`  Peers: ${registry.peers.length}`);
    console.log(`  Agents: ${registry.agents.length}`);
    console.log(`  Last Updated: ${registry.lastUpdated}`);
    console.log('');
    
    // Show detailed peer info
    for (const peer of registry.peers) {
        console.log(`  Peer: ${peer.name}`);
        console.log(`    Status: ${peer.status}`);
        console.log(`    Reachable: ${peer.reachable ? 'yes' : 'no'}`);
        console.log(`    Registered: ${peer.registered ? 'yes' : 'no'}`);
        console.log(`    Registered At: ${peer.registeredAt}`);
        console.log(`    Last Seen: ${peer.lastSeen}`);
        console.log('');
    }
}

// Execute main
main();

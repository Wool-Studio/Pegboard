#!/usr/bin/env node
/**
 * Peer Discovery Agent - Coordinates peer discovery across the mesh network.
 *
 * Modes:
 *   discover              Scan LAN for tinc peers (mDNS + UDP broadcast), register them
 *   scan                  Same as discover, but never writes to host.conf
 *   add <name> [--ip X]   Register a peer by name (and optionally IP)
 *   remove <name>         Unregister a peer
 *   list                  Show the registry and configured peers
 *   validate              Check daemon/route health for registered peers
 */

import { spawn, execSync } from 'child_process';
import dgram from 'dgram';
import fs from 'fs';
import os from 'os';

const CONFIG_DIR = process.env.CONFIG_DIR || './config';
const HOST_CONF = `${CONFIG_DIR}/host.conf`;
const PEER_REGISTRY = process.env.PEER_REGISTRY || '/tmp/tinc-peer-registry.json';

// Discovery settings (override via env)
const DISCOVERY_PORT = parseInt(process.env.DISCOVERY_PORT || '655', 10); // tinc default port
const SCAN_TIMEOUT_MS = parseInt(process.env.SCAN_TIMEOUT_MS || '3000', 10);
const MDNS_SERVICE = process.env.MDNS_SERVICE || '_tinc._tcp';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function execCommand(cmd) {
    return new Promise((resolve, reject) => {
        const proc = spawn('bash', ['-c', cmd], { stdio: ['pipe', 'pipe', 'pipe'] });
        let output = '';
        proc.stdout.on('data', (d) => { output += d.toString(); });
        proc.stderr.on('data', () => {});
        proc.on('close', (code) => {
            if (code === 0) resolve(output.trim());
            else reject(new Error(`Command failed with code ${code}`));
        });
        proc.on('error', reject);
    });
}

function hostname() {
    return os.hostname().split('.')[0].toLowerCase();
}

function localIPv4s() {
    const out = [];
    for (const addrs of Object.values(os.networkInterfaces())) {
        for (const a of addrs || []) {
            if (a.family === 'IPv4' && !a.internal) out.push(a.address);
        }
    }
    return out;
}

function loadPeerRegistry() {
    if (!fs.existsSync(PEER_REGISTRY)) {
        return { peers: [], lastUpdated: new Date().toISOString(), self: hostname() };
    }
    try {
        return JSON.parse(fs.readFileSync(PEER_REGISTRY, 'utf-8'));
    } catch {
        return { peers: [], lastUpdated: new Date().toISOString(), self: hostname() };
    }
}

function savePeerRegistry(registry) {
    registry.lastUpdated = new Date().toISOString();
    fs.writeFileSync(PEER_REGISTRY, JSON.stringify(registry, null, 2));
}

// ---------------------------------------------------------------------------
// host.conf (simple "Host: name" lines — the format both agents already parse)
// ---------------------------------------------------------------------------

function readConfiguredPeers() {
    if (!fs.existsSync(HOST_CONF)) return [];
    const peers = [];
    for (const line of fs.readFileSync(HOST_CONF, 'utf-8').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const m = trimmed.match(/^(?:Host|host)\s*[:=]\s*['"]?([^"'\s]+)['"]?\s*$/);
        if (m && m[1].toLowerCase() !== 'self') peers.push(m[1]);
    }
    return [...new Set(peers)];
}

function addToHostConf(peerName) {
    const existing = readConfiguredPeers();
    if (existing.includes(peerName)) return false;
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.appendFileSync(HOST_CONF, `Host: ${peerName}\n`);
    return true;
}

function removeFromHostConf(peerName) {
    if (!fs.existsSync(HOST_CONF)) return false;
    const lines = fs.readFileSync(HOST_CONF, 'utf-8').split('\n');
    const kept = lines.filter((line) => {
        const m = line.trim().match(/^(?:Host|host)\s*[:=]\s*['"]?([^"'\s]+)['"]?\s*$/);
        return !(m && m[1] === peerName);
    });
    fs.writeFileSync(HOST_CONF, kept.join('\n'));
    return kept.length !== lines.length;
}

// ---------------------------------------------------------------------------
// Discovery: two zero-dependency mechanisms
// ---------------------------------------------------------------------------

/**
 * 1. UDP broadcast probe — any node running the discovery listener answers.
 *    Works on plain LANs with no extra setup beyond tinc's port being free
 *    (we use a dedicated discovery port, default 655).
 */
function udpBroadcastScan() {
    return new Promise((resolve) => {
        const results = [];
        const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
        const payload = Buffer.from(JSON.stringify({ type: 'tinc-discovery-probe', from: hostname(), ts: Date.now() }));

        const timer = setTimeout(() => {
            try { socket.close(); } catch {}
            resolve(results);
        }, SCAN_TIMEOUT_MS);

        socket.on('message', (msg, rinfo) => {
            try {
                const data = JSON.parse(msg.toString());
                if (data.type === 'tinc-discovery-reply' && !results.find((r) => r.ip === rinfo.address)) {
                    results.push({ name: data.name || null, ip: rinfo.address, method: 'udp-broadcast', reachable: true });
                }
            } catch {}
        });

        socket.on('error', () => { clearTimeout(timer); try { socket.close(); } catch {}; resolve(results); });

        socket.bind(0, () => {
            socket.setBroadcast(true);
            // Broadcast on every local subnet
            for (const ip of localIPv4s()) {
                const parts = ip.split('.');
                const broadcast = `${parts[0]}.${parts[1]}.${parts[2]}.255`;
                try { socket.send(payload, DISCOVERY_PORT, broadcast); } catch {}
            }
        });
    });
}

/**
 * 2. mDNS via the OS resolver — macOS: dns-sd; Linux: avahi-browse.
 *    Finds peers advertising _tinc._tcp without any network config.
 */
function mdnsScan() {
    return new Promise((resolve) => {
        let cmd;
        if (process.platform === 'darwin') {
            // dns-sd browse, auto-stop after timeout via kill
            cmd = `dns-sd -B ${MDNS_SERVICE} local. 2>/dev/null & BROWSE_PID=$!; sleep ${(SCAN_TIMEOUT_MS / 1000).toFixed(1)}; kill $BROWSE_PID 2>/dev/null; wait $BROWSE_PID 2>/dev/null`;
        } else {
            cmd = `avahi-browse -r -p -t ${MDNS_SERVICE} 2>/dev/null || true`;
        }

        execCommand(cmd).then((output) => {
            const results = [];
            for (const line of output.split('\n')) {
                // dns-sd lines look like: "BROWSE ... Add 15 17 _tinc._tcp local. WoolingtonsMini"
                const m = line.match(/Add\s+\d+\s+\d+\s+\S+\s+local\.\s+(\S+)/i) ||
                          line.match(/^=\s*\S+;\S+;\S+;\S+;(\S+);/); // avahi format
                if (m && m[1] && !results.find((r) => r.name === m[1])) {
                    results.push({ name: m[1], ip: null, method: 'mdns', reachable: false });
                }
            }
            resolve(results);
        }).catch(() => resolve([]));
    });
}

/**
 * 3. Tinc status — if tinc is installed and running, ask it directly.
 */
async function tincStatusScan() {
    try {
        const out = await execCommand('tinc -n ${NETWORK:-pegboard} status 2>/dev/null || true');
        const results = [];
        for (const line of out.split('\n')) {
            // Typical: "node-b (10.0.0.2:655, connected)" or connection lines with IPs
            const m = line.match(/^\s*(\S+)\s+\(([\d.]+):\d+/);
            if (m && m[1].toLowerCase() !== hostname()) {
                results.push({ name: m[1], ip: m[2], method: 'tinc-status', reachable: true });
            }
        }
        return results;
    } catch {
        return [];
    }
}

async function runDiscovery() {
    const [udp, mdns, tinc] = await Promise.all([udpBroadcastScan(), mdnsScan(), tincStatusScan()]);

    // Merge by name (preferred) or IP
    const merged = new Map();
    for (const p of [...tinc, ...udp, ...mdns]) {
        if (!p.name && !p.ip) continue;
        const key = p.name || p.ip;
        const existing = merged.get(key);
        if (!existing) {
            merged.set(key, p);
        } else {
            // Prefer entries with more info
            if (!existing.ip && p.ip) existing.ip = p.ip;
            if (p.reachable) existing.reachable = true;
            existing.methods = [...new Set([...(existing.methods || [existing.method]), p.method])];
        }
    }
    return [...merged.values()];
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function cmdDiscover({ writeConfig }) {
    console.log('=== Peer Discovery ===');
    console.log(`Time: ${new Date().toISOString()}`);
    console.log(`Self: ${hostname()}  LAN IPs: ${localIPv4s().join(', ') || 'none'}`);
    console.log('');

    const discovered = await runDiscovery();

    if (discovered.length === 0) {
        console.log('No peers found on the local network.');
        console.log('Hints:');
        console.log(`  - Peers answer UDP probes on port ${DISCOVERY_PORT} and advertise ${MDNS_SERVICE}`);
        console.log('  - If tinc is running, its status is read directly');
    } else {
        console.log(`Found ${discovered.length} peer(s):`);
        for (const p of discovered) {
            const where = p.ip ? ` (${p.ip})` : '';
            console.log(`  - ${p.name || 'unknown'}${where} [via ${(p.methods || [p.method]).join('+')}]`);
        }
    }

    // Register everything we found (and keep configured peers)
    const registry = loadPeerRegistry();
    let added = 0;
    for (const p of discovered) {
        if (!p.name) continue;
        if (registry.peers.find((e) => e.name === p.name)) {
            const entry = registry.peers.find((e) => e.name === p.name);
            entry.lastSeen = new Date().toISOString();
            if (p.ip) entry.ip = p.ip;
            entry.reachable = !!p.reachable;
            continue;
        }
        registry.peers.push({
            name: p.name,
            ip: p.ip || null,
            status: 'discovered',
            reachable: !!p.reachable,
            registeredAt: new Date().toISOString(),
            lastSeen: new Date().toISOString()
        });
        added++;
    }

    if (writeConfig) {
        for (const p of discovered) {
            if (p.name && addToHostConf(p.name)) console.log(`  + added ${p.name} to host.conf`);
        }
    }

    registry.self = hostname();
    savePeerRegistry(registry);

    console.log('');
    console.log(`Registry: ${registry.peers.length} peer(s) total (${added} new)`);
    return { discovered, added };
}

async function cmdAdd(peerName, opts = {}) {
    if (!peerName) {
        console.error('Usage: peer-discovery add <name> [--ip <address>]');
        return 1;
    }
    const registry = loadPeerRegistry();
    if (registry.peers.find((p) => p.name === peerName)) {
        console.log(`Peer ${peerName} already registered`);
    } else {
        registry.peers.push({
            name: peerName,
            ip: opts.ip || null,
            status: 'manual',
            reachable: false,
            registeredAt: new Date().toISOString(),
            lastSeen: null
        });
        savePeerRegistry(registry);
    }
    if (addToHostConf(peerName)) console.log(`Added ${peerName} to host.conf`);
    console.log(`✓ Peer ${peerName} registered${opts.ip ? ` at ${opts.ip}` : ''}`);
    return 0;
}

async function cmdRemove(peerName) {
    if (!peerName) {
        console.error('Usage: peer-discovery remove <name>');
        return 1;
    }
    const registry = loadPeerRegistry();
    const idx = registry.peers.findIndex((p) => p.name === peerName);
    if (idx !== -1) {
        registry.peers.splice(idx, 1);
        savePeerRegistry(registry);
    }
    const removedConf = removeFromHostConf(peerName);
    console.log(`✓ Peer ${peerName} ${idx !== -1 ? 'unregistered' : 'was not registered'}${removedConf ? ' and removed from host.conf' : ''}`);
    return 0;
}

async function cmdList() {
    const registry = loadPeerRegistry();
    const configured = readConfiguredPeers();
    console.log('=== Peer Registry ===');
    console.log(`Self: ${registry.self || hostname()}`);
    console.log(`Registry file: ${PEER_REGISTRY}`);
    console.log(`host.conf: ${HOST_CONF} (${fs.existsSync(HOST_CONF) ? 'exists' : 'missing'})`);
    console.log('');
    if (registry.peers.length === 0) {
        console.log('(no peers registered — run "discover" or "add <name>")');
    } else {
        for (const p of registry.peers) {
            const inConf = configured.includes(p.name) ? 'configured' : 'not-in-host.conf';
            console.log(`  ${p.name}${p.ip ? ` @ ${p.ip}` : ''} [${p.status}] reachable=${!!p.reachable} (${inConf})`);
        }
    }
    return { registry, configured };
}

async function cmdValidate() {
    const registry = loadPeerRegistry();
    console.log('=== Peer Validation ===');
    const issues = [];

    for (const peer of registry.peers) {
        process.stdout.write(`Checking ${peer.name}: `);
        let ok = true;
        if (peer.ip) {
            try {
                execSync(`ping -c 1 -W 2 ${peer.ip}`, { stdio: 'ignore' });
                console.log('✓ reachable');
            } catch {
                console.log('✗ not reachable');
                ok = false;
                issues.push(`${peer.name}: no route to ${peer.ip}`);
            }
        } else {
            console.log('⚠ no IP recorded (run discover with the peer online)');
            ok = false;
        }
        if (!readConfiguredPeers().includes(peer.name)) {
            issues.push(`${peer.name}: registered but missing from host.conf`);
        }
    }

    console.log('');
    if (issues.length === 0 && registry.peers.length > 0) {
        console.log('✓ All peers validated');
    } else if (registry.peers.length === 0) {
        console.log('(nothing to validate — no peers registered)');
    } else {
        console.log(`⚠ ${issues.length} issue(s):`);
        for (const i of issues) console.log(`  - ${i}`);
    }
    return { issues };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function parseFlags(args) {
    const opts = {};
    const positional = [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--ip') { opts.ip = args[++i]; }
        else if (args[i].startsWith('--')) { opts[args[i].slice(2)] = true; }
        else positional.push(args[i]);
    }
    return { opts, positional };
}

async function main() {
    const rawArgs = process.argv.slice(2);
    const { opts, positional } = parseFlags(rawArgs);
    const mode = positional[0];

    switch (mode) {
        case 'discover':
            await cmdDiscover({ writeConfig: true });
            break;
        case 'scan':
            await cmdDiscover({ writeConfig: false });
            break;
        case 'add':
            process.exitCode = await cmdAdd(positional[1], opts);
            break;
        case 'remove':
            process.exitCode = await cmdRemove(positional[1]);
            break;
        case 'list':
            await cmdList();
            break;
        case 'validate':
            await cmdValidate();
            break;
        default:
            console.log('Usage: peer-discovery <command> [args]');
            console.log('');
            console.log('Commands:');
            console.log('  discover           Scan LAN for peers and register them (writes host.conf)');
            console.log('  scan               Same scan without writing config');
            console.log('  add <name> [--ip X]  Register a peer manually');
            console.log('  remove <name>      Unregister a peer');
            console.log('  list               Show registry + configured peers');
            console.log('  validate           Check reachability of registered peers');
    }
}

main().catch((err) => {
    console.error('[peer-discovery] Fatal:', err.message);
    process.exit(1);
});

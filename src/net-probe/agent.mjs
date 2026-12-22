#!/usr/bin/env node
/**
 * Net Probe — diagnose outbound connectivity for the mesh.
 *
 * The biggest real-world problem for a mesh VPN is networks/firewalls that
 * block "VPN-like" outbound connections (UDP 655, TCP 655, or anything that
 * looks like a tunnel). This agent probes candidate ports and reports what
 * actually gets through, so you can pick a working transport instead of
 * guessing.
 *
 * Commands:
 *   pegboard net-probe probe [--host H] [--ports 655,443] [--udp]
 *       TCP/UDP reachability report + recommendation
 *   pegboard net-probe recommend [--host H]
 *       Suggest the best transport given the probe results
 */

import net from 'net';
import dgram from 'dgram';
import { fileURLToPath } from 'url';

const DEFAULT_HOST = process.env.MESH_PROBE_HOST || '1.1.1.1';
const DEFAULT_PORTS = [655, 443, 80];

function tcpProbe(host, port, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (ok) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
  });
}

// UDP "probe": send a byte and see if an ICMP port-unreachable comes back
// quickly (best-effort; many networks silently drop, which we treat as unknown).
function udpProbe(host, port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    let answered = false;
    const timer = setTimeout(() => { try { sock.close(); } catch {} resolve('unknown'); }, timeoutMs);
    sock.on('message', () => { answered = true; clearTimeout(timer); try { sock.close(); } catch {} resolve('open'); });
    sock.on('error', () => { clearTimeout(timer); try { sock.close(); } catch {} resolve('blocked'); });
    sock.send(Buffer.from([0x00]), port, host, () => {});
  });
}

function parseArgs(args) {
  const opts = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('--')) { opts[key] = next; i++; }
      else opts[key] = true;
    } else positional.push(args[i]);
  }
  return { opts, positional };
}

async function cmdProbe(opts) {
  const host = opts.host || DEFAULT_HOST;
  const ports = (opts.ports || DEFAULT_PORTS.join(',')).split(',').map((p) => parseInt(p, 10)).filter(Number.isInteger);
  const doUdp = Boolean(opts.udp);

  console.log(`=== Net Probe → ${host} ===`);
  const results = [];
  for (const port of ports) {
    const tcp = await tcpProbe(host, port);
    let udp = null;
    if (doUdp) udp = await udpProbe(host, port);
    results.push({ port, tcp, udp });
    console.log(`  tcp/${port}: ${tcp ? 'OPEN' : 'blocked'}` + (udp !== null ? ` · udp: ${udp}` : ''));
  }

  const openTcp = results.filter((r) => r.tcp).map((r) => r.port);
  console.log('');
  if (!openTcp.length) {
    console.log('✗ No candidate TCP ports reachable from this network.');
    console.log('  Likely a firewall blocking VPN-like outbound traffic.');
    console.log('  → Use relay mode: connect through a peer that IS reachable,');
    console.log('    or move the mesh port to one that works (e.g. 443).');
  } else {
    console.log(`✓ Reachable TCP ports: ${openTcp.join(', ')}`);
    if (!openTcp.includes(655)) {
      console.log('  Note: default tinc port 655 is blocked here.');
      console.log(`  → Start the mesh on a reachable port, e.g. MESH_PORT=${openTcp[0]}`);
    }
  }
  return results;
}

function cmdRecommend(opts) {
  const host = opts.host || DEFAULT_HOST;
  console.log(`=== Transport recommendation for ${host} ===`);
  console.log('(run `pegboard net-probe probe` first for live results; using defaults)');
  console.log('');
  console.log('If UDP/TCP 655 is blocked:');
  console.log('  1. Relay via a reachable peer (tinc IndirectData=true — already default)');
  console.log('  2. Move the mesh to a port that works: MESH_PORT=443 pegboard join create …');
  console.log('  3. If everything is blocked, wrap the tunnel in TLS on 443 (needs a helper)');
}

function main() {
  const { opts, positional } = parseArgs(process.argv.slice(2));
  switch (positional[0]) {
    case 'probe': return cmdProbe(opts);
    case 'recommend': return cmdRecommend(opts);
    default:
      console.log('Usage: pegboard net-probe <probe|recommend> [--host H] [--ports 655,443] [--udp]');
  }
}

main().catch((e) => { console.error(e); process.exit(1); });

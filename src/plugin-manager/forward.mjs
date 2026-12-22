#!/usr/bin/env node
/**
 * Detached TCP forwarder for a single plugin. Spawned by `plugins forward
 * --background`; forwards localhost:listenPort → targetHost:targetPort.
 */

import net from 'net';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

const { opts, positional } = parseArgs(process.argv.slice(2));
const listenPort = parseInt(opts['listen-port'] || '0', 10);
const targetHost = opts['target-host'] || '127.0.0.1';
const targetPort = parseInt(opts['target-port'] || '0', 10);

if (!listenPort || !targetPort) {
  console.error('Usage: forward.mjs <name> --listen-port N --target-host H --target-port N');
  process.exit(1);
}

const server = net.createServer((client) => {
  const upstream = net.connect({ host: targetHost, port: targetPort }, () => {
    client.pipe(upstream);
    upstream.pipe(client);
  });
  const cleanup = () => { client.destroy(); upstream.destroy(); };
  client.on('error', cleanup);
  upstream.on('error', cleanup);
});

server.on('error', (e) => {
  console.error(`forward.mjs: cannot listen on ${listenPort}: ${e.message}`);
  process.exit(1);
});

server.listen(listenPort, '127.0.0.1', () => {
  console.log(`forward.mjs [${positional[0] || 'service'}] listening on 127.0.0.1:${listenPort} → ${targetHost}:${targetPort}`);
});

process.on('SIGTERM', () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000); });
process.on('SIGINT', () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000); });

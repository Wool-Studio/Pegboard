# Peer-to-Peer Communication Guide

## Overview

This guide covers how peers communicate within the mesh VPN network, including connection management, data transfer protocols, and failure handling.

## Network Architecture

### Mesh Topology

```
                    ┌─────────────────────┐
                    │     Peer A          │
                    │  (192.168.1.10)     │
                    └───────────┬─────────┘
                                │ UDP 655
                    ┌───────────▼─────────┐
                    │     Peer B          │
                    │  (192.168.1.20)     │
                    └───────────┬─────────┘
                                │ UDP 655
                    ┌───────────▼─────────┐
                    │     Peer C          │
                    │  (192.168.1.30)     │
                    └───────────┬─────────┘
                                │ UDP 655
                    ┌───────────▼─────────┐
                    │     Peer D          │
                    │  (192.168.1.40)     │
                    └───────────┬─────────┘
                                │ UDP 655
                    ┌───────────▼─────────┐
                    │     Peer E          │
                    │  (192.168.1.50)     │
                    └─────────────────────┘

       Direct tunnel connections between all peers
       (Full mesh: N*(N-1)/2 = 10 connections for 5 peers)
```

### Connection States

Each peer connection exists in one of these states:

| State | Description | Actions |
|-------|-------------|---------|
| `disconnected` | No tunnel established | Initiate connection |
| `connecting` | Handshake in progress | Wait for completion |
| `connected` | Tunnel established | Data transfer enabled |
| `degraded` | Tunnel unstable or high latency | Consider reconnection |
| `disconnected_expired` | Session timeout exceeded | Auto-reconnect attempt |

## Connection Establishment

### Step 1: Peer Discovery

```bash
# Discover all available peers in the network
./scripts/discover-peers.sh

# Output example:
# peer-alpha    | 192.168.1.10:655 | connected
# peer-beta     | 192.168.1.20:655 | connected
# peer-gamma    | 192.168.1.30:655 | disconnected
```

### Step 2: Generate/Exchange Keys

Each peer must have a matching public/private key pair:

```bash
# Generate keys on each node
./scripts/deploy-keys.sh <node-name>

# Share public keys with other peers
# Example key format:
# RSA4096 ABCDEF1234567890... (base64 encoded)
```

### Step 3: Configure Peer Identity Files

On each peer, create identity files for other peers:

```bash
# On Peer A, add Peer B to identity file
cat >> /etc/tinc/pegboard/identity/peer-b.conf << EOF
Name: peer-beta
Host: 192.168.1.20
Port: 655
Public Key: <peer-b-public-key>
EOF
```

### Step 4: Establish Tunnel

```bash
# From Peer A, connect to Peer B
./scripts/connect-peer.sh peer-alpha peer-beta

# Verify connection
tincd -n pegboard -status | grep "peer-beta"
```

## Data Transfer Protocols

### Protocol Selection

The system automatically selects the optimal transfer protocol based on tunnel properties:

| Condition | Protocol | Reason |
|-----------|----------|--------|
| Tinc tunnel connected + sufficient bandwidth | rsync | Efficient incremental sync |
| No Tinc tunnel | SCP over SSH | Fallback for encrypted tunnels |
| Large directory transfers | rsync with --partial | Resume interrupted transfers |
| Small file transfers | Direct Tinc pipe | Lower overhead |

### File Transfer Workflow

```
┌─────────────┐    ┌───────────────────┐    ┌─────────────┐
│  Source     │    │   Protocol Select │    │   Transfer  │
│   Node      │───▶│       Layer       │───▶│     Layer   │
│             │    │                   │    │   (rsync)   │
└─────────────┘    └───────────────────┘    └─────────────┘
       │                   │                       │
       ▼                   ▼                       ▼
  Local File     Check Tunnel Status    Encrypt & Transmit
   (e.g., report)       (Tinc?)          Through Tunnel
```

### Transfer Commands

#### Copy to Peer

```bash
# Single file transfer to specific peer
./scripts/copy-file.sh --source /path/to/file.txt --peer peer-alpha

# Directory sync to all connected peers
./scripts/sync-dir.sh --source /path/to/directory

# Transfer with options
./scripts/copy-file.sh \
  --source /data/report.md \
  --peer peer-alpha \
  --remote-path /shared/reports/ \
  --protocol rsync \
  --retry 3 \
  --chunk-size 1048576
```

#### Download from Peer

```bash
# Download file from specific peer
./scripts/download-file.sh --peer peer-alpha --path /shared/data/file.txt

# Pull all files from mesh
./scripts/pull-mesh.sh --path /dest/data/
```

## Connection Management

### Heartbeat Monitoring

Peers exchange heartbeat packets every 30 seconds (configurable):

```bash
# Check peer health
./scripts/monitor-peers.sh peer-alpha --interval 5

# Output:
# peer-alpha | connected | latency: 12ms | bandwidth: 45KB/s | last_heartbeat: now
```

### Session Timeout & Auto-Reconnection

```bash
# Configure session timeout (60-3600 seconds)
./scripts/configure-session.sh peer-alpha --timeout 1800

# Automatic reconnection settings
# Check monitor output for auto-reconnect status
```

### Manual Reconnection

```bash
# Reconnect specific peer
./scripts/reconnect-peer.sh peer-alpha peer-beta

# Reconnect entire network
./scripts/reconnect-network.sh pegboard
```

## Failure Handling

### Scenario 1: Peer Offline

```bash
# Detect peer unavailability
tincd -n pegboard -status | grep -A5 "peer-offline"

# Auto-reconnection attempt
./scripts/auto-reconnect.sh --target peer-offline --max-attempts 3

# If unresponsive, mark as permanently disconnected
./scripts/pause-peer.sh peer-offline
```

### Scenario 2: Tunnel Corruption

```bash
# Detect tunnel issues
tincd -n pegboard -status | grep "error"

# Repair tunnel configuration
./scripts/repair-tunnel.sh peer-alpha --reason corruption

# Re-establish connection
./scripts/connect-peer.sh peer-admin peer-alpha
```

### Scenario 3: Key Expiration

```bash
# Check key expiration
./scripts/check-key-expiration.sh peer-alpha

# Rotate keys if expired or approaching expiry
./scripts/rotate-keys.sh peer-alpha --reason scheduled

# Update peer files on remote side
./scripts/push-key-update.sh peer-alpha --new-key <new-public-key>
```

## Security Considerations

### Certificate-Based Authentication (Optional)

For enhanced security, use X.509 certificates:

```bash
# Generate certificate for peer
./scripts/generate-certificate.sh --peer peer-alpha --days 365

# Validate certificate matches key
./scripts/validate-certificate.sh peer-alpha

# Enable certificate auth in peer config
# Edit /etc/tinc/pegboard/peer-alpha.conf:
#   CertFile=/etc/tinc/pegboard/certs/peer-alpha.crt
```

### Key Rotation Schedule

For production deployments, schedule regular key rotation:

```bash
# Create rotation schedule
./scripts/rotate-keys.sh --peer peer-alpha --interval 86400  # 24 hours

# Schedule for all peers
cat > /etc/tinc/pegboard/rotation-schedule.txt << EOF
peer-alpha|86400
peer-beta|86400
peer-gamma|172800  # Less frequent due to bandwidth constraints
EOF

# Run scheduled rotation (via cron job)
./scripts/run-key-rotation.sh
```

## Monitoring & Alerting

### Connection Status Dashboard

```bash
# Full network status overview
./scripts/monitor.sh --network pegboard

# Peer health monitoring
./scripts/monitor-peers.sh --interval 60 --alert-file /tmp/tinc-alerts.log

# Output includes:
# - Connected/disconnected peer status
# - Latency measurements
# - Bandwidth statistics
# - Alert notifications for critical issues
```

### Alert Thresholds

| Metric | Warning | Critical | Action |
|--------|---------|----------|--------|
| Peer latency | > 100ms | > 500ms | Reconnect attempt |
| Bandwidth | < 1KB/s | < 100B/s | Check tunnel health |
| Session age | > timeout-60s | > timeout | Auto-reconnect |
| Heartbeat gap | > 60s | > 120s | Mark as dead peer |

## Common Issues & Solutions

### Issue: "Port unreachable"

**Cause**: Firewall blocking UDP 655

**Solution**:
```bash
# Check firewall rules
sudo ufw status  # Linux
sudo iptables -L  # Linux

# Allow Tinc UDP port
sudo ufw allow 655/udp
# OR
sudo iptables -A INPUT -p udp --dport 655 -j ACCEPT

# Verify on receiving end
sudo ufw allow from <peer-ip> to any port 655/udp
```

### Issue: "Certificate validation failed"

**Cause**: Certificate doesn't match peer's public key

**Solution**:
```bash
# Verify certificate fingerprint matches key
openssl x509 -in cert.pem -noout -pubkey | openssl md5

# Regenerate certificate from key if needed
./scripts/generate-certificate.sh --peer peer-name --from-key <public-key>
```

### Issue: "Tunnel connection timeout"

**Cause**: Network unreachable or firewall blocking

**Solution**:
```bash
# Check NAT configuration
IndirectData=true  # In peer config for NAT environments

# Verify routing table
ip route | grep <peer-ip>

# Check firewall on intermediate routers
# For cloud environments, ensure security group allows UDP 655
```

### Issue: "File transfer failed - tunnel not available"

**Cause**: Peer disconnected during transfer

**Solution**:
```bash
# Wait for peer to reconnect (automatic)
./scripts/monitor-peers.sh --watch

# Or retry with persistent connection
./scripts/copy-file.sh \
  --source /path/file.txt \
  --peer peer-name \
  --protocol ssh \
  --retry 5
```

## Debugging Tips

### Enable Verbose Logging

```bash
# Start daemon with debug logging
sudo tincd -n pegboard -debug -syslog

# Or log to file
sudo tincd -n pegboard -f /var/log/tinc/debug.log
```

### Inspect Tunnel Status

```bash
# Detailed status output
tincd -n pegboard -status | tee /tmp/tinc-status.txt

# Check specific peer
tincd -n pegboard -status | grep "peer-name"

# Show routing table
tincd -n pegboard -showRoutes
```

### Test Network Configuration

```bash
# Validate all peer configurations
./scripts/validate-config.sh pegboard

# Test peer connectivity
./scripts/test-connectivity.sh peer-a peer-b

# Generate network diagram
./scripts/generate-topology-diagram.sh --output /tmp/topology.png
```

## Commands Reference

### Connection Management

| Command | Description |
|---------|-------------|
| `connect-peer.sh` | Establish connection between two peers |
| `disconnect-peer.sh` | Terminate connection to a peer |
| `reconnect-peer.sh` | Re-establish connection to a peer |
| `list-peers.sh` | List all peers and their status |

### File Transfer

| Command | Description |
|---------|-------------|
| `copy-file.sh` | Copy single file to peer(s) |
| `copy-dir.sh` | Copy directory contents to peer(s) |
| `download-file.sh` | Download file from peer |
| `sync-dir-all.sh` | Sync directory to all connected peers |
| `pull-mesh.sh` | Pull files from entire mesh network |

### Monitoring

| Command | Description |
|---------|-------------|
| `monitor.sh` | Overall network status |
| `monitor-peers.sh` | Peer health monitoring |
| `check-key-expiration.sh` | Check certificate/key expiry |

### Keys & Certificates

| Command | Description |
|---------|-------------|
| `deploy-keys.sh` | Generate keys for nodes |
| `generate-certificate.sh` | Create X.509 certificate |
| `rotate-keys.sh` | Rotate peer keys |
| `validate-keys.sh` | Verify key format and expiry |

## Security Checklist

When deploying the mesh network:

- [ ] Unique network name (per system)
- [ ] RSA 4096-bit or ED25519 keys
- [ ] Keys readable only by root (chmod 600)
- [ ] Firewall rules configured
- [ ] Certificate authentication enabled (recommended for production)
- [ ] Key rotation schedule implemented
- [ ] Monitoring and alerting active
- [ ] Backup configuration files
- [ ] Network names documented

## Next Steps

1. **Deploy keys to all nodes**
2. **Configure peer identities on each node**
3. **Start Tinc daemon on all nodes**
4. **Test pairwise connectivity**
5. **Enable monitoring**
6. **Configure key rotation schedule**
7. **Test file transfer between nodes**

## See Also

- [Setup Guide](./setup-guide.md)
- [Architecture Overview](./architecture.md)
- [Interface Management Scripts](./interface-scripts.md)

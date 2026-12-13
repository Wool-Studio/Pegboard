# Pegboard Setup Guide

A comprehensive guide for setting up the mesh VPN network using Tinc.

## Prerequisites

- **Tinc VPN daemon** (version 1.2 or later recommended)
- **OpenSSL** (for key generation and encryption)
- **Root/Admin privileges** for initial setup
- **TUN/TAP driver** support on your platform

## Quick Start

```bash
# 1. Generate RSA keys for all nodes
./scripts/deploy-keys.sh node-01

# 2. Configure your first peer
nano config/host.conf.template

# 3. Start the Tinc daemon
sudo tincd

# 4. Verify connectivity
./scripts/test-connectivity.sh node-01 peer-node-02
```

## Installation

### Debian/Ubuntu

```bash
# Install Tinc
sudo apt-get update
sudo apt-get install tinc openssl

# Configure service (optional, recommended for production)
sudo systemctl enable tinc

# Start the daemon
sudo tincd
```

### macOS (Homebrew)

```bash
# Install Tinc via Homebrew
brew install tinc

# Add to PATH
echo 'export PATH="/opt/homebrew/bin:$PATH"' >> ~/.zshrc

# Start the daemon
sudo tincd
```

### Docker

```bash
# Create a Dockerfile
# FROM alpine:latest
# RUN apk add --no-cache tinc openssl
# CMD ["tincd"]

docker run -d --name pegboard tinc-image
```

## Interface Management

The Tinc daemon uses virtual interfaces (TUN or TAP) for tunnel connectivity. 
The provided scripts automate interface lifecycle management:

```bash
# Bring up the tunnel interface for a specific node
./scripts/tinc-up.sh pegboard node-01

# Take down the tunnel interface  
./scripts/tinc-down.sh pegboard node-01
```

These scripts handle:
- Automatic TUN/TAP interface creation based on platform (Linux/macOS)
- Route configuration for the tunnel network (10.4.x.x/23)
- Interface cleanup on daemon restart or shutdown
- Platform-specific commands (networksetup for macOS, ip command for Linux)

**When to use:**
- During initial node registration
- When starting/stopping the Tinc daemon  
- For dynamic mesh network management

See `scripts/tinc-up.sh` and `scripts/tinc-down.sh` for detailed usage and options.

## Configuration Steps

### 1. Create Network Directory Structure

```bash
# Example: pegboard
mkdir -p /etc/tinc/pegboard/hosts
mkdir -p /etc/tinc/pegboard/keys
```

### 2. Generate Keys for All Nodes

Run the key generation script on each node:

```bash
./scripts/deploy-keys.sh <node-name>
```

This will generate:
- RSA private key for authentication
- Certificate (public key) for peer discovery

### 3. Configure Hosts

Edit `config/host.conf.template` and modify for each node:

- **HostName**: Unique identifier (e.g., `node-01`, `office-server`)
- **Address**: Local IP address on LAN
- **ExternalAddress**: Public IP (for NAT traversal)
- **ExternalPort**: External port mapping (default 655)
- **PrivateKey**: Path to node's RSA key
- **Certificate**: Path to node's certificate

### 4. Create Peer Connections

In each host configuration, specify peer connections:

```
# In node-01/host.conf
Peers=node-02,node-03

# In node-02/host.conf  
Peers=node-01,node-03
```

### 6. Configure Peer Connections

In each host configuration, specify peer connections by editing the 
`Peers=` directive or using `scripts/setup-tunnel.sh`:

```bash
# Create tunnel with peers for a single node
./scripts/setup-tunnel.sh pegboard node-01 peer1,peer2
```

### 7. Manage Interface Lifecycle

Configure interface management for automatic tunnel establishment:

```bash
# Copy scripts to /etc/tinc/<network>/
cp scripts/tinc-up.sh /etc/tinc/pegboard/
cp scripts/tinc-down.sh /etc/tinc/pegboard/

# Make executable
sudo chmod +x /etc/tinc/pegboard/*.sh
```

Edit your host configuration to specify interface scripts:

```ini
# In /etc/tinc/pegboard/hosts/node-01
InterfaceScript=/etc/tinc/pegboard/tinc-up.sh

# For peer connections, also specify their scripts
[Host: node-02]
InterfaceScript=/etc/tinc/pegboard/node-02-tinc-up.sh
```

This allows the Tinc daemon to automatically:
- Create interfaces when peers connect (via `tinc-up.sh`)
- Remove interfaces when peers disconnect (via `tinc-down.sh`)

### 8. Start the Daemon

```bash
# Verify configuration
tincd -v -n pegboard

# Start the daemon
sudo tincd -n pegboard
```

## Verifying Connectivity

```bash
# Check tunnel interface
ip addr show tinc0

# Test connectivity
ping 10.4.0.<peer-number>

# Check tunnel status
tincd -n pegboard -status
```

## Using the Network

### File Transfer

```bash
# Use tinc-up to establish interface first (if not already running)
./scripts/tinc-up.sh pegboard node-02
sleep 2  # Wait for interface to come up

# Copy files through tunnel (requires root)
sudo ip route add 10.4.0.0/24 dev tinc0
cp -r data /remote-path

# Clean up when done
./scripts/tinc-down.sh pegboard node-02
```

### SSH Tunneling

### SSH Tunneling

```bash
# Create SSH tunnel through VPN
ssh -W 22@10.4.0.<peer-number>

# Connect to remote SSH server
ssh user@<remote-host>
```

## Monitoring

```bash
# Real-time monitoring (comprehensive status)
./scripts/monitor.sh pegboard

# Check specific peer status  
tincd -n pegboard -status | grep node-02

# View log files
tail -f /var/log/tinc/tinc.log
```

**Quick Interface Status:**
```bash
# Check if tunnel interface exists and is up
ip addr show | grep -E "tinc0|tinc[.-]" 

# Check interface status in detail
./scripts/tinc-up.sh pegboard node-01 2>&1 | grep -E "(Active|Not found)"
```

## Troubleshooting

### Connection Issues

1. **Check firewall**: Ensure UDP port 655 is open
2. **Verify NAT**: Use `IndirectData=true` for NAT environments
3. **Check key permissions**: RSA keys must be readable only by root
   ```bash
   sudo chmod 600 /etc/tinc/pegboard/keys/*.key
   ```

### Performance Issues

1. **Compression**: Enable LZ4 compression for slower links
2. **Priority**: Assign higher priority to faster peers
3. **Connection limits**: Adjust `MaxConnectionsPerPeer`

### Security Concerns

1. **Key rotation**: Regenerate keys if compromised
2. **Network names**: Ensure uniqueness across all networks
3. **Logging**: Enable detailed logging for debugging

## Advanced Configuration

### Multiple Networks

```bash
# Create separate network directories
mkdir -p /etc/tinc/office-network
mkdir -p /etc/tinc/home-network

# Configure separate daemons
sudo tincd -n office-network
sudo tincd -n home-network
```

### Custom Ports

Edit `tinc.conf.template` to change default ports:

```
# Different port for each network
Port=656  # office-network
Port=657  # home-network
```

### Split-Tunnel Routes

```bash
# Add specific routes without opening full network
sudo ip route add 10.4.2.0/24 dev tinc0
```

## Maintenance

### Daily Checks

```bash
# Verify all peers are connected
tincd -n pegboard -status | grep -c Connected

# Check disk usage for keys
du -sh /etc/tinc/pegboard/keys
```

### Key Rotation (Advanced)

1. Stop the daemon: `sudo tincd -n pegboard -kill`
2. Generate new keys: `./scripts/deploy-keys.sh <node>`
3. Update peer configurations
4. Restart daemon: `sudo tincd -n pegboard`

## Production Recommendations

1. **Systemd service** for automatic startup on boot
2. **Firewall rules** for UDP port 655
3. **Log rotation** to manage log files
4. **Backup keys** securely (encrypted, off-site)
5. **Monitoring** with alerting for peer disconnections
6. **Regular key rotation** (every 6-12 months)

## Next Steps

- Read `architecture.md` for detailed design information
- Review the API reference in `docs/api.md` (when available)
- Check integration guides for other projects

---

**Version**: 1.0  
**Last Updated**: 2026-12-07

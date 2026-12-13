# Tinc Interface Management Scripts

This document describes the `tinc-up.sh` and `tinc-down.sh` scripts for managing virtual tunnel interfaces in the Tinc mesh VPN network.

## Overview

The Tinc daemon creates virtual interfaces (TUN or TAP) for tunnel connectivity. These scripts automate:

- **Interface creation** (`tinc-up.sh`): Creates TUN/TAP interfaces and configures routes
- **Interface cleanup** (`tinc-down.sh`): Removes interfaces and cleans up routes

## Platform Support

- **Linux**: Uses `ip` command for interface management
- **macOS**: Uses `networksetup` command for interface management

## Interface Types

- **TUN** (Layer 3): Packet-level tunnel, commonly used for IP routing
- **TAP** (Layer 2): Frame-level tunnel, can carry Ethernet frames

The script automatically determines the appropriate interface type based on the platform and configuration.

## Usage

### tinc-up.sh

Brings up tunnel interfaces for a specific node in the network.

```bash
# Syntax
./scripts/tinc-up.sh <network-name> [node-name]

# Examples
./scripts/tinc-up.sh pegboard node-01
./scripts/tinc-up.sh office-network office-server
```

### tinc-down.sh

Takes down tunnel interfaces for a specific node in the network.

```bash
# Syntax
./scripts/tinc-down.sh <network-name> [node-name]

# Examples
./scripts/tinc-down.sh pegboard node-01
./scripts/tinc-down.sh office-network office-server
```

## Configuration Integration

To automatically manage interfaces when peers connect/disconnect, configure your host configuration files:

### Linux (Linux Tinc Daemon)

Edit `/etc/tinc/<network>/hosts/<node>`:

```ini
[Host]
HostName=node-01

# Interface management for this node
InterfaceScript=/path/to/tinc-up.sh
```

For peer-specific scripts:

```ini
[Host: node-02]
InterfaceScript=/path/to/node-02-tinc-up.sh

# Auto-remove script for when peer disconnects
[Host: node-02-down]
InterfaceScript=/path/to/node-02-tinc-down.sh
```

### macOS (Darwin Tinc)

Edit `/Library/Application Support/tinc/networks/<network>/hosts/<node>`:

```ini
[Host]
HostName=node-01

# Interface management for this node
InterfaceScript=/path/to/tinc-up.sh

[Host: node-02]
InterfaceScript=/path/to/node-02-tinc-up.sh

[Host: node-02-down]
InterfaceScript=/path/to/node-02-tinc-down.sh
```

## Making Scripts Available to Tinc

### Linux

Copy scripts to the appropriate location and make them executable:

```bash
# Copy to Tinc config directory
sudo cp tinc-up.sh /etc/tinc/pegboard/
sudo cp tinc-down.sh /etc/tinc/pegboard/

# Make executable
sudo chmod +x /etc/tinc/pegboard/*.sh

# Set ownership to tinc user
sudo chown root:tinc /etc/tinc/pegboard/*.sh

# Ensure scripts are readable
sudo chmod 750 /etc/tinc/pegboard/*.sh
```

### macOS

Copy scripts to the appropriate location:

```bash
# Copy to Tinc config directory
sudo cp tinc-up.sh ~/Library/Application\ Support/tinc/networks/pegboard/
sudo cp tinc-down.sh ~/Library/Application\ Support/tinc/networks/pegboard/

# Make executable
sudo chmod +x ~/Library/Application\ Support/tinc/networks/pegboard/*.sh

# Set ownership to tinc user
sudo chown root:tinc ~/Library/Application\ Support/tinc/networks/pegboard/*.sh

# Ensure scripts are readable
sudo chmod 750 ~/Library/Application\ Support/tinc/networks/pegboard/*.sh
```

## Interface Naming Convention

Interfaces are named according to the following convention:

```
tinc{network}-{node}
```

For example:
- Network: `pegboard`, Node: `node-01` → Interface: `tincnode-01`
- Network: `office-network`, Node: `office-server` → Interface: `tincoffice-network-office-server`

The script uses the network name to determine the correct interface.

## Route Configuration

### Default Network Prefix

The default Tinc network prefix is `10.4.0.0/23`. This covers:
- 10.4.0.0 - 10.4.255.x (2,048 subnets)

### Auto-Generated Routes

When `tinc-up.sh` creates an interface, it automatically adds routes for:
- The configured network prefix (e.g., `10.4.0.0/23`)
- Peer subnets (e.g., `10.4.*`)

## Cleanup Scripts

For proper cleanup when peers disconnect, the scripts should generate corresponding `-down` scripts:

```bash
# Generate peer-specific cleanup script
./scripts/setup-tunnel.sh pegboard node-01 peer-02

# This will create:
/etc/tinc/pegboard/hosts/peer-02-down
```

The `-down` script automatically removes routes and interfaces when the peer disconnects.

## Troubleshooting

### Interface Not Created

1. Check if Tinc daemon is running:
   ```bash
   pgrep -x tincd
   ```

2. Check logs:
   ```bash
   tail -f /var/log/tinc/tinc.log
   ```

3. Verify permissions on `/etc/tinc/<network>/`:
   ```bash
   ls -la /etc/tinc/
   ```

### Routes Not Added

1. Check if interface exists:
   ```bash
   ip link show | grep -E "tinc|@ether"
   ```

2. Check routing table:
   ```bash
   ip route show | grep 10.4.
   ```

### macOS Specific Issues

- Network interfaces may require admin privileges to create
- May need to configure the interface to be visible in system settings
- Some versions of macOS have limited TUN/TAP support

## Security Considerations

1. **Script Permissions**: Scripts must be executable and owned by the appropriate user
2. **Key Permissions**: RSA keys must have restrictive permissions (600)
3. **File Isolation**: Each network should be in a separate directory

## References

- [Tinc Documentation](https://www.tinc-vpn.org/tinc-doc.html)
- [Linux TAP/TUN Documentation](https://man7.org/linux/man-pages/man8/ip-link.8.html)
- [Tinc Interface Configuration](https://www.tinc-vpn.org/tinc-doc.html#interface-configuration)

---

**Version**: 1.0  
**Last Updated**: 2026-12-07

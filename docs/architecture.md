# Pegboard Architecture

## Overview

The Pegboard implements a resilient mesh VPN network using the Tinc protocol. This document describes the system architecture, component interactions, and design decisions.

## System Architecture

```
                    ┌─────────────────────────────────────┐
                    │        Mesh VPN Network             │
│                   │  ┌─────────┐  ┌─────────┐        │
│                   │  │ Node 1 │→ │ Node 2 │        │
│                   │  └────────┘  └────────┘        │
│                   │     ↑              ↑          │
│                   │     │              │          │
│                   │  ┌───────────────────────┐    │
│                   │  │   Coordinator Agent   │    │
│                   │  │ (orchestrates mesh)  │    │
│                   │  └───────────────────────┘    │
│                   └───────────────────────────────┘
```

## Component Overview

### 1. Coordinator Agent (`coordinator/`)

**Role**: Network orchestrator and lifecycle manager

**Responsibilities**:
- Peer discovery and management
- Tunnel lifecycle orchestration
- Network topology maintenance
- Conflict resolution between agents
- State synchronization across nodes

**Interfaces**:
- Receives peer registration requests
- Manages tunnel state machine
- Coordinates agent handoffs

### 2. Researcher Agent (`researcher/`)

**Role**: Information gathering and validation

**Responsibilities**:
- Peer information collection
- Network endpoint discovery
- Connectivity validation
- Evidence gathering for decisions

**Outputs**:
- Cited brief with peer data
- Connectivity status reports
- Validation results

### 3. Writer Agent (`writer/`)

**Role**: Configuration and documentation generation

**Responsibilities**:
- Host configuration generation
- Network topology definitions
- Setup script creation
- Documentation maintenance

**Outputs**:
- Tinc host configuration files
- Network definition templates
- Deployment scripts
- User documentation

### 4. Reviewer Agent (`reviewer/`)

**Role**: Quality Assurance and validation

**Responsibilities**:
- Configuration validation
- Security compliance checking
- Artifact verification
- Conflict detection

**Outputs**:
- Review findings report
- Security compliance status
- Actionable recommendations

### 5. Coder Agent (`coder/`)

**Role**: Implementation and code generation

**Responsibilities**:
- Tinc integration implementation
- File creation/modification
- Script development
- Test code writing

**Outputs**:
- Executable scripts and binaries
- Source code files
- Test suites
- Build artifacts

### 6. Data Highway (`data-highway/`)

**Role**: Secure data transport layer

**Responsibilities**:
- Tunnel establishment through Tinc
- Encrypted file transfer
- Connection status monitoring
- Data integrity verification

**Interfaces**:
- Tinc tunnel API
- File transfer protocols (rsync, scp)

## Data Flow

```
┌─────────────┐    ┌──────────────┐    ┌─────────────┐
│   Researcher  │→  │      Writer    │→  │     Reviewer  │
│ (gather info) │   │ (generate files) │→  │ (validate &  │
└─────────────┘    └──────────────┘    │ report issues) │
                                       └─────────────┘
                                               ↓
                                        ┌─────────┐
                                        │   Coder  │
                                        │ (implement)│
                                        └─────────┘
                                               ↓
                                        ┌───────────┐
                                        │Data Highway│
                                        │(transport)│
                                        └───────────┘
```

## Component Details

### Coordinator Architecture

**State Management**:
- Peer registry: All registered nodes and their status
- Tunnel state machine: Connection states (disconnected, connecting, connected)
- Network topology: Current mesh structure and routing table

**Lifecycle**:
1. Initialize empty state
2. Accept peer registration requests
3. Validate and store peer information
4. Establish tunnels to connected peers
5. Maintain topology (add/remove peers dynamically)

**API Endpoints**:
- `registerPeer(name, metadata)` - Register a new peer node
- `getPeerStatus(name)` - Get status of a specific peer
- `getTopology()` - Get current mesh topology
- `connectPeer(peerName)` - Request connection to a peer

### Tinc Client Integration

**Key Management**:
- RSA key generation for host authentication
- Certificate management for peer discovery
- Secure key distribution between peers

**Configuration**:
```
/etc/tinc/<network-name>/
├── conf/                 # Network configuration
│   └── tinc.conf        # Main network config
├── keys/                 # Cryptographic material
│   ├── <host>.key       # Private keys
│   └── <host>.pem       # Certificates (public keys)
└── hosts/                # Individual host configs
    └── <hostname>       # Per-host configuration
```

**Interface Management**:
- TUN/TAP virtual interface (`tinc0`)
- Automatic route management via scripts
- Dynamic IP address assignment

### Tunnel Manager

**Connection States**:
- `DISCONNECTED`: Peer not connected
- `PINGING`: Attempting to discover peer
- `CONNECTING`: Handshake in progress
- `CONNECTED`: Tunnel established
- `ERROR`: Connection failed

**State Transitions**:
```
DISCONNECTED → PINGING → CONNECTING → CONNECTED → DISCONNECTED
     ↓           ↓            ↓             ↓               ↓
(Discover)  (Handshake)   (Established)  (Peer gone)     (Retry)
```

**Implementation**:
- Poll peers for status every N seconds
- Attempt reconnection on disconnect
- Graceful degradation during failures

### Data Highway Abstraction

**Tunnel Interface**:
```python
class Tunnel:
    def __init__(self, peer: str, config: dict)
    def connect(self) -> bool
    def disconnect(self)
    def is_connected(self) -> bool
    def write(self, data: bytes) -> int
    def read(self, buffer: bytearray) -> int
    def get_peer_address(self) -> tuple
```

**File Transfer**:
- Encrypted via Tinc tunnel (AES-256-CBC)
- Supports multiple protocols:
  - `rsync` for incremental sync
  - `scp` for ad-hoc transfers
  - Custom binary protocol for high-throughput

### Security Model

**Authentication**:
- RSA 2048-bit keys for peer authentication
- Peer-to-peer certificate exchange
- No shared secrets required

**Encryption**:
- AES-256-CBC for data encryption
- SHA-256 HMAC for integrity
- Optional ChaCha20-Poly1305 for high-performance paths

**Replay Protection**:
- Sequence numbers (64-bit)
- Packet lifetime (default 30 seconds)

**Network Security**:
- NAT traversal via UDP/TCP fallback
- Optional port forwarding for external access
- Firewall integration (iptables/nftables)

## Network Topology

### Mesh Properties

**Fully Connected**:
- All peers maintain direct connections to all other peers
- N(N-1)/2 connections for N nodes

**Benefits**:
- No single point of failure
- Consistent latency regardless of path
- Simple routing (direct delivery)

**Considerations**:
- O(N²) connections as N grows
- Each peer handles all routing decisions

### Scalability Options

**Hierarchical Mesh**:
```
        ┌─────┐
    ┌──│Hub1 │────┐
    │  └─────┘  │  │   (Star topology for hub)
    ↓          ↓  ↓
  ┌──┐     ┌──┐ └──┘
│Leaf1│   │Leaf2│ Leaf3│...
└─────┘     └─────┘
```

**Hybrid Approach**:
- Small networks: Full mesh (≤ 10 nodes)
- Large networks: Hierarchical with gateways

### Routing Table Format

```
Destination  Gateway    Interface    Metric    Status
10.4.0.2     node-01     tinc0         10       CONNECTED
192.168.2.0/24 node-01   tinc0         100      CONNECTED
```

## Interface Specifications

### Agent Communication Protocol

**Message Types**:
- `PEER_REGISTER`: New peer registration
- `PEER_UNREGISTER`: Peer removal request
- `CONNECT_REQUEST`: Request to establish tunnel
- `CONNECT_RESPONSE`: Response to connect request
- `STATUS_UPDATE`: Peer status change notification
- `TUNNEL_EVENT`: Tunnel lifecycle event

**Message Format**:
```json
{
  "type": "string",
  "agent_id": "string",
  "target_agent_id": "string|null",
  "payload": {
    "data": {},
    "timestamp": number,
    "correlation_id": "string"
  },
  "metadata": {
    "source_node": "string",
    "timestamp_ms": number
  }
}
```

### File Transfer Protocol

**Transfer Types**:
- `COPY`: Simple file copy
- `SYNC`: Incremental sync with delta detection
- `STREAM`: Continuous data stream

**Transfer Object**:
```json
{
  "source": {
    "node_id": "string",
    "path": "string",
    "checksum": "sha256_hash"
  },
  "destination": {
    "node_id": "string",
    "path": "string"
  },
  "protocol": "rsync|scp|binary",
  "status": "pending|transfering|complete|failed",
  "progress": {
    "bytes_transferred": number,
    "total_bytes": number,
    "speed_bps": number
  }
}
```

## Configuration Files

### tinc.conf (Network Definition)

Defines the network parameters for a single Tinc instance:

```ini
[Configuration]
NetworkName=<unique-name>
Interface=tinc0
LogFile=/var/log/tinc/tinc.log
PidFile=/var/run/tinc.pid
DaemonDir=/etc/tinc/<network>
Port=655

[Options]
Compression=none|lz4
MacAlgorithm=sha1|sha256|sha512
MacSize=<bits>
PacketLifetime=30
```

### host.conf (Peer Configuration)

Defines how a specific node should connect:

```ini
[Host]
HostName=<unique-name>
Address=192.168.1.<n>
ExternalAddress=<public-ip>
ExternalPort=655
PrivateKey=/path/to/key.key
Certificate=/path/to/cert.pem
Peers=<comma-separated-peer-names>
Priority=50
```

## Testing Strategy

### Unit Tests
- Agent method implementations
- Configuration parsing
- State machine transitions

### Integration Tests
- Multi-node mesh setup
- Peer discovery and connection
- File transfer through tunnels

### Performance Tests
- Connection establishment time
- Throughput benchmarks
- Concurrent connection limits

### Security Tests
- Key validation
- Encryption verification
- Replay attack prevention

## Deployment Considerations

### Linux/Unix
- Systemd service integration
- Firewall configuration (iptables/nftables)
- TUN/TAP driver requirements

### macOS
- Launchd job integration
- Network extension registration
- Virtual interface permissions

### Docker
- Port mapping configuration
- Volume mounts for keys and config
- Network mode considerations

### Cloud Environments
- VPC peering integration
- Security group/firewall rules
- Instance metadata for peer discovery

## Future Enhancements

### Planned Features
- [ ] Peer load balancing
- [ ] Automatic network expansion/contraction
- [ ] Multi-homing support
- [ ] QoS-aware routing

### Performance Optimizations
- [ ] Connection pooling
- [ ] Adaptive compression
- [ ] Multi-interface bonding

### Security Enhancements
- [ ] Certificate rotation
- [ ] Key revocation mechanism
- [ ] Audit logging

## References

- [Tinc Documentation](https://www.tinc-vpn.org/doc/)
- [OpenVPN Mesh Guide](https://community.openvpn.net/openvpn/community/docs/mesh-networks/)
- [WireGuard Architecture](https://www.wireguard.io/implementation/)

---

**Version**: 1.0  
**Last Updated**: 2026-12-07

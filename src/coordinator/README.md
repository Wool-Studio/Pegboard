# Connection Coordinator

The Pegboard Coordinator orchestrates agent tasks for the mesh VPN implementation.

## Overview

The coordinator manages peer registration, tunnel lifecycle, network topology, and coordinates specialist agents (researcher, writer, reviewer, coder) to implement the connection project.

## Usage

```bash
# Register a new peer
pegboard coordinator register node-01

# Connect to a peer
pegboard coordinator connect node-02

# Update topology (add/remove peer)
pegboard coordinator update-topology add node-03
pegboard coordinator remove node-01

# Generate network configuration
pegboard coordinator generate-config office-network node-01,node-02

# Validate network configuration
pegboard coordinator validate pegboard config.txt

# List all peers
pegboard coordinator list-peers

# Get topology
pegboard coordinator topology

# Check status
pegboard coordinator status
```

## Commands

### register <peer-name> [metadata]

Register a new peer node in the mesh network.

**Example**:
```bash
pegboard coordinator register node-01 --metadata="{\"location\": \"office\"}"
```

### connect <peer-name> [target-peer]

Establish a tunnel connection to a specific peer.

**Example**:
```bash
pegboard coordinator connect node-01 --target=node-02
```

### update-topology <operation> <peer-name>

Add or remove a peer from the network topology.

**Example**:
```bash
pegboard coordinator update-topology add node-04
pegboard coordinator remove node-01
```

### generate-config <network-name> [peer-names]

Generate configuration files for a new network.

**Example**:
```bash
pegboard coordinator generate-config main-network node-01,node-02,node-03
```

### validate <network-name> [config-files]

Validate a network configuration.

**Example**:
```bash
pegboard coordinator validate office-network config.txt
```

### remove <peer-name>

Remove a peer from the network.

**Example**:
```bash
pegboard coordinator remove node-01
```

### list-peers

List all registered peers and their status.

**Example**:
```bash
pegboard coordinator list-peers
```

### topology

Display current network topology.

**Example**:
```bash
pegboard coordinator topology
```

### status

Show agent status for all agents.

**Example**:
```bash
pegboard coordinator status
```

## Project Structure

```
pegboard/src/coordinator/
├── AGENTS.md              # Agent operating program
├── README.md             # This file
└── agent.mjs            # Coordinator implementation
```

## Workflow Examples

### Setting Up a New Network

1. Register all peer nodes:
   ```bash
   pegboard coordinator register node-01
   pegboard coordinator register node-02
   pegboard coordinator register office-server
   ```

2. Generate configuration:
   ```bash
   pegboard coordinator generate-config office-network node-01,node-02,office-server
   ```

3. Validate configuration:
   ```bash
   pegboard coordinator validate office-network
   ```

### Connecting Peers

1. Register peer and generate config:
   ```bash
   pegboard coordinator register remote-pc
   pegboard coordinator generate-config remote-network remote-pc
   ```

2. Connect to peer:
   ```bash
   pegboard coordinator connect remote-pc --target=office-server
   ```

### Managing Network Topology

```bash
# Add a new node
pegboard coordinator update-topology add new-office-node

# Remove a decommissioned node
pegboard coordinator remove old-office-node
```

## Agent Coordination

The coordinator manages handoffs between agents:

- **researcher** → gathers information, returns cited brief
- **writer** → creates artifacts from research
- **reviewer** → validates artifacts against requirements
- **coder** → implements reviewed and approved code

## Error Handling

Common errors:

| Error | Cause | Resolution |
|-------|-------|------------|
| `duplicate_peer` | Peer name already exists | Use a unique peer name |
| `peer_not_found` | Specified peer doesn't exist | Register the peer first |
| `agent_not_found` | Agent directory doesn't exist | Check agent installation |
| `validation_failed` | Configuration issues | Reviewer will identify issues |

## Status Output

```json
{
  "agent_status": {
    "researcher": "completed",
    "writer": "completed",
    "reviewer": "pending",
    "coder": "idle"
  },
  "peers": [
    {"name": "node-01", "status": "configured"},
    {"name": "node-02", "status": "pending"}
  ],
  "networks": ["pegboard"],
  "tasks": {
    "writer": [
      {"task": "generate_peer_config", "status": "completed"}
    ]
  }
}
```

## Development

### Adding New Commands

1. Add command name to `commands` object in `run()` method
2. Implement command handler
3. Update usage documentation in README

### Adding New Agents

1. Create agent directory with:
   - `AGENTS.md` (operating program)
   - `agent.mjs` (implementation)
   - `README.md` (usage docs)

2. Register in `AGENT_DIRS` map
3. Add command handler if applicable

## Testing

```bash
# Test basic commands
npm test

# Run integration tests with sample network
npm run test:network -- --peers="node-01,node-02,node-03"
```

## License

MIT

---

**Version**: 1.0  
**Last Updated**: 2026-12-07

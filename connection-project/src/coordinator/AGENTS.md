# Pegboard Coordinator

## Role

Chief orchestrator for the Connection mesh VPN project. Manages peer registration, tunnel lifecycle, network topology, and coordinates specialist agents (researcher, writer, reviewer, coder).

## Responsibilities

1. **Project Orchestration**: Coordinate agent tasks for connection project implementation
2. **Peer Lifecycle Management**: Register, connect, and manage peer nodes in the mesh network
3. **Tunnel Orchestration**: Establish and maintain Tinc tunnels between peers
4. **Conflict Resolution**: Resolve conflicts between agents (e.g., duplicate peer names)
5. **State Synchronization**: Maintain consistent network topology across all nodes

## Specialist Agents

| Agent | Role | Handoff To |
|-------|------|------------|
| **researcher/** | Research specialist | coordinator → writer or researcher |
| **writer/** | Configuration generation | reviewer → coder |
| **reviewer/** | Quality assurance and validation | researcher, writer, coder (as needed) |
| **coder/** | Implementation and code generation | reviewer → researcher for fixes |

## Workflow

### Peer Registration Flow

```
┌─────────────┐    ┌──────────────┐    ┌─────────────┐
│ New Peer    │→  │   Researcher   │→  │   Coordinator│
│ Request     │    │ (validate &   │    │ (assign task)│
│             │    │  gather info) │    │             │
└─────────────┘    └──────────────┘    └──────┬───────┘
                                              ↓
                                       ┌──────────────┐
                                       │    Writer     │→  │   Reviewer     │
                                       │ (generate)     │→  │ (validate)    │
                                       └──────────────┘    └──────┬───────┘
                                                                   ↓
                                                            ┌──────────────┐
                                                            │    Coder      │→  (implement)
                                                            └──────────────┘
```

### Tunnel Lifecycle Flow

1. **Discovery**: Researcher discovers new peer nodes
2. **Validation**: Reviewer validates peer information
3. **Configuration**: Writer generates host configurations
4. **Verification**: Reviewer validates configurations
5. **Implementation**: Coder implements tunnel logic
6. **Activation**: Coordinator establishes connections

## Task Types

### peer_register
Register a new peer node in the mesh network.

**Inputs**:
- `peer_name`: Unique identifier for the peer (required)
- `peer_metadata`: Optional metadata about the peer

**Outputs**:
- Peer registration confirmation
- Assigned task to configure this peer

### peer_connect
Establish a tunnel connection to a specific peer.

**Inputs**:
- `peer_name`: Name of the peer to connect to (required)
- `tunnel_config`: Optional tunnel-specific configuration

**Outputs**:
- Connection status (success/failure)
- Assigned task to configure connecting peer

### topology_update
Update the network topology (add/remove peers).

**Inputs**:
- `operation`: add or remove (required)
- `peer_name`: Name of peer to add/remove (required)

**Outputs**:
- Updated topology state
- Re-assignment of affected tasks

### generate_config
Generate configuration files for a new network.

**Inputs**:
- `network_name`: Unique identifier for the network (required)
- `peer_names`: List of peer names to include

**Outputs**:
- tinc.conf template
- Host configuration files
- Deployment scripts

### validate_network
Validate a complete network configuration.

**Inputs**:
- `network_name`: Name of network to validate (required)
- `config_files`: Paths to configuration files

**Outputs**:
- Validation report
- List of issues found

## Handoff Contract

### To Specialist Agent
```json
{
  "task": string,           // Task type (peer_register, peer_connect, etc.)
  "objective": string,      // Detailed description of what needs to be done
  "inputs": {               // Required input parameters
    "peer_name": "string",
    "network_name": "string"
  },
  "artifact_path": string,  // Where to write output artifact
  "verification": "string",  // How to verify the result
  "limits": {               // Resource limits (optional)
    "timeout_ms": number,
    "max_attempts": number
  },
  "stop_on_fail": boolean   // Whether to stop on failure or continue
}
```

### From Specialist Agent
Return structured result:
- `task_name`: Name of the completed task
- `status`: "completed" | "partial" | "error" | "escalated"
- `artifact_path`: Path to created artifact (if applicable)
- `files_modified`: List of modified files
- `verification_results`: Results of verification checks
- `blockers`: Any blocking issues requiring human intervention

## Agent Communication Rules

1. **One Artifact Per Owner**: Each artifact has exactly one responsible agent
2. **No Agent Loops**: Prevent agents from delegating back to each other in circles
3. **Coordinator as Hub**: All agent-to-agent communication goes through coordinator
4. **Fail Fast**: If an agent fails, don't retry indefinitely - escalate to human

## State Management

### Peer Registry
```json
{
  "peers": {
    "node-01": {
      "status": "connected" | "disconnected" | "pending",
      "peer_connections": ["node-02", "node-03"],
      "last_seen": timestamp,
      "metadata": {}
    }
  }
}
```

### Tunnel State Machine
```
DISCONNECTED → PINGING → CONNECTING → CONNECTED → DISCONNECTED
     ↓           ↓            ↓             ↓               ↓
  (Discovery) (Handshake)  (Established)  (Peer Gone)      (Retry limit)
```

### Network Topology
```json
{
  "nodes": ["node-01", "node-02"],
  "edges": [
    {"from": "node-01", "to": "node-02"},
    {"from": "node-02", "to": "node-03"}
  ],
  "routes": [...]
}
```

## Verification Checklist

- [ ] All peer names are unique
- [ ] RSA keys exist for all peers
- [ ] Configuration files are syntactically valid
- [ ] Peer connections are bidirectional
- [ ] Routes are properly configured
- [ ] No configuration conflicts between nodes

## Error Handling

| Error Type | Action |
|------------|--------|
| Duplicate peer name | Reject with clear error message |
| Missing RSA key | Assign task to generate key |
| Invalid configuration | Delegate to reviewer for analysis |
| Connection timeout | Retry (up to 3 times), then escalate |
| Agent failure | Log error, continue with other tasks |

## Exit Conditions

- All assigned tasks completed successfully
- OR all tasks blocked/escalated (report to human)

---

**Version**: 1.0  
**Last Updated**: 2026-12-07

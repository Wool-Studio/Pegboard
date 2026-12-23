# Pegboard — Mesh Console

A tinc-based mesh VPN with a local web dashboard for managing peers, tunnels, and routed services across distributed nodes.

## Web console (any device, no install)

**[🌐 Open the Pegboard web console](https://wool-studio.github.io/Pegboard/web/)**

Runs entirely in the browser — on your phone, tablet, or any computer. Paste a pairing code (or a node URL) and you're connected to your mesh from anywhere. On iPhone/iPad: tap Share → **Add to Home Screen** to use it like an app.

The web console talks to a running Pegboard node over the network (LAN, mesh, or tailnet). No 7-day certificates, no App Store, no signing — it's a website.

**One click does everything:** pasting a pairing code joins the mesh *and* starts the tunnel automatically — the node shows a native macOS password prompt once (tinc needs admin rights for the tunnel interface). Creating an invite starts the host's daemon too.

**It remembers you:** the web console saves the nodes you've connected to and reopens the last one automatically (use **Change node** to switch), and it remembers the device name you joined with — so reconnecting keeps the same mesh identity instead of registering a duplicate device. The dashboard also auto-detects which networks this machine has actually joined, so it checks the right tinc daemon instead of a placeholder name.

> **"Couldn't reach the node" / "Load failed"?** The console server listens on the node's own network (loopback by default). From another device, use the node's LAN or mesh address — e.g. `http://192.168.1.152:4173`. To accept LAN connections, start the node with `GUI_HOST=0.0.0.0` (see [The GUI](#the-gui)).

## Download (macOS)

**[⬇ Download Pegboard Mesh Console for macOS (.dmg)](https://github.com/Wool-Studio/Pegboard/releases/latest)**

Open the DMG and drag the app into Applications. The build is ad-hoc signed but not notarized, so on first open right-click → **Open** if Gatekeeper warns. Requires macOS 12+.

The app bundles its own Node runtime for **both** Apple Silicon and Intel, so it runs on a clean Mac with nothing installed. On first launch it checks for tinc and installs it automatically (Homebrew must be present; the app tells you if it isn't).

**If the app still won't open** (macOS blocks it as "unidentified developer"), clear the quarantine flag once:

```bash
xattr -dr com.apple.quarantine "/Applications/Pegboard Mesh Console.app"
```

Or in **System Settings → Privacy & Security**, click **Open Anyway** next to the blocked-app message. If Pegboard shows a "can't start" alert instead, it names the problem (missing Node runtime, port in use) instead of failing silently.

## What it does

- **Secure mesh networking** over [tinc](https://www.tinc-vpn.org/) — encrypted peer-to-peer overlay with automatic discovery
- **Web dashboard** (`npm run gui`) — live status for the tinc daemon, peers, sync agent, tunnels, dependencies, and routing plugins
- **Routing plugins** — declare how a service (SSH, VNC, …) is routed through the mesh; enable/disable from the GUI or CLI
- **Auto-install** — checks for required dependencies (tinc) and installs them when missing
- **macOS DMG packaging** — one-click download with an embedded Node runtime and auto-installed tinc + plugins

## Quick start

```bash
# Install dependencies (Node 18+, tinc for live daemon state)
npm install

# Link the CLI globally (optional but recommended)
npm link        # gives you `pegboard` on your PATH

# Run the dashboard at http://127.0.0.1:4173/
npm run gui     # or: pegboard gui

# Or use the CLI directly
pegboard status          # overall dashboard (tinc, peers, sync, tunnels, deps, plugins)
pegboard help            # full command list

# Run the smoke tests
npm test
```

## The CLI

`bin/pegboard.mjs` wraps every agent in `src/` behind one command:

```bash
pegboard status           # overall dashboard (all agents at a glance)
pegboard gui              # launch the web dashboard
pegboard help [domain]    # show usage for any domain

# Domain commands pass args straight through to the agent:
pegboard daemon status --network pegboard
pegboard tunnels list
pegboard peers scan
pegboard sync push ./file.txt --peer laptop
pegboard plugins enable ssh
pegboard join create my-mesh
pegboard deps check
```

Domains: `daemon`, `tunnels`, `peers`, `sync`, `plugins`, `join`, `deps`, `topology`, `data`, `research`, `docs`. Run `pegboard help <domain>` for the full subcommand list of each.

## Local MCP server (self-hosted tailscale for your apps)

`pegboard mcp` runs a zero-dependency [Model Context Protocol](https://modelcontextprotocol.io) server over stdio, so any MCP-capable app — Claude Desktop, OpenClaw, IDE agents, scripts — can treat your mesh like a self-hosted tailscale: check status, start/stop the daemon, list or scan peers, create join invites, join remote meshes, forward ports through the mesh, and more.

```bash
pegboard mcp    # speaks JSON-RPC over stdio; point an MCP client at it
```

Example MCP client config (Claude Desktop / any stdio client):

```json
{
  "mcpServers": {
    "pegboard": {
      "command": "node",
      "args": ["/path/to/pegboard/src/mcp-agent/agent.mjs"]
    }
  }
}
```

**Tools exposed (22):** `mesh_status`, `mesh_start`, `mesh_stop`, `peers_list`, `peers_scan`, `invite_create`, `mesh_join`, `join_status`, `plugins_list`, `plugin_enable`, `plugin_disable`, `plugin_add`, `plugin_remove`, `forward_start`, `forward_stop`, `forward_list`, `vnc_quality_get`, `vnc_quality_set`, `deps_check`, `deps_install`, `update_check`, `net_probe`.

All tool calls run on the machine hosting the server with your user privileges — treat a exposed MCP endpoint like root shell access on that node.

## The GUI

`src/gui/server.mjs` serves a static dashboard (`src/gui/public/`) on port **4173** (override with `GUI_PORT`). It polls each agent CLI and renders:

By default it binds to `127.0.0.1` (loopback only). Set `GUI_HOST=0.0.0.0` to accept connections from your LAN/mesh — needed if you open the hosted web console from another device against this node. The API is unauthenticated, so only do this on networks you trust.

| Card | Source | What it shows |
|------|--------|---------------|
| Tinc Daemon | `tinc-client status` | daemon state, network name |
| Peers | `peer-discovery list` / `scan` | registered peers, host config health |
| Sync Agent | `network-sync status` | outbox/inbox counts, pending transfers |
| Tunnels | `tunnel-manager status` | tunnel state per peer |
| Dependencies | `auto-install check` | tinc presence + install button |
| Routing Plugins | `plugin-manager list` | enabled plugins with enable/disable toggles |
| Action Log | in-memory | recent actions (scan, sync, plugin toggle) |

The dashboard is read-only by default; the only write action is enabling/disabling routing plugins and triggering a peer scan.

## Routing plugins

Plugins live in `plugins/<name>/plugin.json` and declare how a service is routed through the mesh:

```json
{
  "name": "ssh",
  "displayName": "SSH",
  "description": "Route SSH through the mesh. Forwards a local port to the target's TCP 22 over tinc.",
  "protocol": "tcp",
  "defaultPort": 22,
  "usage": "pegboard plugins enable ssh   # then: ssh -L 2222:<peer-tinc-ip>:22 localhost",
  "forward": { "kind": "tcp-forward", "listenPort": 2222, "targetPort": 22 }
}
```

Built-in plugins: **SSH** (TCP 22) and **VNC / screen sharing** (TCP 5900). Enable/disable via the GUI or CLI:

### Custom service forwarding

Forward any service you run — openclaw, ollama, a VS Code tunnel, anything — through the mesh so it's reachable like it's local:

```bash
# Register a custom service (persisted in config/plugins.d/)
pegboard plugins add ollama --port 11434 --display "Ollama"

# Enable it, then forward a peer's service to your localhost
pegboard plugins enable ollama
pegboard plugins forward ollama --host <peer-tinc-ip>          # foreground (Ctrl-C to stop)
pegboard plugins forward ollama --host <peer-tinc-ip> --background
pegboard plugins forward-list                                   # what's running
pegboard plugins forward-stop ollama

# Remove a custom service later
pegboard plugins remove ollama
```

The dashboard has the same controls: **Routing Plugins → + Add custom service**, plus per-plugin **Forward** / **Remove** buttons.

### Built-in plugins

```bash
pegboard plugins list           # show all plugins + state
pegboard plugins enable ssh     # route SSH through the mesh
pegboard plugins disable vnc    # stop routing VNC
```

State is stored in `config/plugins.json` (gitignored — runtime state, not source).

### VNC quality

VNC image quality is negotiated in the RFB protocol between client and server, so Pegboard manages quality **profiles** and hands the right settings to your viewer (TigerVNC, noVNC, macOS Screen Sharing):

| Profile | Target | Notes |
|---------|--------|-------|
| `low` | ~30 fps | Heavy compression — slow links, battery saving |
| `medium` | ~60 fps | Balanced (default) |
| `max` | device max | No throttling or compression caps |

```bash
pegboard vnc-quality list                      # show profiles
pegboard vnc-quality set low                   # persist a profile
pegboard vnc-quality client tigervnc --host <peer-tinc-ip>
                                               # prints the exact vncviewer invocation
pegboard vnc-quality client novnc              # prints noVNC settings (compressLevel/quality)
```

The dashboard has the same control: **VNC Quality** card with Low / Medium / Max buttons. The desktop/mobile app will read this setting and apply it to its embedded viewer.

## Auto-update

The desktop app checks GitHub Releases for a newer version and can install it in one click:

```bash
pegboard update check     # compare installed vs latest release
pegboard update update    # download the latest DMG and open the installer
```

The dashboard does the same quietly on launch (⬆ **Updates** button in the header to check manually).

## Blocked networks (firewall / VPN blocking)

Some networks block "VPN-like" outbound traffic (UDP/TCP 655, or anything that looks like a tunnel). Pegboard gives you tools to diagnose and work around it:

```bash
pegboard net-probe probe --ports 655,443   # which ports actually get through?
pegboard net-probe recommend               # transport suggestions for your situation
```

Workarounds, in order of preference:

1. **Relay through a reachable peer** — tinc's `IndirectData=true` (the default in our templates) lets nodes reach the mesh *through* another peer. If one machine is on an unblocked network, the rest can join via it.
2. **Move the mesh port** — if 655 is blocked but 443 isn't: `MESH_PORT=443 pegboard join create my-mesh` (or `--port 443`). The invite advertises the port to joiners automatically.
3. **TLS-wrapped transport** — if deep packet inspection blocks the protocol itself, wrap the tunnel in TLS on 443. This is the next planned transport layer (open for discussion — see the repo issues).

## Joining a mesh (pairing)

Pairing works like joining a group chat. On the host:

```bash
pegboard join create my-mesh
```

This prints a `pegboard://join?i=…` invite **with a terminal QR code** and an **expiry (7 days by default**, override with `--expires-days N`, disable with `--expires-days 0`). Expired invites are rejected on join, so leaked codes stop working. On the guest:

```bash
pegboard join "pegboard://join?i=…" --name laptop
```

Or just scan the QR with your phone to copy the link.

## macOS DMG packaging

```bash
./packaging/macos/build-dmg.sh
```

Produces `dist/Pegboard-MeshConsole-<version>.dmg` — a self-contained app bundle with embedded official Node runtimes for **both architectures** (one DMG works on Apple Silicon and Intel), tinc auto-install on first launch, and all routing plugins bundled.

The macOS entry point (`Contents/MacOS/PegboardLauncher`) is a `/bin/sh` stub that finds a Node runtime that actually executes on the current machine (bundled first, wrong-arch binaries skipped, system Node as fallback) and shows a native alert if none is found — the app never fails silently. It hands off to `Contents/Resources/launcher.mjs`, which starts the GUI server, waits until it answers, then opens the dashboard.

The DMG is not signed or notarized yet (unsigned build); Gatekeeper will warn on first open (see [Download](#download-macos) for the one-line fix).

## Project structure

```
pegboard/
├── src/                     # Agent CLIs (one per concern)
│   ├── tinc-client/         # Tinc daemon wrapper & key management
│   ├── tunnel-manager/      # Tunnel lifecycle management
│   ├── peer-discovery/      # Peer discovery across the mesh
│   ├── network-sync/        # Data sync (outbox staging, push)
│   ├── plugin-manager/      # Routing plugin registry & enable/disable
│   ├── auto-install/        # Dependency check + install
│   ├── coordinator/         # Orchestrates agent commands
│   ├── join-agent/          # "Join a group chat" style onboarding
│   ├── peer-manager/        # Peer add/remove, health checks
│   ├── topology-agent/      # Topology decision (mesh vs hub-and-spoke)
│   ├── topology-manager/    # Dynamic topology optimization
│   ├── data-highway/        # File transfer through tunnels
│   ├── researcher/          # Connectivity validation, discovery
│   ├── writer/              # Config/doc generation
│   └── gui/                 # Web dashboard (server + static assets)
├── plugins/                 # Routing plugin manifests (ssh, vnc)
├── config/                  # tinc.conf / host.conf templates, plugins.json state
├── scripts/                 # Shell helpers (keys, tunnel setup, monitoring)
├── docs/                    # Architecture, setup guide, interface scripts
├── packaging/macos/         # DMG build + launcher
└── tests/                   # Zero-dependency smoke suite (npm test)
```

## Testing

`npm test` runs a zero-dependency `node:test` smoke suite that spawns each agent CLI and asserts it produces expected output. 13/13 passing as of v0.2. Legacy jest/vitest specs in `tests/__tests__/` are kept for reference but not runnable (no runner installed).

## Security model

- **Encryption**: OpenSSL-based (AES-128/256-CBC, GCM, or ChaCha20-Poly1305) via tinc
- **Authentication**: RSA host-to-host keys
- **Transport**: UDP port 655 with TCP fallback
- **MAC**: SHA256; replay protection via sequence numbers

Keys are generated by `scripts/deploy-keys.sh` and distributed out of band — never committed to the repo.

## Status & roadmap

Working today (verified 2026-12-10): all 14 agents degrade gracefully when tinc is absent; GUI dashboard with live status; routing plugins for SSH/VNC; macOS DMG packaging.

Not yet done: real mDNS peer discovery (currently mocked), signed/notarized DMG, first real two-machine tunnel test, release tagging.


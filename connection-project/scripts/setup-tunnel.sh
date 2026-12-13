#!/bin/bash
#
# setup-tunnel.sh - Setup Tinc tunnel for mesh VPN connections
#
# Usage: ./setup-tunnel.sh <network-name> <node-name>
#
# Creates the tunnel configuration for a Tinc mesh network node.
# This script generates host.conf files and prepares the tunnel directory structure.
#

set -euo pipefail

# Script location (for finding this script's directory)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

# Configuration
NETWORK_NAME="${1:-pegboard}"
NODE_NAME="${2:-node-01}"
PEERS="${3:-}"

# Base paths for this node
NODE_KEYS_DIR="/etc/tinc/${NETWORK_NAME}/keys"
NODE_HOSTS_DIR="/etc/tinc/${NETWORK_NAME}/hosts"

# Check arguments
if [[ $# -lt 1 ]]; then
    echo "Usage: $0 <network-name> [node-name] [peer-names...]"
    echo ""
    echo "  network-name:   Unique identifier for the Tinc network"
    echo "  node-name:      Name for this node (required)"
    echo "  peer-names:     Comma-separated list of peer node names (optional, defaults to all registered)"
    echo ""
    echo "Examples:"
    echo "  $0 pegboard node-01"
    echo "  $0 pegboard office-server peer1,peer2,peer3"
    exit 1
fi

NETWORK_NAME="$1"
NODE_NAME="$2"
PEERS="${3:-}"

# Validate network name
if [[ ! "$NETWORK_NAME" =~ ^[a-zA-Z0-9_-]+$ ]]; then
    echo "Error: Network name must contain only alphanumeric characters, hyphens, and underscores"
    exit 1
fi

# Validate node name
if [[ ! "$NODE_NAME" =~ ^[a-zA-Z0-9_-]+$ ]]; then
    echo "Error: Node name must contain only alphanumeric characters, hyphens, and underscores"
    exit 1
fi

# Check for network configuration template
CONFIG_TEMPLATE="${PROJECT_ROOT}/config/tinc.conf.template"
HOST_TEMPLATE="${PROJECT_ROOT}/config/host.conf.template"

if [[ ! -f "$CONFIG_TEMPLATE" ]]; then
    echo "Error: Configuration template not found at $CONFIG_TEMPLATE"
    exit 1
fi

if [[ ! -f "$HOST_TEMPLATE" ]]; then
    echo "Error: Host configuration template not found at $HOST_TEMPLATE"
    exit 1
fi

# Ensure directories exist
mkdir -p "$NODE_KEYS_DIR"
mkdir -p "$NODE_HOSTS_DIR"

# Copy configuration template
echo "Copying network configuration..."
cp "$CONFIG_TEMPLATE" "/etc/tinc/${NETWORK_NAME}/tinc.conf"

# Copy host configuration template
echo "Copying host configuration template..."
cp "$HOST_TEMPLATE" "/etc/tinc/${NETWORK_NAME}/hosts/${NODE_NAME}"

# Generate node-specific keys if they don't exist
if [[ ! -f "$NODE_KEYS_DIR/${NODE_NAME}.key" ]]; then
    echo "Generating RSA key for ${NODE_NAME}..."
    cd "$NODE_KEYS_DIR"
    
    # Check if openssl is available
    if ! command -v openssl &> /dev/null; then
        echo "Error: OpenSSL not found. Please install openssl first."
        exit 1
    fi
    
    KEY_SIZE=4096
    openssl genrsa -out "${NODE_NAME}.key" "$KEY_SIZE" 2>/dev/null
    
    # Generate certificate
    openssl rsa -in "${NODE_NAME}.key" -pubout -out "${NODE_NAME}.pem" 2>/dev/null
    
    # Set permissions
    chmod 600 "${NODE_NAME}.key"
    chmod 644 "${NODE_NAME}.pem"
    
    cd "$PROJECT_ROOT"
else
    echo "Node key already exists. Skipping generation."
fi

# Parse peer list if provided
if [[ -n "$PEERS" ]]; then
    IFS=',' read -ra PEER_ARRAY <<< "$PEERS"
    
    echo ""
    echo "Configuring peer connections for ${NODE_NAME}..."
    
    # Update the host configuration to include peers
    HOST_CONF="/etc/tinc/${NETWORK_NAME}/hosts/${NODE_NAME}"
    
    # Read current configuration and add peers section
    {
        cat "$HOST_CONF"
        echo ""
        echo "# Peer connections for this node:"
        for peer in "${PEER_ARRAY[@]}"; do
            echo "Peers=${NODE_NAME},${peer}"
        done
    } > "${HOST_CONF}.tmp"
    
    mv "${HOST_CONF}.tmp" "$HOST_CONF"
else
    echo ""
    echo "No peers specified. This node will wait for peer registrations."
fi

# Configure network parameters in tinc.conf
TINC_CONF="/etc/tinc/${NETWORK_NAME}/tinc.conf"

# Update network name in config
if ! grep -q "^NetworkName=${NETWORK_NAME}$" "$TINC_CONF"; then
    echo "Updating network configuration..."
    
    # Backup original config
    cp "$TINC_CONF" "${TINC_CONF}.backup"
    
    # Replace NetworkName in config
    sed -i.bak "s/^NetworkName=.*$/NetworkName=${NETWORK_NAME}/" "$TINC_CONF"
    
    rm "${TINC_CONF}.bak"
fi

# Display summary
echo ""
echo "========================================="
echo "  Tunnel Setup Complete"
echo "========================================="
echo ""
echo "Network:    ${NETWORK_NAME}"
echo "Node:       ${NODE_NAME}"
echo ""
echo "Directory structure:"
echo "  /etc/tinc/${NETWORK_NAME}/"
echo "  ├── tinc.conf          [Network configuration]"
echo "  ├── keys/"
echo "  │   └── ${NODE_NAME}.key    [Private key]"
echo "  │   └── ${NODE_NAME}.pem    [Certificate]"
echo "  └── hosts/"
echo "      └── ${NODE_NAME}         [Host configuration]"
echo ""

# Display peer connections if configured
if [[ -n "$PEERS" ]]; then
    echo ""
    echo "Peer connections:"
    IFS=',' read -ra PEER_ARRAY <<< "$PEERS"
    for peer in "${PEER_ARRAY[@]}"; do
        echo "  ${NODE_NAME} ↔ ${peer}"
    done
fi

echo ""
echo "=================================================="
echo ""
echo "Next steps:"
echo "  1. Configure other nodes to connect to this peer"
echo "  2. Start the Tinc daemon:"
echo "       sudo tincd -n ${NETWORK_NAME}"
echo ""
echo "  3. Verify connection:"
echo "       ./scripts/monitor.sh"
echo ""
echo "  4. Add routes for peer networks:"
echo "       ./scripts/routes.sh"
echo ""
echo "=================================================="

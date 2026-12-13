#!/bin/bash
#
# deploy-keys.sh - Generate RSA keys for Tinc mesh VPN nodes
#
# Usage: ./deploy-keys.sh <node-name>
#
# Creates RSA key pair and certificate for a new node in the mesh network.
# Keys are stored in /etc/tinc/<network>/keys/
#

set -euo pipefail

# Configuration
NETWORK_NAME="${1:-pegboard}"
NODE_NAME="${2:-node-01}"
KEY_SIZE=4096  # RSA key size in bits

# Paths (Linux/macOS)
KEYS_DIR="/etc/tinc/${NETWORK_NAME}/keys"
KEY_FILE="${KEYS_DIR}/${NODE_NAME}.key"
CERT_FILE="${KEYS_DIR}/${NODE_NAME}.pem"

# Check arguments
if [[ $# -lt 1 ]]; then
    echo "Usage: $0 <network-name> [node-name]"
    echo "  network-name: Unique identifier for the Tinc network"
    echo "  node-name:   Name for this node (required if not specified)"
    exit 1
fi

NETWORK_NAME="$1"
NODE_NAME="${2:-node-01}"

# Validate network name (no spaces, alphanumeric + hyphens/underscores)
if [[ ! "$NETWORK_NAME" =~ ^[a-zA-Z0-9_-]+$ ]]; then
    echo "Error: Network name must contain only alphanumeric characters, hyphens, and underscores"
    exit 1
fi

# Validate node name
if [[ ! "$NODE_NAME" =~ ^[a-zA-Z0-9_-]+$ ]]; then
    echo "Error: Node name must contain only alphanumeric characters, hyphens, and underscores"
    exit 1
fi

# Check for duplicate node names in existing network
if [[ -f "${KEYS_DIR}/${NODE_NAME}.key" ]]; then
    echo "Error: Node '${NODE_NAME}' already exists in this network"
    exit 1
fi

# Ensure keys directory exists
mkdir -p "$KEYS_DIR"

# Generate RSA key pair
echo "Generating RSA key for ${NODE_NAME}..."
openssl genrsa -out "$KEY_FILE" "$KEY_SIZE" 2>/dev/null

# Generate certificate (public key) from private key
echo "Generating certificate..."
openssl rsa -in "$KEY_FILE" -pubout -out "$CERT_FILE" 2>/dev/null

# Set restrictive permissions (critical for security!)
echo "Setting key permissions..."
chmod 600 "$KEY_FILE"   # Private key readable only by owner (root)
chmod 644 "$CERT_FILE"  # Certificate readable by all

# Verify files were created
if [[ ! -f "$KEY_FILE" ]] || [[ ! -f "$CERT_FILE" ]]; then
    echo "Error: Failed to create key files"
    exit 1
fi

# Display summary
echo ""
echo "========================================="
echo "  Key Generation Complete"
echo "========================================="
echo ""
echo "Node:      ${NODE_NAME}"
echo "Network:   ${NETWORK_NAME}"
echo ""
echo "Files created:"
echo "  Private Key: ${KEY_FILE}"
echo "  Certificate: ${CERT_FILE}"
echo ""
echo "To add this peer to other nodes, copy the certificate:"
echo "  cp $(basename "$CERT_FILE") /etc/tinc/${NETWORK_NAME}/hosts/"
echo ""
echo "Next steps:"
echo "  1. Add this node to peer lists in other nodes' host.conf"
echo "  2. Start the Tinc daemon: sudo tincd -n ${NETWORK_NAME}"
echo "  3. Add peer configuration to each node"
echo ""
echo "=================================================="

#!/bin/bash
#
# routes.sh - Manage routing table for Tinc mesh VPN network
#
# Usage: ./routes.sh <action> [network-name] [arguments...]
#
# Actions:
#   add      - Add a route to the mesh network
#   remove   - Remove a route
#   list     - List all mesh network routes
#   clear    - Clear all mesh routes (dangerous!)
#

set -euo pipefail

# Script location
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

# Default network name
NETWORK_NAME="${1:-pegboard}"
ACTION="${2:-list}"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Tinc virtual network prefix (default)
TINC_NETWORK="10.4.0"

# Parse command line arguments
if [[ $# -lt 1 ]]; then
    echo "Usage: $0 <action> [network-name] [arguments...]"
    echo ""
    echo "Actions:"
    echo "  add      - Add a route to the mesh network"
    echo "  remove   - Remove a route from the mesh network"
    echo "  list     - List all mesh network routes"
    echo "  clear    - Clear all mesh routes (dangerous!)"
    echo ""
    echo "Examples:"
    echo "  $0 add office-network"
    echo "  $0 remove 192.168.2.0/24"
    echo "  $0 list office-network"
    exit 1
fi

NETWORK_NAME="$1"
ACTION="$2"
shift 2

# Validate network name
if [[ ! "$NETWORK_NAME" =~ ^[a-zA-Z0-9_-]+$ ]]; then
    echo "Error: Network name must contain only alphanumeric characters, hyphens, and underscores"
    exit 1
fi

# Validate action
case "$ACTION" in
    add|remove|list|clear)
        ;;
    *)
        echo "Error: Unknown action '$ACTION'"
        echo "Valid actions are: add, remove, list, clear"
        exit 1
        ;;
esac

# Add route to mesh network
action_add() {
    local destination="$1"
    
    # Check if route already exists
    if ip route | grep -q "$destination dev tinc0"; then
        echo -e "${GREEN}✓ Route already exists: ${destination}${NC}"
        return 0
    fi
    
    # Generate metric based on network type (tinc routes get higher priority)
    local metric=100
    
    # Default route (0.0.0.0/0) gets lower metric during mesh operation
    local cmd="ip route add ${destination} dev tinc0 metric ${metric}"
    
    if ip route | grep -q "10.4.0/24"; then
        # Already have a mesh route, adjust metric to be less than mesh
        metric=200
    fi
    
    # Add the route
    if ip route add "$destination" dev tinc0 metric "$metric" 2>/dev/null; then
        echo -e "${GREEN}✓ Added route: ${destination}${NC}"
        return 0
    else
        echo -e "${RED}✗ Failed to add route${NC}"
        return 1
    fi
}

# Remove route from mesh network
action_remove() {
    local destination="$1"
    
    # Check if route exists
    if ip route | grep -q "$destination dev tinc0"; then
        echo -e "${YELLOW}Removing route: ${destination}${NC}"
        
        # Remove the route
        if ip route del "$destination" dev tinc0 2>/dev/null; then
            echo -e "${GREEN}✓ Removed route${NC}"
        else
            echo -e "${RED}✗ Route not found or failed to remove${NC}"
        fi
    else
        echo -e "${YELLOW}Route not found: ${destination}${NC}"
    fi
    
    return 0
}

# List routes for a specific network or all tinc routes
action_list() {
    echo "═══════════════════════════════════════════════════════"
    echo ""
    echo "Mesh Network Routes for: ${NETWORK_NAME}"
    echo "═══════════════════════════════════════════════════════"
    echo ""
    
    # Show all routes through tinc interface
    local tinc_routes
    tinc_routes=$(ip route | grep "dev tinc" || true)
    
    if [[ -z "$tinc_routes" ]]; then
        echo "  No routes found through tinc interface."
    else
        echo "$tinc_routes" | while IFS= read -r line; do
            # Extract destination network
            local dest
            dest=$(echo "$line" | awk '{print $1}')
            echo "  ${dest}"
        done
    fi
    
    echo ""
    echo "═══════════════════════════════════════════════════════"
    
    # Show peer connections (from tincd status)
    echo ""
    echo "Connected Peers:"
    echo "───────────────"
    
    if [[ -x "$(command -v tincd)" ]]; then
        tincd -n "$NETWORK_NAME" -status 2>/dev/null | grep -E "^HostName=|^Peers=" | while read -r line; do
            if [[ "$line" =~ ^HostName=(.+) ]]; then
                echo "  ${BASH_REMATCH[1]}: Connected to"
            elif [[ "$line" =~ ^Peers=(.+) ]]; then
                IFS=',' read -ra peers <<< "${BASH_REMATCH[1]}"
                for peer in "${peers[@]}"; do
                    echo "  ${peer}"
                done
            fi
        done || true
    else
        echo "  tincd not available, cannot list peer connections"
    fi
    
    echo ""
    echo "═══════════════════════════════════════════════════════"
}

# Clear all mesh routes (dangerous!)
action_clear() {
    echo ""
    echo -e "${RED}⚠ WARNING: This will remove ALL routes through the tinc interface!${NC}"
    echo "This may break network connectivity to all mesh peers."
    echo ""
    
    # Confirmation
    read -p "Are you sure? Type 'yes' to confirm: " confirm
    
    if [[ "$confirm" != "yes" ]]; then
        echo "Aborted."
        exit 1
    fi
    
    # Remove all routes through tinc interface
    local count=0
    while ip route | grep -q "dev tinc" do
        ip route del "$(ip route | grep "dev tinc" | head -1 | awk '{print $1}')" dev tinc 2>/dev/null || true
        ((count++))
    done
    
    echo ""
    echo -e "${GREEN}✓ Cleared ${count} route(s) from tinc interface${NC}"
    echo "═══════════════════════════════════════════════════════"
}

# Main function based on action
case "$ACTION" in
    add)
        if [[ $# -lt 2 ]]; then
            echo "Error: 'add' action requires a destination network argument"
            exit 1
        fi
        action_add "$@"
        ;;
    remove)
        if [[ $# -lt 2 ]]; then
            echo "Error: 'remove' action requires a destination argument"
            exit 1
        fi
        action_remove "$@"
        ;;
    list)
        action_list "$@"
        ;;
    clear)
        action_clear "$@"
        ;;
esac

echo ""
echo "Done."

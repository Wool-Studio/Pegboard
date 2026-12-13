#!/bin/bash
#
# monitor.sh - Monitor Tinc mesh VPN network status
#
# Usage: ./monitor.sh [network-name]
#
# Displays the current status of all Tinc tunnels, including:
# - Connected peers
# - Connection states
# - Interface status
# - Routing table
#

set -euo pipefail

# Script location
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

# Default network name (from .tinc directory structure or argument)
NETWORK_NAME="${1:-pegboard}"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Check if tincd is running
check_daemon() {
    if pgrep -x "tincd" > /dev/null 2>&1; then
        return 0
    elif pgrep -f "tincd.*${NETWORK_NAME}" > /dev/null 2>&1; then
        return 0
    fi
    return 1
}

# Get network status
get_network_status() {
    local network="$1"
    
    if ! check_daemon; then
        echo -e "${RED}✗ Tinc daemon not running${NC}"
        return
    fi
    
    # Run tincd with -status flag for this network
    tincd -n "$network" -status 2>/dev/null || true
}

# Parse peer status from tincd output
parse_peer_status() {
    local network="$1"
    
    if ! check_daemon; then
        return
    fi
    
    # Get status output
    local status_output
    status_output=$(tincd -n "$network" -status 2>&1) || return
    
    # Count connected peers
    local connected_count
    connected_count=$(echo "$status_output" | grep -c "Connected:" || true)
    
    # Count total configured peers
    local total_peers
    total_peers=$(grep -E "^HostName=|Peers=" "$status_output" | wc -l || echo "0")
    
    echo "Connected peers: ${connected_count}"
    echo "Total expected: ${total_peers:-unknown}"
    
    # Show detailed status for each peer
    echo ""
    echo "Peer Status:"
    echo "─────────────"
    
    # Extract peer information from status
    local current_peer=""
    while IFS= read -r line; do
        if [[ "$line" =~ ^Peer[:\ ]+(.+) ]]; then
            current_peer="${BASH_REMATCH[1]}"
        elif [[ "$line" =~ ^State[:\ ]+(.+)$ ]]; then
            local state="${BASH_REMATCH[1]}"
            local state_color
            case "$state" in
                Connected) state_color="$GREEN";;
                Pinging|Connecting) state_color="$YELLOW";;
                Disconnected|Error) state_color="$RED";;
                *) state_color="$BLUE";;
            esac
            printf "  %-20s %b\n" "$current_peer:" "$state_color${state}${NC}"
        fi
    done <<< "$status_output"
}

# Check virtual interface status
check_interface() {
    local network="$1"
    
    # Expected interface name (configurable in tinc.conf)
    local interface="tinc${network#connection-}"
    # Remove "connection-" prefix if present
    interface="${interface#connection-}"
    [[ -z "$interface" ]] && interface="tinc0"
    
    if ip link show "$interface" &>/dev/null; then
        echo -e "${GREEN}✓ Interface ${interface}: Active${NC}"
        return 0
    else
        echo -e "${RED}✗ Interface ${interface}: Not found${NC}"
        return 1
    fi
}

# Check routing table for tunnel routes
check_routes() {
    local network="$1"
    
    # Look for tinc routes (usually 10.4.0.x or similar network)
    local network_prefix="10.4.0"
    
    if ip route | grep -q "$network_prefix"; then
        echo ""
        echo "Tunnel Routes:"
        echo "──────────────"
        ip route | grep "$network_prefix" | while read -r line; do
            echo "  $line"
        done
    fi
}

# Display file transfer status (if available)
check_transfers() {
    # Placeholder for future data highway integration
    echo ""
    echo "Active Transfers: None"
}

# Main monitoring function
main() {
    echo "╔══════════════════════════════════════════════════════╗"
    echo "║            Tinc Mesh VPN Network Monitor              ║"
    echo "╚══════════════════════════════════════════════════════╝"
    echo ""
    echo "Network: ${NETWORK_NAME}"
    echo ""
    
    # Check if daemon is running
    if ! check_daemon; then
        echo -e "${RED}Tinc daemon is not running!${NC}"
        echo ""
        echo "To start the daemon:"
        echo "  sudo tincd -n ${NETWORK_NAME}"
        exit 1
    fi
    
    echo -e "${GREEN}Tinc daemon is running${NC}"
    echo ""
    
    # Check interface
    check_interface "$NETWORK_NAME"
    echo ""
    
    # Get and display peer status
    parse_peer_status "$NETWORK_NAME"
    echo ""
    
    # Check routes
    check_routes "$NETWORK_NAME"
    echo ""
    
    # Summary
    echo "═══════════════════════════════════════════════════════"
    echo ""
    
    local uptime_ms
    if [[ -f /var/run/tinc.pid ]]; then
        local pid
        pid=$(cat /var/run/tinc.pid)
        uptime_ms=$(stat -c %Y "/var/run/tinc.pid" 2>/dev/null || echo "0")
        local now_ms=$(( $(date +%s) * 1000 ))
        uptime_ms=$((now_ms - uptime_ms))
        local uptime_minutes=$((uptime_ms / 60000))
        
        echo -e "${BLUE}Daemon Uptime: ${uptime_minutes}m ${uptime_ms}%s${NC}"
    fi
    
    echo ""
    echo "Monitor completed successfully."
}

# Run main function
main "$@"

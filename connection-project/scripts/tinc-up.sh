#!/bin/bash
#
# tinc-up.sh - Bring up Tinc tunnel interface
#
# Usage: ./tinc-up.sh <network-name> [node-name]
#
# Creates the virtual tunnel interface for a Tinc mesh network node.
# Configures route metrics and ensures proper routing table entries.
#

set -euo pipefail

# Script location
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Default network name
NETWORK_NAME="${1:-pegboard}"
NODE_NAME="${2:-node-01}"

# Base paths for this node
NODE_CONF_DIR="/etc/tinc/${NETWORK_NAME}/hosts"

# Colors for output
BLUE='\033[0;34m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

# Check if tincd is already running
check_daemon() {
    if pgrep -x "tincd" > /dev/null 2>&1; then
        return 0
    fi
    return 1
}

# Determine if we're on macOS or Linux
is_macos() {
    [[ "$(uname)" == "Darwin" ]]
}

# Determine if we're on Linux
is_linux() {
    [[ "$(uname)" == "Linux" ]]
}

# Create or update the tunnel interface
create_interface() {
    local network="$1"
    local node="$2"
    
    # Interface naming convention: tinc<network>-<node>
    local interface="tinc${network}-${node}"
    
    # Determine the device type based on platform
    local device_type="tap"  # default to TAP (layer 2)
    
    if is_macos; then
        device_type="tun"   # macOS uses TUN by default
    elif is_linux; then
        device_type="tap"   # Linux uses TAP
    fi
    
    echo -e "${BLUE}Creating ${device_type} interface: ${interface}${NC}"
    
    if [[ "$device_type" == "tap" ]]; then
        # TAP interface (layer 2 - can carry Ethernet frames)
        
        if is_macos; then
            # macOS: use networksetup for TAP interfaces
            # Note: Creating TAP interfaces on macOS may require admin privileges
            if sudo -u _tinc networksetup -createvintf "Interface:" "${interface}" "Ethernet" 2>/dev/null; then
                echo -e "${GREEN}✓ TAP interface created${NC}"
            else
                # If networksetup fails, try ip command directly
                if sudo ip link add "${interface}" type tap 2>/dev/null; then
                    echo -e "${GREEN}✓ TAP interface created (via ip)${NC}"
                else
                    echo -e "${RED}✗ Failed to create TAP interface${NC}"
                    return 1
                fi
            fi
            
            # Bring interface up on macOS
            sudo -u _tinc networksetup -setvifstate "Interface:" "${interface}" on 2>/dev/null || true
            
        elif is_linux; then
            # Linux: use ip command for TAP interfaces
            sudo ip link add "${interface}" type tap 2>/dev/null
            echo -e "${GREEN}✓ TAP interface created${NC}"
            
            # Bring interface up
            sudo ip link set "${interface}" up 2>/dev/null
        fi
        
    elif [[ "$device_type" == "tun" ]]; then
        # TUN interface (layer 3 - packet level)
        
        if is_macos; then
            # macOS: use networksetup for TUN interfaces
            sudo -u _tinc networksetup -createvintf "Interface:" "${interface}" "Internet Protocol" 2>/dev/null
            echo -e "${GREEN}✓ TUN interface created${NC}"
            
            # Set IP address on macOS
            sudo -u _tinc networksetup -setvifaddress "Interface:" "${interface}" 10.4.0.$((RANDOM % 254 + 1))
            sudo -u _tinc networksetup -setvifnetmask "Interface:" "${interface}" 255.255.0.0
            sudo -u _tinc networksetup -setvifip "Interface:" "${interface}" 10.4.0.$((RANDOM % 254 + 1))
            
        elif is_linux; then
            # Linux: use ip command for TUN interfaces
            sudo ip link add "${interface}" type tun 2>/dev/null
            echo -e "${GREEN}✓ TUN interface created${NC}"
            
            # Bring interface up
            sudo ip link set "${interface}" up 2>/dev/null
            
            # Set IP address
            sudo ip addr add 10.4.0.$((RANDOM % 254 + 1)) dev "${interface}" 2>/dev/null
        fi
        
    else
        echo -e "${RED}✗ Unsupported device type${NC}"
        return 1
    fi
    
    # Add interface to the node's routing table
    add_route() {
        local network="$1"
        local interface="$2"
        local metric="${3:-100}"
        
        # Default network prefix for Tinc (10.4.0.0/23)
        local network_prefix="10.4.0"
        
        echo -e "${BLUE}Adding route for network: ${network}${NC}"
        
        if is_macos; then
            # macOS routing via netstat or route command
            sudo -u _tinc networksetup -setvifroute "Interface:" "${interface}" "$network_prefix/23" 2>/dev/null || true
        else
            # Linux routing via ip route
            sudo ip route add "$network_prefix/23" dev "${interface}" metric "${metric}" 2>/dev/null || true
        fi
        
        # Also add routes for peer subnets (10.4.0./23 covers 10.4.x.y addresses)
        echo -e "${BLUE}Adding route for peer network: 10.4.x.x${NC}"
        if is_linux; then
            sudo ip route add "10.4.*" dev "${interface}" metric "${metric}" 2>/dev/null || true
        fi
    }
    
    # Get the interface name from tinc.conf or use default
    local conf_interface="tinc${network#connection-}"
    [[ -z "$conf_interface" ]] && conf_interface="tinc0"
    
    add_route "$NETWORK_NAME" "$conf_interface"
}

# Remove the tunnel interface
remove_interface() {
    local network="$1"
    local node="$2"
    
    local interface="tinc${network}-${node}"
    
    echo -e "${BLUE}Removing tunnel interface: ${interface}${NC}"
    
    if [[ "$device_type" == "tap" ]]; then
        # TAP interface removal
        if is_macos; then
            sudo -u _tinc networksetup -getvifaddress "Interface:" "${interface}" 2>/dev/null | cut -d= -f2 | while read -r addr; do
                # Clean up the address before removing
                local cidr=24
                if [[ "$addr" =~ /([0-9]+) ]]; then
                    cidr="${BASH_REMATCH[1]}"
                fi
                sudo -u _tinc networksetup -setvifroute "Interface:" "${interface}" "$addr/${cidr}" 2>/dev/null || true
                sudo ip route del "10.4.*" dev "${interface}" 2>/dev/null || true
            done
        else
            sudo ip route del 10.4.* dev "${interface}" 2>/dev/null || true
        fi
        
        sudo ip link delete "${interface}" 2>/dev/null || true
        echo -e "${GREEN}✓ TAP interface removed${NC}"
        
    elif [[ "$device_type" == "tun" ]]; then
        # TUN interface removal
        if is_macos; then
            sudo -u _tinc networksetup -getvifaddress "Interface:" "${interface}" 2>/dev/null | cut -d= -f2 | while read -r addr; do
                sudo -u _tinc networksetup -setvifroute "Interface:" "${interface}" "$addr/24" 2>/dev/null || true
            done
        else
            sudo ip route del 10.4.* dev "${interface}" 2>/dev/null || true
        fi
        
        sudo ip link delete "${interface}" 2>/dev/null || true
        echo -e "${GREEN}✓ TUN interface removed${NC}"
        
    else
        echo -e "${RED}✗ Interface ${interface} not found or unknown device type${NC}"
        return 1
    fi
    
    # Remove interface if it exists
    if ip link show "${interface}" &>/dev/null; then
        sudo ip link delete "${interface}" 2>/dev/null || true
        echo -e "${GREEN}✓ Interface removed${NC}"
    else
        echo -e "${YELLOW}  (Interface already gone)${NC}"
    fi
    
    return 0
}

# Main function
main() {
    echo "╔══════════════════════════════════════════════════════╗"
    echo "║          Tinc Mesh VPN - Interface Setup             ║"
    echo "╚══════════════════════════════════════════════════════╝"
    echo ""
    echo "Network: ${NETWORK_NAME}"
    echo "Node:    ${NODE_NAME}"
    echo ""
    
    # Check if already running
    if check_daemon; then
        echo -e "${YELLOW}Note: Tinc daemon is already running${NC}"
        
        # Check if interface already exists
        local interface="tinc${NETWORK_NAME#connection-}"
        [[ -z "$interface" ]] && interface="tinc0"
        
        if ip link show "${interface}" &>/dev/null; then
            echo -e "${GREEN}✓ Interface ${interface} already exists${NC}"
            
            # Refresh routes for this interface
            echo ""
            echo "Refreshing routing table..."
            
            is_linux && sudo ip route add 10.4.* dev "${interface}" metric 100 2>/dev/null || true
            is_macos && sudo -u _tinc networksetup -setvifroute "Interface:" "${interface}" 10.4.* 2>/dev/null || true
            
            echo -e "${GREEN}✓ Routes refreshed${NC}"
            
            exit 0
        else
            echo ""
            echo -e "${YELLOW}Starting interface creation...${NC}"
        fi
    else
        echo -e "${RED}Tinc daemon not running${NC}"
        
        # Check if tinc is installed
        if ! command -v tincd &> /dev/null; then
            echo -e "${RED}Error: tincd is not installed${NC}"
            echo ""
            if is_macos; then
                echo "Install with: brew install tinc"
            elif is_linux; then
                echo "Install with: sudo apt-get install tinc2 || sudo yum install tinc"
            fi
            exit 1
        fi
        
        echo ""
        echo -e "${YELLOW}Starting Tinc daemon...${NC}"
        
        # Start the daemon (if running as user, not root)
        if [[ "$EUID" -eq 0 ]]; then
            sudo tincd -n "${NETWORK_NAME}"
        else
            # Check if we have permission to start tinc
            if [[ -w "/etc/tinc/${NETWORK_NAME}" ]]; then
                tincd -n "${NETWORK_NAME}"
            else
                echo ""
                echo -e "${YELLOW}Starting tincd (may require admin privileges)${NC}"
                sudo -u _tinc tincd -n "${NETWORK_NAME}" 2>/dev/null || sudo tincd -n "${NETWORK_NAME}"
            fi
        fi
        
        # Wait a moment for interface to be created
        sleep 2
        
        # Bring up interfaces for all configured peers
        local hosts_dir="/etc/tinc/${NETWORK_NAME}/hosts"
        
        if [[ -d "$hosts_dir" ]]; then
            for host in /etc/tinc/${NETWORK_NAME}/hosts/*; do
                local hostname=$(basename "$host")
                
                # Skip this node's own config
                if [[ "$hostname" == "${NODE_NAME}" ]]; then
                    continue
                fi
                
                # Only create interface for connected peers
                if grep -q "^[[:space:]]*State=Connected" "$host"; then
                    local peer_interface="tinc${NETWORK_NAME}-${hostname}"
                    
                    if ! ip link show "$peer_interface" &>/dev/null; then
                        create_interface "${NETWORK_NAME}" "$hostname"
                    fi
                fi
            done
        fi
    fi
    
    echo ""
    echo "╔══════════════════════════════════════════════════════╗"
    echo "║          Interface Setup Complete                    ║"
    echo "╚══════════════════════════════════════════════════════╝"
    echo ""
    
    # Display interface status
    local interface="tinc${NETWORK_NAME#connection-}"
    [[ -z "$interface" ]] && interface="tinc0"
    
    echo ""
    echo "Interface: ${interface}"
    
    if ip link show "${interface}" &>/dev/null; then
        echo -e "${GREEN}✓ Interface ${interface}: Active${NC}"
    else
        echo -e "${RED}✗ Interface ${interface}: Not created${NC}"
    fi
    
    # Show route count
    echo ""
    echo "Tunnel Routes:"
    ip route | grep -E "10\.4\." | head -20 || echo "  (none)"
    echo ""
    
    exit 0
}

# Run main function
main "$@"

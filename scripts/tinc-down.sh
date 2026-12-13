#!/bin/bash
#
# tinc-down.sh - Take down Tinc tunnel interface
#
# Usage: ./tinc-down.sh <network-name> [node-name]
#
# Removes the virtual tunnel interface for a Tinc mesh network node.
# Cleans up routes and stops peer connections.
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

# Check if tincd is running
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

# Determine interface type from tinc.conf
get_interface_type() {
    local network="$1"
    
    if [[ -f "/etc/tinc/${network}/tinc.conf" ]]; then
        local config_type
        config_type=$(grep -i "^Device=.*type" "/etc/tinc/${network}/tinc.conf" 2>/dev/null | awk -F= '{print $2}' | tr -d " ")
        [[ -z "$config_type" ]] && config_type="tap"  # default
        
        echo "$config_type"
    else
        echo "tap"  # default
    fi
}

# Get interface name for a node
get_interface_name() {
    local network="$1"
    local node="$2"
    
    # Default naming: tinc<network>-<node> or tinc0 if network doesn't have prefix
    local interface="tinc${network#connection-}-${node}"
    
    # If network name doesn't have "connection-" prefix, use tinc0
    [[ ! "$network" =~ ^connection- ]] && interface="tinc${node}"
    
    echo "$interface"
}

# Remove a single peer connection (without removing interface)
remove_peer_connection() {
    local network="$1"
    local node="$2"
    local peer="$3"
    
    local host_conf="/etc/tinc/${network}/hosts/${node}"
    local peer_conf="${host_conf}${peer}-down"
    
    echo -e "${BLUE}Removing connection to peer: ${peer}${NC}"
    
    if [[ ! -f "$host_conf" ]]; then
        echo -e "${YELLOW}  (No host configuration found for ${node})${NC}"
        return 0
    fi
    
    # Check if peer exists in the host configuration
    if grep -q "Peers=${node},${peer}" "$host_conf" 2>/dev/null || \
       grep -q "^\[Host: ${peer}\]" "$host_conf" 2>/dev/null; then
        # Remove the peer from configuration
        sed -i.bak "s/Peers=${node},${peer}([^)]*)//g" "$host_conf" 2>/dev/null || \
        sed -i.bak "/^\[Host: ${peer}\]/d" "$host_conf" 2>/dev/null || true
        
        rm -f "${host_conf}.bak" 2>/dev/null || true
        
        # Create the -down script for this peer
        cat > "$peer_conf" << EOF
#!/bin/bash
# Auto-generated: Peer disconnection event for ${node} -> ${peer}
# Generated: $(date -u +"%Y-%m-%d %H:%M:%S UTC")
# Network: ${network}

set -euo pipefail

echo "Peer ${peer} disconnected from ${node}"
# Add cleanup logic here if needed (e.g., remove routes)

exit 0
EOF
        
        chmod +x "$peer_conf"
        echo -e "${GREEN}✓ Created disconnection script: ${peer_conf}${NC}"
    else
        echo -e "${YELLOW}  (Peer ${peer} not found in configuration)${NC}"
    fi
    
    rm -f "${host_conf}.bak" 2>/dev/null || true
}

# Remove all peer connections for a node
remove_all_peer_connections() {
    local network="$1"
    local node="$2"
    
    echo -e "${BLUE}Removing all peer connections for: ${node}${NC}"
    
    local host_conf="/etc/tinc/${network}/hosts/${node}"
    
    if [[ ! -f "$host_conf" ]]; then
        echo -e "${YELLOW}  (No host configuration found)${NC}"
        return 0
    fi
    
    # Remove all peer entries from the configuration
    if grep -q "Peers=" "$host_conf" 2>/dev/null; then
        # Remove all lines that start with "Peers="
        grep -v "^Peers=" "$host_conf" > "${host_conf}.tmp" 2>/dev/null || true
        mv "${host_conf}.tmp" "$host_conf"
    fi
    
    echo -e "${GREEN}✓ Cleared peer configuration${NC}"
    
    # Remove all generated -down scripts for this node's peers
    local hosts_dir="/etc/tinc/${network}/hosts"
    
    if [[ -d "$hosts_dir" ]]; then
        # Get list of peers from the host configuration
        local my_peers=$(grep "^HostName=${node}\$" "$host_conf" 2>/dev/null | sed 's/^[^=]*=\([^ ]*\).*/\1/' || true)
        
        # Remove -down scripts for all peers
        if [[ -n "$my_peers" ]]; then
            IFS=',' read -ra PEER_ARRAY <<< "$my_peers"
            
            for peer in "${PEER_ARRAY[@]}"; do
                local down_script="${host_conf}${peer}-down"
                if [[ -f "$down_script" ]]; then
                    rm -f "$down_script"
                    echo -e "${YELLOW}  Removed: ${down_script}${NC}"
                fi
            done
        fi
    fi
    
    rm -f "${host_conf}.bak" 2>/dev/null || true
}

# Remove the tunnel interface and all routes
remove_interface_and_routes() {
    local network="$1"
    local node="$2"
    
    echo -e "${BLUE}Cleaning up tunnel infrastructure for: ${node}${NC}"
    
    local interface_name
    interface_name=$(get_interface_name "$network" "$node")
    
    # Remove routes associated with this interface/network
    echo -e "${BLUE}Removing routes for network: ${network}${NC}"
    
    if is_linux; then
        # Remove 10.4.* routes for this specific network
        sudo ip route del "10.4.${network#connection-}.*" dev "$interface_name" 2>/dev/null || true
        sudo ip route del "10.4.*" dev "$interface_name" 2>/dev/null || true
        sudo ip route del "10.*" dev "$interface_name" 2>/dev/null || true
    else
        # macOS routing
        sudo -u _tinc networksetup -setvifroute "Interface:" "${interface_name}" "" 2>/dev/null || true
    fi
    
    # Remove the interface itself
    if is_macos; then
        sudo -u _tinc networksetup -getvifaddress "Interface:" "${interface_name}" 2>/dev/null | cut -d= -f2 | while read -r addr; do
            local cidr=24
            if [[ "$addr" =~ /([0-9]+) ]]; then
                cidr="${BASH_REMATCH[1]}"
            fi
            sudo -u _tinc networksetup -setvifroute "Interface:" "${interface_name}" "$addr/${cidr}" 2>/dev/null || true
        done
    else
        # Remove all routes for this node's network prefix
        local prefix="${network#connection-}"
        [[ -z "$prefix" ]] && prefix="0"
        
        sudo ip route del "10.4.${prefix}.*" dev "$interface_name" 2>/dev/null || true
        sudo ip route del 10.4.* dev "$interface_name" 2>/dev/null || true
    fi
    
    # Remove the interface
    if is_macos; then
        sudo -u _tinc networksetup -setvifstate "Interface:" "${interface_name}" off 2>/dev/null || true
        sudo -u _tinc networksetup -setvifvisible "Interface:" "${interface_name}" false 2>/dev/null || true
    else
        sudo ip link set "${interface_name}" down 2>/dev/null || true
        # Add a small delay for interface cleanup
        sleep 0.5
        sudo ip link delete "${interface_name}" 2>/dev/null || true
    fi
    
    echo -e "${GREEN}✓ Interface ${interface_name}: Removed${NC}"
    
    # Clean up host configuration
    echo ""
    echo -e "${BLUE}Removing host configuration: ${host_conf}${NC}"
    
    if [[ -f "$host_conf" ]]; then
        rm -f "$host_conf"
        echo -e "${GREEN}✓ Host configuration removed${NC}"
    fi
    
    # Clean up any generated -down scripts
    local hosts_dir="/etc/tinc/${network}/hosts"
    
    if [[ -d "$hosts_dir" ]]; then
        # Remove all -down scripts for this node
        local down_scripts=("${host_conf}-down")
        
        if [[ -f "${host_conf}$(basename "$host_conf").-down" ]]; then
            rm -f "${host_conf}$(basename "$host_conf").-down"
            echo -e "${GREEN}✓ All peer disconnection scripts removed${NC}"
        fi
    fi
    
    return 0
}

# Show disconnection messages for all peers
notify_peers_of_disconnect() {
    local network="$1"
    local node="$2"
    
    echo ""
    echo -e "${YELLOW}Notifying peers of disconnection...${NC}"
    
    # This function would call the -down scripts for all connected peers
    # For now, just log the action
    
    local hosts_dir="/etc/tinc/${network}/hosts"
    
    if [[ -d "$hosts_dir" ]]; then
        for host in /etc/tinc/${network}/hosts/*; do
            local peer_hostname=$(basename "$host")
            
            # Skip this node's own config
            if [[ "$peer_hostname" == "${node}" ]]; then
                continue
            fi
            
            # Check if peer is still connected
            if grep -q "^[[:space:]]*State=Connected" "$host" 2>/dev/null; then
                # Trigger peer's disconnection handler
                local down_script="${host}${node}-down"
                
                if [[ -f "$down_script" ]]; then
                    echo "  Triggering: ${node} -> ${peer_hostname}"
                    
                    if [[ "$EUID" -eq 0 ]]; then
                        sudo bash "$down_script" 2>/dev/null || true
                    else
                        bash "$down_script" 2>/dev/null || true
                    fi
                fi
            fi
        done
    fi
    
    echo ""
    echo -e "${GREEN}✓ Notification complete${NC}"
}

# Main function
main() {
    echo "╔══════════════════════════════════════════════════════╗"
    echo "║         Tinc Mesh VPN - Interface Teardown           ║"
    echo "╚══════════════════════════════════════════════════════╝"
    echo ""
    echo "Network: ${NETWORK_NAME}"
    echo "Node:    ${NODE_NAME}"
    echo ""
    
    # Check if daemon is running
    if ! check_daemon; then
        echo -e "${YELLOW}Note: Tinc daemon is not running${NC}"
        echo ""
        
        # Check if any interfaces exist for this network
        local interface="tinc${NETWORK_NAME#connection-}"
        [[ -z "$interface" ]] && interface="tinc0"
        
        if ip link show "${interface}" &>/dev/null; then
            echo -e "${YELLOW}Interface ${interface} still exists${NC}"
            echo ""
            
            # Confirm before removing
            if [[ "$EUID" -eq 0 ]]; then
                read -p "Are you sure you want to remove this interface? (y/N) " confirm
                if [[ "$confirm" =~ ^[Yy] ]]; then
                    remove_interface_and_routes "${NETWORK_NAME}" "${NODE_NAME}"
                else
                    echo "Aborted by user"
                    exit 0
                fi
            else
                echo -e "${RED}Please run as root to perform this operation${NC}"
                exit 1
            fi
        else
            echo -e "${GREEN}No interfaces found for this node${NC}"
        fi
        
        exit 0
    fi
    
    echo -e "${RED}Tinc daemon is running${NC}"
    
    # Get list of all host configurations
    local hosts_dir="/etc/tinc/${NETWORK_NAME}/hosts"
    
    if [[ ! -d "$hosts_dir" ]]; then
        echo -e "${RED}No host configuration directory found${NC}"
        exit 1
    fi
    
    # Get list of all nodes
    local all_nodes=()
    for host in "$hosts_dir"/*; do
        local hostname=$(basename "$host")
        all_nodes+=("$hostname")
    done
    
    # Check if this node exists
    local found=false
    for node in "${all_nodes[@]}"; do
        if [[ "$node" == "${NODE_NAME}" ]]; then
            found=true
            break
        fi
    done
    
    if [[ "$found" == "false" ]]; then
        echo -e "${RED}Node '${NODE_NAME}' not found in configuration${NC}"
        exit 1
    fi
    
    # Get interface type for this network
    local device_type
    device_type=$(get_interface_type "${NETWORK_NAME}")
    
    # Determine which interfaces belong to this node
    local my_interfaces=()
    for other_node in "${all_nodes[@]}"; do
        if [[ "$other_node" != "${NODE_NAME}" ]]; then
            local peer_interface="tinc${NETWORK_NAME}-${other_node}"
            
            if ip link show "$peer_interface" &>/dev/null; then
                my_interfaces+=("$peer_interface")
            fi
        fi
    done
    
    # Remove all interfaces for this node
    echo ""
    echo "Removing interfaces..."
    
    # First, remove the main interface for this node
    local self_interface="tinc${NETWORK_NAME#connection-}"
    [[ -z "$self_interface" ]] && self_interface="tinc0"
    
    if [[ "${device_type}" == "tap" ]]; then
        # TAP interface removal involves route cleanup first
    fi
    
    for iface in "${my_interfaces[@]}"; do
        echo -e "${BLUE}Removing: ${iface}${NC}"
        
        # Remove interface
        if is_macos; then
            sudo -u _tinc networksetup -setvifstate "Interface:" "$iface" off 2>/dev/null || true
            # Small delay for cleanup
            sleep 0.5
        else
            sudo ip link set "$iface" down 2>/dev/null || true
            sleep 0.5
        fi
        
        # Remove the interface
        sudo ip link delete "$iface" 2>/dev/null || true
        
        echo -e "${GREEN}✓ Removed${NC}"
    done
    
    # Remove the main interface
    if ip link show "$self_interface" &>/dev/null; then
        echo ""
        echo -e "${BLUE}Removing main interface: ${self_interface}${NC}"
        
        if is_macos; then
            sudo -u _tinc networksetup -setvifstate "Interface:" "$self_interface" off 2>/dev/null || true
            sleep 0.5
        else
            sudo ip link set "$self_interface" down 2>/dev/null || true
            sleep 0.5
        fi
        
        sudo ip link delete "$self_interface" 2>/dev/null || true
        
        echo -e "${GREEN}✓ Removed${NC}"
    fi
    
    # Remove host configuration files
    echo ""
    echo -e "${BLUE}Removing host configuration...${NC}"
    
    if [[ -f "/etc/tinc/${NETWORK_NAME}/hosts/${NODE_NAME}" ]]; then
        rm -f "/etc/tinc/${NETWORK_NAME}/hosts/${NODE_NAME}"
        echo -e "${GREEN}✓ Removed host config${NC}"
    fi
    
    # Notify peers of disconnection
    notify_peers_of_disconnect "${NETWORK_NAME}" "${NODE_NAME}"
    
    echo ""
    echo "╔══════════════════════════════════════════════════════╗"
    echo "║          Interface Teardown Complete                 ║"
    echo "╚══════════════════════════════════════════════════════╝"
    
    exit 0
}

# Run main function
main "$@"

#!/usr/bin/env bash
# connect-discover-peers.sh - Discover all peers on the mesh network
# Scans for Tinc daemons running on configured nodes and establishes connection attempts

set -e

# Configuration
CONFIG_DIR="${CONFIG_DIR:-connection-project/config}"
PEER_LIST_FILE="${PEER_LIST_FILE:-/tmp/tinc-peers.list}"
OUTPUT_FILE="${OUTPUT_FILE:-/tmp/discovered-peers.txt}"

# Tinc configuration files to scan
TINC_HOST_CONF="${CONFIG_DIR}/host.conf"
TINC_CONF="${CONFIG_DIR}/tinc.conf"

# Logging
log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

# Parse peer list from configuration files
parse_peers() {
    local peers=()
    
    if [[ -f "$TINC_HOST_CONF" ]]; then
        while IFS='=' read -r key value; do
            # Skip comments and empty lines
            [[ "$key" =~ ^#.*$ || -z "$key" ]] && continue
            
            case "$key" in
                "Host:"|"host:")
                    local host_name="${value#\"}"
                    host_name="${host_name%\"}"
                    host_name="${host_name#\'}"
                    host_name="${host_name%\'}"
                    peers+=("$host_name")
                    log "Found host: $host_name"
                    ;;
            esac
        done < "$TINC_HOST_CONF"
    fi
    
    # Output peer list (space-separated for easy parsing)
    echo "${peers[*]}"
}

# Check if a Tinc daemon is running on a host
check_tinc_running() {
    local peer_name="$1"
    local daemon_file="/var/run/tinc/${peer_name}/daemon.pid"
    
    if [[ -f "$daemon_file" ]]; then
        local pid=$(cat "$daemon_file")
        if kill -0 "$pid" 2>/dev/null; then
            log "✓ Tinc daemon running for peer: $peer_name (PID: $pid)"
            return 0
        else
            log "✗ Tinc daemon PID file exists but not running: $peer_name"
            return 1
        fi
    else
        log "⚠ No Tinc daemon running for peer: $peer_name"
        return 1
    fi
}

# Check network connectivity to a peer (if routing is configured)
check_connectivity() {
    local peer_name="$1"
    
    # If we have a route configured, check connectivity
    if [[ -f "$TINC_HOST_CONF" ]]; then
        while IFS='=' read -r key value; do
            [[ "$key" =~ ^#.*$ || -z "$key" ]] && continue
            
            case "$key" in
                "Routes:"|"routes:")
                    # Check if our peer is in the route list
                    if [[ "$value" == *"$peer_name"* ]]; then
                        log "✓ Route configured for peer: $peer_name"
                        # Try to ping the peer (requires routing table to have route)
                        if ping -c 1 -W 2 "$peer_name" 2>/dev/null >/dev/null 2>&1; then
                            log "✓ Network connectivity to peer: $peer_name"
                            return 0
                        else
                            log "✗ Network connectivity check failed for peer: $peer_name"
                            return 1
                        fi
                    fi
                    ;;
            esac
        done < "$TINC_HOST_CONF"
    fi
    
    log "⚠ No route configured for peer: $peer_name (skipping connectivity check)"
    return 0
}

# Main discovery function
discover_peers() {
    log "Starting peer discovery..."
    
    if [[ ! -f "$TINC_HOST_CONF" ]]; then
        log "ERROR: No host configuration found at $TINC_HOST_CONF"
        return 1
    fi
    
    # Parse the peer list from configuration
    local peers=$(parse_peers)
    
    if [[ -z "$peers" ]]; then
        log "No peers configured in host configuration"
        return 1
    fi
    
    # Check each peer's Tinc daemon status
    local running_peers=0
    local total_peers=$(echo "$peers" | wc -w)
    
    for peer in $peers; do
        [[ "$peer" == "self" ]] && continue
        
        if check_tinc_running "$peer"; then
            ((running_peers++))
        fi
        
        check_connectivity "$peer"
    done
    
    log "Discovery complete. Found $running_peers running peers out of $total_peers configured."
    
    # Output results to file
    echo "Peer Discovery Results" > "$OUTPUT_FILE"
    echo "======================" >> "$OUTPUT_FILE"
    echo "" >> "$OUTPUT_FILE"
    echo "Date: $(date '+%Y-%m-%d %H:%M:%S %Z')" >> "$OUTPUT_FILE"
    echo "Host: $(hostname)" >> "$OUTPUT_FILE"
    echo "" >> "$OUTPUT_FILE"
    
    for peer in $peers; do
        [[ "$peer" == "self" ]] && continue
        
        if check_tinc_running "$peer"; then
            echo "[RUNNING] $peer" >> "$OUTPUT_FILE"
        else
            echo "[OFFLINE] $peer" >> "$OUTPUT_FILE"
        fi
    done
    
    log "Results written to: $OUTPUT_FILE"
    
    echo "$running_peers"
}

# Interactive mode - prompt user for peer names to add
add_peers() {
    log "Add new peers to the mesh network"
    
    if [[ ! -f "$TINC_HOST_CONF" ]]; then
        log "ERROR: No host configuration found. Run 'setup-tunnel.sh' first or create $TINC_HOST_CONF"
        return 1
    fi
    
    log "Current configured peers:"
    parse_peers | tr ' ' '\n' | grep -v '^self$' | sort -u
    
    log "Enter peer names to add (press Enter when done):"
    
    # Simple loop for input
    local new_peers=""
    while true; do
        read -r input
        if [[ -z "$input" ]]; then
            break
        fi
        
        # Append to configuration
        echo "Host: $input" >> "$TINC_HOST_CONF"
        new_peers="$new_peers $input"
        log "Added peer: $input"
    done
    
    log "New peers added. Re-run discovery or run 'tinc-up' to establish connections."
}

# Cleanup peer entries from configuration
remove_peers() {
    log "Remove peers from the mesh network"
    
    if [[ ! -f "$TINC_HOST_CONF" ]]; then
        log "ERROR: No host configuration found"
        return 1
    fi
    
    # Create backup
    cp "$TINC_HOST_CONF" "${TINC_HOST_CONF}.backup.$(date +%Y%m%d%H%M%S)"
    log "Backup created: ${TINC_HOST_CONF}.backup.$(date +%Y%m%d%H%M%S)"
    
    log "Enter peer names to remove (comma-separated, press Enter when done):"
    read -r peers_to_remove
    
    # Remove specified peers from configuration
    local temp_file=$(mktemp)
    while IFS='=' read -r key value; do
        [[ "$key" =~ ^#.*$ || -z "$key" ]] && continue
        
        case "$key" in
            "Host:"|"host:")
                # Check if this host should be removed
                local host_name="${value#\"}"
                host_name="${host_name%\"}"
                host_name="${host_name#\'}"
                host_name="${host_name%\'}"
                
                if [[ ",$peers_to_remove," == *",$host_name,"* ]]; then
                    log "Removing peer: $host_name"
                else
                    echo "$key=$value" >> "$temp_file"
                fi
                ;;
            "Name:"|"name:")
                echo "$key=$value" >> "$temp_file"
                ;;
        esac
    done < "$TINC_HOST_CONF"
    
    mv "$temp_file" "$TINC_HOST_CONF"
    
    log "Removed peers. Run 'tinc-down' and then 'tinc-up' to apply changes."
}

# Show peer status summary
show_status() {
    log "Peer Status Summary"
    echo "==================="
    
    if [[ ! -f "$TINC_HOST_CONF" ]]; then
        log "No host configuration found"
        return 1
    fi
    
    local total_peers=0
    local running_peers=0
    
    for peer in $peers; do
        [[ "$peer" == "self" ]] && continue
        
        ((total_peers++))
        
        if check_tinc_running "$peer"; then
            ((running_peers++))
            local uptime=$(uptime -a "$peer" 2>/dev/null || echo "unknown")
            log "Peer: $peer - Status: RUNNING - Uptime: $uptime"
        else
            log "Peer: $peer - Status: OFFLINE"
        fi
    done
    
    if [[ $total_peers -eq 0 ]]; then
        log "No other peers configured (only self)"
    else
        local percentage=$((running_peers * 100 / total_peers))
        log "Network Health: $running_peers/$total_peers peers running ($percentage%)"
    fi
    
    echo "Results written to: $OUTPUT_FILE"
}

# Main menu
main() {
    echo "=== Tinc Peer Discovery Tool ==="
    echo ""
    echo "Commands:"
    echo "  discover     - Discover all configured peers and check their status"
    echo "  add          - Interactively add new peers to the network"
    echo "  remove       - Remove peers from the network configuration"
    echo "  status       - Show peer status summary"
    echo "  help         - Show this help message"
    echo ""
    
    # If a command was provided as argument, run it directly
    if [[ $# -gt 0 ]]; then
        case "$1" in
            discover)
                discover_peers
                ;;
            add)
                add_peers
                ;;
            remove)
                remove_peers
                ;;
            status)
                show_status
                ;;
            help)
                echo "Peer Discovery Tool - $(date '+%Y-%m-%d %H:%M:%S')"
                ;;
            *)
                echo "Unknown command: $1"
                echo "Run 'discover', 'add', 'remove', 'status', or 'help'"
                return 1
                ;;
        esac
    else
        # Interactive mode
        select cmd in discover add remove status help; do
            case $cmd in
                1) discover_peers ;;
                2) add_peers ;;
                3) remove_peers ;;
                4) show_status ;;
                5) echo "Peering out"; exit 0 ;;
            esac
        done
    fi
    
    echo ""
    main "$@"
}

# Run if executed directly
if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
    main "$@"
fi

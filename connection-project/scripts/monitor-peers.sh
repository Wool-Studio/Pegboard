#!/usr/bin/env bash
# connect-monitor-peers.sh - Continuous monitoring of mesh network peer health
# Monitors Tinc daemon status, peer reachability, and connection health

set -e

# Configuration
CONFIG_DIR="${CONFIG_DIR:-connection-project/config}"
PEER_REGISTRY="${PEER_REGISTRY:-/tmp/tinc-peer-registry.json}"
HOST_CONF="${HOST_CONF:-${CONFIG_DIR}/host.conf}"
ALERT_FILE="${ALERT_FILE:-/tmp/tinc-alerts.log}"
REPORT_INTERVAL="${REPORT_INTERVAL:-300}"  # Check every REPORT_INTERVAL seconds

# Track previous state for alerting
PREV_STATUS_FILE="${PREV_STATUS_FILE:-/tmp/tinc-peer-status.prev}"

# Colors for terminal output (optional)
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m' # No Color

# Logging functions
log() {
    local level="$1"
    shift
    local timestamp=$(date '+%Y-%m-%d %H:%M:%S')
    echo "[$timestamp] [$level] $*"
}

# Log to alert file (for non-interactive monitoring)
log_alert() {
    local level="$1"
    shift
    log ALERT "$@" >> "$ALERT_FILE" 2>/dev/null || true
}

# Get hostname (self)
get_self() {
    hostname -s 2>/dev/null || echo "unknown"
}

# Get all configured peers (excluding self)
get_peers() {
    local peers=""
    
    if [[ -f "$HOST_CONF" ]]; then
        while IFS='=' read -r key value; do
            # Skip comments and empty lines
            [[ "$key" =~ ^#.*$ || -z "$key" ]] && continue
            
            case "$key" in
                "Host:"|"host:")
                    local host_name="${value#\"}"
                    host_name="${host_name%\"}"
                    host_name="${host_name#\'}"
                    host_name="${host_name%\'}"
                    
                    if [[ "$host_name" != "self" && -z "$peers" ]]; then
                        peers="$host_name"
                    elif [[ ",$peers," != *",$host_name,"* ]]; then
                        peers="$peers,$host_name"
                    fi
                    ;;
            esac
        done < "$HOST_CONF"
    fi
    
    echo "$peers"
}

# Check if Tinc daemon is running for a peer
check_daemon() {
    local peer_name="$1"
    local pid_file="/var/run/tinc/${peer_name}/daemon.pid"
    
    if [[ -f "$pid_file" ]]; then
        local pid=$(cat "$pid_file")
        
        # Check if process is still running
        if kill -0 "$pid" 2>/dev/null; then
            echo "running:${pid}"
        else
            # Stale PID file - remove it
            rm -f "$pid_file" 2>/dev/null || true
            echo "stopped"
        fi
    else
        echo "not_running"
    fi
}

# Check if a peer is reachable (via ping)
check_reachability() {
    local peer_name="$1"
    
    # Try to ping the peer (requires routing table to have route)
    if ping -c 1 -W 2 "$peer_name" 2>/dev/null >/dev/null; then
        echo "reachable"
    else
        echo "unreachable"
    fi
}

# Check Tinc connection status between two peers
check_connection() {
    local peer1="$1"
    local peer2="$2"
    
    # Use tinc-client to check connection
    if command -v tinc-client >/dev/null 2>&1; then
        local output=$(tinc-client -h "$peer1" --list 2>/dev/null | grep "$peer2")
        
        if [[ "$output" == *"ESTABLISHED"* ]]; then
            echo "established"
        elif [[ -n "$output" ]]; then
            # Connection exists but not established (connecting, rejected, etc.)
            local status=$(echo "$output" | head -1)
            echo "connecting:$status"
        else
            echo "disconnected"
        fi
    else
        # Fallback: assume disconnected if tinc-client not available
        echo "disconnected"
    fi
}

# Get peer status for all peers
get_peer_status() {
    local status_json="{"
    status_json+='"self":{'
    
    # Self status
    local self_status=$(check_daemon "self")
    if [[ "$self_status" == *"running"* ]]; then
        status_json+="\"daemon\":\"running\",\"pid\":$(echo "$self_status" | cut -d: -f2)},"
    else
        status_json+="\"daemon\":\"$self_status\""
    fi
    
    status_json+='"peers":['
    
    local first=true
    for peer in $(get_peers); do
        [[ -z "$peer" ]] && continue
        
        if [[ "$first" == "true" ]]; then
            first=false
        else
            status_json+=','
        fi
        
        local daemon_status=$(check_daemon "$peer")
        local reachable_status=$(check_reachability "$peer")
        
        # Simplified status (full version would need connection checking)
        if [[ "$daemon_status" == *"running"* ]]; then
            status_json+="{\"name\":\"$peer\",\"daemon\":\"running\",\"reachable\":true},"
        else
            status_json+="{\"name\":\"$peer\",\"daemon\":\"$daemon_status\",\"reachable\":false},"
        fi
    done
    
    status_json+=']}'
    
    echo "$status_json"
}

# Compare current status with previous state
check_changes() {
    local prev_status=""
    
    if [[ -f "$PREV_STATUS_FILE" ]]; then
        prev_status=$(cat "$PREV_STATUS_FILE")
    fi
    
    local current_status=$(get_peer_status)
    
    # Compare the JSON structures
    if [[ "$prev_status" != "$current_status" ]]; then
        log ALERT "Peer status changed"
        
        # Parse and compare specific fields if needed
        # This would need more sophisticated comparison logic
        
        echo "$current_status" > "$PREV_STATUS_FILE"
    fi
}

# Generate status report
generate_report() {
    local status_json=$(get_peer_status)
    
    echo "=== Tinc Mesh Network Status ==="
    echo "Time: $(date '+%Y-%m-%d %H:%M:%S')"
    echo ""
    
    # Parse and display the status
    if command -v jq >/dev/null 2>&1; then
        local formatted=$(echo "$status_json" | jq '.')
        echo "$formatted"
    else
        # Fallback: parse simple JSON manually
        echo "$status_json" | awk -F'[:",]' '
            BEGIN { self_daemon = "unknown"; peer_count = 0; active_count = 0 }
            /self.*daemon/ { self_daemon = $2; gsub(/"/, "", self_daemon) }
            /"name"/ { name = $4; gsub(/"/, "", name) }
            /daemon.*running/ { status = "running" }
            /daemon/ { 
                if (status == "") status = "unknown"
                print "  Peer: " name " - Status: " status
                if (status == "running") active_count++
            }
            END { 
                peer_count = active_count
                print ""
                print "Summary:"
                print "  Self daemon: " self_daemon
                print "  Active peers: " peer_count " (running daemons)"
            }'
    fi
    
    echo ""
}

# Generate alert for problematic state
generate_alert() {
    local current_status=$(get_peer_status)
    
    # Check for critical issues
    
    # 1. Self daemon not running
    if [[ "$current_status" == *'"self":{"daemon":"not_running"'* ]]; then
        log ALERT CRITICAL "Self Tinc daemon not running"
    fi
    
    # 2. More than 50% of peers not reachable
    local peer_count=0
    local active_count=0
    
    for peer in $(get_peers); do
        [[ -z "$peer" ]] && continue
        
        local daemon_status=$(check_daemon "$peer")
        
        if [[ "$daemon_status" == *"running"* ]]; then
            ((active_count++))
        fi
        
        ((peer_count++))
    done
    
    if [[ $peer_count -gt 0 ]]; then
        local percentage=$((active_count * 100 / peer_count))
        
        if [[ $percentage -lt 50 ]]; then
            log ALERT CRITICAL "Network health critical: only ${percentage}% of peers active"
        elif [[ $percentage -lt 75 ]]; then
            log ALERT WARNING "Network health degraded: only ${percentage}% of peers active"
        fi
    fi
    
    # 3. Peer daemon running but not reachable
    for peer in $(get_peers); do
        local daemon_status=$(check_daemon "$peer")
        
        if [[ "$daemon_status" == *"running"* ]]; then
            local reachable_status=$(check_reachability "$peer")
            
            if [[ "$reachable_status" == "unreachable" ]]; then
                log ALERT WARNING "Peer $peer: daemon running but unreachable"
            fi
        fi
    done
    
    # Log to alert file (for monitoring daemons)
    log_alert "$current_status"
}

# Main monitoring loop
main_loop() {
    local interval="${1:-$REPORT_INTERVAL}"
    
    log "Starting peer monitoring loop (interval: ${interval}s)"
    log "Alerts written to: $ALERT_FILE"
    
    # First check
    generate_report
    generate_report
    
    log "Monitoring started. Press Ctrl+C to stop."
    
    # Main loop
    while true; do
        sleep "$interval"
        
        # Check for changes and generate alerts
        generate_report
        
        generate_alert 2>/dev/null || true
    done
}

# Interactive mode - show current status
interactive_mode() {
    generate_report
    
    echo ""
    echo "Press any key for real-time updates, Ctrl+C to exit"
    read -n 1 -s
    
    echo ""
    generate_report
}

# Usage help
usage() {
    cat << EOF
Usage: $(basename "$0") [interactive|loop <interval>]

Options:
  interactive    - Show status and wait for manual input
  loop <interval> - Continuous monitoring (default: ${REPORT_INTERVAL}s)

Environment variables:
  CONFIG_DIR     - Configuration directory (default: connection-project/config)
  HOST_CONF      - Host configuration file (default: ${HOST_CONF})
  PEER_REGISTRY  - Peer registry file (default: ${PEER_REGISTRY})
  ALERT_FILE     - Alert log file (default: ${ALERT_FILE})
  REPORT_INTERVAL - Status check interval in seconds (default: ${REPORT_INTERVAL}s)

Examples:
  $(basename "$0")          - Interactive mode
  $(basename "$0") loop 60  - Monitor every 60 seconds
EOF
}

# Main entry point
main() {
    if [[ $# -eq 0 ]]; then
        interactive_mode
    elif [[ "$1" == "loop" ]]; then
        main_loop "${2:-$REPORT_INTERVAL}"
    else
        usage
        exit 1
    fi
}

# Run if executed directly
if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
    main "$@"
fi

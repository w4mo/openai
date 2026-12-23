#!/bin/sh
# Host egress filter for the content agent (security audit C1).
#
# The agent container's only route out is the Docker bridge `ml-agent-egress`
# (deploy/agent/docker-compose.yml, network `agent-egress`, subnet 172.31.250.0/24).
# These rules drop, for traffic ENTERING from that bridge:
#   - every private, loopback, link-local (169.254.0.0/16: cloud metadata), CGNAT,
#     benchmarking, documentation, multicast and reserved IPv4 destination (FORWARD,
#     through Docker's DOCKER-USER chain), and the same classes for IPv6;
#   - every new connection to the host itself (INPUT): the Coolify dashboard, the
#     Docker gateway address and any other host-bound port.
# Public destinations (the Anthropic API, GitHub, the npm registry, vendor pages) are
# unaffected. DNS keeps working: containers on a user-defined network ask Docker's
# embedded resolver (127.0.0.11 inside the container), which forwards from the host.
#
# Run as root on the Docker host, after the agent stack has been deployed once (the
# bridge must exist for the rules to match, but they can be installed before):
#   sudo sh deploy/agent/egress-firewall.sh            # install or refresh (idempotent)
#   sudo sh deploy/agent/egress-firewall.sh --print    # show the commands, change nothing
#   sudo sh deploy/agent/egress-firewall.sh --remove   # take the rules out again
# Rules do not survive a reboot on their own: see deploy/agent/README.md, "Network
# egress", for the systemd unit that re-applies them at boot.
set -eu

BRIDGE="${ML_AGENT_BRIDGE:-ml-agent-egress}"
CHAIN="ML-AGENT-EGRESS"
MODE="${1:-apply}"

V4_DENY="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4"
V6_DENY="::/128 ::1/128 ::ffff:0:0/96 64:ff9b::/96 64:ff9b:1::/48 100::/64 2001::/23 2001:db8::/32 2002::/16 fc00::/7 fe80::/10 fec0::/10 ff00::/8"

run() {
  if [ "$MODE" = "--print" ]; then echo "$*"; else "$@"; fi
}

install_family() {
  ipt="$1"
  deny="$2"
  if [ "$MODE" != "--print" ]; then
    command -v "$ipt" >/dev/null 2>&1 || { echo "skip: $ipt not found" >&2; return 0; }
  fi
  # Our own chain, flushed and refilled on every run (idempotent).
  if [ "$MODE" != "--print" ] && ! "$ipt" -n -L "$CHAIN" >/dev/null 2>&1; then "$ipt" -N "$CHAIN"; fi
  [ "$MODE" = "--print" ] && echo "$ipt -N $CHAIN"
  run "$ipt" -F "$CHAIN"
  for net in $deny; do run "$ipt" -A "$CHAIN" -d "$net" -j DROP; done
  run "$ipt" -A "$CHAIN" -j RETURN
  # FORWARD: Docker evaluates DOCKER-USER before its own rules.
  if [ "$MODE" = "--print" ] || ! "$ipt" -C DOCKER-USER -i "$BRIDGE" -j "$CHAIN" 2>/dev/null; then
    if [ "$MODE" = "--print" ] || "$ipt" -n -L DOCKER-USER >/dev/null 2>&1; then
      run "$ipt" -I DOCKER-USER 1 -i "$BRIDGE" -j "$CHAIN"
    else
      echo "warning: $ipt has no DOCKER-USER chain (is Docker running with its iptables integration?)" >&2
    fi
  fi
  # INPUT: nothing on the host itself is reachable from the agent's bridge.
  if [ "$MODE" = "--print" ] || ! "$ipt" -C INPUT -i "$BRIDGE" -m conntrack --ctstate NEW -j DROP 2>/dev/null; then
    run "$ipt" -I INPUT 1 -i "$BRIDGE" -m conntrack --ctstate NEW -j DROP
  fi
}

remove_family() {
  ipt="$1"
  command -v "$ipt" >/dev/null 2>&1 || return 0
  while "$ipt" -D DOCKER-USER -i "$BRIDGE" -j "$CHAIN" 2>/dev/null; do :; done
  while "$ipt" -D INPUT -i "$BRIDGE" -m conntrack --ctstate NEW -j DROP 2>/dev/null; do :; done
  "$ipt" -F "$CHAIN" 2>/dev/null || true
  "$ipt" -X "$CHAIN" 2>/dev/null || true
}

case "$MODE" in
  apply | --print)
    install_family iptables "$V4_DENY"
    install_family ip6tables "$V6_DENY"
    [ "$MODE" = "--print" ] || echo "egress filter active for bridge $BRIDGE"
    ;;
  --remove)
    remove_family iptables
    remove_family ip6tables
    echo "egress filter removed for bridge $BRIDGE"
    ;;
  *)
    echo "usage: $0 [--print|--remove]" >&2
    exit 2
    ;;
esac

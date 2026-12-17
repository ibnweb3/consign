#!/usr/bin/env bash
# Starts two temporary Cloudflare tunnels (page + node wss) and the Consign server.
# Needs the distributor Fiber node already running (svc\fnn.exe). Run from Git Bash.
set -e
cd "$(dirname "$0")"
export MSYS_NO_PATHCONV=1
CF="/c/Program Files (x86)/cloudflared/cloudflared.exe"
PEERID="Qma5W124jaYsM7aEv315UnpjjEtSeppnKcdj18FuVELBuc"
"$CF" tunnel --url http://127.0.0.1:5173 --no-autoupdate > tunnel-page.log 2>&1 &
"$CF" tunnel --url http://127.0.0.1:8249 --no-autoupdate > tunnel-node.log 2>&1 &
sleep 12
PAGE=$(grep -o "https://[a-z0-9-]*\.trycloudflare\.com" tunnel-page.log | head -1)
NODE=$(grep -o "https://[a-z0-9-]*\.trycloudflare\.com" tunnel-node.log | head -1 | sed 's#https://##')
export SVC_PEER="/dns4/$NODE/tcp/443/wss/p2p/$PEERID"
echo "Public page: $PAGE/index.html  (shop: $PAGE/shop.html)"
echo "Node wss:    $SVC_PEER"
node server.mjs

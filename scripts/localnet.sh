#!/bin/sh
# Single-node local ME Hub chain in a Docker container, built from the official source.
# Usage: scripts/localnet.sh build | up | restart | down | logs
#   build    one-time: fetch the ME Hub source and the DEMO token contract, build the image
#   up       start the chain; does nothing if it is already running
#   restart  wipe the chain and start a fresh one
# All chain data lives inside the container and disappears on `down`.
# The container shares the host network because this machine's firewall blocks traffic
# between the host and Docker's bridge network. Every port is bound to 127.0.0.1 only.
# RPC: http://127.0.0.1:36657   REST: http://127.0.0.1:1317
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
NAME=pqdex-localnet
IMAGE=pqdex-med:local
FUND=1000000000000umec   # 1,000,000 MEC for the test wallet
# The ME Hub commit the image is built from, and the stock CW20 contract used as DEMO.
ME_HUB_REPO=https://github.com/openmetaearth/me-hub
ME_HUB_COMMIT=1e9eff8a5feae166fe9d72ad4bcc904622b078a1
CW20_URL=https://github.com/CosmWasm/cw-plus/releases/download/v1.1.2/cw20_base.wasm
CW20_SHA256=b29237070ebbc51c1130718cf1269d1b7fa4bdebef08edfe491c173e2eb31e4e

running() {
  docker ps -q -f "name=^$NAME\$" | grep -q . &&
    curl -sf http://127.0.0.1:36657/status 2>/dev/null | grep -q '"latest_block_height":"[1-9]'
}

case "${1:-}" in
  build)
    mkdir -p "$ROOT/.cache/cw20"
    if [ ! -d "$ROOT/.cache/me-hub/.git" ]; then
      git clone "$ME_HUB_REPO" "$ROOT/.cache/me-hub"
    fi
    git -C "$ROOT/.cache/me-hub" checkout -q "$ME_HUB_COMMIT"
    # The source needs a newer Go than its Dockerfile's base image ships, so let Go fetch it.
    sed '/^FROM .* AS /a ENV GOTOOLCHAIN=auto' "$ROOT/.cache/me-hub/Dockerfile" > "$ROOT/.cache/med.Dockerfile"
    grep -q GOTOOLCHAIN "$ROOT/.cache/med.Dockerfile" || { echo "could not patch the Dockerfile" >&2; exit 1; }
    docker build -t "$IMAGE" -f "$ROOT/.cache/med.Dockerfile" "$ROOT/.cache/me-hub"
    if [ ! -f "$ROOT/.cache/cw20/cw20_base.wasm" ]; then
      curl -sfL "$CW20_URL" -o "$ROOT/.cache/cw20/cw20_base.wasm"
    fi
    echo "$CW20_SHA256  $ROOT/.cache/cw20/cw20_base.wasm" | sha256sum -c -
    ;;
  up | restart)
    if [ "$1" = up ] && running; then
      echo "$NAME is already running; use 'restart' to wipe it and start fresh"
      exit 0
    fi
    ADDRESS=$(cd "$ROOT/e2e" && npx tsx wallet.ts)
    docker rm -f -v "$NAME" >/dev/null 2>&1 || true
    # The official setup script asks two questions: monitoring (n), extra accounts (y).
    docker run -d --name "$NAME" \
      --network host \
      -e SETTLEMENT_ADDR=127.0.0.1:36657 -e P2P_ADDRESS=127.0.0.1:26656 \
      -e GRPC_ADDRESS=127.0.0.1:9090 -e GRPC_WEB_ADDRESS=127.0.0.1:9091 \
      -e API_ADDRESS=127.0.0.1:1317 \
      -e JSONRPC_ADDRESS=127.0.0.1:8545 -e JSONRPC_WS_ADDRESS=127.0.0.1:8546 \
      -v "$ROOT/.cache/me-hub/scripts":/me-scripts:ro \
      --entrypoint sh "$IMAGE" -c "
        set -e
        apk add --no-cache jq >/dev/null
        cd /me-scripts
        printf 'n\ny\n' | sh ./setup_local.sh
        med add-genesis-account $ADDRESS $FUND
        med validate-genesis
        exec med start
      " >/dev/null
    echo "starting $NAME, test wallet $ADDRESS"
    i=0
    until curl -sf http://127.0.0.1:36657/status 2>/dev/null | grep -q '"latest_block_height":"[1-9]'; do
      i=$((i + 1))
      if [ "$i" -gt 60 ] || ! docker ps -q -f "name=$NAME" | grep -q .; then
        echo "chain did not start; last log lines:" >&2
        docker logs --tail 30 "$NAME" >&2
        exit 1
      fi
      sleep 2
    done
    echo "chain is producing blocks"
    ;;
  down) docker rm -f -v "$NAME" >/dev/null && echo "removed $NAME" ;;
  logs) docker logs --tail "${2:-40}" "$NAME" ;;
  *) echo "usage: $0 build | up | restart | down | logs" >&2; exit 2 ;;
esac

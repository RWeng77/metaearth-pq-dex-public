#!/bin/sh
# Runs a command inside the Rust build container, so no Rust toolchain is needed on the host.
# Usage: scripts/rust.sh <contract-dir-name> '<command>'
#   e.g. scripts/rust.sh pq-dex 'cargo test'
# Build caches live in .cache/ inside the project; delete that folder to reclaim the space.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
# Rust 1.81, wasm-opt 116. Contracts must use cosmwasm-std >= 1.5.4: with 1.4.x a
# Rust >= 1.78 build crashes in the allocator on ME Hub (CosmWasm #2062).
# Do not go past Rust 1.81 without testing: newer compilers emit wasm features
# that ME Hub's wasmvm 1.4.1 may reject.
IMAGE=${RUST_IMAGE:-cosmwasm/optimizer:0.16.0}
CONTRACT=$1
shift
mkdir -p "$ROOT/.cache/cargo-registry" "$ROOT/.cache/target"
# The container runs as root, so hand the files back to the calling user afterwards.
exec docker run --rm \
  -v "$ROOT":/code \
  -v "$ROOT/.cache/cargo-registry":/usr/local/cargo/registry \
  -v "$ROOT/.cache/target":/target \
  -e CARGO_TARGET_DIR=/target \
  -w "/code/contracts/$CONTRACT" \
  --entrypoint sh "$IMAGE" -c \
  "export PATH=\"\$PATH:/root/.cargo/bin\"; $*; rc=\$?; chown -R $(id -u):$(id -g) /code/contracts /target /usr/local/cargo/registry; exit \$rc"

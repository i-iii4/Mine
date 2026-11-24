#!/bin/bash
# Build the Mine Rust core for iOS, generate Swift bindings and the xcframework.
#
# Prerequisites:
#   rustup target add aarch64-apple-ios aarch64-apple-ios-sim
#
# Usage:
#   ./scripts/build-ios.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_DIR"

echo "Building for iOS device (arm64)..."
cargo build -p mine-ffi --release --target aarch64-apple-ios

echo "Building for iOS simulator (arm64)..."
cargo build -p mine-ffi --release --target aarch64-apple-ios-sim

echo "Generating Swift bindings..."
mkdir -p ios/Generated
cargo run -p mine-ffi --bin uniffi-bindgen generate \
  --library target/aarch64-apple-ios/release/liblocal_arena_ffi.dylib \
  --language swift \
  --out-dir ios/Generated

echo "Assembling ios/MineCore.xcframework..."
HEADERS_DIR="$(mktemp -d)"
trap 'rm -rf "$HEADERS_DIR"' EXIT
cp ios/Generated/local_arena_ffi.swift ios/Generated/local_arena_ffiFFI.h ios/Generated/local_arena_ffiFFI.modulemap "$HEADERS_DIR/"
# Xcode finds the C module of an xcframework by this name.
cp ios/Generated/local_arena_ffiFFI.modulemap "$HEADERS_DIR/module.modulemap"
rm -rf ios/MineCore.xcframework
xcodebuild -create-xcframework \
  -library target/aarch64-apple-ios/release/liblocal_arena_ffi.a -headers "$HEADERS_DIR" \
  -library target/aarch64-apple-ios-sim/release/liblocal_arena_ffi.a -headers "$HEADERS_DIR" \
  -output ios/MineCore.xcframework

echo ""
echo "Done!"
echo "  Swift bindings: ios/Generated/"
echo "  iOS library: target/aarch64-apple-ios/release/liblocal_arena_ffi.a"
echo "  Simulator library: target/aarch64-apple-ios-sim/release/liblocal_arena_ffi.a"
echo "  xcframework: ios/MineCore.xcframework"

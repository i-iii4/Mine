//! The iOS app against the FFI it calls (SPEC_MOBILE.md;
//! SPEC_COLLECTION_ORDER.md, КП16).
//!
//! The app's Swift sources compile against the Swift bindings committed in
//! `ios/Generated/`, and `scripts/build-ios.sh` builds this very package: a
//! rename of the package once left the script building one that no longer
//! existed, and nothing said so.

use std::path::{Path, PathBuf};
use std::process::Command;

/// The workspace root: the parent of this package.
fn workspace() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("the package lives inside the workspace")
        .to_path_buf()
}

fn read(relative: &str) -> String {
    std::fs::read_to_string(workspace().join(relative))
        .unwrap_or_else(|error| panic!("read {relative}: {error}"))
}

/// The package name `core-ffi/Cargo.toml` gives.
fn package_name() -> String {
    let manifest = read("core-ffi/Cargo.toml");
    manifest
        .lines()
        .skip_while(|line| line.trim() != "[package]")
        .find_map(|line| line.trim().strip_prefix("name = "))
        .map(|name| name.trim_matches('"').to_string())
        .expect("the manifest names its package")
}

#[test]
fn the_ios_build_script_builds_this_package() {
    let name = package_name();
    let script = read("scripts/build-ios.sh");
    for command in [
        format!("cargo build -p {name} --release --target aarch64-apple-ios\n"),
        format!("cargo build -p {name} --release --target aarch64-apple-ios-sim\n"),
        format!("cargo run -p {name} --bin uniffi-bindgen generate"),
    ] {
        assert!(script.contains(&command), "scripts/build-ios.sh lacks `{}`", command.trim());
    }
}

/// The SDK of the iOS simulator, when Xcode has one on this Mac.
fn simulator_sdk() -> Option<String> {
    let output = Command::new("xcrun")
        .args(["--sdk", "iphonesimulator", "--show-sdk-path"])
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[test]
fn the_ios_sources_typecheck_against_the_committed_bindings() {
    if simulator_sdk().is_none() {
        eprintln!("skipped: this Mac has no iOS simulator SDK (full Xcode)");
        return;
    }
    let root = workspace();
    let mut sources: Vec<PathBuf> = std::fs::read_dir(root.join("ios/Mine"))
        .expect("ios/Mine")
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|extension| extension.to_str()) == Some("swift"))
        .collect();
    sources.sort();
    assert!(sources.iter().any(|path| path.ends_with("ios/Mine/VaultViewModel.swift")));
    let cache = tempfile::tempdir().expect("module cache");
    let output = Command::new("xcrun")
        .current_dir(&root)
        .args(["--sdk", "iphonesimulator", "swiftc", "-typecheck"])
        .args(["-target", "arm64-apple-ios17.0-simulator", "-module-name", "Mine"])
        .args(["-Xcc", "-fmodule-map-file=ios/Generated/local_arena_ffiFFI.modulemap"])
        .args(["-I", "ios/Generated"])
        .arg("-module-cache-path")
        .arg(cache.path())
        .arg("ios/Generated/local_arena_ffi.swift")
        .args(&sources)
        .output()
        .expect("run swiftc");
    assert!(
        output.status.success(),
        "the iOS sources do not typecheck:\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

/// The methods `ArenaVault` exports in `core-ffi/src/lib.rs`, the
/// constructor aside.
fn exported_methods() -> Vec<String> {
    let source = read("core-ffi/src/lib.rs");
    source
        .lines()
        .skip_while(|line| !line.starts_with("impl ArenaVault {"))
        .skip(1)
        .take_while(|line| *line != "}")
        .filter_map(|line| line.strip_prefix("    fn "))
        .filter_map(|rest| rest.split('(').next())
        .filter(|name| *name != "open")
        .map(str::to_string)
        .collect()
}

/// The committed C header carries every exported method: the bindings were
/// generated again after the FFI changed (`scripts/build-ios.sh`).
#[test]
fn the_committed_header_carries_every_exported_method() {
    let header = read("ios/Generated/local_arena_ffiFFI.h");
    let methods = exported_methods();
    assert!(methods.iter().any(|name| name == "list_collections"), "{methods:?}");
    for name in methods {
        let symbol = format!("uniffi_local_arena_ffi_fn_method_arenavault_{name}(");
        assert!(header.contains(&symbol), "ios/Generated/local_arena_ffiFFI.h lacks {symbol}");
    }
}

/// The xcframework the app links was assembled from the committed bindings
/// (`scripts/build-ios.sh`): an app built against newer bindings than its
/// library fails to link.
#[test]
fn the_xcframework_carries_the_committed_bindings() {
    for (linked, committed) in [
        ("ios/MineCore.xcframework/ios-arm64/Headers/local_arena_ffi.swift", "ios/Generated/local_arena_ffi.swift"),
        ("ios/MineCore.xcframework/ios-arm64/Headers/local_arena_ffiFFI.h", "ios/Generated/local_arena_ffiFFI.h"),
        ("ios/MineCore.xcframework/ios-arm64-simulator/Headers/local_arena_ffi.swift", "ios/Generated/local_arena_ffi.swift"),
        ("ios/MineCore.xcframework/ios-arm64-simulator/Headers/local_arena_ffiFFI.h", "ios/Generated/local_arena_ffiFFI.h"),
    ] {
        assert_eq!(read(linked), read(committed), "{linked} differs from {committed}");
    }
}

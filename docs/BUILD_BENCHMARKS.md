# Build Performance Benchmarks

Measured locally on Windows (`rustc 1.98.0`, `cargo 1.98.0`, `sccache 0.21.0`, Gradle `9.4.1`) on **2026-12-18**.

## Summary

### Windows / Rust (`prism-windows/src-tauri/`)

Changes applied:
- **Local dev (`%USERPROFILE%\.cargo\config.toml`)**: Enabled `sccache` (`rustc-wrapper`) and Rust's bundled LLVM linker (`rust-lld.exe`) for `x86_64-pc-windows-msvc`.
  - Kept out of the repo-local `.cargo/config.toml` because `-C linker-features=+lld` is still unstable on stable Rust 1.98.0 and user sysroot paths vary per machine.
- **CI (`.github/workflows/release.yml`)**: Added `mozilla-actions/sccache-action@v0.0.9` with `RUSTC_WRAPPER: sccache` and `SCCACHE_GHA_ENABLED: "true"`.

| Scenario | Before (`link.exe`, no `sccache`) | After (`rust-lld`, `sccache`) | Speedup |
| :--- | :---: | :---: | :---: |
| Incremental `main.rs` relink (`cargo build --bin prism_music_player`) | **3.38s** (3,458 ms) | **1.84s** (1,896 ms) | **1.84× faster** (−45%) |
| Incremental `lib.rs` rebuild + link (`cargo build --bin prism_music_player`) | **6.70s** (6,774 ms) | **3.72s** (3,769 ms) | **1.80× faster** (−44%) |
| Full clean `dev` build (`prism_music_player`, fresh target dir) | **2m 17s** (cold cache, 0 hits) | **1m 34s** (warm cache, 303/379 hits = **79.95%**) | **1.46× faster** (−31%) |

> Note: The remaining time on clean `dev` builds is dominated by non-cacheable build scripts (`crate-type = bin`), `proc-macro` crates, and native C builds (e.g. `rusqlite`).

### Android / Gradle (`prism-android/`)

Changes applied in `prism-android/gradle.properties`:
- `org.gradle.parallel=true`
- `org.gradle.caching=true`
- `org.gradle.configuration-cache=true`

| Scenario | Before (default Gradle) | After (parallel + build cache + config cache) | Speedup |
| :--- | :---: | :---: | :---: |
| Warm up-to-date `testDebugUnitTest` (`PrismRegressionTestSuite`) | **11.27s** (11,274 ms) | **1.42s** (1,416 ms, config cache reused) | **7.96× faster** (−87%) |
| Cold daemon / storing config cache (`PrismRegressionTestSuite`) | **52.44s** (cold daemon, 24 executed) | **13.74s** (config cache stored) | — |

## Patch Notes Snippet

> **Faster developer & CI builds**
> - **Desktop (Rust / Tauri)**: Added `sccache` caching to release CI and documented local `rust-lld` + `sccache` setup. Local incremental `main.rs` relinks dropped from **3.38s → 1.84s** (**1.84× faster**), `lib.rs` rebuilds from **6.70s → 3.72s** (**1.80× faster**), and clean `dev` builds with a warm `sccache` hit **79.95%** of Rust crates (**2m 17s → 1m 34s**, **−31%**).
> - **Android (Gradle)**: Enabled parallel execution, build cache, and configuration cache in `gradle.properties`. Warm incremental test/build runs dropped from **11.27s → 1.42s** (**~8× faster**).

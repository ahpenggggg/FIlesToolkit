#!/usr/bin/env bash
# Builds libftimage.so (oxipng + mozjpeg's jpegtran, with the JNI entry points in src/lib.rs) for every ABI the app
# ships, into ../src/main/jniLibs. Needs rustup with the Android targets, cargo-ndk and the NDK:
#   rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
#   cargo install cargo-ndk
set -euo pipefail
cd "$(dirname "$0")"
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-$HOME/Library/Android/sdk/ndk/27.1.12297006}"
# 16 KB pages (Android 15+ devices); API 30 is the app's minSdk.
RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384" \
  cargo ndk -t arm64-v8a -t armeabi-v7a -t x86 -t x86_64 -P 30 -o ../src/main/jniLibs build --release

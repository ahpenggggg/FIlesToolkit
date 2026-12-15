#!/usr/bin/env bash
# Builds x265 (the H.265 / HEVC encoder HandBrake uses) as static libraries for the app's ABIs.
#   modules/compress/android/x265/build.sh <x265 source dir (the one holding source/)> [ndk dir]
# Output: <abi>/lib/libx265.a and <abi>/include/x265.h, x265_config.h next to this script.
# Source used: x265 4.1 release tarball (https://bitbucket.org/multicoreware/x265_git/downloads/x265_4.1.tar.gz).
# x265 is GPL-2.0-or-later: an APK that includes it must be distributed under GPL terms.
set -euo pipefail
ORIG=$(cd "$1" && pwd)/source
# x265 builds its Arm64 .S files with a bare compiler call that leaves out the NDK's --target, so it would
# assemble for the host. Patch a copy of the source to pass the toolchain's target along.
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
cp -R "$ORIG" "$WORK/source"
SRC=$WORK/source
python3 - "$SRC/CMakeLists.txt" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
a = "        list(APPEND ARM_ARGS -DPIC -fPIC)\n"
assert a in s, "x265 CMakeLists changed: update the patch in build.sh"
s = s.replace(a, a + "        if(CMAKE_CXX_COMPILER_TARGET)\n            list(APPEND ARM_ARGS --target=${CMAKE_CXX_COMPILER_TARGET})\n        endif()\n", 1)
open(p, "w").write(s)
PY
NDK=${2:-$HOME/Library/Android/sdk/ndk/27.1.12297006}
OUT=$(cd "$(dirname "$0")" && pwd)
API=30
CMAKE=${CMAKE:-$HOME/Library/Android/sdk/cmake/3.22.1/bin/cmake}
NINJA=$(dirname "$CMAKE")/ninja

build() {
  local abi=$1
  shift
  echo "== $abi"
  local dir
  dir=$(mktemp -d)
  "$CMAKE" -S "$SRC" -B "$dir" -G Ninja -DCMAKE_MAKE_PROGRAM="$NINJA" \
    -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
    -DANDROID_ABI="$abi" -DANDROID_PLATFORM="android-$API" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$dir/install" -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -DENABLE_SHARED=OFF -DENABLE_CLI=OFF -DENABLE_PIC=ON -DENABLE_LIBNUMA=OFF -DHIGH_BIT_DEPTH=OFF \
    "$@" >"$dir/configure.log" 2>&1 || { tail -30 "$dir/configure.log"; exit 1; }
  "$CMAKE" --build "$dir" -j8 >"$dir/build.log" 2>&1 || { grep -m20 -i error "$dir/build.log"; exit 1; }
  "$CMAKE" --install "$dir" >/dev/null
  rm -rf "$OUT/$abi"
  mkdir -p "$OUT/$abi/lib" "$OUT/$abi/include"
  cp "$dir/install/lib/libx265.a" "$OUT/$abi/lib/"
  "$NDK/toolchains/llvm/prebuilt/$(uname -s | tr A-Z a-z)-x86_64/bin/llvm-strip" --strip-debug "$OUT/$abi/lib/libx265.a"
  cp "$dir/install/include/"x265*.h "$OUT/$abi/include/"
  rm -rf "$dir"
}

# Phones: Arm assembly on (Neon; newer instructions are picked at run time).
build arm64-v8a -DENABLE_ASSEMBLY=ON
# 32-bit Arm and the emulator ABIs: plain C (x265's 32-bit Arm and x86 assembly need other assemblers).
build armeabi-v7a -DENABLE_ASSEMBLY=OFF -DCROSS_COMPILE_ARM=ON
build x86 -DENABLE_ASSEMBLY=OFF
build x86_64 -DENABLE_ASSEMBLY=OFF
echo done

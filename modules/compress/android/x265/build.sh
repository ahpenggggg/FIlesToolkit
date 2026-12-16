#!/usr/bin/env bash
# Builds x265 (the H.265 / HEVC encoder HandBrake uses) as static libraries for the app's ABIs, each holding the
# 8-bit and the 10-bit (Main10) encoder.
#   modules/compress/android/x265/build.sh <x265 source dir (the one holding source/)> [ndk dir]
# Output: <abi>/lib/libx265.a and <abi>/include/x265.h, x265_config.h next to this script.
# Source used: x265 4.1 release tarball (https://bitbucket.org/multicoreware/x265_git/downloads/x265_4.1.tar.gz).
# x265 is GPL-2.0-or-later: an APK that includes it must be distributed under GPL terms.
set -euo pipefail
ORIG=$(cd "$1" && pwd)/source
# Three patches, on a copy of the source:
# 1. x265 builds its Arm64 .S files with a bare compiler call that leaves out the NDK's --target, so it would
#    assemble for the host: pass the toolchain's target along.
# 2. Run-time CPU detection is only allowed for "Linux|Darwin|Windows", and the NDK's system name is "Android", so
#    only plain Neon got built. Android is Linux (getauxval), so allow it: the Neon DotProd, I8MM, SVE and SVE2 code
#    is built too and each phone uses the best it has.
# 3. x265's worker threads lower their own priority (nice 10). On phones the scheduler then keeps them on the small
#    cores and never raises the big cores' clock, so encoding ran at a fraction of the phone's speed. Leave the
#    priority alone.
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
cp -R "$ORIG" "$WORK/source"
SRC=$WORK/source
python3 - "$SRC" <<'PY'
import sys
src = sys.argv[1]

def patch(path, old, new):
    p = f"{src}/{path}"
    s = open(p).read()
    assert old in s, f"x265 {path} changed: update the patch in build.sh"
    open(p, "w").write(s.replace(old, new, 1))

a = "        list(APPEND ARM_ARGS -DPIC -fPIC)\n"
patch("CMakeLists.txt", a, a + "        if(CMAKE_CXX_COMPILER_TARGET)\n            list(APPEND ARM_ARGS --target=${CMAKE_CXX_COMPILER_TARGET})\n        endif()\n")
patch("CMakeLists.txt", 'if(NOT CMAKE_SYSTEM_NAME MATCHES "Linux|Darwin|Windows")', 'if(NOT CMAKE_SYSTEM_NAME MATCHES "Linux|Android|Darwin|Windows")')
patch("common/threadpool.cpp", "    __attribute__((unused)) int val = nice(10);\n", "")
PY
NDK=${2:-$HOME/Library/Android/sdk/ndk/27.1.12297006}
OUT=$(cd "$(dirname "$0")" && pwd)
API=30
CMAKE=${CMAKE:-$HOME/Library/Android/sdk/cmake/3.22.1/bin/cmake}
NINJA=$(dirname "$CMAKE")/ninja

TOOLS="$NDK/toolchains/llvm/prebuilt/$(uname -s | tr A-Z a-z)-x86_64/bin"

# Configures and builds one x265 into [dir]: configure <abi> <dir> [cmake options].
configure() {
  local abi=$1 dir=$2
  shift 2
  "$CMAKE" -S "$SRC" -B "$dir" -G Ninja -DCMAKE_MAKE_PROGRAM="$NINJA" \
    -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
    -DANDROID_ABI="$abi" -DANDROID_PLATFORM="android-$API" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$dir/install" -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -DENABLE_SHARED=OFF -DENABLE_CLI=OFF -DENABLE_PIC=ON -DENABLE_LIBNUMA=OFF \
    "$@" >"$dir/configure.log" 2>&1 || { tail -30 "$dir/configure.log"; exit 1; }
  "$CMAKE" --build "$dir" -j8 >"$dir/build.log" 2>&1 || { grep -m20 -i error "$dir/build.log"; exit 1; }
}

# One library per ABI holding both encoders, as x265's multilib build does: 8-bit (SDR) and 10-bit (Main10, for
# HDR), the 10-bit one in its own namespace, reached through x265_api_get(10).
build() {
  local abi=$1
  shift
  echo "== $abi"
  local d10 d8
  d10=$(mktemp -d)
  d8=$(mktemp -d)
  configure "$abi" "$d10" "$@" -DHIGH_BIT_DEPTH=ON -DEXPORT_C_API=OFF
  configure "$abi" "$d8" "$@" -DHIGH_BIT_DEPTH=OFF -DLINKED_10BIT=ON
  "$CMAKE" --install "$d8" >/dev/null
  rm -rf "$OUT/$abi"
  mkdir -p "$OUT/$abi/lib" "$OUT/$abi/include"
  "$TOOLS/llvm-ar" -M <<EOF
CREATE $OUT/$abi/lib/libx265.a
ADDLIB $d8/install/lib/libx265.a
ADDLIB $d10/libx265.a
SAVE
END
EOF
  "$TOOLS/llvm-strip" --strip-debug "$OUT/$abi/lib/libx265.a"
  cp "$d8/install/include/"x265*.h "$OUT/$abi/include/"
  rm -rf "$d10" "$d8"
}

# Phones: Arm assembly on (Neon; newer instructions are picked at run time).
build arm64-v8a -DENABLE_ASSEMBLY=ON
# 32-bit Arm and the emulator ABIs: plain C (x265's 32-bit Arm and x86 assembly need other assemblers).
build armeabi-v7a -DENABLE_ASSEMBLY=OFF -DCROSS_COMPILE_ARM=ON
build x86 -DENABLE_ASSEMBLY=OFF
build x86_64 -DENABLE_ASSEMBLY=OFF
echo done

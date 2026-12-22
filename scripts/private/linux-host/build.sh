#!/usr/bin/env bash
set -euo pipefail
src=${1:?Pass a clean wmww/tawc checkout}
out=${2:?Pass a dedicated JNI output directory}
zig=${ZIG:-zig}
rev=30462e6943727d2d11e4a73044ead165ce9876a0
[[ $(git -C "$src" rev-parse HEAD) == "$rev" && -z $(git -C "$src" status --porcelain -- tawcroot) ]] ||
    { echo "Expected unmodified tawcroot at $rev" >&2; exit 1; }
[[ $("$zig" version) == 0.14.1 ]] || { echo 'Use Zig 0.14.1' >&2; exit 1; }
inc=$("$zig" env | sed -n 's/.*"lib_dir": "\(.*\)",/\1/p')/libc/include
mkdir -p "$out/arm64-v8a"
binary="$out/arm64-v8a/libtawcroot.so"
stage=$(mktemp -d)
trap 'rm -r "$stage"' EXIT
cp -R "$src/tawcroot" "$stage/"
t="$stage/tawcroot"
sed 's/^#if defined(__x86_64__)$/#if defined(__x86_64__) || defined(__aarch64__)/' \
    "$src/tawcroot/src/syscalls_socket.c" > "$t/src/syscalls_socket.c"
"$zig" cc -target aarch64-linux-gnu -O2 -fno-strict-aliasing -fno-stack-protector \
  -fvisibility=hidden -fno-exceptions -fno-asynchronous-unwind-tables -ffreestanding \
  -D_GNU_SOURCE -I"$t/include" -isystem "$inc/aarch64-linux-gnu" -isystem "$inc/generic-glibc" \
  -isystem "$inc/aarch64-linux-any" -isystem "$inc/any-linux-any" -mno-outline-atomics \
  -static -nostdlib -Wl,-z,max-page-size=16384 -Wl,--image-base=0x2000000000 \
  "$t"/src/*.c "$t"/src/arch/aarch64_{stub,loader_jump}.S -o "$binary"
python3 - "$binary" <<'PY'
import struct, sys
data = open(sys.argv[1], 'rb').read()
kind, machine, _, entry, offset = struct.unpack_from('<HHIQQ', data, 16)
size, count = struct.unpack_from('<HH', data, 54)
if (data[:6] != b'\x7fELF\x02\x01' or (kind, machine) != (2, 183)
        or not 0 <= entry - 0x2000000000 <= 1048576
        or any(struct.unpack_from('<I', data, offset + size*i)[0] == 3 for i in range(count))):
    sys.exit('Expected static ARM64 tawcroot at the upstream image base')
PY

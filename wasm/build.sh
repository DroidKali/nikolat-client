#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC="$SCRIPT_DIR/src"
BUILD="$SCRIPT_DIR/build"
OUT="$SCRIPT_DIR/../public/wasm"

mkdir -p "$BUILD" "$OUT"

COMMON_FLAGS=(
    -O2
    -DNOSIMD_BUILD
    -I"$SRC"
    -I"$SRC/crapto1"
    -Wno-unused-function
    -Wno-unused-variable
)

SRCS=(
    "$SRC/crapto1/crypto1.c"
    "$SRC/crapto1/crapto1.c"
    "$SRC/hardnested_bf_core.c"
    "$SRC/hardnested_bitarray_core.c"
    "$SRC/hardnested_bruteforce.c"
    "$SRC/api.c"
)

EMCC_FLAGS=(
    -s MODULARIZE=1
    -s EXPORT_ES6=1
    -s EXPORT_NAME="CryptoModule"
    -s EXPORTED_RUNTIME_METHODS='["ccall","cwrap","getValue","setValue","HEAPU8","HEAPU32"]'
    -s EXPORTED_FUNCTIONS='["_malloc","_free"]'
    -s ALLOW_MEMORY_GROWTH=1
    -s INITIAL_MEMORY=33554432
    -s MAXIMUM_MEMORY=536870912
    -s STACK_SIZE=1048576
    -s NO_EXIT_RUNTIME=1
    -s ENVIRONMENT='web,worker'
    -s FILESYSTEM=0
    --no-entry
)

# 单线程构建：
# 之前用 -pthread，代价是必须提供 SharedArrayBuffer，也就是站点要发
# COOP/COEP 头（需要 crossOriginIsolated）。GitHub Pages 这类静态托管给不了，
# 于是 C 引擎在任何普通部署下都加载失败 —— 接进 UI 也等于没接。
# hardnested 的并行只是加速，去掉后 hardnested_bruteforce.c 走串行分支
# （见那里的 __EMSCRIPTEN_PTHREADS__ 判断），结果一致，只是慢。

echo "=== Building crypto1.wasm (single-threaded, ES module) ==="

emcc "${COMMON_FLAGS[@]}" \
     "${SRCS[@]}" \
     "${EMCC_FLAGS[@]}" \
     -o "$BUILD/crypto1.js"

echo "=== Copying outputs ==="
cp "$BUILD/crypto1.js" "$OUT/"
cp "$BUILD/crypto1.wasm" "$OUT/"
cp "$BUILD/crypto1.worker.js" "$OUT/" 2>/dev/null || true

echo "=== Build complete ==="
ls -lh "$OUT"/crypto1.*

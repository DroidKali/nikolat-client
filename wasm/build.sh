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
    -s PTHREAD_POOL_SIZE='navigator.hardwareConcurrency||4'
    -pthread
    --no-entry
)

echo "=== Building crypto1.wasm (with pthreads) ==="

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

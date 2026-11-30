#ifndef PARITY_H__
#define PARITY_H__

#include <stdint.h>

static inline uint8_t evenparity8(uint8_t x) {
    x ^= x >> 4;
    x ^= x >> 2;
    x ^= x >> 1;
    return x & 1;
}

static inline uint32_t evenparity32(uint32_t x) {
    x ^= x >> 16;
    x ^= x >> 8;
    return evenparity8(x & 0xff);
}

static inline uint8_t oddparity8(uint8_t x) {
    return !evenparity8(x);
}

#define BSWAP_32(x) __builtin_bswap32(x)
#define BSWAP_16(x) __builtin_bswap16(x)

#endif

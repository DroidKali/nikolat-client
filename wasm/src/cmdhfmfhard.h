#ifndef CMDHFMFHARD_H__
#define CMDHFMFHARD_H__

#include <stdint.h>

static inline void hardnested_print_progress(uint32_t nonces, const char *text, float brute_force, int progress) {
    (void)nonces; (void)text; (void)brute_force; (void)progress;
}

static inline void hardnested_print_key_found_progress(uint32_t nonces, const char *keystr) {
    (void)nonces; (void)keystr;
}

#endif

#ifndef UTIL_POSIX_H__
#define UTIL_POSIX_H__

#include <stdint.h>
#include <time.h>

static inline uint64_t msclock(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

#endif

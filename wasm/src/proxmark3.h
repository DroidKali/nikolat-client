#ifndef PROXMARK3_H__
#define PROXMARK3_H__

#ifdef __EMSCRIPTEN__
#include <emscripten/threading.h>
static inline int num_CPUs(void) {
    int n = emscripten_num_logical_cores();
    return n > 0 ? n : 4;
}
#else
#include <unistd.h>
static inline int num_CPUs(void) {
    long n = sysconf(_SC_NPROCESSORS_ONLN);
    return n > 0 ? (int)n : 4;
}
#endif

#endif

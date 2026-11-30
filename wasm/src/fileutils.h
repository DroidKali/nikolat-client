#ifndef FILEUTILS_H__
#define FILEUTILS_H__

#include <stdint.h>

#define RESOURCES_SUBDIR ""
#define PM3_SUCCESS 0
#define PM3_EFILE (-7)

static inline int searchFile(char **path, const char *subdir, const char *name, const char *ext, int verbose) {
    (void)path; (void)subdir; (void)name; (void)ext; (void)verbose;
    return PM3_EFILE;
}

#endif

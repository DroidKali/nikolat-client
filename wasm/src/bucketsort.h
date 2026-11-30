#ifndef BUCKETSORT_H__
#define BUCKETSORT_H__

#include <stdint.h>
#include <string.h>

typedef struct {
    uint32_t *head;
    uint32_t *tail;
} bucket_range_t;

typedef struct {
    bucket_range_t bucket_info[2][256];
    uint32_t numbuckets;
} bucket_info_t;

typedef uint32_t bucket_array_t[2][0x100][0x100];

static inline void bucket_sort_intersect(uint32_t *e_head, uint32_t *e_tail,
                                         uint32_t *o_head, uint32_t *o_tail,
                                         bucket_info_t *bucket_info,
                                         bucket_array_t bucket) {
    uint32_t e_cnt[0x100] = {0};
    uint32_t o_cnt[0x100] = {0};

    for (uint32_t *p = e_head; p <= e_tail; ++p)
        e_cnt[*p >> 24]++;
    for (uint32_t *p = o_head; p <= o_tail; ++p)
        o_cnt[*p >> 24]++;

    // distribute into buckets
    for (uint32_t *p = e_head; p <= e_tail; ++p)
        bucket[0][*p >> 24][--e_cnt[*p >> 24]] = *p;
    for (uint32_t *p = o_head; p <= o_tail; ++p)
        bucket[1][*p >> 24][--o_cnt[*p >> 24]] = *p;

    // recalculate counts
    memset(e_cnt, 0, sizeof(e_cnt));
    memset(o_cnt, 0, sizeof(o_cnt));
    for (uint32_t *p = e_head; p <= e_tail; ++p)
        e_cnt[*p >> 24]++;
    for (uint32_t *p = o_head; p <= o_tail; ++p)
        o_cnt[*p >> 24]++;

    uint32_t nb = 0;
    uint32_t *ep = e_head, *op = o_head;
    for (uint32_t i = 0; i < 0x100; i++) {
        if (e_cnt[i] && o_cnt[i]) {
            memcpy(ep, bucket[0][i], e_cnt[i] * sizeof(uint32_t));
            bucket_info->bucket_info[0][nb].head = ep;
            bucket_info->bucket_info[0][nb].tail = ep + e_cnt[i] - 1;
            ep += e_cnt[i];

            memcpy(op, bucket[1][i], o_cnt[i] * sizeof(uint32_t));
            bucket_info->bucket_info[1][nb].head = op;
            bucket_info->bucket_info[1][nb].tail = op + o_cnt[i] - 1;
            op += o_cnt[i];
            nb++;
        }
    }
    bucket_info->numbuckets = nb;
}

#endif

// Brute-force Hamming distance over 768-bit vectors (12 x u64 per row), called from Bun via bun:ffi.
// keep: per-row mask (1 = candidate); excluded rows get 0xffff and are not counted.
// hist: 770 counters, incremented per distance, so the caller can find the top-K threshold in one pass.
#include <stdint.h>

void trove_hamming768(const uint64_t *restrict data, const uint8_t *restrict keep, uint32_t n,
                      const uint64_t *restrict q, uint16_t *restrict out, uint32_t *restrict hist) {
  for (uint32_t i = 0; i < n; i++) {
    if (!keep[i]) { out[i] = 0xffff; continue; }
    const uint64_t *r = data + (uint64_t)i * 12;
    uint32_t h = 0;
    for (int w = 0; w < 12; w++) h += (uint32_t)__builtin_popcountll(r[w] ^ q[w]);
    out[i] = (uint16_t)h;
    hist[h]++;
  }
}

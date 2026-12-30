#ifndef BLOOD_JS_UTF8_H
#define BLOOD_JS_UTF8_H

#include <stddef.h>
#include <stdint.h>
#include <string.h>

static inline int bj_is_ascii(const uint8_t *data, size_t len) {
    uint64_t high = 0;
    while (len >= sizeof(uint64_t)) {
        uint64_t word;
        memcpy(&word, data, sizeof(word));
        high |= word;
        data += sizeof(word);
        len -= sizeof(word);
    }
    while (len--) high |= *data++;
    return !(high & UINT64_C(0x8080808080808080));
}

// The caller reserves one UTF-16 unit per input byte. Zero asks Node to decode
// the original input, including any malformed sequences, with its own rules.
static inline size_t bj_decode_utf8(const uint8_t *p, size_t len, uint16_t *units) {
    const uint8_t *end = p + len;
    size_t n = 0;
    while (p < end) {
        unsigned c = *p++;
        if (c < 0x80) {
            units[n++] = (uint16_t)c;
            while (end - p >= 16 && bj_is_ascii(p, 16)) {
                for (unsigned i = 0; i < 16; i++) units[n + i] = p[i];
                n += 16;
                p += 16;
            }
        } else if (c < 0xe0) {
            if (c < 0xc2 || p == end || (p[0] & 0xc0) != 0x80) return 0;
            units[n++] = (uint16_t)(((c & 31) << 6) | (p[0] & 63));
            p++;
        } else if (c < 0xf0) {
            if (end - p < 2 || (p[0] & 0xc0) != 0x80 || (p[1] & 0xc0) != 0x80) return 0;
            unsigned cp = ((c & 15) << 12) | ((p[0] & 63) << 6) | (p[1] & 63);
            if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) return 0;
            units[n++] = (uint16_t)cp;
            p += 2;
        } else {
            if (c > 0xf4 || end - p < 3 || (p[0] & 0xc0) != 0x80 ||
                (p[1] & 0xc0) != 0x80 || (p[2] & 0xc0) != 0x80) return 0;
            unsigned cp = ((c & 7) << 18) | ((p[0] & 63) << 12) | ((p[1] & 63) << 6) | (p[2] & 63);
            if (cp < 0x10000 || cp > 0x10ffff) return 0;
            cp -= 0x10000;
            units[n++] = (uint16_t)(0xd800 + (cp >> 10));
            units[n++] = (uint16_t)(0xdc00 + (cp & 1023));
            p += 3;
        }
    }
    return n;
}

#endif

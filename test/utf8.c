#include <assert.h>
#include <string.h>
#include "utf8.h"

int main(void) {
    uint16_t output[64];
    uint8_t ascii[64] = {0};
    for (size_t i = 0; i < sizeof(ascii); i++) {
        ascii[i] = 0x80;
        assert(bj_is_ascii(ascii, i));
        assert(!bj_is_ascii(ascii, i + 1));
        assert(!bj_is_ascii(ascii, sizeof(ascii)));
        ascii[i] = (uint8_t)(0x7f - i);
    }
    assert(bj_is_ascii(ascii, sizeof(ascii)));
    assert(bj_decode_utf8(ascii, sizeof(ascii), output) == sizeof(ascii));
    for (size_t i = 0; i < sizeof(ascii); i++) assert(output[i] == ascii[i]);
    const uint8_t valid[] = {0, 0x7f, 0xc2, 0x80, 0xdf, 0xbf, 0xe0, 0xa0, 0x80, 0xed, 0x9f, 0xbf,
                             0xee, 0x80, 0x80, 0xef, 0xbf, 0xbf, 0xf0, 0x90, 0x80, 0x80, 0xf4, 0x8f, 0xbf, 0xbf};
    const uint16_t expected[] = {0, 0x7f, 0x80, 0x7ff, 0x800, 0xd7ff, 0xe000, 0xffff,
                                 0xd800, 0xdc00, 0xdbff, 0xdfff};
    assert(bj_decode_utf8(valid, sizeof(valid), output) == sizeof(expected) / sizeof(*expected));
    assert(memcmp(output, expected, sizeof(expected)) == 0);

    const char *invalid[] = {
        "\x80", "\xbf", "\xc0\x80", "\xc1\xbf", "\xc2", "\xc2x", "\xe0\x9f\xbf",
        "\xed\xa0\x80", "\xed\xbf\xbf", "\xe1", "\xe1\x80", "\xe1x\x80", "\xe1\x80x",
        "\xf0\x8f\xbf\xbf", "\xf4\x90\x80\x80", "\xf5\x80\x80\x80", "\xff\x80\x80\x80",
        "\xf1", "\xf1\x80", "\xf1\x80\x80", "\xf1x\x80\x80", "\xf1\x80x\x80", "\xf1\x80\x80x",
    };
    for (size_t i = 0; i < sizeof(invalid) / sizeof(*invalid); i++) {
        const uint8_t *p = (const uint8_t *)invalid[i];
        assert(bj_decode_utf8(p, strlen(invalid[i]), output) == 0);
    }
}

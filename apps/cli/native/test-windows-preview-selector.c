#include "windows-preview-selector.h"
#include <assert.h>
#include <string.h>

int main(void)
{
    const unsigned char good[] = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n";
    const wchar_t expected[] = L"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    wchar_t digest[PREVIEW_DIGEST_LENGTH + 1];
    assert(preview_selector(good, sizeof(good) - 1, digest));
    assert(wcscmp(digest, expected) == 0);
    assert(!preview_selector(good, sizeof(good) - 2, digest));
    assert(!preview_selector(good, sizeof(good), digest));
    assert(!preview_selector(good, 0, digest));
    const unsigned char invalid[] = { '/', '\\', ':', '.', 'A', ' ', '\r', '\n', '\0', 0xff };
    for (size_t index = 0; index < sizeof(invalid); ++index) {
        unsigned char bytes[sizeof(good)];
        memcpy(bytes, good, sizeof(good));
        bytes[17] = invalid[index];
        assert(!preview_selector(bytes, sizeof(good) - 1, digest));
        assert(wcscmp(digest, expected) == 0);
    }
    return 0;
}

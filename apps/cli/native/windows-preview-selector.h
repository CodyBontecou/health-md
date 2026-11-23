#ifndef HEALTHMD_WINDOWS_PREVIEW_SELECTOR_H
#define HEALTHMD_WINDOWS_PREVIEW_SELECTOR_H

#include <stddef.h>
#include <wchar.h>

#define PREVIEW_DIGEST_LENGTH 64
#define PREVIEW_SELECTOR_LENGTH (PREVIEW_DIGEST_LENGTH + 1)

/* A selector is exactly one lowercase archive digest followed by LF. */
static int preview_selector(const unsigned char *bytes, size_t size,
                            wchar_t digest[PREVIEW_DIGEST_LENGTH + 1])
{
    if (size != PREVIEW_SELECTOR_LENGTH || bytes[PREVIEW_DIGEST_LENGTH] != '\n')
        return 0;
    for (size_t index = 0; index < PREVIEW_DIGEST_LENGTH; ++index) {
        unsigned char character = bytes[index];
        if ((character < '0' || character > '9') && (character < 'a' || character > 'f'))
            return 0;
    }
    for (size_t index = 0; index < PREVIEW_DIGEST_LENGTH; ++index)
        digest[index] = bytes[index];
    digest[PREVIEW_DIGEST_LENGTH] = L'\0';
    return 1;
}

#endif

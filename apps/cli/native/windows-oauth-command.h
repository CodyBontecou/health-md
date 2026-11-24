#ifndef HEALTHMD_WINDOWS_OAUTH_COMMAND_H
#define HEALTHMD_WINDOWS_OAUTH_COMMAND_H

#include <stddef.h>

/* Build the export variant of windows-oauth-launcher.c with
 * HEALTHMD_EXPORT_RESULT_LAUNCHER defined and windows-export-launcher.rc. */
enum { OAUTH_COMMAND_LIMIT = 32767 };

static int oauth_append(wchar_t *output, size_t capacity, size_t *used,
                        const wchar_t *input, size_t count)
{
    if (*used >= capacity || count >= capacity - *used)
        return 0;
    for (size_t i = 0; i < count; ++i)
        output[(*used)++] = input[i];
    output[*used] = L'\0';
    return 1;
}

#define OAUTH_LITERAL(output, capacity, used, text) \
    oauth_append(output, capacity, used, text, sizeof(text) / sizeof(wchar_t) - 1)

static int oauth_no_arguments(const wchar_t *line)
{
    if (*line == L'\0' || *line == L' ' || *line == L'\t')
        return 0;
    int quoted = 0;
    for (; *line; ++line) {
        if (*line == L'"')
            quoted = !quoted;
        else if (!quoted && (*line == L' ' || *line == L'\t'))
            break;
    }
    while (*line == L' ' || *line == L'\t')
        ++line;
    return !quoted && *line == L'\0';
}

static int oauth_node_command(const wchar_t *module, size_t length,
                              wchar_t *runtime, size_t runtime_capacity,
                              wchar_t *command, size_t command_capacity)
{
#ifdef HEALTHMD_EXPORT_RESULT_LAUNCHER
    const wchar_t suffix[] = L"\\install\\export-launcher.exe";
#else
    const wchar_t suffix[] = L"\\install\\oauth-launcher.exe";
#endif
    const size_t suffix_length = sizeof(suffix) / sizeof(*suffix) - 1;
    if (length <= suffix_length || length >= OAUTH_COMMAND_LIMIT)
        return 0;
    const size_t root = length - suffix_length;
    for (size_t i = 0; i < suffix_length; ++i) {
        if (module[root + i] != suffix[i])
            return 0;
    }

    size_t drive = 0;
    if (root >= 4 && module[0] == L'\\' && module[1] == L'\\'
        && module[2] == L'?' && module[3] == L'\\')
        drive = 4;
    if (root < drive + 3 || module[drive + 1] != L':' || module[drive + 2] != L'\\'
        || !((module[drive] >= L'A' && module[drive] <= L'Z')
            || (module[drive] >= L'a' && module[drive] <= L'z')))
        return 0;

    // The parent supplies a held, explicitly selected local slot. Reject characters
    // that would alter Win32 argument parsing or the runner's filesystem grant.
    for (size_t i = 0; i < root; ++i) {
        wchar_t ch = module[i];
        if (ch < L' ' || ch == L'"' || ch == L',' || ch == L'*')
            return 0;
    }

    size_t program_length = 0;
    size_t used = 0;
    return oauth_append(runtime, runtime_capacity, &program_length, module, root)
        && OAUTH_LITERAL(runtime, runtime_capacity, &program_length, L"\\runtime\\node.exe")
        && OAUTH_LITERAL(command, command_capacity, &used, L"\"")
        && oauth_append(command, command_capacity, &used, runtime, program_length)
        && OAUTH_LITERAL(command, command_capacity, &used, L"\" --permission \"--allow-fs-read=")
        && oauth_append(command, command_capacity, &used, module, root)
#ifdef HEALTHMD_EXPORT_RESULT_LAUNCHER
        && OAUTH_LITERAL(command, command_capacity, &used, L"\\preview\\dist\\*\" -- \"")
        && oauth_append(command, command_capacity, &used, module, root)
        && OAUTH_LITERAL(command, command_capacity, &used,
                         L"\\preview\\dist\\desktop\\internal\\private-export-result-runner.mjs\"");
#else
        && OAUTH_LITERAL(command, command_capacity, &used, L"\\preview\\dist\\*\" --allow-net -- \"")
        && oauth_append(command, command_capacity, &used, module, root)
        && OAUTH_LITERAL(command, command_capacity, &used,
                         L"\\preview\\dist\\desktop\\internal\\private-oauth-http-main.mjs\"");
#endif
}
#endif

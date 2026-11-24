#include <assert.h>
#include <wchar.h>

#include "windows-oauth-command.h"

#ifdef HEALTHMD_EXPORT_RESULT_LAUNCHER
#define TEST_LAUNCHER L"export-launcher.exe"
#define OTHER_LAUNCHER L"oauth-launcher.exe"
#define TEST_NETWORK L""
#define TEST_ENTRY L"private-export-result-runner.mjs"
#else
#define TEST_LAUNCHER L"oauth-launcher.exe"
#define OTHER_LAUNCHER L"export-launcher.exe"
#define TEST_NETWORK L"--allow-net "
#define TEST_ENTRY L"private-oauth-http-main.mjs"
#endif

int main(void)
{
    wchar_t runtime[OAUTH_COMMAND_LIMIT];
    wchar_t command[OAUTH_COMMAND_LIMIT];
    const wchar_t *module = L"\\\\?\\C:\\Preview Lane\\versions\\slot\\install\\" TEST_LAUNCHER L"";
    const wchar_t *node = L"\\\\?\\C:\\Preview Lane\\versions\\slot\\runtime\\node.exe";
    const wchar_t *expected =
        L"\"\\\\?\\C:\\Preview Lane\\versions\\slot\\runtime\\node.exe\" --permission "
        L"\"--allow-fs-read=\\\\?\\C:\\Preview Lane\\versions\\slot\\preview\\dist\\*\" "
        TEST_NETWORK L"-- \"\\\\?\\C:\\Preview Lane\\versions\\slot"
        L"\\preview\\dist\\desktop\\internal\\" TEST_ENTRY L"\"";
    assert(oauth_no_arguments(L"\"C:\\Preview Lane\\" TEST_LAUNCHER L"\""));
    assert(oauth_no_arguments(L"" TEST_LAUNCHER L" \t"));
    assert(!oauth_no_arguments(L"\"" TEST_LAUNCHER L""));
    assert(!oauth_no_arguments(L"" TEST_LAUNCHER L" \"\""));
    assert(!oauth_no_arguments(L"" TEST_LAUNCHER L" --allow-fs-write=*"));
    assert(oauth_node_command(module, wcslen(module), runtime, OAUTH_COMMAND_LIMIT,
                              command, OAUTH_COMMAND_LIMIT));
    assert(wcscmp(node, runtime) == 0);
    assert(wcscmp(expected, command) == 0);
    assert(oauth_node_command(module, wcslen(module), runtime, wcslen(node) + 1,
                              command, wcslen(expected) + 1));
    assert(!oauth_node_command(module, wcslen(module), runtime, wcslen(node),
                               command, OAUTH_COMMAND_LIMIT));
    assert(!oauth_node_command(module, wcslen(module), runtime, OAUTH_COMMAND_LIMIT,
                               command, wcslen(expected)));
    const wchar_t *invalid[] = {
        L"C:\\slot\\install\\" OTHER_LAUNCHER,
        L"C:\\slot\\bin\\healthmd-js-preview.exe",
        L"relative\\install\\" TEST_LAUNCHER L"",
        L"\\\\server\\share\\install\\" TEST_LAUNCHER L"",
        L"\\\\?\\UNC\\server\\share\\install\\" TEST_LAUNCHER L"",
        L"C:\\slot,\\install\\" TEST_LAUNCHER L"",
        L"C:\\slot*\\install\\" TEST_LAUNCHER L"",
        L"C:\\slot\"\\install\\" TEST_LAUNCHER L"",
    };
    for (size_t i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i) {
        assert(!oauth_node_command(invalid[i], wcslen(invalid[i]), runtime, OAUTH_COMMAND_LIMIT,
                                   command, OAUTH_COMMAND_LIMIT));
    }
}

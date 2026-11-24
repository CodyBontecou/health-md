#include <assert.h>
#include <wchar.h>

#include "windows-oauth-command.h"

int main(void)
{
    wchar_t runtime[OAUTH_COMMAND_LIMIT];
    wchar_t command[OAUTH_COMMAND_LIMIT];
    const wchar_t *module = L"\\\\?\\C:\\Preview Lane\\versions\\slot\\install\\oauth-launcher.exe";
    const wchar_t *node = L"\\\\?\\C:\\Preview Lane\\versions\\slot\\runtime\\node.exe";
    const wchar_t *expected =
        L"\"\\\\?\\C:\\Preview Lane\\versions\\slot\\runtime\\node.exe\" --permission "
        L"\"--allow-fs-read=\\\\?\\C:\\Preview Lane\\versions\\slot\\preview\\dist\\*\" "
        L"--allow-net -- \"\\\\?\\C:\\Preview Lane\\versions\\slot"
        L"\\preview\\dist\\desktop\\internal\\private-oauth-http-main.mjs\"";
    assert(oauth_no_arguments(L"\"C:\\Preview Lane\\oauth-launcher.exe\""));
    assert(oauth_no_arguments(L"oauth-launcher.exe \t"));
    assert(!oauth_no_arguments(L"\"oauth-launcher.exe"));
    assert(!oauth_no_arguments(L"oauth-launcher.exe \"\""));
    assert(!oauth_no_arguments(L"oauth-launcher.exe --allow-fs-write=*"));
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
        L"C:\\slot\\bin\\healthmd-js-preview.exe",
        L"relative\\install\\oauth-launcher.exe",
        L"\\\\server\\share\\install\\oauth-launcher.exe",
        L"\\\\?\\UNC\\server\\share\\install\\oauth-launcher.exe",
        L"C:\\slot,\\install\\oauth-launcher.exe",
        L"C:\\slot*\\install\\oauth-launcher.exe",
        L"C:\\slot\"\\install\\oauth-launcher.exe",
    };
    for (size_t i = 0; i < sizeof(invalid) / sizeof(*invalid); ++i) {
        assert(!oauth_node_command(invalid[i], wcslen(invalid[i]), runtime, OAUTH_COMMAND_LIMIT,
                                   command, OAUTH_COMMAND_LIMIT));
    }
}

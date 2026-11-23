/* Launch one private desktop preview role without passing arguments to a shell. */
#define WIN32_LEAN_AND_MEAN
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0a00
#endif
#include <windows.h>
#include <wchar.h>

#define COMMAND_LIMIT 32767

static wchar_t module[COMMAND_LIMIT];
static wchar_t runtime[COMMAND_LIMIT];
static wchar_t command[COMMAND_LIMIT];

static const wchar_t *arguments_after_program(const wchar_t *line)
{
    BOOL quoted = FALSE;
    for (; *line; ++line) {
        if (*line == L'"') {
            quoted = !quoted;
        } else if (!quoted && (*line == L' ' || *line == L'\t')) {
            break;
        }
    }
    return line;
}

static BOOL make_command(void)
{
    DWORD length = GetModuleFileNameW(NULL, module, COMMAND_LIMIT);
    if (!length || length >= COMMAND_LIMIT)
        return FALSE;
    wchar_t *name = wcsrchr(module, L'\\');
    if (!name)
        return FALSE;
    const wchar_t *entry;
    if (_wcsicmp(name + 1, L"healthmd-js-preview.exe") == 0) {
        entry = L"\\preview\\dist\\desktop\\main.js";
    } else if (_wcsicmp(name + 1, L"healthmd-mcp-js-preview.exe") == 0) {
        entry = L"\\preview\\dist\\desktop\\mcp-launcher-main.js";
    } else {
        return FALSE;
    }
    *name = L'\0';
    wchar_t *bin = wcsrchr(module, L'\\');
    if (!bin)
        return FALSE;
    *bin = L'\0';
    const wchar_t *suffix = L"\\runtime\\node.exe";
    const wchar_t *tail = arguments_after_program(GetCommandLineW());
    size_t root = wcslen(module);
    if (2 * root + wcslen(suffix) + wcslen(entry) + wcslen(tail) + 6 > COMMAND_LIMIT)
        return FALSE;
    wcscpy(runtime, module);
    wcscat(runtime, suffix);
    wcscpy(command, L"\"");
    wcscat(command, runtime);
    wcscat(command, L"\" \"");
    wcscat(command, module);
    wcscat(command, entry);
    wcscat(command, L"\"");
    wcscat(command, tail);
    return TRUE;
}

static HANDLE inherit_standard_handle(DWORD number, DWORD access)
{
    HANDLE source = GetStdHandle(number);
    if (!source || source == INVALID_HANDLE_VALUE) {
        SECURITY_ATTRIBUTES security = {sizeof(security), NULL, TRUE};
        return CreateFileW(L"NUL", access, FILE_SHARE_READ | FILE_SHARE_WRITE, &security,
                           OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    }
    HANDLE result;
    HANDLE process = GetCurrentProcess();
    if (!DuplicateHandle(process, source, process, &result, 0, TRUE, DUPLICATE_SAME_ACCESS))
        return INVALID_HANDLE_VALUE;
    return result;
}

static BOOL WINAPI wait_for_child_control(DWORD event)
{
    /* The child shares the console and receives its own control event. */
    return event == CTRL_C_EVENT || event == CTRL_BREAK_EVENT;
}

static HANDLE child_job(void)
{
    HANDLE job = CreateJobObjectW(NULL, NULL);
    if (!job)
        return NULL;
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)))
        return job;
    CloseHandle(job);
    return NULL;
}

static BOOL spawn_node(HANDLE job, PROCESS_INFORMATION *child)
{
    HANDLE handles[] = {
        inherit_standard_handle(STD_INPUT_HANDLE, GENERIC_READ),
        inherit_standard_handle(STD_OUTPUT_HANDLE, GENERIC_WRITE),
        inherit_standard_handle(STD_ERROR_HANDLE, GENERIC_WRITE)
    };
    STARTUPINFOEXW startup = {0};
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = handles[0];
    startup.StartupInfo.hStdOutput = handles[1];
    startup.StartupInfo.hStdError = handles[2];
    SIZE_T size = 0;
    BOOL started = FALSE;
    if (handles[0] != INVALID_HANDLE_VALUE && handles[1] != INVALID_HANDLE_VALUE
        && handles[2] != INVALID_HANDLE_VALUE) {
        InitializeProcThreadAttributeList(NULL, 2, 0, &size);
        startup.lpAttributeList = HeapAlloc(GetProcessHeap(), 0, size);
        if (startup.lpAttributeList && InitializeProcThreadAttributeList(startup.lpAttributeList, 2, 0, &size)) {
            if (UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                                          handles, sizeof(handles), NULL, NULL)
                && UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
                                             &job, sizeof(job), NULL, NULL)) {
                SetConsoleCtrlHandler(wait_for_child_control, TRUE);
                started = CreateProcessW(runtime, command, NULL, NULL, TRUE, EXTENDED_STARTUPINFO_PRESENT,
                                         NULL, NULL, &startup.StartupInfo, child);
            }
            DeleteProcThreadAttributeList(startup.lpAttributeList);
        }
        if (startup.lpAttributeList)
            HeapFree(GetProcessHeap(), 0, startup.lpAttributeList);
    }
    for (size_t index = 0; index < sizeof(handles) / sizeof(*handles); ++index) {
        if (handles[index] != INVALID_HANDLE_VALUE)
            CloseHandle(handles[index]);
    }
    return started;
}

int main(void)
{
    static const wchar_t *const ignored_environment[] = {
        L"NODE_OPTIONS", L"NODE_PATH", L"NODE_V8_COVERAGE", L"NODE_COMPILE_CACHE"
    };
    PROCESS_INFORMATION child = {0};
    HANDLE job = NULL;
    DWORD code = 1;
    if (!make_command())
        goto failed;
    for (size_t index = 0; index < sizeof(ignored_environment) / sizeof(*ignored_environment); ++index) {
        if (!SetEnvironmentVariableW(ignored_environment[index], NULL) && GetLastError() != ERROR_ENVVAR_NOT_FOUND)
            goto failed;
    }
    job = child_job();
    if (job && spawn_node(job, &child)) {
        CloseHandle(child.hThread);
        BOOL exited = WaitForSingleObject(child.hProcess, INFINITE) == WAIT_OBJECT_0
            && GetExitCodeProcess(child.hProcess, &code);
        CloseHandle(child.hProcess);
        if (exited) {
            CloseHandle(job);
            ExitProcess(code);
        }
    }

failed:
    if (job)
        CloseHandle(job);
    {
        static const char message[] = "healthmd: unable to launch the desktop preview\r\n";
        DWORD written;
        WriteFile(GetStdHandle(STD_ERROR_HANDLE), message, sizeof(message) - 1, &written, NULL);
    }
    return 1;
}

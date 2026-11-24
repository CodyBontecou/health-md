/* Fixed private Node launcher. The embedding host must hold the verified slot. */
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0a00
#include <windows.h>

#include "windows-oauth-command.h"

static wchar_t module[OAUTH_COMMAND_LIMIT];
static wchar_t runtime[OAUTH_COMMAND_LIMIT];
static wchar_t command[OAUTH_COMMAND_LIMIT];
static wchar_t system_directory[MAX_PATH];
static wchar_t environment[MAX_PATH + 16] = L"SystemRoot=";
static STARTUPINFOEXW startup;
static PROCESS_INFORMATION child;
static JOBOBJECT_EXTENDED_LIMIT_INFORMATION job_limits;

static HANDLE duplicate_pipe(DWORD kind)
{
    HANDLE source = GetStdHandle(kind);
    HANDLE output;
    HANDLE self = GetCurrentProcess();
    if (GetFileType(source) != FILE_TYPE_PIPE
        || !DuplicateHandle(self, source, self, &output, 0, TRUE, DUPLICATE_SAME_ACCESS))
        return INVALID_HANDLE_VALUE;
    return output;
}

static BOOL add_child_attributes(HANDLE *job, HANDLE *stdio, size_t stdio_size)
{
    static DWORD64 mitigation = PROCESS_CREATION_MITIGATION_POLICY_EXTENSION_POINT_DISABLE_ALWAYS_ON
        | PROCESS_CREATION_MITIGATION_POLICY_BLOCK_NON_MICROSOFT_BINARIES_ALWAYS_ON
        | PROCESS_CREATION_MITIGATION_POLICY_IMAGE_LOAD_NO_REMOTE_ALWAYS_ON
        | PROCESS_CREATION_MITIGATION_POLICY_IMAGE_LOAD_NO_LOW_LABEL_ALWAYS_ON
        | PROCESS_CREATION_MITIGATION_POLICY_IMAGE_LOAD_PREFER_SYSTEM32_ALWAYS_ON;
    static DWORD child_policy = PROCESS_CREATION_CHILD_PROCESS_RESTRICTED;
    return UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                                     stdio, stdio_size, NULL, NULL)
        && UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
                                     job, sizeof(*job), NULL, NULL)
        && UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_MITIGATION_POLICY,
                                     &mitigation, sizeof(mitigation), NULL, NULL)
        && UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY,
                                     &child_policy, sizeof(child_policy), NULL, NULL)
        && CreateProcessW(runtime, command, NULL, NULL, TRUE,
                          EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
                          environment, system_directory, &startup.StartupInfo, &child);
}

static BOOL spawn_node(HANDLE job)
{
    SECURITY_ATTRIBUTES security = {sizeof(security), NULL, TRUE};
    HANDLE stdio[] = {
        duplicate_pipe(STD_INPUT_HANDLE),
        duplicate_pipe(STD_OUTPUT_HANDLE),
        CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &security,
                    OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL),
    };
    BOOL started = FALSE;
    if (stdio[0] != INVALID_HANDLE_VALUE && stdio[1] != INVALID_HANDLE_VALUE
        && stdio[2] != INVALID_HANDLE_VALUE) {
        SIZE_T size = 0;
        InitializeProcThreadAttributeList(NULL, 4, 0, &size);
        startup.lpAttributeList = HeapAlloc(GetProcessHeap(), 0, size);
        if (startup.lpAttributeList
            && InitializeProcThreadAttributeList(startup.lpAttributeList, 4, 0, &size)) {
            startup.StartupInfo.cb = sizeof(startup);
            startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            startup.StartupInfo.hStdInput = stdio[0];
            startup.StartupInfo.hStdOutput = stdio[1];
            startup.StartupInfo.hStdError = stdio[2];
            started = add_child_attributes(&job, stdio, sizeof(stdio));
            DeleteProcThreadAttributeList(startup.lpAttributeList);
        }
        if (startup.lpAttributeList)
            HeapFree(GetProcessHeap(), 0, startup.lpAttributeList);
    }
    for (size_t i = 0; i < sizeof(stdio) / sizeof(*stdio); ++i) {
        if (stdio[i] != INVALID_HANDLE_VALUE)
            CloseHandle(stdio[i]);
    }
    return started;
}

void WINAPI oauth_start(void)
{
    DWORD module_length = GetModuleFileNameW(NULL, module, OAUTH_COMMAND_LIMIT);
    const UINT root_offset = 11; /* SystemRoot= */
    UINT root_length = GetSystemWindowsDirectoryW(environment + root_offset, MAX_PATH);
    UINT system_length = GetSystemDirectoryW(system_directory, MAX_PATH);
    if (!oauth_no_arguments(GetCommandLineW()) || !module_length
        || !root_length || root_length >= MAX_PATH || !system_length || system_length >= MAX_PATH
        || !SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32)
        || !oauth_node_command(module, module_length, runtime, OAUTH_COMMAND_LIMIT,
                              command, OAUTH_COMMAND_LIMIT))
        ExitProcess(1);

    // The second NUL in the static buffer terminates the complete environment block.
    HANDLE job = CreateJobObjectW(NULL, NULL);
    if (!job)
        ExitProcess(1);
    DWORD code = 1;
    job_limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if (SetInformationJobObject(job, JobObjectExtendedLimitInformation, &job_limits, sizeof(job_limits))
        && spawn_node(job)) {
        CloseHandle(child.hThread);
        if (WaitForSingleObject(child.hProcess, INFINITE) != WAIT_OBJECT_0
            || !GetExitCodeProcess(child.hProcess, &code))
            code = 1;
        CloseHandle(child.hProcess);
    }
    CloseHandle(job);
    ExitProcess(code);
}

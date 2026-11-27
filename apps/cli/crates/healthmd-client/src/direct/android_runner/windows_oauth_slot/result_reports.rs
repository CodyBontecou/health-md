use std::sync::atomic::{AtomicUsize, Ordering};

#[doc(hidden)]
pub enum WindowsSettledResultRole {
    Trust,
    Resume,
    Cancellation,
    McpQuery,
    McpQueryPlan,
    DirectQueryOutput,
    DirectQueryHello,
    DirectQueryRequest,
    DirectQueryReply,
    DirectQueryPlan,
    ExportInvocation,
    JobStatus,
    SourceStatus,
}

#[derive(Default)]
pub(super) struct ResultReportSequence {
    mcp_results: AtomicUsize,
    mcp_plans: AtomicUsize,
    direct_wire: AtomicUsize,
}

impl ResultReportSequence {
    pub(super) fn filename(&self, role: WindowsSettledResultRole, pid: u32) -> String {
        use WindowsSettledResultRole as Role;

        let (stem, ordinal) = match role {
            Role::Trust => ("trust", None),
            Role::Resume => ("resume", None),
            Role::Cancellation => ("cancel", None),
            Role::McpQuery => ("mcp-query", next_after_first(&self.mcp_results)),
            Role::McpQueryPlan => ("mcp-query-plan", next_after_first(&self.mcp_plans)),
            Role::DirectQueryHello => ("direct-query-hello", Some(self.next_wire())),
            Role::DirectQueryRequest => ("direct-query-request", Some(self.next_wire())),
            Role::DirectQueryReply => ("direct-query-reply", Some(self.next_wire())),
            Role::DirectQueryOutput => ("direct-query-output", None),
            Role::DirectQueryPlan => ("direct-query-plan", None),
            Role::ExportInvocation => ("export-invocation", None),
            Role::JobStatus => ("job-status", None),
            Role::SourceStatus => ("source-status", None),
        };
        match ordinal {
            Some(ordinal) => format!("{stem}-{pid}-{ordinal}.txt"),
            None => format!("{stem}-{pid}.txt"),
        }
    }

    fn next_wire(&self) -> usize {
        self.direct_wire.fetch_add(1, Ordering::Relaxed)
    }
}

// Preserve the first MCP filename while allowing subsequent results in the same
// process to be recorded independently.
fn next_after_first(counter: &AtomicUsize) -> Option<usize> {
    let ordinal = counter.fetch_add(1, Ordering::Relaxed);
    (ordinal != 0).then_some(ordinal)
}

#[cfg(test)]
mod tests {
    use super::{ResultReportSequence, WindowsSettledResultRole as Role};

    #[test]
    fn mixed_query_reports_preserve_first_names_and_number_later_outcomes() {
        let sequence = ResultReportSequence::default();
        for (role, name) in [
            (Role::McpQueryPlan, "mcp-query-plan-42.txt"),
            (Role::DirectQueryHello, "direct-query-hello-42-0.txt"),
            (Role::DirectQueryRequest, "direct-query-request-42-1.txt"),
            (Role::DirectQueryReply, "direct-query-reply-42-2.txt"),
            (Role::McpQuery, "mcp-query-42.txt"),
            (Role::McpQueryPlan, "mcp-query-plan-42-1.txt"),
            (Role::McpQueryPlan, "mcp-query-plan-42-2.txt"),
            (Role::DirectQueryHello, "direct-query-hello-42-3.txt"),
            (Role::McpQuery, "mcp-query-42-1.txt"),
            (Role::McpQuery, "mcp-query-42-2.txt"),
            (Role::Trust, "trust-42.txt"),
            (Role::Resume, "resume-42.txt"),
            (Role::Cancellation, "cancel-42.txt"),
            (Role::DirectQueryOutput, "direct-query-output-42.txt"),
            (Role::DirectQueryPlan, "direct-query-plan-42.txt"),
            (Role::ExportInvocation, "export-invocation-42.txt"),
            (Role::JobStatus, "job-status-42.txt"),
            (Role::SourceStatus, "source-status-42.txt"),
        ] {
            assert_eq!(sequence.filename(role, 42), name);
        }
    }
}

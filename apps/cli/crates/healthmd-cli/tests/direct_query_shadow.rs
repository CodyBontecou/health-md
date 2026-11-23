#![cfg(all(unix, feature = "private-direct-query-shadow"))]

use std::{
    path::Path,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

use healthmd_cli::query_shadow::{QueryComparison, execute_with_query_comparison};
use healthmd_client::direct::PrivateAgentDataRunner;
use healthmd_operations::{
    BackendCapabilities, BackendError, CallContext, HealthDataBackend, QueryDetailLevel,
    QueryPageRequest,
};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

const TOOL: &str = "healthmd_sleep_sessions";

#[derive(Default)]
struct SyntheticBackend {
    requests: Mutex<Vec<QueryPageRequest>>,
    calls: AtomicUsize,
    last_page: usize,
    fail_at: Option<usize>,
    cancel_at: Option<usize>,
}

#[async_trait::async_trait]
impl HealthDataBackend for SyntheticBackend {
    fn capabilities(&self) -> BackendCapabilities {
        unreachable!("only the query page port is eligible")
    }

    async fn readiness(&self, _: &CallContext) -> Result<Value, BackendError> {
        unreachable!("no readiness reads")
    }

    async fn doctor(&self, _: &CallContext) -> Result<Value, BackendError> {
        unreachable!("no doctor reads")
    }

    async fn query_page(
        &self,
        context: &CallContext,
        request: QueryPageRequest,
    ) -> Result<Value, BackendError> {
        let page = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
        self.requests.lock().unwrap().push(request);
        if self.fail_at == Some(page) {
            return Err(BackendError::new("synthetic_failure", "Synthetic refusal."));
        }
        if self.cancel_at == Some(page) {
            context.cancellation.cancel();
        }
        let next = (page < self.last_page).then(|| format!("opaque-{page}"));
        Ok(json!({ "items":[{"synthetic":page}], "next_cursor":next }))
    }
}

fn argv(arguments: &Value) -> Vec<String> {
    [
        "--json".to_owned(),
        "--port=0".to_owned(),
        "query".to_owned(),
        TOOL.to_owned(),
        format!("--arguments={arguments}"),
    ]
    .into()
}

#[tokio::test]
#[ignore = "requires an explicitly sealed synthetic preview bundle"]
async fn sealed_query_comparison_replays_native_pages_without_a_second_fetch() {
    let root = std::env::var_os("HEALTHMD_TEST_QUERY_BUNDLE").expect("sealed synthetic preview");
    let digest =
        std::env::var("HEALTHMD_TEST_QUERY_MANIFEST_DIGEST").expect("synthetic manifest pin");
    let runner = PrivateAgentDataRunner::from_installed_bundle(Path::new(&root), &digest).unwrap();
    assert!(
        PrivateAgentDataRunner::from_installed_bundle(Path::new(&root), &"0".repeat(64)).is_err()
    );

    let args = json!({ "dates":{"type":"all_available"}, "all_pages":true });
    let cases = [
        (QueryComparison::Match, 2, None, None, args.clone()),
        (
            QueryComparison::Mismatch,
            2,
            None,
            None,
            json!({ "dates":{"type":"all_available"}, "all_pages":false }),
        ),
        (QueryComparison::Skipped, 2, Some(2), None, args.clone()),
        (QueryComparison::Skipped, 2, None, Some(2), args.clone()),
        (QueryComparison::Skipped, 65, None, None, args.clone()),
    ];
    for (expected, pages, fail_at, cancel_at, supplied_args) in cases {
        let native = Arc::new(SyntheticBackend {
            last_page: pages,
            fail_at,
            cancel_at,
            ..Default::default()
        });
        let (result, comparison) = execute_with_query_comparison(
            native.clone(),
            &runner,
            &argv(&supplied_args),
            TOOL,
            &args,
            CancellationToken::new(),
        )
        .await;
        assert_eq!(comparison, expected);
        assert_eq!(native.calls.load(Ordering::SeqCst), pages);
        let requests = native.requests.lock().unwrap();
        assert_eq!(requests.len(), pages);
        for (index, request) in requests.iter().enumerate() {
            assert_eq!(request.detail_level, QueryDetailLevel::Lossless);
            assert_eq!(
                request.query["page"]["cursor"],
                if index == 0 {
                    Value::Null
                } else {
                    Value::String(format!("opaque-{index}"))
                }
            );
        }
        if fail_at.is_some() {
            assert!(result.is_err());
        } else {
            let result = result.unwrap();
            assert_eq!(result["receipt"]["page_count"], pages);
            assert_eq!(result["receipt"]["traversal_complete"], true);
        }
    }
}

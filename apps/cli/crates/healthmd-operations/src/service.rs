use std::{borrow::Cow, collections::HashSet, sync::Arc};

use serde_json::{Value, json};

use crate::{
    BackendError, CallContext, HealthDataBackend, OperationLimits, QueryPageRequest,
    SurfaceProfile, registry::QueryInvocation,
};

/// Shared application service used by CLI and MCP adapters.
pub struct HealthOperations {
    backend: Arc<dyn HealthDataBackend>,
    profile: SurfaceProfile,
    limits: OperationLimits,
}

/// Native-validated pages and traversal limits, before result assembly.
#[doc(hidden)]
pub struct QueryTraversal {
    pages: Vec<Value>,
    all_pages: bool,
    traversal_complete: bool,
    continuation_cursor: Option<String>,
    limit_reason: Option<&'static str>,
}

impl QueryTraversal {
    /// The complete pages of a successful explicit traversal, in native order.
    pub fn complete_pages(&self) -> Option<&[Value]> {
        (self.all_pages && self.traversal_complete).then_some(&self.pages)
    }

    /// Assemble the native outcome without fetching any pages again.
    pub fn into_outcome(self) -> Result<Value, BackendError> {
        let Self {
            pages,
            all_pages,
            traversal_complete,
            continuation_cursor,
            limit_reason,
        } = self;
        if all_pages {
            let item_count: usize = pages
                .iter()
                .filter_map(|page| page.get("items").and_then(Value::as_array))
                .map(Vec::len)
                .sum();
            let packet_fact_count: usize = pages
                .iter()
                .filter_map(|page| page.pointer("/packet/facts").and_then(Value::as_array))
                .map(Vec::len)
                .sum();
            Ok(json!({
                "schema": "healthmd.mcp_query_pages",
                "schema_version": 1,
                "pages": pages,
                "receipt": {
                    "page_count": pages.len(),
                    "item_count": item_count,
                    "packet_fact_count": packet_fact_count,
                    "traversal_complete": traversal_complete,
                    "next_cursor": continuation_cursor,
                    "limit_reason": limit_reason
                }
            }))
        } else {
            pages.into_iter().next().ok_or_else(|| {
                BackendError::new(
                    "healthmd_protocol_error",
                    "The Health.md source returned no query page.",
                )
            })
        }
    }
}

impl HealthOperations {
    pub fn new(backend: Arc<dyn HealthDataBackend>, profile: SurfaceProfile) -> Self {
        Self {
            backend,
            profile,
            limits: OperationLimits::default(),
        }
    }

    #[must_use]
    pub fn with_limits(mut self, limits: OperationLimits) -> Self {
        self.limits = limits;
        self
    }

    pub const fn profile(&self) -> SurfaceProfile {
        self.profile
    }

    pub const fn limits(&self) -> OperationLimits {
        self.limits
    }

    pub fn backend(&self) -> &Arc<dyn HealthDataBackend> {
        &self.backend
    }

    pub fn list_operations(&self) -> Vec<Value> {
        crate::registry::list(self.profile)
    }

    pub fn operation_exists(&self, name: &str) -> bool {
        self.list_operations()
            .iter()
            .any(|operation| operation.get("name").and_then(Value::as_str) == Some(name))
    }

    /// Execute an already-normalized query operation with bounded cursor traversal.
    ///
    /// # Errors
    ///
    /// Returns a stable backend error when the source rejects a page, emits a cursor cycle, or the
    /// aggregate response exceeds its transport-neutral bound.
    #[allow(clippy::too_many_lines)]
    pub async fn query(
        &self,
        context: &CallContext,
        invocation: QueryInvocation,
    ) -> Result<Value, BackendError> {
        self.query_traversal(context, invocation)
            .await?
            .into_outcome()
    }

    #[doc(hidden)]
    pub async fn query_traversal(
        &self,
        context: &CallContext,
        invocation: QueryInvocation,
    ) -> Result<QueryTraversal, BackendError> {
        self.start_query(context, invocation).finish().await
    }

    /// Retain native progress while a private client requests each cursor.
    #[doc(hidden)]
    pub fn start_query<'a>(
        &'a self,
        context: &'a CallContext,
        invocation: QueryInvocation,
    ) -> QueryExecution<'a> {
        let mut seen = HashSet::new();
        if let Some(cursor) = invocation
            .query
            .pointer("/page/cursor")
            .and_then(Value::as_str)
        {
            seen.insert(cursor.to_owned());
        }
        QueryExecution {
            operations: self,
            context,
            invocation,
            pages: Vec::new(),
            seen,
            bytes: 0,
            state: TraversalState::Reading,
        }
    }
}

enum TraversalState {
    Reading,
    Complete,
    Limited(&'static str),
    Failed(BackendError),
}

/// One authorized query and its retained pages. Every native request advances this state once.
#[doc(hidden)]
pub struct QueryExecution<'a> {
    operations: &'a HealthOperations,
    context: &'a CallContext,
    invocation: QueryInvocation,
    pages: Vec<Value>,
    seen: HashSet<String>,
    bytes: usize,
    state: TraversalState,
}

/// Native accounting for a finished all-pages invocation, without assembling the response.
#[doc(hidden)]
pub struct SettledQueryPages<'a> {
    pub pages: &'a [Value],
    pub limit_reason: Option<&'static str>,
    pub next_cursor: Option<&'a str>,
}

impl QueryExecution<'_> {
    pub fn all_pages(&self) -> bool {
        self.invocation.all_pages
    }

    pub fn pending_query(&self) -> Option<&Value> {
        matches!(self.state, TraversalState::Reading).then_some(&self.invocation.query)
    }

    pub fn settled_pages(&self) -> Option<SettledQueryPages<'_>> {
        if !self.invocation.all_pages {
            return None;
        }
        let limit_reason = match self.state {
            TraversalState::Complete => None,
            TraversalState::Limited(reason) => Some(reason),
            _ => return None,
        };
        Some(SettledQueryPages {
            pages: &self.pages,
            limit_reason,
            next_cursor: limit_reason.and_then(|_| self.cursor()),
        })
    }

    /// Fetch the next native page only if the private request equals the authorized query.
    /// A page beyond the aggregate byte budget is returned to the private comparator only.
    pub async fn read_page(&mut self, requested: &[u8]) -> Option<Cow<'_, Value>> {
        let pending = self.pending_query()?;
        if serde_json::to_vec(pending).ok()?.as_slice() != requested {
            return None;
        }
        let before = self.pages.len();
        let excluded = self.advance().await;
        if matches!(self.state, TraversalState::Failed(_)) {
            return None;
        }
        if let Some(page) = excluded {
            return Some(Cow::Owned(page));
        }
        self.pages.get(before).map(Cow::Borrowed)
    }

    /// Continue from the last native page and assemble a native fallback.
    pub async fn finish(mut self) -> Result<QueryTraversal, BackendError> {
        while matches!(self.state, TraversalState::Reading) {
            let _ = self.advance().await;
        }
        let limit_reason = match self.state {
            TraversalState::Complete => None,
            TraversalState::Limited(reason) => Some(reason),
            TraversalState::Failed(error) => return Err(error),
            TraversalState::Reading => unreachable!(),
        };
        let continuation_cursor = limit_reason.and_then(|_| self.cursor()).map(str::to_owned);
        Ok(QueryTraversal {
            pages: self.pages,
            all_pages: self.invocation.all_pages,
            traversal_complete: limit_reason.is_none(),
            continuation_cursor,
            limit_reason,
        })
    }

    fn cursor(&self) -> Option<&str> {
        self.invocation
            .query
            .pointer("/page/cursor")
            .and_then(Value::as_str)
    }

    async fn advance(&mut self) -> Option<Value> {
        if self.invocation.all_pages
            && self.pages.len() >= self.operations.limits.maximum_traversal_pages
        {
            self.state = TraversalState::Limited("maximum_pages");
            return None;
        }
        let result = self
            .operations
            .backend
            .query_page(
                self.context,
                QueryPageRequest {
                    query: self.invocation.query.clone(),
                    detail_level: self.invocation.detail_level,
                },
            )
            .await;
        let response = match result {
            Ok(response) => response,
            Err(error) => {
                self.state = TraversalState::Failed(error);
                return None;
            }
        };
        let Ok(encoded) = serde_json::to_vec(&response) else {
            self.state = TraversalState::Failed(BackendError::new(
                "healthmd_encoding_failed",
                "The Health.md response could not be encoded.",
            ));
            return None;
        };
        let budget = self
            .operations
            .limits
            .maximum_traversal_bytes
            .saturating_sub(16_384);
        if self.bytes.saturating_add(encoded.len()) > budget {
            if !self.invocation.all_pages || self.pages.is_empty() {
                self.state = TraversalState::Failed(BackendError::new(
                    "healthmd_response_too_large",
                    "The response exceeded the bounded MCP aggregate limit.",
                ));
                return None;
            }
            self.state = TraversalState::Limited("maximum_aggregate_bytes");
            return Some(response);
        }
        self.bytes += encoded.len();
        let cursor = response
            .get("next_cursor")
            .and_then(Value::as_str)
            .map(str::to_owned);
        self.pages.push(response);
        match cursor {
            Some(cursor) if self.invocation.all_pages => {
                if self.seen.insert(cursor.clone()) {
                    self.invocation.query["page"]["cursor"] = Value::String(cursor);
                    if self.pages.len() >= self.operations.limits.maximum_traversal_pages {
                        self.state = TraversalState::Limited("maximum_pages");
                    }
                } else {
                    self.state = TraversalState::Failed(BackendError::new(
                        "healthmd_protocol_error",
                        "The Health.md source returned an invalid pagination cursor cycle.",
                    ));
                }
            }
            _ => self.state = TraversalState::Complete,
        }
        None
    }
}

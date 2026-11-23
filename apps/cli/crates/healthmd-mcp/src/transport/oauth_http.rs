use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    Json, Router,
    body::Body,
    extract::State,
    http::{Method, Request, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse as _, Response},
    routing::get,
};
use secrecy::SecretString;
use serde_json::{Value, json};
use tokio::sync::{Mutex, Semaphore};
use tokio_util::sync::CancellationToken;

use crate::{
    HealthMdApplication,
    auth::{
        AccessTokenVerifier, AuthorizationErrorKind, OAuthPrincipal, OAuthResourceServerConfig,
    },
};

use super::streamable_http::{
    HttpServerError, HttpServerOptions, effective_allowed_hosts, mcp_router,
    request_host_and_origin_allowed,
};

const MAXIMUM_SESSION_OWNERS: usize = 4_096;
const MAXIMUM_CONCURRENT_AUTHORIZED_REQUESTS: usize = 64;
const SESSION_OWNER_TTL: Duration = Duration::from_secs(600);

#[derive(Clone)]
struct AuthorizationState {
    configuration: Arc<OAuthResourceServerConfig>,
    verifier: Arc<dyn AccessTokenVerifier>,
    owners: Arc<SessionOwnerStore>,
    admission: Arc<Semaphore>,
    allowed_hosts: Arc<Vec<String>>,
    allowed_origins: Arc<Vec<String>>,
    discovery_observer: Option<Arc<OAuthDiscoveryObserver>>,
}

#[doc(hidden)]
pub type OAuthDiscoveryObserver = dyn for<'a> Fn(OAuthDiscoveryObservation<'a>) + Send + Sync;

/// A completed native response projection, before request-specific CORS headers.
#[doc(hidden)]
pub struct OAuthDiscoveryObservation<'a> {
    pub action: &'static str,
    pub status: u16,
    pub headers: BTreeMap<&'static str, &'a str>,
    pub body: &'a Value,
}

impl AuthorizationState {
    fn observe(&self, action: &'static str, response: &Response, body: &Value) {
        let Some(observe) = self.discovery_observer.as_deref() else {
            return;
        };
        let headers = [
            "access-control-allow-origin",
            "cache-control",
            "content-type",
            "www-authenticate",
        ]
        .into_iter()
        .filter_map(|name| {
            let value = response.headers().get(name)?;
            Some((name, std::str::from_utf8(value.as_bytes()).ok()?))
        })
        .collect();
        observe(OAuthDiscoveryObservation {
            action,
            status: response.status().as_u16(),
            headers,
            body,
        });
    }
}

#[derive(Default)]
struct SessionOwnerStore {
    entries: Mutex<HashMap<String, SessionOwner>>,
}

struct SessionOwner {
    binding: PrincipalBinding,
    last_seen: Instant,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct PrincipalBinding {
    subject: String,
    tenant: Option<String>,
    issuer: String,
    audience: String,
}

impl From<&OAuthPrincipal> for PrincipalBinding {
    fn from(principal: &OAuthPrincipal) -> Self {
        Self {
            subject: principal.subject.clone(),
            tenant: principal.tenant.clone(),
            issuer: principal.issuer.clone(),
            audience: principal.audience.clone(),
        }
    }
}

impl SessionOwnerStore {
    async fn bind(&self, session_id: &str, principal: &OAuthPrincipal) -> bool {
        let mut entries = self.entries.lock().await;
        let now = Instant::now();
        entries.retain(|_, owner| now.duration_since(owner.last_seen) <= SESSION_OWNER_TTL);
        let binding = PrincipalBinding::from(principal);
        if let Some(owner) = entries.get_mut(session_id) {
            if owner.binding != binding {
                return false;
            }
            owner.last_seen = now;
            return true;
        }
        if entries.len() >= MAXIMUM_SESSION_OWNERS {
            return false;
        }
        entries.insert(
            session_id.to_owned(),
            SessionOwner {
                binding,
                last_seen: now,
            },
        );
        true
    }

    async fn verify(&self, session_id: &str, principal: &OAuthPrincipal) -> bool {
        let mut entries = self.entries.lock().await;
        let now = Instant::now();
        let Some(owner) = entries.get_mut(session_id) else {
            return false;
        };
        if now.duration_since(owner.last_seen) > SESSION_OWNER_TTL
            || owner.binding != PrincipalBinding::from(principal)
        {
            return false;
        }
        owner.last_seen = now;
        true
    }

    async fn delete(&self, session_id: &str) {
        self.entries.lock().await.remove(session_id);
    }
}

/// Build an OAuth-protected Streamable HTTP resource-server router.
///
/// # Errors
///
/// Returns an error when the host allowlist or listener policy is unsafe.
pub fn router(
    application: Arc<HealthMdApplication>,
    options: &HttpServerOptions,
    oauth: OAuthResourceServerConfig,
    verifier: Arc<dyn AccessTokenVerifier>,
    cancellation: CancellationToken,
) -> Result<Router, HttpServerError> {
    router_inner(application, options, oauth, verifier, cancellation, None)
}

fn router_inner(
    application: Arc<HealthMdApplication>,
    options: &HttpServerOptions,
    oauth: OAuthResourceServerConfig,
    verifier: Arc<dyn AccessTokenVerifier>,
    cancellation: CancellationToken,
    discovery_observer: Option<Arc<OAuthDiscoveryObserver>>,
) -> Result<Router, HttpServerError> {
    if !options.bind.ip().is_loopback() {
        return Err(HttpServerError::NonLoopbackBind);
    }
    if options.allowed_hosts.is_empty() {
        return Err(HttpServerError::AllowedHostsRequired);
    }
    let mcp = mcp_router(application, None, cancellation);

    let state = Arc::new(AuthorizationState {
        configuration: Arc::new(oauth),
        verifier,
        owners: Arc::new(SessionOwnerStore::default()),
        admission: Arc::new(Semaphore::new(MAXIMUM_CONCURRENT_AUTHORIZED_REQUESTS)),
        allowed_hosts: Arc::new(effective_allowed_hosts(options)),
        allowed_origins: Arc::new(options.allowed_origins.clone()),
        discovery_observer,
    });
    let metadata_path = state.configuration.protected_resource_metadata_path();
    let protected = mcp.layer(middleware::from_fn_with_state(
        Arc::clone(&state),
        authorize,
    ));
    let mut public = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route(&metadata_path, get(protected_resource_metadata));
    if metadata_path != "/.well-known/oauth-protected-resource" {
        public = public.route(
            "/.well-known/oauth-protected-resource",
            get(protected_resource_metadata),
        );
    }
    Ok(public.with_state(state).merge(protected))
}

/// Serve OAuth-protected MCP until shutdown.
///
/// # Errors
///
/// Returns an error for unsafe configuration or listener/server I/O failure.
pub async fn serve(
    application: Arc<HealthMdApplication>,
    options: HttpServerOptions,
    oauth: OAuthResourceServerConfig,
    verifier: Arc<dyn AccessTokenVerifier>,
) -> Result<(), HttpServerError> {
    serve_inner(application, options, oauth, verifier, None).await
}

/// Serve through the native router with a read-only discovery response observer.
///
/// # Errors
///
/// Returns an error for unsafe configuration or listener/server I/O failure.
#[doc(hidden)]
pub async fn serve_with_discovery_observer(
    application: Arc<HealthMdApplication>,
    options: HttpServerOptions,
    oauth: OAuthResourceServerConfig,
    verifier: Arc<dyn AccessTokenVerifier>,
    observe: Arc<OAuthDiscoveryObserver>,
) -> Result<(), HttpServerError> {
    serve_inner(application, options, oauth, verifier, Some(observe)).await
}

async fn serve_inner(
    application: Arc<HealthMdApplication>,
    options: HttpServerOptions,
    oauth: OAuthResourceServerConfig,
    verifier: Arc<dyn AccessTokenVerifier>,
    discovery_observer: Option<Arc<OAuthDiscoveryObserver>>,
) -> Result<(), HttpServerError> {
    let cancellation = CancellationToken::new();
    let application_router = router_inner(
        application,
        &options,
        oauth,
        verifier,
        cancellation.clone(),
        discovery_observer,
    )?;
    let listener = tokio::net::TcpListener::bind(options.bind).await?;
    axum::serve(listener, application_router)
        .with_graceful_shutdown(async move {
            let _ = tokio::signal::ctrl_c().await;
            cancellation.cancel();
        })
        .await?;
    Ok(())
}

async fn protected_resource_metadata(State(state): State<Arc<AuthorizationState>>) -> Response {
    let body = state.configuration.metadata();
    let mut response = Json(&body).into_response();
    response.headers_mut().insert(
        header::ACCESS_CONTROL_ALLOW_ORIGIN,
        header::HeaderValue::from_static("*"),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    state.observe("metadata", &response, &body);
    response
}

async fn authorize(
    State(state): State<Arc<AuthorizationState>>,
    request: Request<Body>,
    next: Next,
) -> Response {
    let cors_origin = request
        .headers()
        .get(header::ORIGIN)
        .cloned()
        .filter(|_| request_origin_allowed(&request, &state));
    let admission = Arc::clone(&state.admission).try_acquire_owned();
    let mut response = match admission {
        Ok(_permit) => authorize_request(&state, request, next).await,
        Err(_) => Refusal::VerificationUnavailable.respond(&state),
    };
    if let Some(origin) = cors_origin {
        apply_cors_headers(&mut response, origin);
    }
    response
}

#[allow(clippy::too_many_lines)]
async fn authorize_request(
    state: &AuthorizationState,
    mut request: Request<Body>,
    next: Next,
) -> Response {
    if !request_origin_allowed(&request, state) {
        return Refusal::OriginForbidden.respond(state);
    }
    if request.method() == Method::OPTIONS {
        return cors_preflight_response(&request);
    }
    let Some(token) = bearer_token(request.headers()) else {
        return Refusal::MissingToken.respond(state);
    };
    let principal = match state.verifier.verify(SecretString::from(token)).await {
        Ok(principal) => principal,
        Err(error) if error.kind == AuthorizationErrorKind::InvalidToken => {
            return Refusal::InvalidToken.respond(state);
        }
        Err(_) => return Refusal::VerificationUnavailable.respond(state),
    };
    if principal.audience != state.configuration.resource.as_str() {
        return Refusal::InvalidToken.respond(state);
    }
    if let Some(owner_subject) = &state.configuration.owner_subject {
        if &principal.subject != owner_subject {
            return Refusal::OwnerMismatch.respond(state);
        }
    }
    if !state
        .configuration
        .required_scopes
        .iter()
        .all(|scope| principal.scopes.contains(scope))
    {
        return Refusal::ScopeMissing.respond(state);
    }
    let request_session = request
        .headers()
        .get("mcp-session-id")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    if let Some(session_id) = &request_session {
        if !state.owners.verify(session_id, &principal).await {
            return Refusal::SessionDenied.respond(state);
        }
    }
    request.headers_mut().remove(header::AUTHORIZATION);
    request.extensions_mut().insert(principal.caller_identity());
    let delete_session = request.method() == Method::DELETE;
    let mut response = next.run(request).await;
    if response.status().is_success() {
        if let Some(session_id) = response
            .headers()
            .get("mcp-session-id")
            .and_then(|value| value.to_str().ok())
        {
            if !state.owners.bind(session_id, &principal).await {
                return Refusal::VerificationUnavailable.respond(state);
            }
        }
    }
    if delete_session && response.status().is_success() {
        if let Some(session_id) = request_session {
            state.owners.delete(&session_id).await;
        }
    }
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response
}

fn cors_preflight_response(request: &Request<Body>) -> Response {
    let method_allowed = request
        .headers()
        .get("access-control-request-method")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|method| matches!(method.trim(), "GET" | "POST" | "PUT" | "DELETE"));
    let headers_allowed = request
        .headers()
        .get("access-control-request-headers")
        .and_then(|value| value.to_str().ok())
        .is_none_or(|headers| {
            headers.split(',').all(|name| {
                matches!(
                    name.trim().to_ascii_lowercase().as_str(),
                    "authorization" | "content-type" | "mcp-protocol-version" | "mcp-session-id"
                )
            })
        });
    if !method_allowed || !headers_allowed {
        return empty_authorization_response(StatusCode::FORBIDDEN);
    }
    Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            "GET, POST, PUT, DELETE, OPTIONS",
        )
        .header(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            "authorization, content-type, mcp-protocol-version, mcp-session-id",
        )
        .header(header::ACCESS_CONTROL_MAX_AGE, "600")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::empty())
        .expect("valid CORS preflight response")
}

fn apply_cors_headers(response: &mut Response, origin: header::HeaderValue) {
    response
        .headers_mut()
        .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    response.headers_mut().insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        header::HeaderValue::from_static("mcp-session-id, www-authenticate"),
    );
    response
        .headers_mut()
        .insert(header::VARY, header::HeaderValue::from_static("Origin"));
}

fn empty_authorization_response(status: StatusCode) -> Response {
    Response::builder()
        .status(status)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::empty())
        .expect("valid authorization response")
}

fn request_origin_allowed(request: &Request<Body>, state: &AuthorizationState) -> bool {
    request_host_and_origin_allowed(request, &state.allowed_hosts, &state.allowed_origins)
}

fn bearer_token(headers: &header::HeaderMap) -> Option<String> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer")
        || token.is_empty()
        || token.trim() != token
        || token.contains(char::is_whitespace)
    {
        return None;
    }
    Some(token.to_owned())
}

enum Refusal {
    OriginForbidden,
    MissingToken,
    InvalidToken,
    OwnerMismatch,
    ScopeMissing,
    SessionDenied,
    VerificationUnavailable,
}

impl Refusal {
    fn respond(self, state: &AuthorizationState) -> Response {
        const AUTHENTICATION_REQUIRED: &str = "Authentication is required.";
        let (action, status, error, description) = match self {
            Self::OriginForbidden => ("origin_forbidden", StatusCode::FORBIDDEN, None, None),
            Self::MissingToken => (
                "missing_token",
                StatusCode::UNAUTHORIZED,
                None,
                Some(AUTHENTICATION_REQUIRED),
            ),
            Self::InvalidToken => (
                "invalid_token",
                StatusCode::UNAUTHORIZED,
                Some("invalid_token"),
                Some(AUTHENTICATION_REQUIRED),
            ),
            Self::OwnerMismatch => (
                "owner_mismatch",
                StatusCode::FORBIDDEN,
                Some("invalid_token"),
                Some("The account is not this server's owner."),
            ),
            Self::ScopeMissing => (
                "scope_missing",
                StatusCode::FORBIDDEN,
                Some("insufficient_scope"),
                Some("The access token lacks a required scope."),
            ),
            Self::SessionDenied => (
                "session_denied",
                StatusCode::FORBIDDEN,
                Some("invalid_token"),
                Some("The MCP session belongs to another authorization grant."),
            ),
            Self::VerificationUnavailable => (
                "verification_unavailable",
                StatusCode::SERVICE_UNAVAILABLE,
                None,
                None,
            ),
        };
        let (code, message) = match status {
            StatusCode::UNAUTHORIZED => ("unauthorized", AUTHENTICATION_REQUIRED),
            StatusCode::SERVICE_UNAVAILABLE => (
                "authorization_unavailable",
                "Token verification is temporarily unavailable.",
            ),
            _ => (
                "forbidden",
                "The authorization grant cannot access this MCP request.",
            ),
        };
        let body = json!({ "error": code, "message": message });
        let mut response = (status, Json(&body)).into_response();
        if status != StatusCode::SERVICE_UNAVAILABLE {
            let challenge = state.configuration.challenge(error, description);
            if let Ok(value) = challenge.parse() {
                response
                    .headers_mut()
                    .insert(header::WWW_AUTHENTICATE, value);
            }
        }
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static("no-store"),
        );
        state.observe(action, &response, &body);
        response
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use async_trait::async_trait;
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use secrecy::ExposeSecret as _;
    use serde_json::{Value, json};
    use tower::ServiceExt as _;
    use url::Url;

    use super::*;
    use crate::{
        BackendCapabilities, BackendError, CallContext, HealthDataBackend, QueryPageRequest,
        SurfaceProfile,
        auth::{AuthorizationError, OAuthPrincipal},
    };

    struct FixtureBackend;

    #[async_trait]
    impl HealthDataBackend for FixtureBackend {
        fn capabilities(&self) -> BackendCapabilities {
            BackendCapabilities {
                source_kind: "fixture".to_owned(),
                transport: "fixture".to_owned(),
                supports_queries: true,
                supports_local_file_exports: false,
                requires_foreground_source: false,
                instructions: "Use the fixture.".to_owned(),
            }
        }

        async fn readiness(&self, context: &CallContext) -> Result<Value, BackendError> {
            Ok(json!({
                "ready": true,
                "authorized": context.caller.mode == crate::CallerMode::OAuth,
                "export_authorized": context.caller.has_scope("healthmd:export")
            }))
        }

        async fn doctor(&self, context: &CallContext) -> Result<Value, BackendError> {
            self.readiness(context).await
        }

        async fn query_page(
            &self,
            _context: &CallContext,
            _request: QueryPageRequest,
        ) -> Result<Value, BackendError> {
            Ok(
                json!({"schema":"healthmd.query_response","schema_version":1,"items":[],"next_cursor":null}),
            )
        }
    }

    struct FixtureVerifier;

    #[async_trait]
    impl AccessTokenVerifier for FixtureVerifier {
        async fn verify(&self, token: SecretString) -> Result<OAuthPrincipal, AuthorizationError> {
            let token = token.expose_secret();
            let (subject, scopes) = match token {
                "owner" => ("owner", BTreeSet::from(["healthmd:read".to_owned()])),
                "owner-export" => (
                    "owner",
                    BTreeSet::from(["healthmd:export".to_owned(), "healthmd:read".to_owned()]),
                ),
                "other" => ("other", BTreeSet::from(["healthmd:read".to_owned()])),
                "unscoped" => ("owner", BTreeSet::new()),
                _ => return Err(AuthorizationError::invalid_token()),
            };
            Ok(OAuthPrincipal {
                subject: subject.to_owned(),
                tenant: None,
                issuer: "https://auth.example.com".to_owned(),
                audience: "https://mcp.example.com/mcp".to_owned(),
                scopes,
            })
        }
    }

    #[test]
    fn oauth_listener_requires_loopback_even_with_a_public_resource_url() {
        let application = Arc::new(HealthMdApplication::new(
            Arc::new(FixtureBackend),
            SurfaceProfile::RemoteReadOnly,
        ));
        let options = HttpServerOptions {
            bind: "0.0.0.0:8787".parse().unwrap(),
            allowed_hosts: vec!["mcp.example.com".to_owned()],
            ..HttpServerOptions::default()
        };
        let oauth = OAuthResourceServerConfig::new(
            Url::parse("https://mcp.example.com/mcp").unwrap(),
            vec![Url::parse("https://auth.example.com").unwrap()],
            ["healthmd:read"],
        )
        .unwrap();
        assert!(matches!(
            router(
                application,
                &options,
                oauth,
                Arc::new(FixtureVerifier),
                CancellationToken::new(),
            ),
            Err(HttpServerError::NonLoopbackBind)
        ));
    }

    fn fixture_router() -> Router {
        let application = Arc::new(HealthMdApplication::new(
            Arc::new(FixtureBackend),
            SurfaceProfile::RemoteReadOnly,
        ));
        let options = HttpServerOptions {
            allowed_hosts: vec!["mcp.example.com".to_owned()],
            allowed_origins: vec!["https://app.example.com".to_owned()],
            ..HttpServerOptions::default()
        };
        let oauth = OAuthResourceServerConfig::new(
            Url::parse("https://mcp.example.com/mcp").unwrap(),
            vec![Url::parse("https://auth.example.com").unwrap()],
            ["healthmd:read"],
        )
        .unwrap()
        .with_owner_subject("owner");
        router(
            application,
            &options,
            oauth,
            Arc::new(FixtureVerifier),
            CancellationToken::new(),
        )
        .unwrap()
    }

    fn post(body: &str, token: Option<&str>) -> Request<Body> {
        let mut request = Request::builder()
            .method("POST")
            .uri("/mcp")
            .header("host", "mcp.example.com")
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .body(Body::from(body.to_owned()))
            .unwrap();
        if let Some(token) = token {
            request.headers_mut().insert(
                header::AUTHORIZATION,
                format!("Bearer {token}").parse().unwrap(),
            );
        }
        request
    }

    #[tokio::test]
    async fn metadata_is_public_and_missing_tokens_receive_a_discovery_challenge() {
        let application_router = fixture_router();
        let metadata = Request::builder()
            .uri("/.well-known/oauth-protected-resource/mcp")
            .header("host", "mcp.example.com")
            .body(Body::empty())
            .unwrap();
        let response = application_router.clone().oneshot(metadata).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 16_384).await.unwrap();
        let metadata: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(metadata["resource"], "https://mcp.example.com/mcp");

        let response = application_router
            .oneshot(post(
                r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}"#,
                None,
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        let challenge = response
            .headers()
            .get(header::WWW_AUTHENTICATE)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(challenge.contains("oauth-protected-resource/mcp"));
        assert!(challenge.contains("scope=\"healthmd:read\""));
    }

    #[tokio::test]
    async fn allowlisted_browser_origins_receive_preflight_and_actual_cors_headers() {
        let application_router = fixture_router();
        let preflight = Request::builder()
            .method(Method::OPTIONS)
            .uri("/mcp")
            .header("host", "mcp.example.com")
            .header(header::ORIGIN, "https://app.example.com")
            .header("access-control-request-method", "POST")
            .header(
                "access-control-request-headers",
                "authorization, content-type, mcp-session-id, mcp-protocol-version",
            )
            .body(Body::empty())
            .unwrap();
        let response = application_router.clone().oneshot(preflight).await.unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            response.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN),
            Some(&header::HeaderValue::from_static("https://app.example.com"))
        );
        assert!(
            response
                .headers()
                .contains_key(header::ACCESS_CONTROL_ALLOW_HEADERS)
        );

        let mut unauthorized = post(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{}}}"#,
            None,
        );
        unauthorized
            .headers_mut()
            .insert(header::ORIGIN, "https://app.example.com".parse().unwrap());
        let response = application_router.oneshot(unauthorized).await.unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            response.headers().get(header::ACCESS_CONTROL_ALLOW_ORIGIN),
            Some(&header::HeaderValue::from_static("https://app.example.com"))
        );
        assert!(
            response
                .headers()
                .contains_key(header::ACCESS_CONTROL_EXPOSE_HEADERS)
        );
    }

    #[tokio::test]
    async fn every_tool_call_uses_the_current_tokens_scopes() {
        let application_router = fixture_router();
        let response = application_router
            .clone()
            .oneshot(post(
                r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{}}}"#,
                Some("owner-export"),
            ))
            .await
            .unwrap();
        let session = response.headers()["mcp-session-id"].clone();
        let mut status = post(
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"healthmd_status","arguments":{}}}"#,
            Some("owner"),
        );
        status.headers_mut().insert("mcp-session-id", session);
        status
            .headers_mut()
            .insert("mcp-protocol-version", "2025-11-25".parse().unwrap());
        let response = application_router.oneshot(status).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 65_536).await.unwrap();
        let body = String::from_utf8_lossy(&body);
        assert!(body.contains("export_authorized\\\":false"));
        assert!(!body.contains("export_authorized\\\":true"));
    }

    #[tokio::test]
    async fn sessions_are_bound_to_the_authorized_owner_and_scope() {
        let application_router = fixture_router();
        let initialize = post(
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}"#,
            Some("owner"),
        );
        let response = application_router
            .clone()
            .oneshot(initialize)
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let session = response
            .headers()
            .get("mcp-session-id")
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();

        let mut list = post(
            r#"{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}"#,
            Some("owner"),
        );
        list.headers_mut()
            .insert("mcp-session-id", session.parse().unwrap());
        list.headers_mut()
            .insert("mcp-protocol-version", "2025-11-25".parse().unwrap());
        let response = application_router.clone().oneshot(list).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);

        let mut status = post(
            r#"{"jsonrpc":"2.0","id":21,"method":"tools/call","params":{"name":"healthmd_status","arguments":{}}}"#,
            Some("owner"),
        );
        status
            .headers_mut()
            .insert("mcp-session-id", session.parse().unwrap());
        status
            .headers_mut()
            .insert("mcp-protocol-version", "2025-11-25".parse().unwrap());
        let response = application_router.clone().oneshot(status).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = to_bytes(response.into_body(), 65_536).await.unwrap();
        assert!(String::from_utf8_lossy(&body).contains("authorized\\\":true"));

        let mut stolen = post(
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/list","params":{}}"#,
            Some("other"),
        );
        stolen
            .headers_mut()
            .insert("mcp-session-id", session.parse().unwrap());
        stolen
            .headers_mut()
            .insert("mcp-protocol-version", "2025-11-25".parse().unwrap());
        let response = application_router.clone().oneshot(stolen).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);

        let response = application_router
            .oneshot(post(
                r#"{"jsonrpc":"2.0","id":4,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}"#,
                Some("unscoped"),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
}

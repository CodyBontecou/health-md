//! Private, stdin/stdout-only migration diagnostic; all domain behavior is production core code.

use std::{
    cell::Cell,
    io::{self, Read, Write},
};

use base64::{Engine as _, engine::general_purpose::STANDARD};
use healthmd_core::{
    CoreError,
    render::{RenderError, RenderSession},
    semantic::SemanticSession,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const MAX_REQUEST_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    steps: Vec<Step>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    op: Operation,
    #[serde(default)]
    json: Option<String>,
    #[serde(default)]
    cancelled: bool,
    /// Private diagnostic only: first probe is 1; this index and later return true.
    /// Zero also cancels the first probe. Absent preserves legacy cancelled-only bytes.
    #[serde(default)]
    cancel_after_probe: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Operation {
    SemanticOpen,
    SemanticBatch,
    RenderOpen,
    RenderBatch,
    RenderFinish,
    JsonRoundtrip,
}

#[derive(Serialize)]
struct Error {
    code: &'static str,
    message: String,
}

#[derive(Serialize)]
#[serde(untagged)]
enum StepResult {
    Opened {
        ok: bool,
    },
    Bytes {
        ok: bool,
        bytes_base64: String,
        byte_count: u64,
        sha256: String,
    },
    Failed {
        ok: bool,
        error: Error,
    },
}

fn diagnostic(code: &'static str, message: &'static str) -> StepResult {
    StepResult::Failed {
        ok: false,
        error: Error {
            code,
            message: message.to_owned(),
        },
    }
}

impl From<CoreError> for StepResult {
    fn from(error: CoreError) -> Self {
        Self::Failed {
            ok: false,
            error: Error {
                code: error.code(),
                message: error.to_string(),
            },
        }
    }
}
impl From<RenderError> for StepResult {
    fn from(error: RenderError) -> Self {
        Self::Failed {
            ok: false,
            error: Error {
                code: error.code(),
                message: error.to_string(),
            },
        }
    }
}

fn bytes_result(bytes: &[u8]) -> StepResult {
    StepResult::Bytes {
        ok: true,
        bytes_base64: STANDARD.encode(bytes),
        byte_count: u64::try_from(bytes.len()).expect("bounded bytes fit u64"),
        sha256: format!("{:x}", Sha256::digest(bytes)),
    }
}

#[derive(Default)]
struct Oracle {
    semantic: Option<SemanticSession>,
    // Only bytes returned successfully by this oracle's semantic session can reach render_open.
    semantic_result: Option<Vec<u8>>,
    render: Option<RenderSession>,
}

fn cancellation_probe(step: &Step) -> impl Fn() -> bool + '_ {
    let probes = Cell::new(0u64);
    move || {
        let current = probes.get().saturating_add(1);
        probes.set(current);
        step.cancelled
            || step
                .cancel_after_probe
                .is_some_and(|threshold| current >= u64::from(threshold))
    }
}

impl Oracle {
    fn step(&mut self, step: &Step) -> StepResult {
        if !matches!(step.op, Operation::RenderFinish) && step.json.is_none() {
            return diagnostic("oracle_json_required", "oracle step requires JSON bytes");
        }
        let json = step.json.as_deref().unwrap_or_default().as_bytes();
        // Open APIs have no cancellation probe; cancelled is passed only to production APIs
        // accepting that probe. No synthetic domain cancellation is invented here.
        match step.op {
            Operation::SemanticOpen => match SemanticSession::from_json(json) {
                Ok(session) => {
                    self.semantic = Some(session);
                    self.semantic_result = None;
                    self.render = None;
                    StepResult::Opened { ok: true }
                }
                Err(error) => error.into(),
            },
            Operation::SemanticBatch => {
                let Some(session) = self.semantic.as_mut() else {
                    return diagnostic("oracle_state_invalid", "oracle session is unavailable");
                };
                match session.process_batch(json, cancellation_probe(step)) {
                    Ok(bytes) => {
                        let result = bytes_result(&bytes);
                        self.semantic_result = Some(bytes);
                        result
                    }
                    Err(error) => error.into(),
                }
            }
            Operation::RenderOpen => {
                let semantic = self.semantic_result.as_deref().unwrap_or_default();
                match RenderSession::from_json(json, semantic) {
                    Ok(session) => {
                        self.render = Some(session);
                        StepResult::Opened { ok: true }
                    }
                    Err(error) => error.into(),
                }
            }
            Operation::RenderBatch => {
                let Some(session) = self.render.as_mut() else {
                    return diagnostic("oracle_state_invalid", "oracle session is unavailable");
                };
                match session.process_batch(json, cancellation_probe(step)) {
                    Ok(receipt) => match serde_json::to_vec(&receipt) {
                        Ok(bytes) => bytes_result(&bytes),
                        Err(_) => {
                            diagnostic("oracle_serialization_failed", "oracle serialization failed")
                        }
                    },
                    Err(error) => error.into(),
                }
            }
            Operation::RenderFinish => {
                let Some(session) = self.render.as_mut() else {
                    return diagnostic("oracle_state_invalid", "oracle session is unavailable");
                };
                match session.finish(cancellation_probe(step)) {
                    Ok(plan) => match serde_json::to_vec(&plan) {
                        Ok(bytes) => bytes_result(&bytes),
                        Err(_) => {
                            diagnostic("oracle_serialization_failed", "oracle serialization failed")
                        }
                    },
                    Err(error) => error.into(),
                }
            }
            Operation::JsonRoundtrip => {
                if json.len() > 2 * 1024 * 1024 {
                    return diagnostic(
                        "oracle_json_too_large",
                        "oracle JSON exceeds the size limit",
                    );
                }
                let Ok(value) = serde_json::from_slice::<serde_json::Value>(json) else {
                    return diagnostic("oracle_invalid_json", "oracle JSON is invalid");
                };
                match serde_json::to_vec(&value) {
                    Ok(bytes) => bytes_result(&bytes),
                    Err(_) => {
                        diagnostic("oracle_serialization_failed", "oracle serialization failed")
                    }
                }
            }
        }
    }
}

fn run(input: impl Read, mut output: impl Write) -> io::Result<()> {
    let mut bytes = Vec::new();
    input.take(MAX_REQUEST_BYTES + 1).read_to_end(&mut bytes)?;
    let request = if u64::try_from(bytes.len()).unwrap_or(u64::MAX) > MAX_REQUEST_BYTES {
        None
    } else {
        serde_json::from_slice::<Request>(&bytes).ok()
    };
    let Some(request) = request else {
        serde_json::to_writer(
            &mut output,
            &diagnostic("invalid_request", "daily shadow oracle request is invalid"),
        )?;
        return output.flush();
    };
    let mut oracle = Oracle::default();
    output.write_all(b"{\"results\":[")?;
    for (index, step) in request.steps.iter().enumerate() {
        if index > 0 {
            output.write_all(b",")?;
        }
        serde_json::to_writer(&mut output, &oracle.step(step))?;
    }
    output.write_all(b"]}")?;
    output.flush()
}

fn main() -> io::Result<()> {
    run(io::stdin().lock(), io::stdout().lock())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostic_schedule_is_one_based_and_resets_for_each_step() {
        let step: Step =
            serde_json::from_str(r#"{"op":"render_finish","cancel_after_probe":3}"#).unwrap();
        let probe = cancellation_probe(&step);
        assert!(!probe());
        assert!(!probe());
        assert!(probe());
        assert!(probe());
        let reset = cancellation_probe(&step);
        assert!(!reset());
        let legacy: Step = serde_json::from_str(r#"{"op":"render_finish"}"#).unwrap();
        let legacy_probe = cancellation_probe(&legacy);
        assert!(!legacy_probe());
        assert!(!legacy_probe());
        for json in [
            r#"{"op":"render_finish","cancel_after_probe":0}"#,
            r#"{"op":"render_finish","cancelled":true,"cancel_after_probe":9}"#,
        ] {
            let immediate: Step = serde_json::from_str(json).unwrap();
            assert!(cancellation_probe(&immediate)());
        }
        for json in [
            r#"{"op":"render_finish","cancel_after_probe":-1}"#,
            r#"{"op":"render_finish","cancel_after_probe":4294967296}"#,
        ] {
            assert!(serde_json::from_str::<Step>(json).is_err());
        }
    }

    #[test]
    fn strict_private_grammar_never_echoes_rejected_input() {
        for input in [
            r#"{"steps":[],"private":"rejected"}"#,
            r#"{"steps":[{"op":"semantic_open","json":"private","extra":1}]}"#,
            r#"{"steps":[{"op":"unknown"}]}"#,
            r#"{"steps":[],"steps":[]}"#,
        ] {
            let mut output = Vec::new();
            run(input.as_bytes(), &mut output).unwrap();
            assert_eq!(
                String::from_utf8(output).unwrap(),
                r#"{"ok":false,"error":{"code":"invalid_request","message":"daily shadow oracle request is invalid"}}"#
            );
        }
    }

    #[test]
    fn invalid_oracle_state_and_json_are_distinct_from_domain_errors() {
        let mut oracle = Oracle::default();
        let missing: Step = serde_json::from_str(r#"{"op":"semantic_batch","json":"{}"}"#).unwrap();
        let no_json: Step = serde_json::from_str(r#"{"op":"semantic_open"}"#).unwrap();
        assert!(matches!(
            oracle.step(&missing),
            StepResult::Failed {
                error: Error {
                    code: "oracle_state_invalid",
                    ..
                },
                ..
            }
        ));
        assert!(matches!(
            oracle.step(&no_json),
            StepResult::Failed {
                error: Error {
                    code: "oracle_json_required",
                    ..
                },
                ..
            }
        ));
        let malformed: Step =
            serde_json::from_str(r#"{"op":"semantic_open","json":"private"}"#).unwrap();
        assert!(matches!(
            oracle.step(&malformed),
            StepResult::Failed {
                error: Error {
                    code: "invalid_semantic_config",
                    ..
                },
                ..
            }
        ));
    }
}

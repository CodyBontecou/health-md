//! Derive migration Unicode tables exclusively through the public, Cargo.lock-pinned crates.
//! Only closed CLI modes and stdin/stdout; no files, network, native SDK or credentials.

use std::collections::BTreeSet;
use std::io::{self, Read, Write};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::{
    canonical_combining_class, compose, decompose_canonical, decompose_compatible,
};

#[derive(Serialize)]
struct Tables {
    schema: &'static str,
    format_version: u32,
    normalization_crate: &'static str,
    normalization_unicode_version: (u8, u8, u8),
    casefold_crate: &'static str,
    casefold_unicode_version: (u64, u64, u64),
    normalization_policy: &'static str,
    fold_policy: &'static str,
    hangul_policy: &'static str,
    semantic_result_core_api_version: u32,
    chrono_tz_crate: &'static str,
    iana_tzdb_version: &'static str,
    accepted_time_zone_labels: Vec<&'static str>,
    limits: std::collections::BTreeMap<&'static str, u64>,
    compatibility_decompositions: Vec<(u32, Vec<u32>)>,
    combining_classes: Vec<(u32, u8)>,
    canonical_compositions: BTreeSet<(u32, u32, u32)>,
    full_non_turkic_casefolds: Vec<(u32, Vec<u32>)>,
}

fn core_limits() -> std::collections::BTreeMap<&'static str, u64> {
    [
        (
            "semantic_config_bytes",
            healthmd_core::semantic::MAX_CONFIG_BYTES,
        ),
        (
            "semantic_batch_bytes",
            healthmd_core::semantic::MAX_BATCH_BYTES,
        ),
        (
            "semantic_batch_records",
            healthmd_core::semantic::MAX_BATCH_RECORDS,
        ),
        (
            "semantic_record_bytes",
            healthmd_core::semantic::MAX_RECORD_BYTES,
        ),
        (
            "semantic_selection_ids",
            healthmd_core::semantic::MAX_SELECTION_IDS,
        ),
        (
            "semantic_session_records",
            healthmd_core::semantic::MAX_SESSION_RECORDS,
        ),
        (
            "semantic_session_bytes",
            healthmd_core::semantic::MAX_SESSION_BYTES,
        ),
        (
            "semantic_session_owner_dates",
            healthmd_core::semantic::MAX_OWNER_DATES,
        ),
        (
            "semantic_extensions_per_record",
            healthmd_core::semantic::MAX_EXTENSIONS_PER_RECORD,
        ),
        (
            "semantic_extension_token_bytes",
            healthmd_core::semantic::MAX_EXTENSION_TOKEN_BYTES,
        ),
        (
            "render_config_bytes",
            healthmd_core::render::MAX_RENDER_CONFIG_BYTES,
        ),
        (
            "render_semantic_result_bytes",
            healthmd_core::render::MAX_SEMANTIC_RESULT_BYTES,
        ),
        (
            "render_batch_bytes",
            healthmd_core::render::MAX_RENDER_BATCH_BYTES,
        ),
        (
            "render_batch_facts",
            healthmd_core::render::MAX_RENDER_FACTS_PER_BATCH,
        ),
        (
            "render_batch_dates",
            healthmd_core::render::MAX_RENDER_BATCH_DATES,
        ),
        (
            "render_session_dates",
            healthmd_core::render::MAX_RENDER_DATES,
        ),
        ("render_artifacts", healthmd_core::render::MAX_ARTIFACTS),
        (
            "render_artifact_bytes",
            healthmd_core::render::MAX_ARTIFACT_BYTES,
        ),
        (
            "render_total_inline_bytes",
            healthmd_core::render::MAX_INLINE_OUTPUT_BYTES,
        ),
    ]
    .into_iter()
    .map(|(key, value)| (key, u64::try_from(value).expect("core limits fit u64")))
    .collect()
}

fn tables() -> Tables {
    let mut tables = Tables {
        schema: "healthmd.migration_unicode_tables",
        format_version: 1,
        normalization_crate: "unicode-normalization/0.1.25",
        normalization_unicode_version: unicode_normalization::UNICODE_VERSION,
        casefold_crate: "unicode-casefold/0.2.0",
        casefold_unicode_version: unicode_casefold::UNICODE_VERSION,
        normalization_policy: "NFKC/full_non_turkic_casefold/NFKC for render artifact paths only",
        fold_policy: "Variant::Full/Locale::NonTurkic via UnicodeCaseFold::case_fold",
        hangul_policy: "Explicit public-API-derived decompositions and composition pairs, including Hangul; no ambient ICU",
        semantic_result_core_api_version: healthmd_core::SEMANTIC_RESULT_CORE_API_VERSION,
        chrono_tz_crate: "chrono-tz/0.10.4",
        iana_tzdb_version: chrono_tz::IANA_TZDB_VERSION,
        accepted_time_zone_labels: chrono_tz::TZ_VARIANTS
            .iter()
            .map(|zone| zone.name())
            .collect(),
        limits: core_limits(),
        compatibility_decompositions: Vec::new(),
        combining_classes: Vec::new(),
        canonical_compositions: BTreeSet::new(),
        full_non_turkic_casefolds: Vec::new(),
    };
    tables.accepted_time_zone_labels.sort_unstable();
    for value in 0..=0x10_ffff {
        let Some(character) = char::from_u32(value) else {
            continue;
        };
        let mut decomposition = Vec::new();
        decompose_compatible(character, |value| decomposition.push(u32::from(value)));
        if decomposition.as_slice() != [value] {
            tables
                .compatibility_decompositions
                .push((value, decomposition));
        }
        let class = canonical_combining_class(character);
        if class != 0 {
            tables.combining_classes.push((value, class));
        }

        let mut canonical = Vec::new();
        decompose_canonical(character, |value| canonical.push(value));
        let mut starter = None;
        let mut last_class = 0;
        for current in canonical {
            let class = canonical_combining_class(current);
            let composition = starter
                .filter(|_| last_class == 0 || last_class < class)
                .and_then(|previous| {
                    compose(previous, current).map(|composite| (previous, composite))
                });
            if let Some((previous, composite)) = composition {
                tables.canonical_compositions.insert((
                    u32::from(previous),
                    u32::from(current),
                    u32::from(composite),
                ));
                starter = Some(composite);
                continue;
            }
            if class == 0 {
                starter = Some(current);
            }
            last_class = class;
        }
        let folded = std::iter::once(character)
            .case_fold()
            .map(u32::from)
            .collect::<Vec<_>>();
        if folded.as_slice() != [value] {
            tables.full_non_turkic_casefolds.push((value, folded));
        }
    }
    tables
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KeyRequest {
    strings: Vec<String>,
}

#[derive(Serialize)]
struct KeyResponse {
    keys: Vec<String>,
}

#[derive(Serialize)]
struct DiagnosticError {
    code: &'static str,
    message: &'static str,
}

#[derive(Serialize)]
struct Diagnostic {
    ok: bool,
    error: DiagnosticError,
}

fn diagnostic(code: &'static str, message: &'static str) -> Diagnostic {
    Diagnostic {
        ok: false,
        error: DiagnosticError { code, message },
    }
}

fn normalization_key(value: &str) -> String {
    value.nfkc().case_fold().nfkc().collect()
}

fn key_response(input: impl Read, mut output: impl Write) -> io::Result<()> {
    const MAX_INPUT_BYTES: u64 = 1024 * 1024;
    let mut bytes = Vec::new();
    input.take(MAX_INPUT_BYTES + 1).read_to_end(&mut bytes)?;
    let request = if u64::try_from(bytes.len()).unwrap_or(u64::MAX) > MAX_INPUT_BYTES {
        None
    } else {
        serde_json::from_slice::<KeyRequest>(&bytes)
            .ok()
            .filter(|request| request.strings.iter().all(|value| value.len() <= 4096))
    };
    if let Some(request) = request {
        let keys = request
            .strings
            .iter()
            .map(|value| normalization_key(value))
            .collect();
        serde_json::to_writer(&mut output, &KeyResponse { keys })?;
    } else {
        serde_json::to_writer(
            &mut output,
            &diagnostic("invalid_request", "Unicode oracle request is invalid"),
        )?;
    }
    output.flush()
}

#[derive(Serialize)]
struct ScalarDigest {
    schema: &'static str,
    format_version: u32,
    normalization_unicode_version: (u8, u8, u8),
    casefold_unicode_version: (u64, u64, u64),
    framing: &'static str,
    scalar_count: u32,
    sha256: String,
}

fn scalar_digest() -> ScalarDigest {
    let mut digest = Sha256::new();
    let mut scalar_count = 0;
    for value in 0_u32..=0x10_ffff {
        let Some(character) = char::from_u32(value) else {
            continue;
        };
        let key = normalization_key(&character.to_string());
        digest.update(value.to_be_bytes());
        digest.update(
            u64::try_from(key.len())
                .expect("scalar key length fits u64")
                .to_be_bytes(),
        );
        digest.update(key.as_bytes());
        scalar_count += 1;
    }
    ScalarDigest {
        schema: "healthmd.migration_render_path_scalar_digest",
        format_version: 1,
        normalization_unicode_version: unicode_normalization::UNICODE_VERSION,
        casefold_unicode_version: unicode_casefold::UNICODE_VERSION,
        framing: "ascending valid Unicode scalars: uint32BE(codepoint), uint64BE(key UTF8 byte count), key UTF8 bytes",
        scalar_count,
        sha256: format!("{:x}", digest.finalize()),
    }
}

fn main() -> io::Result<()> {
    let arguments = std::env::args_os().skip(1).collect::<Vec<_>>();
    let mut output = io::stdout().lock();
    match arguments.as_slice() {
        [] => serde_json::to_writer(&mut output, &tables())?,
        [mode] if mode == "--keys" => return key_response(io::stdin().lock(), output),
        [mode] if mode == "--digest-scalars" => {
            serde_json::to_writer(&mut output, &scalar_digest())?;
        }
        [mode] if mode == "--generated-file-paths" => {
            let mut decompositions = Vec::new();
            let mut digest = Sha256::new();
            for scalar in 0_u32..=0x10_ffff {
                let Some(character) = char::from_u32(scalar) else {
                    continue;
                };
                // The TypeScript port expands the sequential Hangul syllables algorithmically.
                if !(0xac00..=0xd7a3).contains(&scalar) {
                    let mut canonical = Vec::new();
                    decompose_canonical(character, |part| canonical.push(u32::from(part)));
                    if canonical.as_slice() != [scalar] {
                        decompositions.push((scalar, canonical));
                    }
                }
                let key: String = std::iter::once(character).nfd().case_fold().nfd().collect();
                digest.update(scalar.to_be_bytes());
                digest.update(u64::try_from(key.len()).unwrap().to_be_bytes());
                digest.update(key.as_bytes());
            }
            serde_json::to_writer(
                &mut output,
                &serde_json::json!({
                    "normalization_unicode_version": unicode_normalization::UNICODE_VERSION,
                    "casefold_unicode_version": unicode_casefold::UNICODE_VERSION,
                    "canonical_decompositions": decompositions,
                    "scalar_digest": format!("{:x}", digest.finalize()),
                }),
            )?;
        }
        _ => serde_json::to_writer(
            &mut output,
            &diagnostic("oracle_invalid_mode", "Unicode oracle mode is invalid"),
        )?,
    }
    output.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_and_explicit_hangul_and_fold_controls_are_retained() {
        let tables = tables();
        assert_eq!(tables.normalization_unicode_version, (17, 0, 0));
        assert_eq!(tables.casefold_unicode_version, (9, 0, 0));
        assert_eq!(tables.semantic_result_core_api_version, 3);
        for zone in chrono_tz::TZ_VARIANTS {
            assert_eq!(zone.name().parse::<chrono_tz::Tz>().unwrap(), zone);
        }
        for alias in [
            "UTC",
            "Etc/UTC",
            "US/Eastern",
            "Asia/Calcutta",
            "Asia/Kolkata",
        ] {
            assert!(tables.accepted_time_zone_labels.contains(&alias));
            assert!(alias.parse::<chrono_tz::Tz>().is_ok());
        }
        assert!(
            tables
                .compatibility_decompositions
                .contains(&(0xac01, vec![0x1100, 0x1161, 0x11a8]))
        );
        assert!(
            tables
                .canonical_compositions
                .contains(&(0x1100, 0x1161, 0xac00))
        );
        assert!(
            tables
                .canonical_compositions
                .contains(&(0xac00, 0x11a8, 0xac01))
        );
        assert!(
            tables
                .full_non_turkic_casefolds
                .contains(&(0xdf, vec![0x73, 0x73]))
        );
        assert!(
            tables
                .full_non_turkic_casefolds
                .contains(&(0x130, vec![0x69, 0x307]))
        );
        assert!(
            tables
                .compatibility_decompositions
                .contains(&(0xff21, vec![0x41]))
        );
        assert_eq!(
            tables.combining_classes.iter().find(|row| row.0 == 0x301),
            Some(&(0x301, 230))
        );
    }

    #[test]
    fn string_keys_preserve_cross_scalar_ordering_composition_and_folding() {
        assert_eq!(normalization_key("A\u{30a}"), "å");
        assert_eq!(normalization_key("\u{1100}\u{1161}\u{11a8}"), "각");
        assert_eq!(normalization_key("Straße/Ａ"), "strasse/a");
        assert_eq!(normalization_key("Iİıi"), "ii\u{307}ıi");
        assert_eq!(
            normalization_key("A\u{301}\u{323}"),
            normalization_key("A\u{323}\u{301}")
        );
    }

    #[test]
    fn string_request_grammar_and_utf8_bounds_are_strict_and_health_free() {
        let expected = br#"{"ok":false,"error":{"code":"invalid_request","message":"Unicode oracle request is invalid"}}"#;
        for input in [
            r#"{"strings":[],"unexpected":"rejected"}"#.to_owned(),
            r#"{"strings":[],"strings":[]}"#.to_owned(),
            r#"{"strings":["\uD800"]}"#.to_owned(),
            serde_json::json!({"strings":["a".repeat(4097)]}).to_string(),
            serde_json::json!({"strings":["é".repeat(2049)]}).to_string(),
            " ".repeat(1024 * 1024 + 1),
        ] {
            let mut output = Vec::new();
            key_response(input.as_bytes(), &mut output).unwrap();
            assert_eq!(output, expected);
        }
    }
}

//! Compile-only synthetic native owner bridge for legacy status and fixed refusals.
//! The actual incumbent load validates/owns expiry and old-format record bytes.
#[path = "../src/legacy_job_cli_oracle.rs"]
mod legacy_job_cli_oracle;
use chrono::SecondsFormat;
use healthmd_client::{ClientError, job::JobState};
use serde_json::json;
use std::time::Duration;
use std::{fs::OpenOptions, io::Write, path::PathBuf};
use uuid::Uuid;
#[cfg(all(healthmd_legacy_failed_resume_router, healthmd_legacy_expired_job_router))]
compile_error!("select one private job router");
fn main() {
    if let Err(()) = run() {
        eprintln!("healthmd: private failed job status unavailable");
        std::process::exit(1);
    }
}
fn run() -> Result<(), ()> {
    let arguments: Vec<_> = std::env::args_os().collect();
    #[cfg(any(healthmd_legacy_failed_resume_router, healthmd_legacy_expired_job_router))]
    let refuse_resume = if arguments.len() == 1 {
        false
    } else if arguments.len() == 2 && arguments[1] == "resume" {
        true
    } else {
        return Err(());
    };
    #[cfg(not(any(healthmd_legacy_failed_resume_router, healthmd_legacy_expired_job_router)))]
    let refuse_resume = {
        if arguments.len() != 1 {
            return Err(());
        }
        false
    };
    let proof = PathBuf::from(env!("HEALTHMD_OLD_JOB_CLI_PROOF"));
    if !proof.is_absolute() || !proof.ends_with("desktop-old-job-recovery/public-cli/proof") {
        return Err(());
    }
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut trace = options
        .open(proof.join(format!("bridge-{}.jsonl", std::process::id())))
        .map_err(|_| ())?;
    let client = legacy_job_cli_oracle::open().map_err(|_| ())?;
    let id = Uuid::parse_str("22222222-2222-4222-8222-222222222222").map_err(|_| ())?;
    if cfg!(healthmd_legacy_expired_job_router) {
        let outcome = if refuse_resume {
            // Match public resume admission. The expired result never reaches resume_raw.
            trace_phase(&mut trace, "v2_job_record_entered")?;
            if !matches!(client.v2_job_record(id), Err(ClientError::JobNotFound)) {
                return Err(());
            }
            trace_phase(&mut trace, "v2_job_not_found")?;
            trace_phase(&mut trace, "job_record_entered")?;
            if !matches!(client.job_record(id), Err(ClientError::JobExpired)) {
                return Err(());
            }
            trace_phase(&mut trace, "job_expired")?;
            "job_expired"
        } else {
            // Match job-scoped status fallback after the separate resume process.
            trace_phase(&mut trace, "job_record_entered")?;
            if !matches!(client.job_record(id), Err(ClientError::JobNotFound)) {
                return Err(());
            }
            trace_phase(&mut trace, "job_not_found")?;
            trace_phase(&mut trace, "v2_job_record_entered")?;
            if !matches!(client.v2_job_record(id), Err(ClientError::JobNotFound)) {
                return Err(());
            }
            trace_phase(&mut trace, "v2_job_not_found")?;
            "job_not_found"
        };
        return write_view(json!({"version":1,"outcome":outcome,"jobId":id.to_string()}));
    }
    if refuse_resume {
        writeln!(trace, "{{\"phase\":\"resume_raw_entered\"}}").map_err(|_| ())?;
        trace.sync_all().map_err(|_| ())?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| ())?;
        let result = runtime.block_on(async {
            tokio::time::timeout(
                Duration::from_secs(3),
                client.resume_raw(id, None, 17647, Duration::from_millis(1)),
            )
            .await
        });
        writeln!(trace, "{{\"phase\":\"resume_raw_returned\"}}").map_err(|_| ())?;
        trace.sync_all().map_err(|_| ())?;
        // This discriminator can ONLY come from the actual retained owner result.
        return match result {
            Ok(Err(ClientError::JobNotResumable(found, state)))
                if found == id && state == "failed" =>
            {
                write_view(
                    json!({"version":1,"outcome":"job_not_resumable","jobId":found.to_string(),"state":state}),
                )
            }
            _ => Err(()),
        };
    }
    writeln!(trace, "{{\"phase\":\"job_record_entered\"}}").map_err(|_| ())?;
    trace.sync_all().map_err(|_| ())?;
    // EXACTLY ONE actual owning read; never call load again for projection.
    let record = client.job_record(id).map_err(|_| ())?;
    writeln!(trace, "{{\"phase\":\"job_record_returned\"}}").map_err(|_| ())?;
    trace.sync_all().map_err(|_| ())?;
    if record.version != 1
        || record.state != JobState::Failed
        || record.request.job_id.0 != id
        || record.request.destination.is_some()
        || record.failure.is_some()
    {
        return Err(());
    }
    let session = record.session_id.ok_or(())?;
    if session.0.is_nil() {
        return Err(());
    }
    // Count fields are DECIMAL STRINGS. No JSONfloat/JSNumber conversion occurs.
    let view = json!({"version":1,"state":"failed","jobId":id.to_string(),"sessionId":session.0.to_string(),
        "createdAt":record.created_at.to_rfc3339_opts(SecondsFormat::AutoSi,true),
        "updatedAt":record.updated_at.to_rfc3339_opts(SecondsFormat::AutoSi,true),
        "expiresAt":record.expires_at.to_rfc3339_opts(SecondsFormat::AutoSi,true),
        "committedBytes":record.committed_bytes.to_string(),"committedPartitions":record.committed_partitions.to_string(),
        "processedDays":record.processed_days.to_string(),"totalDays":record.total_days.map(|x|x.to_string())});
    write_view(view)
}
fn trace_phase(trace: &mut std::fs::File, phase: &str) -> Result<(), ()> {
    writeln!(trace, "{}", json!({"phase":phase})).map_err(|_| ())?;
    trace.sync_all().map_err(|_| ())
}
fn write_view(view: serde_json::Value) -> Result<(), ()> {
    let raw = serde_json::to_vec(&view).map_err(|_| ())?;
    // Bound the typed view only, NOT the native source-file reader. MaximumUUID,
    // Chrono canonical date and i64 field widths are well below this framingbound.
    if raw.len() > 16384 {
        return Err(());
    }
    let mut out = std::io::stdout().lock();
    out.write_all(&raw).map_err(|_| ())?;
    out.write_all(b"\n").map_err(|_| ())?;
    out.flush().map_err(|_| ())?;
    Ok(())
}

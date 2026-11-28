use std::{io::Write as _, process::ExitCode};

use healthmd_operations::{SurfaceProfile, registry};

fn main() -> ExitCode {
    let mut args = std::env::args_os().skip(1);
    let profile = match (args.next(), args.next()) {
        (None, None) => SurfaceProfile::LocalDirect,
        (Some(profile), None) if profile == "local_direct" => SurfaceProfile::LocalDirect,
        (Some(profile), None) if profile == "local_read_only" => SurfaceProfile::LocalReadOnly,
        (Some(profile), None) if profile == "remote_read_only" => SurfaceProfile::RemoteReadOnly,
        (Some(profile), None) if profile == "data_read_only" => SurfaceProfile::DataReadOnly,
        _ => {
            eprintln!(
                "Usage: generate_mcp_catalog [local_direct|local_read_only|remote_read_only|data_read_only]"
            );
            return ExitCode::FAILURE;
        }
    };
    let catalog = registry::list(profile);
    let stdout = std::io::stdout();
    let mut output = stdout.lock();
    serde_json::to_writer_pretty(&mut output, &catalog).expect("catalog encodes");
    output.write_all(b"\n").expect("catalog writes");
    ExitCode::SUCCESS
}

use std::process::ExitCode;

fn main() -> ExitCode {
    let code = rust_convert::run_cli(std::env::args().skip(1));
    ExitCode::from((code.clamp(0, 255)) as u8)
}

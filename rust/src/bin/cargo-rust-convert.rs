use std::process::ExitCode;

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1).peekable();
    if args.peek().map(String::as_str) == Some("rust-convert") {
        let _ = args.next();
    }
    let code = rust_convert::run_cli(args);
    ExitCode::from((code.clamp(0, 255)) as u8)
}

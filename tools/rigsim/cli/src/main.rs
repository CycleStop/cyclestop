//! Headless `rigsim-cli` binary using [`HeadlessMockHost`] by default for cross-platform dry-run
//! and HTTP/WS automation testing.

use std::process::ExitCode;
use std::sync::Arc;

use rigsim_cli::{CliArgs, HeadlessMockHost, cli_usage_text, run_cli_with_host};

fn main() -> ExitCode {
    let args = match CliArgs::parse(std::env::args().skip(1)) {
        Ok(parsed) => parsed,
        Err(err) => {
            eprintln!("参数错误: {err}");
            return ExitCode::from(2);
        }
    };

    if args.show_help {
        print!("{}", cli_usage_text());
        return ExitCode::SUCCESS;
    }

    let host = Arc::new(HeadlessMockHost::new());
    if let Err(err) = run_cli_with_host(args, host) {
        eprintln!("启动失败: {err}");
        return ExitCode::from(1);
    }

    ExitCode::SUCCESS
}

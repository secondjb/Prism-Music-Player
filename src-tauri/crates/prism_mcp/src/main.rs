mod bridge_client;
mod stats_query;
mod tools;

use std::sync::Arc;

use rmcp::transport::stdio;
use rmcp::ServiceExt;

use crate::bridge_client::PrismMcpConfig;
use crate::tools::{PrismCurateServer, PrismFullServer};

fn parse_curate_mode(args: &[String]) -> Result<bool, String> {
    let mut curate_only = false;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--mode" => {
                let Some(val) = args.get(i + 1) else {
                    return Err("Missing value after --mode (expected 'curate' or 'full')".to_string());
                };
                match val.as_str() {
                    "curate" => curate_only = true,
                    "full" => curate_only = false,
                    other => {
                        return Err(format!(
                            "Unknown --mode value '{other}' (expected 'curate' or 'full')"
                        ));
                    }
                }
                i += 2;
            }
            "--mode=curate" => {
                curate_only = true;
                i += 1;
            }
            "--mode=full" => {
                curate_only = false;
                i += 1;
            }
            "--help" | "-h" => {
                eprintln!(
                    "prism_mcp — MCP stdio server for Prism Desktop\n\
                     Usage: prism_mcp [--mode curate|full]\n\n\
                     Env vars:\n\
                       PRISM_DATA_DIR    Override data dir (default: %APPDATA%\\com.prism.musicplayer)\n\
                       PRISM_BRIDGE_PORT Override loopback bridge port (default: 9877)\n\
                       PRISM_AUTH_TOKEN  Override bridge auth token (fallback: <data_dir>\\bridge_token)"
                );
                std::process::exit(0);
            }
            other => {
                return Err(format!("Unknown argument '{other}'. Run with --help for usage."));
            }
        }
    }
    Ok(curate_only)
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let curate_only = match parse_curate_mode(&args) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("[prism_mcp] Error: {e}");
            std::process::exit(2);
        }
    };

    let config = Arc::new(PrismMcpConfig::from_env(curate_only));
    eprintln!(
        "[prism_mcp] Starting stdio MCP server (mode={}, data_dir='{}', bridge=127.0.0.1:{})",
        if curate_only { "curate" } else { "full" },
        config.data_dir.display(),
        config.bridge_port
    );

    let result = if curate_only {
        let server = PrismCurateServer::new(config);
        match server.serve(stdio()).await {
            Ok(running) => running.waiting().await.map(|_| ()).map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        }
    } else {
        let server = PrismFullServer::new(config);
        match server.serve(stdio()).await {
            Ok(running) => running.waiting().await.map(|_| ()).map_err(|e| e.to_string()),
            Err(e) => Err(e.to_string()),
        }
    };

    if let Err(e) = result {
        eprintln!("[prism_mcp] Server exited with error: {e}");
        std::process::exit(1);
    }
}

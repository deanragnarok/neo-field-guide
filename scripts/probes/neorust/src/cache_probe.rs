// Does ProductionRpcClient serve a cached getblockcount after a new block? Read-only.
use neo3::neo_clients::{ProductionRpcClient, ProductionClientConfig};
use neo3::sdk::{Neo, Network};
use std::time::Duration;

async fn raw(url: &str) -> u64 {
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"getblockcount","params":[]}"#;
    let out = std::process::Command::new("curl").args(["-s", "-m", "10", url, "-H", "content-type: application/json", "-d", body]).output().unwrap();
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    v["result"].as_u64().unwrap()
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("Network::TestNet.rpc_url() = {}", Network::TestNet.rpc_url());
    let neo = Neo::testnet().await?;
    println!("Neo::testnet() connected");
    let _ = neo;
    let url = "http://seed1t5.neo.org:20332";
    let p = ProductionRpcClient::new(url.to_string(), ProductionClientConfig::default());
    for i in 0..4 {
        let c = p.get_block_count().await?;
        let r = raw(url).await;
        println!("t={}s production={} raw={} {}", i * 2, c, r, if c != r { "STALE" } else { "" });
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    Ok(())
}

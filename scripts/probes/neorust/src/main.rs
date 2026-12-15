// Read-only NeoRust (neo3 7.1.1) probe against several N3 TestNet nodes. No keys, no transactions.
use neo3::neo_clients::{APITrait, HttpProvider, RpcClient};
use neo3::neo_types::{ScriptHash, ScriptHashExtension};

const NODES: &[&str] = &["http://seed1t5.neo.org:20332", "https://rpc.t5.n3.nspcc.ru:20331", "https://testnet2.neo.coz.io:443"];

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let addr = std::env::args().nth(1).unwrap_or("Nhfg3TbpwogLvDGVvAvqyThbsHgoSUKwtn".into());
    let who = ScriptHash::from_address(&addr)?;
    for url in NODES {
        println!("== {url}");
        let c = RpcClient::new(HttpProvider::new(*url)?);
        match c.get_version().await {
            Ok(v) => println!("version {:?}", v),
            Err(e) => { println!("getversion error: {e}"); continue; }
        }
        println!("blockcount {:?}", c.get_block_count().await);
        match c.get_nep17_balances(who).await {
            Ok(b) => println!("balances {:?}", b),
            Err(e) => println!("balances error: {e}"),
        }
        match c.get_nep17_transfers_range(who, 1_700_000_000_000, 1_900_000_000_000).await {
            Ok(t) => println!("transfers {:?}", t),
            Err(e) => println!("transfers error: {e}"),
        }
    }
    Ok(())
}

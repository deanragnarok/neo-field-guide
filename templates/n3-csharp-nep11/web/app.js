// "Your NFTs": lists the NEP-11 tokens an address holds in config.contract, with name and picture, read-only.
// The reading is in nft.js (tokensOf read inside the VM: public nodes have no RPC sessions, G186). Text from the
// chain is set with textContent, and only https or neofs: pictures are loaded (mediaUrl).
// ?owner=N… fills and submits the form; ?config=<file> picks another config (e.g. a local chain's).
import { listNfts, rpcClient } from "./nft.js";

const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const status = (t, err = false) => { $("status").textContent = t; $("status").className = err ? "err" : ""; };
const cfg = await fetch(q.get("config") ?? "config.json").then((r) => r.json());
const rpc = rpcClient([cfg.rpc].flat().filter(Boolean));
$("contract").textContent = cfg.contract;

function card(it) {
  const li = document.createElement("li");
  if (it.image) {
    const img = document.createElement("img");
    img.src = it.image; img.alt = it.props.name ?? ""; img.loading = "lazy"; img.referrerPolicy = "no-referrer";
    li.append(img);
  } else {
    const d = document.createElement("div"); d.className = "noimg";
    d.textContent = it.error ? "unreadable" : it.props.image ? "picture not loaded (not https)" : "no picture";
    li.append(d);
  }
  const name = document.createElement("strong"); name.textContent = it.props.name ?? "(no name)";
  const id = document.createElement("code"); id.textContent = it.tokenId;
  li.append(name, document.createElement("br"), id);
  if (it.props.description) { const p = document.createElement("p"); p.textContent = it.props.description; li.append(p); }
  if (it.error) { const p = document.createElement("p"); p.className = "err"; p.textContent = it.error; li.append(p); }
  return li;
}

$("form").onsubmit = async (e) => {
  e.preventDefault();
  $("nfts").replaceChildren();
  try {
    status("Reading…");
    const { items, capped } = await listNfts(rpc, cfg.contract, $("owner").value, { max: cfg.max ?? 20, neofsGateway: cfg.neofsGateway });
    $("nfts").replaceChildren(...items.map(card));
    status(items.length ? `${items.length} NFT${items.length === 1 ? "" : "s"}${capped ? ` (the first ${cfg.max ?? 20})` : ""}.` : "No NFTs from this collection at this address.");
  } catch (err) { status(err.message, true); }
};
if (q.get("owner")) { $("owner").value = q.get("owner"); $("form").requestSubmit(); }

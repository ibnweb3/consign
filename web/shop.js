import { Fiber, randomSecretKey } from "@nervosnetwork/fiber-js";
import { parseDocument } from "yaml";
import { ccc } from "@ckb-ccc/core";
import { api, $, esc, short, head, say } from "/common.js";
$("#head").innerHTML = head("shop.html");

const hex = (u) => "0x" + [...u].map((b) => b.toString(16).padStart(2, "0")).join("");
const toArr = (k) => (k instanceof Uint8Array ? k : Uint8Array.from(Object.values(k)));
let keys = JSON.parse(localStorage.getItem("consign-keys") || "null");
if (!keys) { keys = { fiber: Array.from(randomSecretKey()), ckb: Array.from(randomSecretKey()) }; localStorage.setItem("consign-keys", JSON.stringify(keys)); }
const fiberKey = toArr(keys.fiber), ckbKey = toArr(keys.ckb);

const client = new ccc.ClientPublicTestnet();
const signer = new ccc.SignerCkbPrivateKey(client, hex(ckbKey));
const address = await signer.getRecommendedAddress();
$("#addr").textContent = `Shop wallet (testnet): ${address}`;

const fiber = new Fiber();
const cfg = parseDocument(fiber.getDefaultConfig("testnet", "https://testnet.ckbapp.dev/"), { schema: "failsafe" });
cfg.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/8228");
cfg.setIn(["fiber", "bootnode_addrs"], []);
let started = false, peerOk = false, channel = null, balanceCkb = 0, peerInfo = null, busy = false;
try {
  await fiber.start(cfg.toString(), fiberKey, ckbKey, undefined, "info", "testnet:consign");
  started = true;
} catch (e) { $("#conn").textContent = "Node failed"; $("#connsub").textContent = String(e); }
window.consign = { fiber, signer, address };

async function connect() {
  if (!started) return;
  peerInfo ||= await api("/api/peer");
  try { await fiber.connectPeer({ address: peerInfo.address }); } catch (e) { /* already connected is fine */ }
  const { peers } = await fiber.listPeers();
  peerOk = peers.length > 0;
}
async function readChannel() {
  if (!started) return;
  const { channels } = await fiber.listChannels({});
  channel = channels.find((c) => c.state?.state_name === "ChannelReady") || channels[0] || null;
}
async function readBalance() { balanceCkb = Number(await signer.getBalance()) / 1e8; }

function render(s) {
  $("#conn").textContent = !started ? "Node failed" : peerOk ? "Connected" : "Connecting…";
  $("#connsub").textContent = started ? (self.crossOriginIsolated ? "Fiber node running in this tab." : "Page is not cross-origin isolated; the node may not work.") : "";
  const st = channel?.state?.state_name;
  $("#chan").textContent = st === "ChannelReady" ? "Ready" : st ? st.replace(/([A-Z])/g, " $1").trim() : "None";
  $("#chansub").textContent = channel ? "Private channel to the distributor." : "Needs a one-time setup below.";
  const bal = channel?.local_balance ? Number(BigInt(channel.local_balance)) / 1e8 : null;
  $("#float").textContent = bal === null ? "–" : `${bal.toFixed(2)} CKB`;
  const needSetup = started && peerOk && st !== "ChannelReady";
  $("#setup").hidden = !needSetup;
  if (needSetup) {
    $("#setuptext").textContent = !channel
      ? `Wallet balance ${balanceCkb.toFixed(2)} CKB. A channel needs at least 520 CKB of test funds, then about two minutes to open.`
      : "Channel is opening. This takes about two minutes.";
    $("#fund").disabled = balanceCkb >= 520; $("#open").disabled = !!channel || balanceCkb < 520;
  }
  const items = s.items;
  $("#items").innerHTML = items.map((i) => {
    const onShelf = i.expected_on_shelf;
    return `<tr><td>${esc(i.name)}</td><td class="n">${i.retail} tu</td><td class="n">${i.wholesale} tu</td><td class="n">${onShelf}</td><td class="n"><button data-sku="${i.sku}" ${(onShelf < 1 || st !== "ChannelReady" || busy) ? "disabled" : ""}>Customer buys 1</button> <span class="badge b-mock">Mock: Customer Sale</span></td></tr>`;
  }).join("");
  const open = items.filter((i) => i.open > 0);
  $("#settle").hidden = !open.length;
  $("#settlebtns").innerHTML = open.map((i) => `<button class="warn" data-settle="${i.sku}" ${(st !== "ChannelReady" || busy) ? "disabled" : ""}>Pay for ${i.open} missing ${esc(i.name)} (${i.open * i.wholesale} tu)</button>`).join("");
}

const pays = [];
function renderPays() {
  $("#pays").innerHTML = pays.slice().reverse().map((p) => `<tr><td>${p.t}</td><td>${esc(p.what)}</td><td class="n">${p.amount} tu</td><td class="mono">${esc(short(p.hash || ""))}</td><td>${p.result}</td></tr>`).join("");
}

async function pay(kind, sku, qty) {
  busy = true;
  const row = { t: new Date().toLocaleTimeString(), what: `${kind === "sale" ? "Sale" : "Settle missing"} ${sku} × ${qty}`, amount: "…", result: "Creating invoice…" };
  pays.push(row); renderPays();
  try {
    const inv = await api("/api/invoice", { kind, sku, qty });
    row.amount = inv.amount_tu; row.hash = inv.payment_hash; row.result = "Paying over Fiber…"; renderPays();
    const sent = await fiber.sendPayment({ invoice: inv.invoice });
    let status = sent.status, hash = sent.payment_hash || inv.payment_hash;
    for (let i = 0; i < 40 && status !== "Success" && status !== "Failed"; i++) {
      await new Promise((r) => setTimeout(r, 750));
      status = (await fiber.getPayment({ payment_hash: hash })).status;
    }
    if (status !== "Success") throw new Error(`Fiber payment ${status}`);
    row.result = "Paid. Logging…"; renderPays();
    await api("/api/confirm", { payment_hash: inv.payment_hash });
    row.result = '<span class="badge b-real">Real Fiber payment, logged</span>';
    say($("#smsg"), `Paid ${inv.amount_tu} tu wholesale to the distributor and logged it.`, "ok");
  } catch (e) {
    row.result = `<span class="badge b-bad">Failed</span> ${esc(e.message)}`;
    say($("#smsg"), e.message, "bad");
  }
  busy = false; renderPays(); tick();
}

document.addEventListener("click", (ev) => {
  const b = ev.target.closest("button"); if (!b || b.disabled) return;
  if (b.dataset.sku) pay("sale", b.dataset.sku, 1);
  if (b.dataset.settle) { const sku = b.dataset.settle; api("/api/state").then((s) => pay("settle", sku, s.items.find((i) => i.sku === sku).open)); }
});
$("#fund").onclick = async () => {
  try { await api("/api/faucet", { address }); say($("#smsg"), "Faucet claim sent. Funds arrive in about a minute.", "ok"); } catch (e) { say($("#smsg"), e.message, "bad"); }
};
$("#open").onclick = async () => {
  try {
    await fiber.openChannel({ pubkey: peerInfo.pubkey, funding_amount: "0xba43b7400", public: false });
    say($("#smsg"), "Opening channel. About two minutes.", "ok");
  } catch (e) { say($("#smsg"), e.message, "bad"); }
};

async function tick() {
  try { await connect(); await readChannel(); await readBalance(); render(await api("/api/state")); } catch (e) { console.warn(e); }
}
tick(); setInterval(() => { if (!busy) tick(); }, 4000);

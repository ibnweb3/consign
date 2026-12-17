import { api, $, esc, short, head, say } from "/common.js";
$("#head").innerHTML = head("shop.html");

let mode = localStorage.getItem("consign-mode") === "own" ? "own" : "demo";
let busy = false, lastState = null;
const pays = [];

// ---------- the shop's own browser node (loaded only if chosen) ----------
const own = { started: false, starting: false, error: "", peerOk: false, channel: null, balanceCkb: 0, peer: null, fiber: null, signer: null, address: "" };
async function startOwn() {
  if (own.started || own.starting) return;
  own.starting = true;
  try {
    const [{ Fiber, randomSecretKey }, { parseDocument }, { ccc }] = await Promise.all([
      import("@nervosnetwork/fiber-js"), import("yaml"), import("@ckb-ccc/core")]);
    const hex = (u) => "0x" + [...u].map((b) => b.toString(16).padStart(2, "0")).join("");
    const toArr = (k) => (k instanceof Uint8Array ? k : Uint8Array.from(Object.values(k)));
    let keys = JSON.parse(localStorage.getItem("consign-keys") || "null");
    if (!keys) { keys = { fiber: Array.from(randomSecretKey()), ckb: Array.from(randomSecretKey()) }; localStorage.setItem("consign-keys", JSON.stringify(keys)); }
    const fiberKey = toArr(keys.fiber), ckbKey = toArr(keys.ckb);
    own.signer = new ccc.SignerCkbPrivateKey(new ccc.ClientPublicTestnet(), hex(ckbKey));
    own.address = await own.signer.getRecommendedAddress();
    $("#addr").textContent = `Shop wallet (testnet): ${own.address}`;
    own.fiber = new Fiber();
    const cfg = parseDocument(own.fiber.getDefaultConfig("testnet", "https://testnet.ckbapp.dev/"), { schema: "failsafe" });
    cfg.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/8228");
    cfg.setIn(["fiber", "bootnode_addrs"], []);
    await own.fiber.start(cfg.toString(), fiberKey, ckbKey, undefined, "info", "testnet:consign");
    own.started = true;
    window.consign = { fiber: own.fiber, signer: own.signer, address: own.address };
  } catch (e) { own.error = String(e.message || e); }
  own.starting = false;
}
async function pollOwn() {
  if (!own.started) return;
  own.peer ||= await api("/api/peer");
  try { await own.fiber.connectPeer({ address: own.peer.address }); } catch { /* already connected */ }
  own.peerOk = (await own.fiber.listPeers()).peers.length > 0;
  const { channels } = await own.fiber.listChannels({});
  own.channel = channels.find((c) => c.state?.state_name === "ChannelReady") || channels[0] || null;
  own.balanceCkb = Number(await own.signer.getBalance()) / 1e8;
}
const ownFloatCkb = () => (own.channel?.local_balance ? Number(BigInt(own.channel.local_balance)) / 1e8 : 0);

// ---------- rendering ----------
let demo = { available: false, float_ckb: 0 };
function ready() {
  return mode === "demo" ? demo.available : own.channel?.state?.state_name === "ChannelReady";
}
function render() {
  const s = lastState; if (!s) return;
  $("#own-cards").hidden = mode !== "own"; $("#demo-cards").hidden = mode !== "demo";
  document.querySelectorAll('input[name=mode]').forEach((r) => (r.checked = r.value === mode));
  if (mode === "demo") {
    $("#dchan").textContent = demo.available ? "Ready" : "Not available";
    $("#dfloat").textContent = demo.available ? `${demo.float_ckb.toFixed(2)} CKB` : "–";
    $("#setup").hidden = true;
  } else {
    const st = own.channel?.state?.state_name;
    $("#conn").textContent = own.error ? "Node failed" : !own.started ? "Starting…" : own.peerOk ? "Connected" : "Connecting…";
    $("#connsub").textContent = own.error || (own.started ? (self.crossOriginIsolated ? "Fiber node running in this tab." : "This page is not cross-origin isolated, so the node cannot run.") : "Loading the Fiber node (a few seconds).");
    $("#chan").textContent = st === "ChannelReady" ? "Ready" : st ? st.replace(/([A-Z])/g, " $1").trim() : "None";
    $("#chansub").textContent = own.channel ? "Private channel to the distributor." : "Needs the one-time setup below.";
    $("#float").textContent = own.channel ? `${ownFloatCkb().toFixed(2)} CKB` : "–";
    const need = own.started && own.peerOk && st !== "ChannelReady";
    $("#setup").hidden = !need;
    if (need) {
      $("#setuptext").textContent = !own.channel
        ? `Wallet balance ${own.balanceCkb.toFixed(2)} CKB. Opening a channel needs at least 520 CKB of test funds, then about two minutes.`
        : "Channel is opening. This takes about two minutes. Keep this tab open.";
      $("#fund").disabled = own.balanceCkb >= 520; $("#open").disabled = !!own.channel || own.balanceCkb < 520;
    }
  }
  const ok = ready() && !busy;
  $("#items").innerHTML = s.items.map((i) => {
    const onShelf = i.expected_on_shelf;
    return `<tr><td>${esc(i.name)}</td><td class="n">${i.retail} tu</td><td class="n">${i.wholesale} tu</td><td class="n">${onShelf}</td><td class="n"><button data-sku="${i.sku}" ${onShelf < 1 || !ok ? "disabled" : ""}>Sell 1</button> <span class="badge b-mock">Demo customer</span></td></tr>`;
  }).join("");
  const open = s.items.filter((i) => i.open > 0);
  $("#settle").hidden = !open.length;
  $("#settlebtns").innerHTML = open.map((i) => `<button class="warn" data-settle="${i.sku}" ${ok ? "" : "disabled"}>Pay for ${i.open} missing ${esc(i.name)} (${i.open * i.wholesale} tu)</button>`).join("");
}
function renderPays() {
  $("#pays").innerHTML = pays.slice().reverse().map((p) => `<tr><td>${p.t}</td><td>${esc(p.what)}</td><td class="n">${p.amount} tu</td><td class="mono">${esc(short(p.hash || ""))}</td><td>${p.result}</td></tr>`).join("");
}

// ---------- paying ----------
async function pay(kind, sku, qty) {
  busy = true; render();
  const row = { t: new Date().toLocaleTimeString(), what: `${kind === "sale" ? "Sale" : "Settle missing"} ${sku} × ${qty}${mode === "demo" ? " (demo shop)" : ""}`, amount: "…", result: "Working…" };
  pays.push(row); renderPays();
  try {
    if (mode === "demo") {
      row.result = "Paying over Fiber…"; renderPays();
      const r = await api("/api/demo-sale", { kind, sku, qty });
      row.amount = r.amount_tu; row.hash = r.payment_hash;
      say($("#smsg"), `Paid ${r.amount_tu} tu wholesale to the distributor over Fiber and logged it.`, "ok");
    } else {
      const inv = await api("/api/invoice", { kind, sku, qty });
      row.amount = inv.amount_tu; row.hash = inv.payment_hash;
      const needCkb = inv.amount_tu * 0.01;
      if (ownFloatCkb() < needCkb + 1) throw new Error(`Not enough float in the channel: this payment needs ${needCkb.toFixed(2)} CKB and the channel has ${ownFloatCkb().toFixed(2)} CKB. Top up by opening another channel.`);
      row.result = "Paying over Fiber…"; renderPays();
      const sent = await own.fiber.sendPayment({ invoice: inv.invoice });
      let status = sent.status; const hash = sent.payment_hash || inv.payment_hash;
      for (let i = 0; i < 40 && status !== "Success" && status !== "Failed"; i++) {
        await new Promise((r) => setTimeout(r, 750));
        status = (await own.fiber.getPayment({ payment_hash: hash })).status;
      }
      if (status !== "Success") throw new Error(`Fiber payment ${status}. Nothing was logged.`);
      await api("/api/confirm", { payment_hash: inv.payment_hash });
      say($("#smsg"), `Paid ${inv.amount_tu} tu wholesale to the distributor and logged it.`, "ok");
    }
    row.result = '<span class="badge b-real">Real Fiber payment, logged</span>';
  } catch (e) {
    row.result = `<span class="badge b-bad">Failed</span> ${esc(e.message)}`;
    say($("#smsg"), e.message, "bad");
  }
  busy = false; renderPays(); tick();
}

document.addEventListener("click", (ev) => {
  const b = ev.target.closest("button"); if (!b || b.disabled) return;
  if (b.dataset.sku) pay("sale", b.dataset.sku, 1);
  if (b.dataset.settle) { const sku = b.dataset.settle; pay("settle", sku, lastState.items.find((i) => i.sku === sku).open); }
});
document.querySelectorAll("input[name=mode]").forEach((r) => r.addEventListener("change", () => {
  mode = r.value; localStorage.setItem("consign-mode", mode); if (mode === "own") startOwn(); tick();
}));
$("#fund").onclick = async () => {
  try { await api("/api/faucet", { address: own.address }); say($("#smsg"), "Faucet claim sent. Funds arrive in about a minute.", "ok"); } catch (e) { say($("#smsg"), e.message, "bad"); }
};
$("#open").onclick = async () => {
  try { await own.fiber.openChannel({ pubkey: own.peer.pubkey, funding_amount: "0xba43b7400", public: false }); say($("#smsg"), "Opening channel. About two minutes.", "ok"); }
  catch (e) { say($("#smsg"), e.message, "bad"); }
};

async function tick() {
  try {
    const [s, d] = await Promise.all([api("/api/state"), api("/api/demo-shop")]);
    lastState = s; demo = d;
    if (mode === "own") await pollOwn();
  } catch (e) { console.warn(e); }
  render();
}
if (mode === "own") startOwn();
tick(); setInterval(() => { if (!busy) tick(); }, 4000);

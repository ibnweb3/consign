// Shop till. The handoff pack's layout (shop.html) wired to the real ledger and to real Fiber payments.
// Fiber node start-up, peer/channel handling and payOnce() below are unchanged from the working version.
import { api, $, esc, short, boot, say, scanOnce, getLedger, toast, UI, prodArt, cleanName, skuName, REASON_LABEL, actorName, humanError } from "/common.js";
const me = await boot("shop.html", ["shop_owner", "shop_cashier"]);
if (me) run();

async function run() {
  const isOwner = me.user.role === "shop_owner";
  let mode = isOwner && localStorage.getItem("consign-mode") === "own" ? "own" : "demo";
  let busy = false, state = null, liq = null, exposure = null, settleSig = "", tillError = "", receipt = null, selected = null, qty = 1;
  const pays = [];
  const fmt = (n) => (Number.isInteger(n) ? String(n) : Number(n).toFixed(1));
  const badge = (cls, t) => `<span class="badge ${cls}">${t}</span>`;

  // ---------- offline queue in IndexedDB. States: QUEUED_OFFLINE -> SETTLING -> CONFIRMED, or RECONCILE_REQUIRED ----------
  const dbp = new Promise((res, rej) => { const r = indexedDB.open("consign-till", 1); r.onupgradeneeded = () => r.result.createObjectStore("q", { keyPath: "id" }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const tx = async (m, fn) => { const db = await dbp; return new Promise((res, rej) => { const t = db.transaction("q", m); const out = fn(t.objectStore("q")); t.oncomplete = () => res(out.result); t.onerror = () => rej(t.error); }); };
  const qAll = async () => (await tx("readonly", (s) => s.getAll())).filter((x) => x.ledger === getLedger());
  const qPut = (x) => tx("readwrite", (s) => s.put(x));
  const qDel = (id) => tx("readwrite", (s) => s.delete(id));
  let queue = await qAll();
  const online = () => navigator.onLine && !$("#offline").checked;
  const queuedUnits = (sku) => queue.filter((q) => q.state === "QUEUED_OFFLINE" || q.state === "SETTLING").filter((q) => !sku || q.sku === sku).reduce((a, q) => a + q.qty, 0);

  // ---------- the shop's own browser node (loaded only if chosen) ----------
  const own = { started: false, starting: false, error: "", peerOk: false, channel: null, balanceCkb: 0, peer: null, fiber: null, signer: null, address: "" };
  async function startOwn() {
    if (own.started || own.starting) return; own.starting = true; render();
    try {
      const [{ Fiber, randomSecretKey }, { parseDocument }, { ccc }] = await Promise.all([import("@nervosnetwork/fiber-js"), import("yaml"), import("@ckb-ccc/core")]);
      const hex = (u) => "0x" + [...u].map((b) => b.toString(16).padStart(2, "0")).join("");
      const toArr = (k) => (k instanceof Uint8Array ? k : Uint8Array.from(Object.values(k)));
      let keys = JSON.parse(localStorage.getItem("consign-keys") || "null");
      if (!keys) { keys = { fiber: Array.from(randomSecretKey()), ckb: Array.from(randomSecretKey()) }; localStorage.setItem("consign-keys", JSON.stringify(keys)); }
      const fiberKey = toArr(keys.fiber), ckbKey = toArr(keys.ckb);
      own.signer = new ccc.SignerCkbPrivateKey(new ccc.ClientPublicTestnet(), hex(ckbKey));
      own.address = await own.signer.getRecommendedAddress();
      own.fiber = new Fiber();
      const cfg = parseDocument(own.fiber.getDefaultConfig("testnet", "https://testnet.ckbapp.dev/"), { schema: "failsafe" });
      cfg.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/8228"); cfg.setIn(["fiber", "bootnode_addrs"], []);
      await own.fiber.start(cfg.toString(), fiberKey, ckbKey, undefined, "info", "testnet:consign");
      own.started = true;
    } catch (e) { own.error = String(e.message || e); }
    own.starting = false; render();
  }
  async function pollOwn() {
    if (!own.started) return;
    own.peer ||= await api(`/api/peer?d=${state.dist.id}`);
    if (!own.peer.address) { own.error = "This distributor has no public Fiber address set up for browser shops."; return; }
    try { await own.fiber.connectPeer({ address: own.peer.address }); } catch { /* already connected */ }
    own.peerOk = (await own.fiber.listPeers()).peers.length > 0;
    const { channels } = await own.fiber.listChannels({});
    const mine = channels.filter((c) => c.pubkey === own.peer.pubkey);
    own.channel = mine.find((c) => c.state?.state_name === "ChannelReady") || mine[0] || null;
    own.balanceCkb = Number(await own.signer.getBalance()) / 1e8;
  }
  const ownFloatCkb = () => (own.channel?.local_balance ? Number(BigInt(own.channel.local_balance)) / 1e8 : 0);
  const channelReady = () => (mode === "demo" ? (liq ? liq.available : true) : own.channel?.state?.state_name === "ChannelReady");
  const floatTu = () => (mode === "own" ? Math.floor(ownFloatCkb() * 100) : liq?.float_tu);
  const openOwnChannel = () => own.fiber.openChannel({ pubkey: own.peer.pubkey, funding_amount: "0xba43b7400", public: false });

  // ---------- selection ----------
  const avail = (i) => (i.expected_on_shelf ?? i.on_shelf) - queuedUnits(i.sku);
  const current = () => state.items.find((i) => i.sku === selected) || state.items.find((i) => avail(i) > 0) || state.items[0];
  function order() {
    const i = current(); if (!i) return null;
    const q = Math.max(1, Math.min(qty, Math.max(1, avail(i))));
    return { i, q, ws: q * (i.wholesale || 0), retail: q * i.retail, margin: q * (i.retail - (i.wholesale || 0)) };
  }

  // ---------- rendering ----------
  function renderSetup() {
    $("#modebox").hidden = !isOwner;
    $("#setup-card").hidden = !isOwner;
    if (!isOwner) return;
    $("#mode-group").querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
    const demoBtn = $("#mode-group button[data-mode='demo']");
    if (demoBtn) demoBtn.textContent = state?.install ? "This PC's till" : "Demo shop";
    const set = (id, st, text) => { $(id).dataset.state = st; const t = $(`${id}-status`); if (t) t.textContent = text; };
    const demo = mode === "demo";
    $("#btn-start-node").hidden = demo; $("#btn-faucet-link").hidden = demo; $("#btn-faucet-claim").hidden = demo; $("#btn-open-channel").hidden = demo;
    if (demo) {
      set("#step-node", "done", "Runs on the server. Connected.");
      set("#step-fund", "done", "Funded by the server.");
      set("#step-channel", channelReady() ? "done" : "active", channelReady() ? "Channel open." : "Waiting for the channel.");
      $("#setup-overall-badge").textContent = channelReady() ? "Demo shop ready" : "Waiting"; return;
    }
    const st = own.channel?.state?.state_name, ready = st === "ChannelReady";
    set("#step-node", own.started && own.peerOk ? "done" : "active", own.error || (own.started ? (own.peerOk ? "Browser node running and connected to the distributor." : (self.crossOriginIsolated ? "Node running. Connecting to the distributor…" : "This page is not cross-origin isolated, so the node cannot run.")) : own.starting ? "Starting the Fiber node (a few seconds)…" : (self.crossOriginIsolated ? "Cross-origin isolation active. Ready to start." : "Warning: COOP/COEP headers missing (crossOriginIsolated is false).")));
    $("#btn-start-node").disabled = own.started || own.starting;
    set("#step-fund", own.balanceCkb >= 520 || own.channel ? "done" : own.started ? "active" : "idle", own.started ? `Wallet ${own.balanceCkb.toFixed(2)} CKB (opening a channel needs 520). Address: ${own.address}` : "Claim testnet CKB from the faucet once the node is running.");
    $("#btn-faucet-claim").disabled = !own.started || own.balanceCkb >= 520;
    set("#step-channel", ready ? "done" : own.channel ? "active" : own.balanceCkb >= 520 ? "active" : "idle", ready ? `Channel ready. Float ${ownFloatCkb().toFixed(2)} CKB.` : own.channel ? `Channel opening (${esc((st || "").replace(/([A-Z])/g, " $1").trim())}). About two minutes, keep this tab open.` : "Takes about 2 minutes to confirm.");
    $("#btn-open-channel").disabled = !!own.channel || own.balanceCkb < 520;
    $("#setup-overall-badge").textContent = ready ? "Ready" : "Setting up";
  }
  function renderOwner() {
    const el = $("#owner"); el.hidden = !isOwner; if (!isOwner) return;
    const s = state, f = floatTu(), need = liq?.three_day_need_tu ?? 0, low = f != null && f < need;
    el.innerHTML = `<div class="card"><span class="card-eyebrow">Float in the Fiber channel</span><div class="metric-num tabular ${low ? "bad-text" : ""}">${f == null ? "–" : `${f} tu`}</div><p class="list-meta">${f == null ? "Float not readable right now." : `${low ? "Low: " : ""}Three days of sales is about ${need} tu.${low ? " Open a replenishment channel before this runs dry." : ""}`}</p><button type="button" class="btn btn-sm" data-act="rotate" style="margin-top:8px">Open a replenishment channel</button></div>
      <div class="card"><span class="card-eyebrow">Credit across distributors</span><div class="metric-num tabular">${exposure ? `${exposure.total_open_unpaid_tu} tu` : "–"}</div><p class="list-meta">${exposure ? `Limit ${s.score.limit} tu` : ""}</p></div>
      <div class="card"><span class="card-eyebrow">Tier</span><div class="metric-num">${esc(s.score.tier)}</div><p class="list-meta">${esc(s.score.notes[0] || `Score ${s.score.total}`)}</p></div>`;
    const fb = $("#float-badge"); fb.hidden = f == null; $("#pos-channel-balance").textContent = `${f} tu`;
  }
  function renderOps() {
    const s = state;
    if (!isOwner) { $("#opsbox").hidden = true; $("#retbox").hidden = true; $("#settle").hidden = true; return; }
    const waiting = s.ops.filter((o) => o.status === "WAITING_SHOP");
    $("#opsbox").hidden = !waiting.length;
    $("#ops").innerHTML = waiting.map((o) => `<tr><td>${o.type === "COUNT" ? `Blind count by ${esc(actorName(o.by))}: ${o.fields.variance_units ? `${o.fields.variance_units} unit(s) short (${o.fields.counted.filter((c) => c.class).map((c) => `${esc(skuName(c.sku, s.items))}: ${esc(REASON_LABEL[c.class] || c.class)}`).join(", ")})` : "everything matches"}` : `Delivery of ${o.fields.qty} × ${esc(skuName(o.fields.sku, s.items))}, ${o.fields.wholesale_value} tu${o.fields.batch ? `, batch ${esc(o.fields.batch)}` : ""}${o.fields.expiry ? `, expires ${esc(o.fields.expiry)}` : ""}`}</td>
      <td class="n"><button type="button" class="btn btn-sm" data-ack="${o.id}">Co-sign</button> <button type="button" class="btn btn-sm" data-rej="${o.id}">Reject</button></td></tr>`).join("");
    const retItems = s.items.filter((i) => i.expected_on_shelf > 0);
    $("#retbox").hidden = !retItems.length;
    if (retItems.length) {
      const prevSku = $("#rsku").value;
      const sig = retItems.map((i) => i.sku).join(",");
      if ($("#rsku").dataset.sig !== sig) {
        $("#rsku").dataset.sig = sig;
        $("#rsku").innerHTML = retItems.map((i) => `<option value="${i.sku}">${esc(i.name)}</option>`).join("");
        if (retItems.some((i) => i.sku === prevSku)) $("#rsku").value = prevSku;
      }
    }
    const open = s.items.filter((i) => i.open > 0), sig = JSON.stringify(open.map((i) => [i.sku, i.open, busy, channelReady(), online()]));
    $("#settle").hidden = !open.length;
    if (sig !== settleSig) {
      settleSig = sig;
      $("#settlebtns").innerHTML = open.map((i) => `<div class="row-inline"><span>${i.open} × ${esc(i.name)} missing (${i.wholesale} tu each)</span><label>Pay for <input class="input" type="number" min="1" max="${i.open}" value="${i.open}" data-sq="${i.sku}" style="width:70px"></label><button type="button" class="btn-graphic" data-settle="${i.sku}" ${channelReady() && !busy && online() ? "" : "disabled"}>Pay now</button></div>`).join("");
    }
  }
  function renderGrid() {
    $("#sku-grid").innerHTML = state.items.map((i) => {
      const a = avail(i), qd = queuedUnits(i.sku);
      return `<button type="button" class="sku-card ${i.sku === current()?.sku ? "is-selected" : ""} ${a < 1 ? "is-out" : ""}" data-sku="${esc(i.sku)}" aria-label="Select ${esc(i.name)}, ${a} left">
        <div class="sku-card-art">${prodArt(i)}</div>
        <div><div style="font-weight:700;font-size:13.5px">${esc(i.name)}</div>
          <div class="list-meta tabular">${a} on shelf${qd ? ` · ${qd} queued` : ""}</div>
          <div class="list-meta mono">${esc(i.barcode)}</div></div>
        <div class="row-between" style="margin-top:auto"><strong class="tabular" style="font-size:14.5px">${isOwner ? `${fmt(i.wholesale)} tu` : `${fmt(i.retail)} tu`}</strong>${a < 1 ? `<span class="badge badge-danger">Out of stock</span>` : isOwner ? `<span class="badge badge-live">+${fmt(i.retail - i.wholesale)} kept</span>` : `<span class="list-meta">retail</span>`}</div>
      </button>`;
    }).join("");
  }
  function renderCheckout() {
    const o = order(), ready = channelReady();
    document.querySelectorAll("[data-owner]").forEach((el) => (el.hidden = !isOwner));
    if (!o) return;
    $("#checkout-sku-art").innerHTML = prodArt(o.i);
    $("#checkout-sku-name").textContent = o.i.name;
    $("#checkout-unit-price").textContent = isOwner ? `Wholesale: ${fmt(o.i.wholesale)} tu · Retail: ${fmt(o.i.retail)} tu` : `Retail: ${fmt(o.i.retail)} tu`;
    $("#checkout-qty").textContent = o.q;
    $("#checkout-retail-total").textContent = `${fmt(o.retail)} tu`; $("#checkout-margin-total").textContent = `${fmt(o.margin)} tu`; $("#checkout-wholesale-total").textContent = `${fmt(o.ws)} tu`;
    $("#qty-plus").disabled = o.q >= avail(o.i); $("#qty-minus").disabled = o.q <= 1;
    const f = floatTu(), low = isOwner && f != null && o.ws > f, out = avail(o.i) < 1;
    const err = tillError || (out ? "Out of stock — ask the distributor to restock." : low ? `The channel float is ${f} tu and this sale needs ${fmt(o.ws)} tu. Open a replenishment channel or sell fewer.` : "");
    const pe = $("#pos-error"); pe.hidden = !err; pe.textContent = err;
    const stuck = !o.q || out || busy || low || (online() && !ready);
    $("#btn-pay-sale").disabled = stuck; $("#btn-pay-spinner").hidden = !busy;
    $("#btn-pay-label").textContent = busy ? "Settling over Fiber…" : online() ? "Record Sale & Pay Wholesale" : "Record Sale (queue, no signal)";
    $("#pay-note").textContent = isOwner ? "One real Fiber payment." : "Paid by the owner's node.";
  }
  function showReceipt() {
    const r = receipt; $("#pos-receipt").hidden = !r; if (!r) return;
    $("#receipt-title").textContent = r.queued ? "Sold with no signal" : "Sale Settled on Fiber";
    $("#receipt-badge").textContent = r.queued ? "Queued" : "Verified"; $("#receipt-badge").className = `badge ${r.queued ? "badge-sim" : "badge-live"}`;
    $("#receipt-timestamp").textContent = r.queued ? "Counts as paid only once Fiber confirms it." : r.time;
    $("#receipt-item").textContent = r.name; $("#receipt-qty").textContent = r.q;
    $("#receipt-amount-label").textContent = isOwner ? "Wholesale paid" : "Customer cash";
    $("#receipt-amount").textContent = `${fmt(isOwner ? r.ws : r.retail)} tu`;
    const fl = floatTu(); $("#receipt-balance").parentElement.hidden = !isOwner; $("#receipt-balance").textContent = fl != null ? `${fl} tu` : "—";
    $("#receipt-hash-box").hidden = !r.hash; $("#receipt-hash").textContent = r.hash || ""; $("#receipt-copy-hash").dataset.copy = r.hash || "";
  }
  const QSTATE = { QUEUED_OFFLINE: "Queued offline", SETTLING: "Settling…", RECONCILE_REQUIRED: "Needs review" };
  function render() {
    const s = state; if (!s) return;
    $("#title").textContent = `Shop Till · ${cleanName(s.shop.name)}`;
    UI.setConnectionStatus(online() && (mode === "own" ? own.peerOk : s.channel?.ok !== false) ? "online" : "offline", online() ? (mode === "own" ? (own.peerOk ? "Own node connected" : "Own node starting") : (s.install ? "Local till node" : "Demo shop node")) : "No signal");
    renderSetup(); renderOwner(); renderOps(); renderGrid(); renderCheckout(); showReceipt();
    const net = $("#net"); net.textContent = online() ? "Online" : "No signal: sales are queued"; net.className = `badge ${online() ? "badge-live" : "badge-danger"}`;
    $("#qbox").hidden = !queue.length; $("#qcap").textContent = s.offline_cap_units;
    $("#queue").innerHTML = queue.map((q) => `<tr><td>${esc(skuName(q.sku, s.items))}</td><td class="n">${q.qty}</td><td>${badge(q.state === "RECONCILE_REQUIRED" ? "badge-danger" : "badge-mock", QSTATE[q.state] || q.state)}</td><td>${esc(q.note ? humanError(q.note) : "—")} ${q.state === "RECONCILE_REQUIRED" ? `<button type="button" class="btn btn-sm" data-qdel="${q.id}">Remove</button>` : ""}</td></tr>`).join("");
  }
  const renderPays = () => { $("#pays").innerHTML = pays.length ? pays.slice().reverse().map((p) => `<tr><td>${p.t}</td><td>${esc(p.what)}</td><td class="n">${p.amount} tu</td><td class="mono">${esc(short(p.hash || ""))}</td><td>${p.result}</td></tr>`).join("") : '<tr><td colspan="5" class="list-meta">Nothing paid from this page yet.</td></tr>'; };

  // ---------- paying ----------
  async function payOnce(kind, sku, qty, order_id) {
    if (mode === "demo") {
      const r = await api("/api/demo-sale", { kind, sku, qty, order_id });
      return { amount: r.amount_tu, hash: r.payment_hash };
    }
    const inv = await api("/api/invoice", { kind, sku, qty, order_id });
    const needCkb = inv.amount_tu * 0.01;
    if (ownFloatCkb() < needCkb + 1) throw new Error(`Not enough float in the channel: this payment needs ${needCkb.toFixed(2)} CKB and the channel has ${ownFloatCkb().toFixed(2)} CKB. Open a replenishment channel.`);
    let sent; try { sent = await own.fiber.sendPayment({ invoice: inv.invoice }); }
    catch (e) { sent = await own.fiber.getPayment({ payment_hash: inv.payment_hash }).catch(() => { throw e; }); } // a timeout is not a failure: ask the node first
    let status = sent.status; const hash = sent.payment_hash || inv.payment_hash;
    for (let i = 0; i < 40 && status !== "Success" && status !== "Failed"; i++) { await new Promise((r) => setTimeout(r, 750)); status = (await own.fiber.getPayment({ payment_hash: hash })).status; }
    if (status !== "Success") throw new Error(`Fiber payment ${status}. Nothing was logged.`);
    await api("/api/confirm", { payment_hash: inv.payment_hash });
    return { amount: inv.amount_tu, hash: inv.payment_hash };
  }
  async function pay(kind, sku, qty, order_id = crypto.randomUUID()) {
    busy = true; render();
    const row = { t: new Date().toLocaleTimeString(), what: `${kind === "sale" ? "Sale" : "Settle missing"} · ${skuName(sku, state?.items)} × ${qty}${mode === "demo" ? " (demo)" : ""}`, amount: "…", result: "Paying over Fiber…" };
    pays.push(row); renderPays();
    let out = null;
    try {
      const r = await payOnce(kind, sku, qty, order_id); row.amount = r.amount; row.hash = r.hash;
      row.result = badge("badge-live", "Real Fiber payment, logged");
      out = r;
    } catch (e) { row.result = `${badge("badge-danger", "Failed")} ${esc(humanError(e))}`; out = { error: e }; }
    busy = false; renderPays(); await tick(); return out;
  }

  // One sale = one real Fiber payment. With no signal the sale is queued instead and settles later.
  async function paySale() {
    if (busy) return; // double-tap guard
    const o = order(); if (!o) return;
    if (!online()) {
      if (queuedUnits() + o.q > state.offline_cap_units) { tillError = `No signal and ${queuedUnits()} units are already waiting. At most ${state.offline_cap_units} can be queued. Reconnect and settle first.`; return render(); }
      await qPut({ id: crypto.randomUUID(), ledger: getLedger(), kind: "sale", sku: o.i.sku, qty: o.q, state: "QUEUED_OFFLINE", created: Date.now(), attempts: 0 });
      queue = await qAll(); tillError = ""; receipt = { name: o.i.name, q: o.q, ws: o.ws, retail: o.retail, hash: "", queued: true, time: "" }; qty = 1; return render();
    }
    tillError = "";
    const r = await pay("sale", o.i.sku, o.q);
    if (r.error) { tillError = humanError(r.error); return render(); }
    receipt = { name: o.i.name, q: o.q, ws: o.ws, retail: o.retail, hash: r.hash, queued: false, time: new Date().toLocaleString() }; qty = 1;
    toast(`Sale settled: ${short(r.hash)}`); render();
  }
  async function addByBarcode(code) {
    const it = state.items.find((i) => i.barcode === code.trim()); if (!it) return say($("#smsg"), "No item has that barcode.", "bad");
    say($("#smsg"), "", ""); selected = it.sku; qty = 1; receipt = null; render();
  }
  let draining = false;
  async function drain() {
    if (busy || draining || !online() || !channelReady()) return;
    draining = true; let drained = 0;
    for (const q of queue.filter((x) => x.state === "QUEUED_OFFLINE")) {
      q.state = "SETTLING"; await qPut(q); queue = await qAll(); render();
      if (drained++) await new Promise((r) => setTimeout(r, 1700));
      const r = await pay(q.kind, q.sku, q.qty, q.id);
      if (!r.error) { await qDel(q.id); }
      else {
        const net = r.error instanceof TypeError || /One demo payment at a time/.test(r.error.message);
        if (!net) q.attempts++;
        q.state = !net && (q.attempts >= 3 || /reconcil|Only \d+ unit|already/i.test(r.error.message)) ? "RECONCILE_REQUIRED" : "QUEUED_OFFLINE"; q.note = r.error.message; await qPut(q);
      }
      queue = await qAll();
    }
    draining = false; render();
  }

  // ---------- events ----------
  const act = async (fn, okText) => { try { await fn(); if (okText) toast(okText); } catch (e) { toast(humanError(e), true); } tick(); };
  window.ConsignHooks.onStartNode = () => startOwn();
  window.ConsignHooks.onOpenChannel = () => act(async () => { await openOwnChannel(); }, "Opening channel. About two minutes.");
  document.addEventListener("click", async (ev) => {
    const t = ev.target.closest("button, [data-sku]"); if (!t || t.disabled) return;
    const d = t.dataset;
    if (d.sku) { selected = d.sku; qty = 1; receipt = null; tillError = ""; return render(); }
    if (d.mode) {
      mode = d.mode; localStorage.setItem("consign-mode", mode);
      if (mode === "own") {
        $("#setup-body").hidden = false;
        $("#setup-toggle").setAttribute("aria-expanded", "true");
        $("#setup-chevron").textContent = "Hide";
        startOwn();
      }
      return tick();
    }
    if (d.settle) { const sku = d.settle, n = Number(document.querySelector(`[data-sq="${sku}"]`).value); pay("settle", sku, n); }
    if (d.ack) act(() => api("/api/ops/ack", { id: d.ack }), "Co-signed and logged.");
    if (d.rej) act(() => api("/api/ops/reject", { id: d.rej }), "Rejected.");
    if (d.qdel) { await qDel(d.qdel); queue = await qAll(); render(); }
    if (t.id === "btn-faucet-claim") act(() => api("/api/faucet", { address: own.address }), "Faucet claim sent. Funds arrive in about a minute.");
    if (d.act === "rotate") act(async () => {
      if (mode === "own") { if (own.balanceCkb < 520) throw new Error("The wallet needs at least 520 CKB. Use the faucet first."); await openOwnChannel(); toast("Second channel opening, about two minutes. Close the drained one cooperatively afterwards."); }
      else { const r = await api("/api/liquidity/rotate", {}); toast(r.note); }
    });
  });
  $("#qty-minus").onclick = () => { qty = Math.max(1, qty - 1); receipt = null; render(); };
  $("#qty-plus").onclick = () => { const o = order(); if (o && qty < avail(o.i)) qty++; receipt = null; render(); };
  $("#btn-pay-sale").onclick = () => paySale();
  $("#receipt-new-sale").onclick = () => { receipt = null; qty = 1; render(); };
  $("#offline").onchange = () => { render(); drain(); };
  addEventListener("online", () => drain());
  $("#bc").addEventListener("keydown", (e) => { if (e.key !== "Enter") return; const v = $("#bc").value; $("#bc").value = ""; addByBarcode(v); });
  $("#scan").onclick = async () => { try { $("#vid").hidden = false; const c = await scanOnce($("#vid")); await addByBarcode(c); } catch (e) { toast(humanError(e), true); } $("#vid").hidden = true; };
  $("#form-return").onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = $("#rgo"); btn.disabled = true;
    await act(() => api("/api/return", { sku: $("#rsku").value, qty: Number($("#rqty").value), reason: $("#rwhy").value }), "Return proposed. The distributor co-signs to confirm.");
    btn.disabled = false;
  };

  async function tick() {
    try {
      state = await api("/api/state");
      if (isOwner) { [liq, exposure] = await Promise.all([api("/api/liquidity").catch(() => null), api("/api/exposure").catch(() => null)]); }
      if (mode === "own") await pollOwn();
    } catch (e) { console.warn(e); }
    render(); drain();
  }
  if (mode === "own") {
    $("#setup-body").hidden = false;
    $("#setup-toggle").setAttribute("aria-expanded", "true");
    $("#setup-chevron").textContent = "Hide";
    startOwn();
  }
  await tick(); setInterval(() => { if (!busy) tick(); }, 4000);
}

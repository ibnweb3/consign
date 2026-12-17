import { api, $, esc, short, boot, say, scanOnce, getLedger } from "/common.js";
const me = await boot("shop.html", ["shop_owner", "shop_cashier"]);
if (me) run();

async function run() {
  const isOwner = me.user.role === "shop_owner";
  let mode = isOwner && localStorage.getItem("consign-mode") === "own" ? "own" : "demo";
  let busy = false, state = null, liq = null, exposure = null, settleSig = "";
  const pays = [];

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
    if (own.started || own.starting) return; own.starting = true;
    try {
      const [{ Fiber, randomSecretKey }, { parseDocument }, { ccc }] = await Promise.all([import("@nervosnetwork/fiber-js"), import("yaml"), import("@ckb-ccc/core")]);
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
      cfg.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/8228"); cfg.setIn(["fiber", "bootnode_addrs"], []);
      await own.fiber.start(cfg.toString(), fiberKey, ckbKey, undefined, "info", "testnet:consign");
      own.started = true;
    } catch (e) { own.error = String(e.message || e); }
    own.starting = false;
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

  // ---------- rendering ----------
  const avail = (i) => (i.expected_on_shelf ?? i.on_shelf) - queuedUnits(i.sku);
  function render() {
    const s = state; if (!s) return;
    $("#title").textContent = `Shop till: ${s.shop.name}, supplied by ${s.dist.name}`;
    $("#modebox").hidden = !isOwner;
    document.querySelectorAll("input[name=mode]").forEach((r) => (r.checked = r.value === mode));
    $("#own-cards").hidden = !(isOwner && mode === "own");
    $("#ownercards").hidden = !isOwner;
    if (isOwner && mode === "own") {
      const st = own.channel?.state?.state_name;
      $("#conn").textContent = own.error ? "Node failed" : !own.started ? "Starting…" : own.peerOk ? "Connected" : "Connecting…";
      $("#connsub").textContent = own.error || (own.started ? (self.crossOriginIsolated ? "Fiber node running in this tab." : "This page is not cross-origin isolated, so the node cannot run.") : "Loading the Fiber node (a few seconds).");
      $("#chan").textContent = st === "ChannelReady" ? "Ready" : st ? st.replace(/([A-Z])/g, " $1").trim() : "None";
      $("#chansub").textContent = own.channel ? "Private channel to the distributor." : "Needs the one-time setup below.";
      $("#float").textContent = own.channel ? `${ownFloatCkb().toFixed(2)} CKB` : "–";
      const need = own.started && own.peerOk && st !== "ChannelReady";
      $("#setup").hidden = !need;
      if (need) {
        $("#setuptext").textContent = !own.channel ? `Wallet balance ${own.balanceCkb.toFixed(2)} CKB. Opening a channel needs at least 520 CKB of test funds, then about two minutes.` : "Channel is opening. This takes about two minutes. Keep this tab open.";
        $("#fund").disabled = own.balanceCkb >= 520; $("#open").disabled = !!own.channel || own.balanceCkb < 520;
      }
    } else $("#setup").hidden = true;

    if (isOwner) {
      const floatTu = mode === "own" ? Math.floor(ownFloatCkb() * 100) : liq?.float_tu;
      $("#liq").textContent = floatTu == null ? "–" : `${floatTu} tu`;
      const need = liq?.three_day_need_tu ?? 0, low = floatTu != null && floatTu < need;
      $("#liqsub").textContent = floatTu == null ? "Float not readable right now." : `${low ? "Low: " : ""}Three days of wholesale payments is about ${need} tu (${liq?.basis}).${low ? " Open a replenishment channel before this runs dry." : ""}`;
      $("#liq").className = `big ${low ? "bad-text" : ""}`;
      $("#exp").textContent = exposure ? `${exposure.total_open_unpaid_tu} tu` : "–";
      $("#expsub").textContent = exposure ? `Unpaid stock across ${exposure.rows.length} distributor(s): ${exposure.rows.map((r) => `${r.distributor.replace(" [Mock identity]", "")} ${r.open_unpaid_tu}`).join(", ")}. Limit with this distributor: ${state.score.limit} tu.` : "";
      $("#tier").textContent = s.score.tier; $("#tiersub").textContent = s.score.notes[0] || `Score ${s.score.total}. Higher scores earn a higher limit.`;
      const waiting = s.ops.filter((o) => o.status === "WAITING_SHOP");
      $("#opsbox").hidden = !waiting.length;
      $("#ops").innerHTML = waiting.map((o) => `<tr><td>${o.type === "COUNT" ? `Blind count by ${esc(o.by)}: ${o.fields.variance_units ? `${o.fields.variance_units} unit(s) short (${o.fields.counted.filter((c) => c.class).map((c) => `${esc(c.sku)} ${esc(c.class)}`).join(", ")})` : "everything matches"}` : `Delivery of ${o.fields.qty} × ${esc(o.fields.sku)}, ${o.fields.wholesale_value} tu${o.fields.batch ? `, batch ${esc(o.fields.batch)}` : ""}${o.fields.expiry ? `, expires ${esc(o.fields.expiry)}` : ""}`}</td>
        <td class="n"><button data-ack="${o.id}">Co-sign</button> <button class="ghost" data-rej="${o.id}">Reject</button></td></tr>`).join("");
      $("#retbox").hidden = false;
      if (!$("#rsku").options.length) $("#rsku").innerHTML = s.items.map((i) => `<option value="${i.sku}">${esc(i.name)}</option>`).join("");
      const open = s.items.filter((i) => i.open > 0), sig = JSON.stringify(open.map((i) => [i.sku, i.open, busy, channelReady()]));
      $("#settle").hidden = !open.length;
      if (sig !== settleSig) {
        settleSig = sig;
        $("#settlebtns").innerHTML = open.map((i) => `<div class="row"><span>${i.open} × ${esc(i.name)} missing (${i.wholesale} tu each)</span><label class="sr">Pay for <input type="number" min="1" max="${i.open}" value="${i.open}" data-sq="${i.sku}" style="width:70px"></label><button class="warn" data-settle="${i.sku}" ${channelReady() && !busy && online() ? "" : "disabled"}>Pay now</button></div>`).join("");
      }
    } else { $("#opsbox").hidden = true; $("#retbox").hidden = true; $("#settle").hidden = true; }

    const ok = channelReady() && !busy;
    $("#ihead").innerHTML = isOwner ? "<tr><th>Item</th><th>Barcode</th><th class=\"n\">Retail</th><th class=\"n\">Wholesale paid</th><th class=\"n\">On shelf</th><th></th></tr>" : "<tr><th>Item</th><th>Barcode</th><th class=\"n\">Retail</th><th class=\"n\">On shelf</th><th></th></tr>";
    $("#items").innerHTML = s.items.map((i) => {
      const a = avail(i), q = queuedUnits(i.sku);
      return `<tr><td>${esc(i.name)}</td><td class="mono">${esc(i.barcode)}</td><td class="n">${i.retail} tu</td>${isOwner ? `<td class="n">${i.wholesale} tu</td>` : ""}<td class="n">${a}${q ? ` <span class="tag">${q} queued</span>` : ""}</td><td class="n"><button data-sku="${i.sku}" ${a < 1 || (online() && !ok) ? "disabled" : ""}>Sell 1</button> <span class="badge b-mock">Demo customer</span></td></tr>`;
    }).join("");
    $("#net").textContent = online() ? "Online" : "No signal: sales are queued"; $("#net").className = `tag ${online() ? "" : "bad-text"}`;
    $("#qbox").hidden = !queue.length; $("#qcap").textContent = s.offline_cap_units;
    $("#queue").innerHTML = queue.map((q) => `<tr><td>${esc(q.sku)}</td><td class="n">${q.qty}</td><td><span class="badge ${q.state === "RECONCILE_REQUIRED" ? "b-bad" : "b-mock"}">${q.state}</span></td><td>${esc(q.note || "")} ${q.state === "RECONCILE_REQUIRED" ? `<button class="ghost" data-qdel="${q.id}">Remove</button>` : ""}</td></tr>`).join("");
  }
  const renderPays = () => { $("#pays").innerHTML = pays.slice().reverse().map((p) => `<tr><td>${p.t}</td><td>${esc(p.what)}</td><td class="n">${p.amount} tu</td><td class="mono">${esc(short(p.hash || ""))}</td><td>${p.result}</td></tr>`).join(""); };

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
    const row = { t: new Date().toLocaleTimeString(), what: `${kind === "sale" ? "Sale" : "Settle missing"} ${sku} × ${qty}${mode === "demo" ? " (demo shop)" : ""}`, amount: "…", result: "Paying over Fiber…" };
    pays.push(row); renderPays();
    let out = null;
    try {
      const r = await payOnce(kind, sku, qty, order_id); row.amount = r.amount; row.hash = r.hash;
      row.result = '<span class="badge b-real">Real Fiber payment, logged</span>';
      say($("#smsg"), `Paid ${r.amount} tu to the distributor over Fiber and logged it.`, "ok"); out = r;
    } catch (e) { row.result = `<span class="badge b-bad">Failed</span> ${esc(e.message)}`; say($("#smsg"), e.message, "bad"); out = { error: e }; }
    busy = false; renderPays(); tick(); return out;
  }

  async function sell(sku) {
    const item = state.items.find((i) => i.sku === sku);
    if (!item || avail(item) < 1) return;
    const id = crypto.randomUUID();
    if (online()) return pay("sale", sku, 1, id);
    if (queuedUnits() + 1 > state.offline_cap_units) return say($("#smsg"), `No signal and ${state.offline_cap_units} units are already waiting. Reconnect and settle before selling more.`, "bad");
    await qPut({ id, ledger: getLedger(), kind: "sale", sku, qty: 1, state: "QUEUED_OFFLINE", created: Date.now(), attempts: 0 });
    queue = await qAll(); say($("#smsg"), "Sold with no signal. Queued: it counts as paid only once Fiber confirms it.", ""); render();
  }
  let draining = false;
  async function drain() {
    if (busy || draining || !online() || !channelReady()) return;
    draining = true; let drained = 0;
    for (const q of queue.filter((x) => x.state === "QUEUED_OFFLINE")) {
      q.state = "SETTLING"; await qPut(q); queue = await qAll(); render();
      if (drained++) await new Promise((r) => setTimeout(r, 1700)); // the demo node takes one payment at a time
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
  const act = async (fn, el, okText) => { try { await fn(); if (okText) say(el, okText, "ok"); } catch (e) { say(el, e.message, "bad"); } tick(); };
  document.addEventListener("click", async (ev) => {
    const b = ev.target.closest("button"); if (!b || b.disabled) return;
    if (b.dataset.sku) sell(b.dataset.sku);
    if (b.dataset.settle) { const sku = b.dataset.settle, n = Number(document.querySelector(`[data-sq="${sku}"]`).value); pay("settle", sku, n); }
    if (b.dataset.ack) act(() => api("/api/ops/ack", { id: b.dataset.ack }), $("#omsg"), "Co-signed and logged.");
    if (b.dataset.rej) act(() => api("/api/ops/reject", { id: b.dataset.rej }), $("#omsg"), "Rejected.");
    if (b.dataset.qdel) { await qDel(b.dataset.qdel); queue = await qAll(); render(); }
  });
  document.querySelectorAll("input[name=mode]").forEach((r) => r.addEventListener("change", () => { mode = r.value; localStorage.setItem("consign-mode", mode); if (mode === "own") startOwn(); tick(); }));
  $("#offline").onchange = () => { render(); drain(); };
  addEventListener("online", () => drain());
  $("#bc").addEventListener("keydown", (e) => { if (e.key !== "Enter") return; const it = state.items.find((i) => i.barcode === $("#bc").value.trim()); if (!it) return say($("#smsg"), "No item has that barcode.", "bad"); $("#bc").value = ""; sell(it.sku); });
  $("#scan").onclick = async () => { try { $("#vid").hidden = false; const c = await scanOnce($("#vid")); const it = state.items.find((i) => i.barcode === c); if (!it) throw new Error("No item has that barcode."); sell(it.sku); } catch (e) { say($("#smsg"), e.message, "bad"); } $("#vid").hidden = true; };
  $("#fund").onclick = () => act(() => api("/api/faucet", { address: own.address }), $("#smsg"), "Faucet claim sent. Funds arrive in about a minute.");
  $("#open").onclick = () => act(() => own.fiber.openChannel({ pubkey: own.peer.pubkey, funding_amount: "0xba43b7400", public: false }), $("#smsg"), "Opening channel. About two minutes.");
  $("#rotate").onclick = () => act(async () => {
    if (mode === "own") { if (own.balanceCkb < 520) throw new Error("The wallet needs at least 520 CKB. Use the faucet first."); await own.fiber.openChannel({ pubkey: own.peer.pubkey, funding_amount: "0xba43b7400", public: false }); say($("#lmsg"), "Second channel opening, about two minutes. Close the drained one cooperatively afterwards.", "ok"); }
    else { const r = await api("/api/liquidity/rotate", {}); say($("#lmsg"), r.note, "ok"); }
  }, $("#lmsg"));
  $("#rgo").onclick = () => act(() => api("/api/return", { sku: $("#rsku").value, qty: Number($("#rqty").value), reason: $("#rwhy").value }), $("#rmsg"), "Return proposed. The distributor co-signs to confirm.");

  async function tick() {
    try {
      state = await api("/api/state");
      if (isOwner) { [liq, exposure] = await Promise.all([api("/api/liquidity").catch(() => null), api("/api/exposure").catch(() => null)]); }
      if (mode === "own") await pollOwn();
    } catch (e) { console.warn(e); }
    render(); drain();
  }
  if (mode === "own") startOwn();
  await tick(); setInterval(() => { if (!busy) tick(); }, 4000);
}

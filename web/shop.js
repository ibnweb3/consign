import { api, $, esc, short, boot, say, scanOnce, getLedger, SVG, toast } from "/common.js";
import { artFor } from "/art.js";
const me = await boot("shop.html", ["shop_owner", "shop_cashier"]);
if (me) run();

async function run() {
  const isOwner = me.user.role === "shop_owner";
  let mode = isOwner && localStorage.getItem("consign-mode") === "own" ? "own" : "demo";
  let busy = false, state = null, liq = null, exposure = null, settleSig = "", tillError = "", receipt = null;
  const cart = {};
  const pays = [];
  const fmt = (n) => (Number.isInteger(n) ? String(n) : Number(n).toFixed(1));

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
  const floatTu = () => (mode === "own" ? Math.floor(ownFloatCkb() * 100) : liq?.float_tu);

  // ---------- cart ----------
  const avail = (i) => (i.expected_on_shelf ?? i.on_shelf) - queuedUnits(i.sku);
  function cartSummary() {
    let ws = 0, retail = 0, count = 0; const items = [];
    for (const i of state.items) { const q = cart[i.sku] || 0; if (q > 0) { ws += q * (i.wholesale || 0); retail += q * i.retail; count += q; items.push({ ...i, q }); } }
    return { ws, retail, margin: retail - ws, count, items };
  }
  function setQty(sku, d) {
    const i = state.items.find((x) => x.sku === sku); if (!i) return;
    const next = (cart[sku] || 0) + d;
    if (d > 0 && next > avail(i)) { toast(`Only ${avail(i)} left`, true); return; }
    if (next <= 0) delete cart[sku]; else cart[sku] = next;
    receipt = null; tillError = ""; render();
  }

  // ---------- rendering ----------
  const stat = (cls, t) => `<span class="chip chip-${cls}">${t}</span>`;
  function renderOwn() {
    const st = own.channel?.state?.state_name;
    const need = own.started && own.peerOk && st !== "ChannelReady";
    $("#own").innerHTML = !(isOwner && mode === "own") ? "" : `<div class="grid">
      <div class="card"><h3>Connection</h3><div class="big" style="font-size:22px">${own.error ? "Node failed" : !own.started ? "Starting…" : own.peerOk ? "Connected" : "Connecting…"}</div><p class="sub">${esc(own.error || (own.started ? (self.crossOriginIsolated ? "Fiber node running in this tab." : "This page is not cross-origin isolated, so the node cannot run.") : "Loading the Fiber node (a few seconds)."))}</p></div>
      <div class="card"><h3>Channel</h3><div class="big" style="font-size:22px">${st === "ChannelReady" ? "Ready" : st ? esc(st.replace(/([A-Z])/g, " $1").trim()) : "None"}</div><p class="sub">${own.channel ? "Private channel to the distributor." : "Needs the one-time setup below."}</p></div>
      <div class="card"><h3>Float left in channel</h3><div class="big" style="font-size:22px">${own.channel ? `${ownFloatCkb().toFixed(2)} CKB` : "–"}</div><p class="sub">What the shop can still pay with. Keep this browser's data: the node's channel state lives in it.</p></div></div>
      ${need ? `<section style="margin-top:14px"><h2>One-time setup</h2><p>${!own.channel ? `Wallet balance ${own.balanceCkb.toFixed(2)} CKB. Opening a channel needs at least 520 CKB of test funds, then about two minutes.` : "Channel is opening. This takes about two minutes. Keep this tab open."}</p>
        <div class="row"><button data-act="fund" ${own.balanceCkb >= 520 ? "disabled" : ""}>Get test CKB from the faucet</button><button class="ghost" data-act="open" ${own.channel || own.balanceCkb < 520 ? "disabled" : ""}>Open channel to distributor</button></div>
        <p class="sub mono">Shop wallet (testnet): ${esc(own.address)}</p></section>` : ""}`;
  }
  function renderOwner() {
    const el = $("#owner"); el.hidden = !isOwner; if (!isOwner) return;
    const s = state, f = floatTu(), need = liq?.three_day_need_tu ?? 0, low = f != null && f < need;
    el.innerHTML = `<div class="card"><h3>Float in the Fiber channel</h3><div class="big ${low ? "bad-text" : ""}">${f == null ? "–" : `${f} tu`}</div><p class="sub">${f == null ? "Float not readable right now." : `${low ? "Low: " : ""}Three days of wholesale payments is about ${need} tu (${esc(liq?.basis || "")}).${low ? " Open a replenishment channel before this runs dry." : ""}`}</p><button class="ghost" data-act="rotate">Open a replenishment channel</button></div>
      <div class="card"><h3>Credit across distributors</h3><div class="big">${exposure ? `${exposure.total_open_unpaid_tu} tu` : "–"}</div><p class="sub">${exposure ? `Unpaid stock across ${exposure.rows.length} distributor(s): ${exposure.rows.map((r) => `${esc(r.distributor.replace(" [Mock identity]", ""))} ${r.open_unpaid_tu}`).join(", ")}. Limit with this distributor: ${s.score.limit} tu.` : ""}</p></div>
      <div class="card"><h3>Tier</h3><div class="big">${esc(s.score.tier)}</div><p class="sub">${esc(s.score.notes[0] || `Score ${s.score.total}. Higher scores earn a higher limit.`)}</p></div>`;
    const chip = $("#floatchip"); chip.hidden = f == null; chip.textContent = `${f} tu float ready`; chip.className = `chip tabular ${low ? "chip-amber" : "chip-emerald"}`;
  }
  function renderOps() {
    const s = state;
    if (!isOwner) { $("#opsbox").hidden = true; $("#retbox").hidden = true; $("#settle").hidden = true; return; }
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
      $("#settlebtns").innerHTML = open.map((i) => `<div class="row"><span>${i.open} × ${esc(i.name)} missing (${i.wholesale} tu each)</span><label class="row" style="gap:6px">Pay for <input type="number" min="1" max="${i.open}" value="${i.open}" data-sq="${i.sku}" style="width:70px"></label><button class="warn" data-settle="${i.sku}" ${channelReady() && !busy && online() ? "" : "disabled"}>Pay now</button></div>`).join("");
    }
  }
  function renderGrid() {
    const ok = channelReady() && !busy;
    $("#grid").innerHTML = state.items.map((i) => {
      const a = avail(i), q = cart[i.sku] || 0, art = artFor(i.sku), qd = queuedUnits(i.sku);
      return `<div class="sku-btn ripple-host ${q > 0 ? "in-cart" : ""} ${a < 1 ? "out" : ""}" data-add="${i.sku}" role="button" tabindex="0" aria-label="Add ${esc(i.name)}, ${a} left">
        <div class="sku-studio" style="--art-bg:${art.bg};--art-dark:${art.darkBg}"><span class="sku-stock-badge tabular">${a} left${qd ? ` · ${qd} queued` : ""}</span>${q > 0 ? `<span class="sku-qty-stamp tabular">${q}</span>` : ""}${art.svg}</div>
        <div><div style="font-size:14.5px;font-weight:800;letter-spacing:-0.015em">${esc(i.name)}</div>
          <div style="display:flex;align-items:baseline;justify-content:space-between;margin-top:4px;gap:6px"><span class="tabular" style="font-size:17px;font-weight:800">${fmt(i.retail)} <span style="font-size:11.5px;font-weight:600;color:var(--ink-faint)">tu retail</span></span>${isOwner ? `<span class="chip chip-emerald tabular">+${fmt(i.retail - i.wholesale)} kept</span>` : ""}</div>
          <div class="mono" style="color:var(--ink-faint);margin-top:2px">${esc(i.barcode)}</div></div>
        <div style="display:flex;align-items:center;justify-content:space-between;padding-top:10px;border-top:1px solid var(--border)">
          ${isOwner ? `<span class="tabular" style="font-size:12px;color:var(--ink-muted)">Wholesale: <strong style="color:var(--ink)">${i.wholesale} tu</strong></span>` : "<span></span>"}
          <div class="stepper"><button class="step-circle ripple-host" data-dec="${i.sku}" ${q === 0 ? "disabled" : ""} aria-label="Remove one ${esc(i.name)}">${SVG.minus}</button><span class="tabular" style="min-width:20px;text-align:center;font-weight:800;font-size:12.5px">${q}</span><button class="step-circle plus ripple-host" data-inc="${i.sku}" ${q >= a || (online() && !ok) ? "disabled" : ""} aria-label="Add one ${esc(i.name)}">${SVG.plus}</button></div>
        </div></div>`;
    }).join("");
  }
  function renderRail() {
    const c = cartSummary(), ok = channelReady();
    if (receipt) {
      $("#rail").innerHTML = `<div class="receipt"><div class="check-orb"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg></div>
        <div class="eyebrow">${receipt.queued ? "Sold with no signal" : "Settled over Fiber"}</div>
        ${isOwner ? `<div class="tabular" style="font-size:34px;font-weight:800;letter-spacing:-0.03em;margin:4px 0">${fmt(receipt.ws)} tu</div>` : `<div class="tabular" style="font-size:34px;font-weight:800;letter-spacing:-0.03em;margin:4px 0">${fmt(receipt.retail)} tu</div>`}
        <div style="font-size:12.5px;color:var(--ink-muted)">${receipt.queued ? "Queued: it counts as paid only once Fiber confirms it." : isOwner ? `Customer cash: ${fmt(receipt.retail)} tu · Shop kept <strong style="color:var(--emerald)">+${fmt(receipt.margin)} tu</strong>` : "Customer cash. The wholesale payment went to the distributor."}</div>
        <div class="perf"></div>
        <div style="text-align:left;font-size:12.5px;display:flex;flex-direction:column;gap:6px;margin-bottom:14px">${receipt.items.map((i) => `<div class="receipt-line"><span>${i.q} × ${esc(i.name)}</span>${isOwner ? `<strong class="tabular">${fmt(i.q * i.wholesale)} tu</strong>` : `<strong class="tabular">${fmt(i.q * i.retail)} tu</strong>`}</div>`).join("")}</div>
        ${receipt.hashes.length ? `<div class="mono" style="margin-bottom:14px;color:var(--ink-muted)">${receipt.hashes.map((h) => esc(short(h))).join("<br>")}</div>` : ""}
        <button class="gbtn gbtn-primary ripple-host" data-newsale style="width:100%">New sale</button></div>`;
      return;
    }
    const low = isOwner && floatTu() != null && c.ws > floatTu();
    $("#rail").innerHTML = `<section class="card card-pad"><div class="card-head"><div><div class="eyebrow">Current order</div><div class="card-title">Cart (${c.count})</div></div>${stat("amber", "Mock: cash sale")}</div>
      <div class="cart-list">${c.items.length === 0 ? `<div style="padding:26px 8px;text-align:center;color:var(--ink-faint);font-size:13px">Tap a product, or scan a barcode, to add it.</div>` : c.items.map((i) => `<div class="cart-row"><div><div style="font-size:13.5px;font-weight:700">${esc(i.name)}</div><div style="font-size:11.5px;color:var(--ink-faint)" class="tabular">${i.q} × ${isOwner ? `${i.wholesale} tu wholesale` : `${i.retail} tu retail`}</div></div><strong class="tabular">${fmt(i.q * (isOwner ? i.wholesale : i.retail))} tu</strong></div>`).join("")}</div>
      <div style="border-top:1px solid var(--border);padding-top:12px;margin-bottom:16px;display:flex;flex-direction:column;gap:8px;font-size:13px">
        <div class="receipt-line" style="padding:0"><span style="color:var(--ink-muted)">Retail cash (customer)</span><span class="tabular" style="font-weight:700">${fmt(c.retail)} tu</span></div>
        ${isOwner ? `<div class="receipt-line" style="padding:0"><span style="color:var(--ink-muted)">Shop keeps</span>${stat("emerald", `+${fmt(c.margin)} tu`)}</div>
        <div class="receipt-line" style="padding:8px 0 0;border-top:1px solid var(--border);font-size:15px"><strong>Pay wholesale via Fiber</strong><strong class="tabular">${fmt(c.ws)} tu</strong></div>` : ""}
      </div>
      ${tillError || low ? `<div class="err-box" style="margin-bottom:12px">${esc(tillError || `The channel float is ${floatTu()} tu and this order needs ${fmt(c.ws)} tu. Open a replenishment channel or remove an item.`)}</div>` : ""}
      <button class="gbtn gbtn-lg gbtn-primary ripple-host" data-pay ${!c.count || busy || low || (online() && !ok) ? "disabled" : ""}>
        <span style="display:flex;align-items:center;gap:10px"><span class="btn-badge">${busy ? SVG.spin : SVG.zap}</span><span>${busy ? "Paying over Fiber…" : online() ? "Record sale & pay" : "Record sale (queue)"}</span></span>
        ${isOwner ? `<span style="display:flex;align-items:center;gap:6px"><span class="btn-amt-pill tabular">${fmt(c.ws)} tu</span><span class="btn-chev">${SVG.chevR}</span></span>` : `<span class="btn-chev">${SVG.chevR}</span>`}</button>
      <p class="sub" style="margin:10px 0 0">${isOwner ? "Each product is one real Fiber payment to the distributor." : "The owner's node pays the distributor for each product."}</p></section>`;
  }
  function render() {
    const s = state; if (!s) return;
    $("#title").textContent = `Shop till: ${s.shop.name}`;
    $("#modebox").hidden = !isOwner;
    document.querySelectorAll("input[name=mode]").forEach((r) => (r.checked = r.value === mode));
    renderOwn(); renderOwner(); renderOps(); renderGrid(); renderRail();
    $("#net").textContent = online() ? "Online" : "No signal: sales are queued"; $("#net").className = `chip ${online() ? "chip-emerald" : "chip-crimson"}`;
    $("#qbox").hidden = !queue.length; $("#qcap").textContent = s.offline_cap_units;
    $("#queue").innerHTML = queue.map((q) => `<tr><td>${esc(q.sku)}</td><td class="n">${q.qty}</td><td><span class="badge ${q.state === "RECONCILE_REQUIRED" ? "b-bad" : "b-mock"}">${q.state}</span></td><td>${esc(q.note || "")} ${q.state === "RECONCILE_REQUIRED" ? `<button class="ghost" data-qdel="${q.id}">Remove</button>` : ""}</td></tr>`).join("");
  }
  const renderPays = () => { $("#pays").innerHTML = pays.length ? pays.slice().reverse().map((p) => `<tr><td>${p.t}</td><td>${esc(p.what)}</td><td class="n">${p.amount} tu</td><td class="mono">${esc(short(p.hash || ""))}</td><td>${p.result}</td></tr>`).join("") : '<tr><td colspan="5" class="sub">Nothing paid from this page yet.</td></tr>'; };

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

  // Pays every line of the cart, one real Fiber payment per product. Offline, each line is queued instead.
  async function payCart() {
    const c = cartSummary(); if (!c.count || busy) return;
    if (!online()) {
      if (queuedUnits() + c.count > state.offline_cap_units) { tillError = `No signal and ${queuedUnits()} units are already waiting. At most ${state.offline_cap_units} can be queued. Reconnect and settle first.`; return render(); }
      for (const i of c.items) await qPut({ id: crypto.randomUUID(), ledger: getLedger(), kind: "sale", sku: i.sku, qty: i.q, state: "QUEUED_OFFLINE", created: Date.now(), attempts: 0 });
      queue = await qAll(); receipt = { ...c, hashes: [], queued: true }; for (const k of Object.keys(cart)) delete cart[k]; return render();
    }
    tillError = ""; const done = [], hashes = [];
    for (const i of c.items) {
      if (done.length) await new Promise((r) => setTimeout(r, 1700)); // the demo node takes one payment at a time
      const r = await pay("sale", i.sku, i.q);
      if (r.error) { tillError = `${i.name}: ${r.error.message}${done.length ? ` ${done.length} product(s) before it were paid and logged.` : ""}`; break; }
      done.push(i.sku); hashes.push(r.hash); delete cart[i.sku];
    }
    if (done.length && !tillError) { const paid = c.items.filter((i) => done.includes(i.sku)); receipt = { items: paid, ws: paid.reduce((a, i) => a + i.q * (i.wholesale || 0), 0), retail: paid.reduce((a, i) => a + i.q * i.retail, 0), margin: paid.reduce((a, i) => a + i.q * (i.retail - (i.wholesale || 0)), 0), hashes, queued: false }; toast(`Settled ${paid.length} product(s) over Fiber`); }
    render();
  }
  async function addByBarcode(code) {
    const it = state.items.find((i) => i.barcode === code.trim()); if (!it) return say($("#smsg"), "No item has that barcode.", "bad");
    say($("#smsg"), "", ""); setQty(it.sku, 1);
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
  const act = async (fn, okText) => { try { await fn(); if (okText) toast(okText); } catch (e) { toast(e.message, true); } tick(); };
  document.addEventListener("click", async (ev) => {
    const t = ev.target.closest("button, [data-add]"); if (!t || t.disabled) return;
    const d = t.dataset;
    if (d.dec) return setQty(d.dec, -1);
    if (d.inc) return setQty(d.inc, 1);
    if (d.add) return setQty(d.add, 1);
    if (d.pay !== undefined) return payCart();
    if (d.newsale !== undefined) { receipt = null; return render(); }
    if (d.settle) { const sku = d.settle, n = Number(document.querySelector(`[data-sq="${sku}"]`).value); pay("settle", sku, n); }
    if (d.ack) act(() => api("/api/ops/ack", { id: d.ack }), "Co-signed and logged.");
    if (d.rej) act(() => api("/api/ops/reject", { id: d.rej }), "Rejected.");
    if (d.qdel) { await qDel(d.qdel); queue = await qAll(); render(); }
    if (d.act === "fund") act(() => api("/api/faucet", { address: own.address }), "Faucet claim sent. Funds arrive in about a minute.");
    if (d.act === "open") act(() => own.fiber.openChannel({ pubkey: own.peer.pubkey, funding_amount: "0xba43b7400", public: false }), "Opening channel. About two minutes.");
    if (d.act === "rotate") act(async () => {
      if (mode === "own") { if (own.balanceCkb < 520) throw new Error("The wallet needs at least 520 CKB. Use the faucet first."); await own.fiber.openChannel({ pubkey: own.peer.pubkey, funding_amount: "0xba43b7400", public: false }); toast("Second channel opening, about two minutes. Close the drained one cooperatively afterwards."); }
      else { const r = await api("/api/liquidity/rotate", {}); toast(r.note); }
    });
  });
  document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-add]")) { e.preventDefault(); setQty(e.target.dataset.add, 1); } });
  document.querySelectorAll("input[name=mode]").forEach((r) => r.addEventListener("change", () => { mode = r.value; localStorage.setItem("consign-mode", mode); if (mode === "own") startOwn(); tick(); }));
  $("#offline").onchange = () => { render(); drain(); };
  addEventListener("online", () => drain());
  $("#bc").addEventListener("keydown", (e) => { if (e.key !== "Enter") return; const v = $("#bc").value; $("#bc").value = ""; addByBarcode(v); });
  $("#scan").onclick = async () => { try { $("#vid").hidden = false; const c = await scanOnce($("#vid")); await addByBarcode(c); } catch (e) { say($("#smsg"), e.message, "bad"); } $("#vid").hidden = true; };
  $("#rgo").onclick = () => act(() => api("/api/return", { sku: $("#rsku").value, qty: Number($("#rqty").value), reason: $("#rwhy").value }), "Return proposed. The distributor co-signs to confirm.");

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

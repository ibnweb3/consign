// Distributor overview. Draws the handoff pack's page (index.html) from the live ledger: /api/state, /api/log, /api/portfolio, /api/exposure, /api/anchors.
import { api, $, esc, short, boot, say, getLedger, toast, openSheet, closeSheet, relTime, UI, prodArt, cleanName, skuName, REASON_LABEL, actorName, EVENT_TITLE, humanError } from "/common.js";
const me = await boot("index.html", ["distributor_admin"]);
if (me) start();

const B = { live: "badge-live", warn: "badge-sim", bad: "badge-danger", off: "badge-neutral", mock: "badge-mock" };
const badge = (k, t) => `<span class="badge ${B[k]}">${t}</span>`;
const what = (e, items) => {
  const p = e.payload;
  switch (e.event_type) {
    case "SALE": return `${p.qty} × ${esc(skuName(p.sku, items))} sold, ${p.wholesale_amount} tu wholesale paid`;
    case "RESTOCK": return `${p.qty} × ${esc(skuName(p.sku, items))} delivered (${p.wholesale_value} tu)${p.batch ? `, batch ${esc(p.batch)}` : ""}${p.expiry ? `, expires ${esc(p.expiry)}` : ""}`;
    case "RETURN": return `${p.qty} × ${esc(skuName(p.sku, items))} returned (${esc(p.reason)})`;
    case "STOCK_COUNT": return p.variance_units === 0 ? "Shelf counted, nothing missing" : `Shelf counted blind, ${p.variance_units} unit(s) missing`;
    case "VARIANCE": return `${p.missing_units} × ${esc(skuName(p.sku, items))} missing: ${esc(REASON_LABEL[p.class] || p.class || "")}${p.tolerated ? " (inside spoilage band, absorbed)" : ""}, ${p.value_at_wholesale} tu`;
    case "VARIANCE_SETTLED": return `${p.settled_units} × ${esc(skuName(p.sku, items))} paid for, ${p.wholesale_amount} tu`;
    case "SETTINGS": return `Funder ${p.previous.funder_pct}% to ${p.funder_pct}%, spoilage tolerance ${p.previous.tolerance_pct}% to ${p.tolerance_pct}%`;
    case "FUNDER_PAID": return `Funder share ${p.amount} tu paid over Fiber`;
    case "PASSPORT_ACCEPTED": return `Passport from ${esc(cleanName(p.from_distributor))} accepted (#${p.passport_seq}, claimed ${esc(p.tier_claimed)})`;
    default: return "";
  }
};
const amountOf = (e) => {
  const p = e.payload, t = e.event_type;
  if (t === "SALE" || t === "VARIANCE_SETTLED") return `+${p.wholesale_amount} tu`;
  if (t === "FUNDER_PAID") return `${p.amount} tu`;
  if (t === "VARIANCE") return `−${p.value_at_wholesale} tu`;
  if (t === "RESTOCK") return `${p.wholesale_value} tu`;
  return "Logged";
};
const isRealSale = (e) => (e.event_type === "SALE" || e.event_type === "VARIANCE_SETTLED") && !e.payload.is_mock;

async function start() {
  let data = null, filter = "ALL", first = true;
  const act = async (fn, el) => { try { await fn(); } catch (e) { const msg = humanError(e); if (el && el.isConnected) say(el, msg, "bad"); else toast(msg, true); } refresh(); };

  const sevenDays = (log) => {
    const days = [];
    for (let i = 6; i >= 0; i--) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i); days.push({ key: d.toDateString(), label: d.toLocaleDateString(undefined, { weekday: "short" }), value: 0, unit: "tu", mock: false }); }
    for (const e of log) if (e.event_type === "SALE") { const d = days.find((x) => x.key === new Date(e.timestamp).toDateString()); if (d) { d.value += e.payload.wholesale_amount; if (e.payload.is_mock) d.mock = true; } }
    return days;
  };

  function render() {
    const { s, log, ob, ex, an } = data;
    const total = s.exposure + s.other_exposure, limit = s.score.limit, over = total > limit;
    const pct = limit ? Math.min(100, Math.round((total / limit) * 100)) : 0;
    const frozen = s.items.some((i) => i.open > 0);
    const missing = s.items.reduce((a, i) => a + (i.open || 0), 0), owedTu = s.items.reduce((a, i) => a + (i.open || 0) * i.wholesale, 0);
    const retail = Object.fromEntries(s.items.map((i) => [i.sku, i.retail - i.wholesale]));

    UI.setConnectionStatus(s.channel.ok ? "online" : "offline", s.channel.ok ? `${s.channel.ready} channel${s.channel.ready === 1 ? "" : "s"} ready` : "Fiber offline");
    $("#page-sub").textContent = `${cleanName(s.shop.name)} · Stock out on credit, paid per sale over Fiber.`;
    $("#alerts").innerHTML = s.anomaly.flag ? `<div class="msg warn" style="margin-bottom:16px"><b>Spot check suggested.</b> ${esc(s.anomaly.reason)}</div>` : "";
    $("#hero-eyebrow").textContent = "Unpaid stock";
    UI.animateNumber($("#kpi-unpaid-stock"), s.exposure, { decimals: 0 });
    $("#kpi-credit-limit").textContent = `${limit} tu`;
    $("#kpi-headroom").textContent = `${Math.max(0, limit - total)} tu`;
    const fill = $("#credit-progress-fill"); fill.style.width = `${pct}%`; fill.classList.toggle("is-warn", !frozen && !over && pct >= 75); fill.classList.toggle("is-danger", frozen || over || s.score.capped);
    const chanMsg = !s.channel.ok ? "Fiber node offline — payments paused" : s.other_exposure > 0 ? `Includes ${s.other_exposure} tu at other distributors` : "";
    $("#kpi-channels").textContent = chanMsg;
    $("#kpi-channels").hidden = !chanMsg;
    const rs = $("#restock-status-badge"); rs.textContent = frozen ? "Restock: FROZEN" : "Restock: Active"; rs.className = `badge ${frozen ? "badge-danger" : "badge-live"}`;
    $("#freeze-banner").hidden = !frozen;
    $("#freeze-reason-title").textContent = `Restocking frozen: ${missing} unit(s) missing (${owedTu} tu owed)`;
    $("#tile-settle-sub").textContent = frozen ? `${missing} unit(s), ${owedTu} tu open` : "All clear";

    // score, settled, margin
    $("#kpi-tier").textContent = `${s.score.tier} tier${s.score.capped ? " (capped)" : ""}`;
    UI.setCreditGauge(s.score.total);
    const settled = log.filter((e) => e.event_type === "SALE" || e.event_type === "VARIANCE_SETTLED");
    $("#kpi-settled-total").textContent = `${settled.reduce((a, e) => a + e.payload.wholesale_amount, 0)} tu`;
    $("#kpi-payment-count").textContent = `${log.filter(isRealSale).length} real Fiber payment${log.filter(isRealSale).length === 1 ? "" : "s"} · ${settled.filter((e) => e.payload.is_mock).length} mock seed`;
    $("#kpi-shop-margin").textContent = `${Math.round(log.filter((e) => e.event_type === "SALE").reduce((a, e) => a + e.payload.qty * (retail[e.payload.sku] ?? 0), 0) * 100) / 100} tu`;

    // chart
    const days = sevenDays(log);
    const sig = JSON.stringify(days.map((d) => d.value)); // redraw only on change, so the bars do not re-animate every refresh
    if (sig !== render.chartSig) { render.chartSig = sig; UI.renderActivityChart(days); }
    const hasActivity = days.some((d) => d.value > 0);
    const cBadge = $("#chart-source-badge");
    if (!hasActivity) { cBadge.textContent = "No activity"; cBadge.className = "badge badge-neutral"; }
    else if (days.some((d) => d.mock)) { cBadge.textContent = "Includes mock seed"; cBadge.className = "badge badge-mock"; }
    else { cBadge.textContent = "Live only"; cBadge.className = "badge badge-live"; }

    // split
    let tot = 0, fund = 0; for (const e of settled) { tot += e.payload.wholesale_amount; fund += e.payload.funder_repayment ?? 0; }
    const sBadge = $("#split-badge");
    sBadge.textContent = s.funder_paid_count > 0 ? "Real Fiber payouts" : "Advance simulated";
    sBadge.className = `badge ${s.funder_paid_count > 0 ? "badge-live" : "badge-sim"}`;
    $("#split-bar-dist").style.width = `${100 - s.funder_pct}%`; $("#split-bar-fund").style.width = `${s.funder_pct}%`;
    $("#split-distributor").textContent = `${tot - fund} tu`; $("#split-funder").textContent = `${fund} tu`;
    $("#split-funder-note").textContent = `${s.funder_pct}% of each wholesale payment`;
    $("#split-owed").textContent = `${s.owed_to_funder} tu`;
    $("#split-owed-note").textContent = `${s.funder_paid_count} payout(s) sent over Fiber. Delivery advance is simulated.`;

    // shelf stock
    $("#stock-list").innerHTML = s.items.map((i) => {
      const max = Math.max(i.delivered, 1), p2 = Math.min(100, Math.round((i.expected_on_shelf / max) * 100)), low = i.delivered > 0 && p2 <= 35;
      const extras = [i.returned ? `returned ${i.returned}` : "", i.tolerated ? `spoilage ${i.tolerated}` : ""].filter(Boolean).join(" · ");
      return `<div class="list-row"><div class="row" style="min-width:0;flex:1;flex-wrap:nowrap"><div class="sku-thumb">${prodArt(i)}</div>
        <div class="list-main"><div class="list-title">${esc(i.name)}</div>
          <div class="list-meta tabular">Wholesale ${i.wholesale} tu · Retail ${i.retail} tu</div>
          <div class="shelf-bar ${i.open ? "is-danger" : low ? "is-warn" : ""}"><div style="width:${p2}%"></div></div>
          <div class="list-meta tabular" style="margin-top:4px">Delivered ${i.delivered} · sold ${i.sold}${extras ? ` · ${extras}` : ""} · Physical shelf: ${i.physical_on_shelf} <span class="badge badge-sim">Simulated</span></div></div></div>
        <div class="list-end"><strong class="tabular">${i.expected_on_shelf}</strong><div class="list-meta">${i.open ? `${i.open} missing` : "on shelf"}</div></div></div>`;
    }).join("");
    $("#stock-updated-at").textContent = `Updated ${new Date().toLocaleTimeString()}`;
    const opts = s.items.map((i) => `<option value="${i.sku}">${esc(i.name)} (${i.wholesale} tu)</option>`).join("");
    for (const id of ["#restock-sku", "#shrink-sku"]) if ($(id).options.length !== s.items.length) $(id).innerHTML = opts;

    // log
    $("#log-filter").querySelectorAll("button").forEach((b) => b.classList.toggle("is-active-toggle", b.dataset.filter === filter));
    const rows = log.filter((e) => filter === "ALL" ? true : filter === "REAL" ? !e.payload.is_mock : !!e.payload.is_mock).slice(-8).reverse();
    $("#activity-log-list").innerHTML = rows.map((e) => {
      const p = e.payload, sg = p.signed;
      return `<div class="list-row is-clickable" role="button" tabindex="0" data-log="${e.index}"><div class="list-main">
        <div class="list-title"><span>${EVENT_TITLE[e.event_type] || esc(e.event_type)}</span>
          ${p.is_mock ? badge("mock", "Mock seed") : e.event_type === "SALE" || e.event_type === "FUNDER_PAID" ? badge("live", "Real Fiber") : ""}
          ${sg ? (sg.unsigned_by_shop ? badge("bad", "Shop did not sign") : badge("live", "Signed by both")) : ""}</div>
        <div class="list-meta">${what(e, s.items)}</div>
        <div class="list-meta mono">#${e.index} · ${short(e.hash)}</div></div>
        <div class="list-end tabular"><strong>${amountOf(e)}</strong><div class="list-meta">${relTime(e.timestamp)}</div></div></div>`;
    }).join("") || '<div class="empty-state">Nothing in this filter yet.</div>';

    // waiting for signatures
    const waiting = s.ops;
    $("#ops-card").hidden = !waiting.length;
    $("#ops-rows").innerHTML = waiting.map((o) => `<tr><td>${esc(o.type === "COUNT" ? `Blind count (${o.fields.variance_units} unit(s) short) by ${actorName(o.by)}` : o.type === "RESTOCK" ? `Deliver ${o.fields.qty} × ${skuName(o.fields.sku, s.items)}` : `Return ${o.fields.qty} × ${skuName(o.fields.sku, s.items)} (${o.fields.reason})`)}</td>
      <td>${o.signed_by.map((x) => badge("off", x === "distributor" ? "Distributor" : x === "shop" ? "Shop" : esc(x))).join(" ")}</td>
      <td class="n">${o.status === "WAITING_DISTRIBUTOR" ? `<button class="btn btn-sm" data-ack="${o.id}">Co-sign return</button>` : o.can_finalize ? `<button class="btn btn-sm" data-final="${o.id}">Finalize without the shop</button>` : `<span class="list-meta">Waiting for the shop owner (${s.ack_timeout_s} s grace)</span>`}
        <button class="btn btn-sm" data-rej="${o.id}">Reject</button></td></tr>`).join("");

    // integrity + anchors
    const ok = s.invariants.ok && s.chain.ok;
    $("#integrity-badge").className = `badge ${ok ? "badge-live" : "badge-danger"}`; $("#integrity-badge").textContent = ok ? "All checks pass" : "A check failed";
    $("#integrity-list").innerHTML = s.invariants.checks.map((c) => `<div class="list-row"><div class="list-main"><div class="list-title ${c.ok ? "ok-text" : "bad-text"}">${c.ok ? "✓" : "✗"} ${esc(c.name)}</div><div class="list-meta">${esc(c.detail)}</div></div></div>`).join("");
    $("#chain-line").textContent = s.chain.ok ? `Chain intact: ${s.chain.length} entries, head ${short(s.chain.head)}.` : `Chain broken at entry ${s.chain.brokenAt}.`;
    $("#anchor-list").innerHTML = an.anchors.length ? an.anchors.slice(-3).reverse().map((a) => `<div class="list-row"><div class="list-main"><div class="list-title">Entries 0–${a.height - 1}</div><div class="list-meta mono">root ${esc(short(a.root))} · tx ${esc(short(a.tx_hash))}</div></div></div>`).join("") : '<div class="empty-state">Not anchored yet. Use “Anchor on CKB” above.</div>';

    // exposure + payouts
    $("#exposure-rows").innerHTML = ex.rows.map((r) => `<tr><td>${esc(cleanName(r.distributor))}</td><td class="n">${r.open_unpaid_tu} tu</td><td class="n">${r.limit_tu} tu</td></tr>`).join("") + `<tr><td><b>Total open</b></td><td class="n"><b>${ex.total_open_unpaid_tu} tu</b></td><td></td></tr>`;
    $("#exposure-note").textContent = ex.note;
    const payouts = ob.outbox.filter((o) => o.ledger === getLedger()).reverse().slice(0, 8);
    $("#payout-rows").innerHTML = payouts.map((o) => `<tr><td class="mono">${esc(short(o.sale_payment_hash))}</td><td class="n">${o.amount_tu} tu</td><td>${o.state === "PAID" ? badge("live", "Paid over Fiber") : badge("bad", "Owed, retrying")}</td><td class="n">${o.attempts}</td><td>${esc(o.last_error ? humanError(o.last_error) : "—")}</td></tr>`).join("") || '<tr><td colspan="5" class="list-meta">No real sales yet.</td></tr>';
  }

  // ---------- drawers and forms ----------
  function logDrawer(i) {
    const e = data.log.find((x) => x.index === Number(i)); if (!e) return;
    const p = { ...e.payload }, sg = p.signed; delete p.signed;
    const fh = e.payload.fiber_payment_hash && !e.payload.is_mock ? e.payload.fiber_payment_hash : "";
    UI.openDrawer(`${EVENT_TITLE[e.event_type] || e.event_type} #${e.index}`, `
      <div class="row-wrap"><span class="badge badge-neutral mono">#${e.index}</span>${fh ? badge("live", "Fiber backed") : badge("off", "Event log")}${e.payload.is_mock ? badge("mock", "Mock seed history") : ""}</div>
      <dl class="detail-kv"><dt>Time</dt><dd>${esc(new Date(e.timestamp).toLocaleString())}</dd><dt>Source</dt><dd>${e.payload.is_mock ? "Mock seed history" : e.event_type === "SALE" ? "Real Fiber payment" : "Recorded by the system"}</dd><dt>Signatures</dt><dd>${sg ? (sg.unsigned_by_shop ? "Distributor only (shop did not sign)" : "Distributor and shop") : "None needed"}</dd></dl>
      <div class="stack-sm"><span class="card-eyebrow">Hash-chain link</span>
        <div class="hash-chip"><span class="truncate">prev: ${esc(e.prev_hash)}</span></div>
        <div class="row-between" style="gap:6px"><span class="hash-chip" style="flex:1;min-width:0"><span class="truncate">hash: ${esc(e.hash)}</span></span><button type="button" class="copy-btn" data-copy="${esc(e.hash)}">Copy</button></div>
        ${fh ? `<div class="row-between" style="gap:6px"><span class="hash-chip" style="flex:1;min-width:0"><span class="truncate">fiber: ${esc(fh)}</span></span><button type="button" class="copy-btn" data-copy="${esc(fh)}">Copy</button></div>` : ""}</div>
      <div class="field"><label>Payload</label><pre class="json-pre">${esc(JSON.stringify(p, null, 2))}</pre></div>`);
  }
  function scoreDrawer() {
    const s = data.s, tier = s.score.tier, cls = tier === "Gold" ? "" : tier === "Silver" ? "is-silver" : "is-bronze";
    const row = (p) => { const pc = Math.max(0, Math.min(100, (p.points / p.weight) * 100)), c = pc < 40 ? "is-danger" : pc < 70 ? "is-warn" : ""; return `<div class="score-breakdown-row"><div class="row-between"><strong>${esc(p.name)}</strong><span class="tabular" style="font-weight:800">${p.points} / ${p.weight}</span></div><div class="score-bar-track"><div class="score-bar-fill ${c}" style="width:${pc}%"></div></div><span class="list-meta">${esc(p.how)}</span></div>`; };
    UI.openDrawer("Credit score breakdown", `<div class="row-between"><div><span class="card-eyebrow">Deterministic score</span><div class="metric-num tabular" style="margin-top:2px">${s.score.total} <span style="font-size:15px;color:var(--text-muted)">/ 100</span></div></div><span class="drawer-tier-pill ${cls}">${esc(tier)} · ${s.score.limit} tu</span></div>
      ${s.items.some((i) => i.open > 0) ? `<div class="freeze-banner"><div><strong>Restock frozen</strong><div style="font-weight:500;margin-top:2px">Missing stock is unsettled, so the tier is capped at Bronze until the shop pays for it.</div></div></div>` : ""}
      <div class="stack-sm">${s.score.parts.map(row).join("")}</div>
      <dl class="detail-kv tabular">${s.tiers.map((t) => `<dt>${esc(t.name)}${t.min >= 0 ? ` (from ${t.min} points)` : ""}</dt><dd>${t.limit} tu limit</dd>`).join("")}</dl>
      ${s.score.notes.map((n) => `<div class="msg">${esc(n)}</div>`).join("")}`);
  }
  function ratesSheet() {
    openSheet("Rates for this shop", `<form id="rates-form" class="stack-md">
      <p class="sub" style="margin:0">Applies to future sales, restocks, and counts only. Logged as a signed entry.</p>
      <div class="field"><label for="fpct">Funder share per wholesale payment (%, 0–90)</label><input class="input tabular" id="fpct" type="number" min="0" max="90" step="1" value="${data.s.funder_pct}" required></div>
      <div class="field"><label for="tpct">Spoilage tolerance (% of delivered, 0–10)</label><input class="input tabular" id="tpct" type="number" min="0" max="10" step="1" value="${data.s.tolerance_pct}" required></div>
      <div class="msg" id="setmsg" hidden role="status"></div>
      <div class="row-between" style="gap:10px;flex-wrap:wrap"><button type="button" class="btn" id="cancel">Cancel</button><button type="submit" class="btn-graphic" id="setsave">Save rates</button></div>
    </form>`);
    $("#cancel").onclick = closeSheet;
    $("#rates-form").onsubmit = async (ev) => {
      ev.preventDefault();
      const btn = $("#setsave"); btn.disabled = true;
      await act(async () => { await api("/api/settings", { funder_pct: Number($("#fpct").value), tolerance_pct: Number($("#tpct").value) }); closeSheet(); toast("Saved and logged. Future sales use the new rates."); }, $("#setmsg"));
      if (btn.isConnected) btn.disabled = false;
    };
  }
  function settleDrawer() {
    const open = data.s.items.filter((i) => i.open > 0);
    if (!open.length) return toast("Nothing is missing, so there is nothing to settle.");
    UI.openDrawer("Settle variance", `<p class="sub" style="margin:0">Missing stock is paid for by the shop owner, over Fiber, on the Shop Till page. Restocking unlocks when it is all paid. The distributor cannot pay it.</p>
      <div class="list">${open.map((i) => `<div class="list-row"><div class="list-main"><div class="list-title">${i.open} × ${esc(i.name)} missing</div><div class="list-meta tabular">${i.wholesale} tu each · ${i.open * i.wholesale} tu</div></div></div>`).join("")}</div>`);
  }

  // ---------- events ----------
  document.addEventListener("click", (ev) => {
    const t = ev.target.closest("[data-ack],[data-final],[data-rej],[data-filter],[data-log]"); if (!t) return;
    const d = t.dataset;
    if (d.log) return logDrawer(d.log);
    if (d.filter) { filter = d.filter; return data && render(); }
    if (d.ack) act(async () => { await api("/api/ops/ack", { id: d.ack }); toast("Co-signed and logged."); });
    if (d.final) act(async () => { await api("/api/ops/finalize", { id: d.final }); toast("Logged without the shop's signature, and marked that way."); });
    if (d.rej) act(async () => { await api("/api/ops/reject", { id: d.rej }); toast("Rejected."); });
  });
  document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-log]")) { e.preventDefault(); logDrawer(e.target.dataset.log); } });
  $("#card-score-trigger").addEventListener("click", () => data && scoreDrawer());
  $("#btn-rates").onclick = () => data && ratesSheet();
  $("#tile-products").onclick = () => { location.href = "/products.html"; };
  $("#tile-count").onclick = () => { location.href = "/rep.html"; };
  $("#tile-settle").onclick = () => data && settleDrawer();
  $("#tile-shrink").onclick = () => { $("#shrink-msg").hidden = true; UI.openModal("modal-shrink"); };
  $("#btn-open-restock")?.addEventListener("click", () => { $("#restock-hardstop-msg").hidden = true; });
  $("#restock-sku").addEventListener("change", () => { $("#restock-hardstop-msg").hidden = true; });
  $("#restock-qty").addEventListener("input", () => { $("#restock-hardstop-msg").hidden = true; });
  $("#shrink-sku").addEventListener("change", () => { $("#shrink-msg").hidden = true; });
  $("#shrink-qty").addEventListener("input", () => { $("#shrink-msg").hidden = true; });
  $("#btn-anchor").onclick = async () => {
    const btn = $("#btn-anchor"); btn.disabled = true;
    try { UI.toast("Publishing the log root to CKB testnet…", "", "warn"); const r = await api("/api/anchor", {}); toast(`Anchored on CKB testnet: ${short(r.tx_hash)}`); }
    catch (e) { toast(humanError(e), true); }
    finally { btn.disabled = false; refresh(); }
  };
  $("#form-restock").addEventListener("submit", async (ev) => {
    ev.preventDefault(); const msg = $("#restock-hardstop-msg"), sku = $("#restock-sku").value, qty = Number($("#restock-qty").value || 0), btn = $("#btn-submit-restock");
    const item = data.s.items.find((i) => i.sku === sku), frozen = data.s.items.some((i) => i.open > 0), total = data.s.exposure + data.s.other_exposure + (item ? item.wholesale * qty : 0);
    // the server enforces the same rule; this only saves a round trip
    if (frozen) { msg.textContent = "Blocked: restocking is frozen until the missing stock is paid for."; msg.hidden = false; return; }
    if (total > data.s.score.limit) { msg.textContent = `Blocked: ${total} tu would be over the credit limit of ${data.s.score.limit} tu.`; msg.hidden = false; return; }
    msg.hidden = true; btn.disabled = true;
    try { await api("/api/restock", { sku, qty, batch: $("#restock-batch").value || undefined, expiry: $("#restock-expiry").value || undefined }); UI.closeModal("modal-restock"); toast("Delivery proposed. It enters the log when the shop owner co-signs."); refresh(); }
    catch (e) { msg.textContent = humanError(e); msg.hidden = false; }
    finally { btn.disabled = false; }
  });
  $("#form-shrink").addEventListener("submit", async (ev) => {
    ev.preventDefault(); const msg = $("#shrink-msg"), btn = $("#btn-submit-shrink"); btn.disabled = true;
    try { const r = await api("/api/sim/shrink", { sku: $("#shrink-sku").value, qty: Number($("#shrink-qty").value) }); UI.closeModal("modal-shrink"); toast(`Simulated: ${r.simulated_lost} unit(s) sold off the books. Nothing shows it until the rep counts.`); refresh(); }
    catch (e) { msg.textContent = humanError(e); msg.hidden = false; }
    finally { btn.disabled = false; }
  });
  $("#btn-csv").onclick = async () => {
    try {
      const r = await fetch(`/api/statement.csv?l=${getLedger()}`, { headers: { authorization: `Bearer ${sessionStorage.getItem("consign-token")}` } });
      if (!r.ok) throw new Error("Could not download the statement.");
      const a = document.createElement("a"); a.href = URL.createObjectURL(await r.blob()); a.download = `consign-${getLedger()}.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) { toast(humanError(e), true); }
  };
  $("#btn-print").onclick = () => print();
  $("#chal").onclick = async () => {
    const btn = $("#chal"); btn.disabled = true;
    await act(async () => { const r = await api("/api/challenge", {}); $("#nonce").textContent = r.nonce; $("#copy-nonce").hidden = false; });
    btn.disabled = false;
  };
  $("#copy-nonce").onclick = () => { const n = $("#nonce").textContent; if (n) UI.copyText(n, $("#copy-nonce")); };
  $("#ppgo").onclick = async () => {
    const btn = $("#ppgo"); btn.disabled = true;
    await act(async () => {
      let passport; try { passport = JSON.parse($("#ppin").value); } catch { throw new Error("That is not valid JSON."); }
      await api("/api/passport/accept", { passport, nonce: $("#nonce").textContent });
      say($("#pmsg"), "Accepted. New ledger opened for this shop at Bronze tier.", "ok"); toast("Passport accepted");
    }, $("#pmsg"));
    btn.disabled = false;
  };

  async function refresh() {
    try {
      const [s, { log }, ob] = await Promise.all([api("/api/state"), api(`/api/log?l=${getLedger()}`), api("/api/portfolio")]);
      const [ex, an] = await Promise.all([api(`/api/exposure?shop=${s.shop.id}`), api(`/api/anchors?l=${getLedger()}`)]);
      data = { s, log, ob, ex, an };
      render(); first = false;
    } catch (e) { if (first) $("#alerts").innerHTML = `<div class="msg bad">${esc(humanError(e))}</div>`; }
  }
  await refresh(); setInterval(refresh, 4000);
}

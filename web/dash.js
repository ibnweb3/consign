import { api, $, esc, short, boot, say, getLedger, SVG, toast, openSheet, closeSheet, relTime } from "/common.js";
import { artTile } from "/art.js";
const me = await boot("index.html", ["distributor_admin"]);
if (me) start();

const chip = (cls, t) => `<span class="chip chip-${cls}">${t}</span>`;
const what = (e) => {
  const p = e.payload;
  switch (e.event_type) {
    case "SALE": return `${p.qty} × ${esc(p.sku)} sold, ${p.wholesale_amount} tu wholesale paid`;
    case "RESTOCK": return `${p.qty} × ${esc(p.sku)} delivered (${p.wholesale_value} tu)${p.batch ? `, batch ${esc(p.batch)}` : ""}${p.expiry ? `, expires ${esc(p.expiry)}` : ""}`;
    case "RETURN": return `${p.qty} × ${esc(p.sku)} returned to the distributor (${esc(p.reason)})`;
    case "STOCK_COUNT": return p.variance_units === 0 ? "Shelf counted, nothing missing" : `Shelf counted blind, ${p.variance_units} unit(s) missing`;
    case "VARIANCE": return `${p.missing_units} × ${esc(p.sku)} missing: ${esc(p.class || "")}${p.tolerated ? " (inside the spoilage band, absorbed)" : ""}, ${p.value_at_wholesale} tu`;
    case "VARIANCE_SETTLED": return `${p.settled_units} × ${esc(p.sku)} paid for, ${p.wholesale_amount} tu`;
    case "SETTINGS": return `Rates changed: funder ${p.previous.funder_pct}% to ${p.funder_pct}%, spoilage tolerance ${p.previous.tolerance_pct}% to ${p.tolerance_pct}%`;
    case "FUNDER_PAID": return `Funder share ${p.amount} tu paid over Fiber`;
    case "PASSPORT_ACCEPTED": return `Passport from ${esc(p.from_distributor)} accepted (#${p.passport_seq}, claimed ${esc(p.tier_claimed)})`;
    default: return "";
  }
};
const TITLE = { SALE: "Sale", RESTOCK: "Delivery", RETURN: "Return", STOCK_COUNT: "Stock count", VARIANCE: "Missing stock", VARIANCE_SETTLED: "Missing stock paid", SETTINGS: "Rates changed", FUNDER_PAID: "Funder paid", PASSPORT_ACCEPTED: "Passport accepted", GENESIS: "Ledger opened" };
const FEED = { SALE: ["sale", SVG.arrowUR], VARIANCE_SETTLED: ["settled", SVG.arrowUR], FUNDER_PAID: ["sale", SVG.arrowUR], VARIANCE: ["variance", SVG.alert], RESTOCK: ["restock", SVG.box], RETURN: ["restock", SVG.box], STOCK_COUNT: ["", SVG.check], SETTINGS: ["", SVG.settle], PASSPORT_ACCEPTED: ["", SVG.shield] };
const amountOf = (e) => {
  const p = e.payload, t = e.event_type;
  if (t === "SALE" || t === "VARIANCE_SETTLED") return `<span class="tabular" style="font-weight:800;color:var(--emerald)">+${p.wholesale_amount} tu</span>`;
  if (t === "FUNDER_PAID") return `<span class="tabular" style="font-weight:800;color:var(--amber)">${p.amount} tu</span>`;
  if (t === "VARIANCE") return `<span class="tabular" style="font-weight:800;color:var(--crimson)">−${p.value_at_wholesale} tu</span>`;
  if (t === "RESTOCK") return `<span class="tabular" style="font-weight:700">${p.wholesale_value} tu</span>`;
  return '<span style="font-size:12px;color:var(--ink-faint)">Logged</span>';
};
const sourceChip = (e) => e.payload.is_mock ? chip("neutral", "Mock seed") : e.event_type === "SALE" || e.event_type === "FUNDER_PAID" ? chip("emerald", "Real Fiber") : "";
const signedChip = (e) => { const s = e.payload.signed; if (!s) return ""; return s.unsigned_by_shop ? chip("crimson", "Shop did not sign") : chip("emerald", "Signed by both"); };

async function start() {
  let first = true, filter = "ALL", data = null;
  const app = $("#app");

  const sevenDays = (log) => {
    const days = [];
    for (let i = 6; i >= 0; i--) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i); days.push({ key: d.toDateString(), day: d.toLocaleDateString(undefined, { weekday: "short" }), tu: 0, sales: 0, mock: 0 }); }
    for (const e of log) if (e.event_type === "SALE") { const k = new Date(e.timestamp).toDateString(), d = days.find((x) => x.key === k); if (d) { d.tu += e.payload.wholesale_amount; d.sales++; if (e.payload.is_mock) d.mock++; } }
    return days;
  };
  const splitTotals = (log) => {
    let total = 0, funder = 0;
    for (const e of log) {
      const p = e.payload;
      if (e.event_type === "SALE" || e.event_type === "VARIANCE_SETTLED") { total += p.wholesale_amount; funder += p.funder_repayment ?? 0; }
    }
    return { total, funder, dist: total - funder };
  };

  function render() {
    const { s, log, ob, ex, an } = data;
    const total = s.exposure + s.other_exposure, limit = s.score.limit, over = total > limit;
    const pct = Math.min(100, Math.round((total / limit) * 100));
    const fill = over || s.score.capped ? "crimson" : pct >= 85 ? "amber" : "";
    const frozen = s.items.some((i) => i.open > 0);
    const missing = s.items.reduce((a, i) => a + (i.open || 0), 0), owedTu = s.items.reduce((a, i) => a + (i.open || 0) * i.wholesale, 0);
    const tierCls = frozen ? "crimson" : s.score.tier === "Gold" ? "emerald" : "amber";
    const gCol = frozen ? "var(--crimson)" : s.score.tier === "Gold" ? "var(--emerald)" : s.score.tier === "Silver" ? "var(--ink-muted)" : "var(--amber)";
    const r = 52, circ = 2 * Math.PI * r, off = circ * (1 - s.score.total / 100);
    const days = sevenDays(log), maxD = Math.max(10, ...days.map((d) => d.tu)), weekTu = days.reduce((a, d) => a + d.tu, 0), weekMock = days.some((d) => d.mock);
    const sp = splitTotals(log), distPct = 100 - s.funder_pct;
    const filtered = log.filter((e) => filter === "ALL" ? true : filter === "REAL" ? !e.payload.is_mock : !!e.payload.is_mock).slice(-8).reverse();
    const waiting = s.ops;
    const mockCount = log.filter((e) => e.payload.is_mock).length;
    const payouts = ob.outbox.filter((o) => o.ledger === getLedger()).reverse().slice(0, 8);

    app.innerHTML = `
      ${s.anomaly.flag ? `<div class="msg warn" style="margin-bottom:16px"><b>Spot check suggested.</b> ${esc(s.anomaly.reason)}</div>` : ""}
      ${frozen ? `<div class="freeze-banner" style="margin-bottom:18px"><div><div style="font-weight:800;font-size:14px;display:flex;align-items:center;gap:8px">${SVG.alert} Restocking frozen: ${missing} missing (${owedTu} tu owed)</div>
        <div style="font-size:12.5px;margin-top:2px;opacity:.9">The shop owner pays for the missing stock on the till page to unlock restocking.</div></div></div>` : ""}

      <section class="card hero-card">
        <div class="hero-left">
          <div class="eyebrow">Unpaid consigned stock · ${esc(s.shop.name)} · ${esc(s.dist.name)}</div>
          <div class="hero-figure tabular"><span>${s.exposure}</span><span class="hero-unit">tu</span></div>
          <div class="util-track" role="img" aria-label="${pct}% of the credit limit used"><div class="util-fill ${fill}" style="width:${pct}%"></div></div>
          <div class="stat-row"><span>Room to restock: <strong>${Math.max(0, limit - total)}</strong> / ${limit} tu${s.other_exposure ? ` · ${s.other_exposure} tu unpaid at other distributors counts too` : ""}</span>
            <span>Fiber channels: <strong>${s.channel.ok ? `${s.channel.ready} ready` : "offline"}</strong>${s.channel.ok ? ` · ${s.channel.shop_side_ckb.toFixed(0)} CKB on the shop side` : ""}</span></div>
        </div>
        <div class="hero-right">
          ${chip(tierCls, frozen ? `${SVG.lock} ${esc(s.score.tier)} · Frozen` : `${esc(s.score.tier)} tier · ${limit} tu`)}
          ${chip(frozen ? "crimson" : "emerald", frozen ? "Restock frozen" : "Restock active")}
          <a class="gbtn gbtn-primary ripple-host" href="/verify.html" style="margin-top:4px"><span class="btn-badge">${SVG.shield}</span><span>Verify the record</span><span class="btn-chev">${SVG.chevR}</span></a>
        </div>
      </section>

      <section class="action-dock" aria-label="Actions">
        <button class="tile-btn ripple-host ${frozen ? "locked" : ""}" data-act="restock">
          ${frozen ? `<span class="tile-corner chip-crimson">${SVG.lock} Locked</span>` : ""}
          <div class="tile-emblem ${frozen ? "muted" : "forest"}">${SVG.restock}</div><div><div class="tile-title">Restock</div><div class="tile-sub">${frozen ? "Blocked until the shop pays" : "Propose a delivery"}</div></div></button>
        <button class="tile-btn ripple-host" data-act="rates"><div class="tile-emblem amber"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M19 5L5 19"/><circle cx="7" cy="7" r="2.6"/><circle cx="17" cy="17" r="2.6"/></svg></div>
          <div><div class="tile-title">Rates</div><div class="tile-sub">Funder ${s.funder_pct}% · spoilage ${s.tolerance_pct}%</div></div></button>
        <button class="tile-btn ripple-host" data-act="anchor"><div class="tile-emblem emerald">${SVG.settle}</div><div><div class="tile-title">Anchor on CKB</div><div class="tile-sub">${an.anchors.length ? `${an.anchors.length} anchored so far` : "Not anchored yet"}</div></div></button>
        <button class="tile-btn ripple-host" data-act="shrink"><span class="tile-corner chip-amber">Demo</span><div class="tile-emblem crimson">${SVG.shrink}</div><div><div class="tile-title">Simulate shrink</div><div class="tile-sub">Shop sells off the books</div></div></button>
      </section>

      ${waiting.length ? `<section class="card card-pad" style="margin-bottom:18px"><div class="eyebrow">Needs a co-signature</div><div class="card-title">Waiting on signatures</div>
        <p class="sub">Restocks, counts and returns need both the distributor and the shop to sign before they enter the log.</p>
        <div class="scroll"><table><tbody>${waiting.map((o) => `<tr><td>${esc(o.type === "COUNT" ? `Blind count (${o.fields.variance_units} unit(s) short) by ${o.by}` : o.type === "RESTOCK" ? `Deliver ${o.fields.qty} × ${o.fields.sku}` : `Return ${o.fields.qty} × ${o.fields.sku} (${o.fields.reason})`)}</td>
          <td>${o.signed_by.map((x) => `<span class="tag">${esc(x)}</span>`).join("")}</td>
          <td class="n">${o.status === "WAITING_DISTRIBUTOR" ? `<button data-ack="${o.id}">Co-sign return</button>` : o.can_finalize ? `<button class="warn" data-final="${o.id}">Finalize without the shop</button>` : `<span class="sub">Waiting for the shop owner (${s.ack_timeout_s} s grace)</span>`}
          <button class="ghost" data-rej="${o.id}">Reject</button></td></tr>`).join("")}</tbody></table></div></section>` : ""}

      <div class="bento-2">
        <section class="card card-pad score-card" data-act="score" role="button" tabindex="0" aria-label="Open the score breakdown">
          <div style="flex:1;min-width:150px">
            <div class="eyebrow">Credit score</div>
            <div style="font-size:19px;font-weight:800;letter-spacing:-0.02em;margin:4px 0 12px">${esc(s.score.tier)} tier${s.score.capped ? " (capped)" : ""}</div>
            <div style="display:flex;flex-direction:column;gap:9px;font-size:12px">
              ${s.score.parts.map((p) => `<div><div style="display:flex;justify-content:space-between"><span>${esc(p.name)}</span><strong class="tabular">${p.points}/${p.weight}</strong></div><div class="mini-bar"><div class="mini-bar-fill" style="width:${Math.max(0, Math.min(100, (p.points / p.weight) * 100))}%"></div></div></div>`).join("")}
            </div>
          </div>
          <div class="gauge-wrap"><svg class="gauge-svg" viewBox="0 0 128 128" aria-hidden="true"><circle class="gauge-bg" cx="64" cy="64" r="${r}"/><circle class="gauge-arc" cx="64" cy="64" r="${r}" stroke="${gCol}" stroke-dasharray="${circ}" stroke-dashoffset="${off}"/></svg>
            <div class="gauge-center"><div class="gauge-num tabular">${s.score.total}</div><div class="gauge-lbl">/ 100</div></div></div>
        </section>

        <section class="card card-pad">
          <div class="card-head"><div><div class="eyebrow">Last 7 days</div><div class="card-title">Wholesale paid (tu)</div></div>${chip("emerald", `${weekTu} tu total`)}</div>
          <div class="chart-wrap" role="img" aria-label="Wholesale paid per day over the last seven days">
            ${days.map((d, i) => `<div class="chart-col ${i === 6 ? "today" : ""}" tabindex="0"><div class="chart-tip tabular">${d.day}: ${d.tu} tu · ${d.sales} sale${d.sales === 1 ? "" : "s"}</div><div class="chart-bar" style="height:${Math.max(8, Math.round((d.tu / maxD) * 100))}%"></div><div class="chart-day">${d.day}</div></div>`).join("")}
          </div>
          ${weekMock ? `<p class="sub" style="margin:10px 0 0">Includes mock seed history. Real Fiber payments are the ones with a payment hash in the log.</p>` : ""}
        </section>
      </div>

      <div class="bento-2-eq">
        <section class="card card-pad">
          <div class="card-head"><div><div class="eyebrow">Wholesale split</div><div class="card-title">Repayment ledger</div></div>${chip("amber", `Funder ${s.funder_pct}%`)}</div>
          <div class="split-track" role="img" aria-label="${distPct}% distributor, ${s.funder_pct}% funder"><div class="split-seg-dist" style="width:${distPct}%"></div><div class="split-seg-fund" style="width:${s.funder_pct}%"></div></div>
          <div class="kv"><span class="kv-k" style="display:flex;align-items:center;gap:8px"><span style="width:9px;height:9px;border-radius:3px;background:var(--primary)"></span>Distributor share so far</span><span class="kv-v tabular">${sp.dist} tu</span></div>
          <div class="kv"><span class="kv-k" style="display:flex;align-items:center;gap:8px"><span style="width:9px;height:9px;border-radius:3px;background:var(--amber)"></span>Funder share so far</span><span class="kv-v tabular">${sp.funder} tu</span></div>
          <div class="kv"><span class="kv-k">Owed to the funder right now</span><span class="kv-v tabular">${s.owed_to_funder} tu</span></div>
          <div class="kv"><span class="kv-k">Payouts already sent over Fiber</span><span class="kv-v tabular">${s.funder_paid_count}</span></div>
          <p class="sub" style="margin:8px 0 0">The funder's advance when stock is delivered is a ledger entry only ${chip("neutral", "Simulated")}. Each per-sale share after that is a real Fiber payment.</p>
        </section>

        <section class="card card-pad">
          <div class="card-head"><div><div class="eyebrow">Inventory</div><div class="card-title">Shelf stock</div></div><button class="gbtn gbtn-sm ripple-host" data-act="restock">${SVG.plus} Add</button></div>
          <div class="row-list">
            ${s.items.map((i) => { const max = Math.max(i.delivered, 1), sp2 = Math.min(100, Math.round((i.expected_on_shelf / max) * 100)), low = sp2 <= 35;
              return `<div class="stock-row">${artTile(i.sku)}
              <div style="flex:1;min-width:0"><div style="display:flex;justify-content:space-between;font-size:13px;font-weight:700;gap:8px"><span>${esc(i.name)}</span><span class="tabular ${low ? "chip chip-amber" : ""}" style="${low ? "padding:1px 7px;font-size:10.5px" : ""}">${i.expected_on_shelf} on shelf${i.open ? ` · ${i.open} missing` : ""}</span></div>
              <div class="mini-bar"><div class="mini-bar-fill" style="width:${sp2}%;background:${i.open ? "var(--crimson)" : low ? "var(--amber)" : "var(--emerald)"}"></div></div>
              <div class="sub" style="margin:3px 0 0;font-size:11.5px">Delivered ${i.delivered} · paid for ${i.sold} · returned ${i.returned}${i.tolerated ? ` · spoilage absorbed ${i.tolerated}` : ""} · physically there ${i.physical_on_shelf} ${chip("neutral", "Simulated")}</div></div>
              <span class="tabular" style="font-size:12px;font-weight:700;color:var(--ink-muted);white-space:nowrap">${i.wholesale} tu</span></div>`; }).join("")}
          </div>
        </section>
      </div>

      <div class="bento-2-eq">
        <section class="card card-pad">
          <div class="card-head"><div><div class="eyebrow">Books and chain</div><div class="card-title">Integrity</div></div>${s.invariants.ok && s.chain.ok ? chip("emerald", `${SVG.check} All checks pass`) : chip("crimson", "A check failed")}</div>
          <ul class="list" style="list-style:none;padding:0">${s.invariants.checks.map((c) => `<li class="${c.ok ? "ok-text" : "bad-text"}" style="margin:6px 0">${c.ok ? "✓" : "✗"} ${esc(c.name)} <span class="sub">${esc(c.detail)}</span></li>`).join("")}</ul>
          <p class="sub">${s.chain.ok ? `Chain intact: ${s.chain.length} entries, head ${short(s.chain.head)}.` : `Chain BROKEN at entry ${s.chain.brokenAt}.`}</p>
          <h3 style="margin-top:14px">Anchored on CKB testnet</h3>
          <ul class="list">${an.anchors.length ? an.anchors.slice(-3).reverse().map((a) => `<li>Entries 0–${a.height - 1} · root <span class="mono">${esc(short(a.root))}</span> · tx <span class="mono">${esc(short(a.tx_hash))}</span></li>`).join("") : "<li>Not anchored yet.</li>"}</ul>
        </section>

        <section class="card card-pad">
          <div class="card-head"><div><div class="eyebrow">One shop, many distributors</div><div class="card-title">Credit across distributors</div></div></div>
          <div class="scroll"><table><thead><tr><th>Distributor</th><th class="n">Unpaid</th><th class="n">Limit</th></tr></thead><tbody>${ex.rows.map((r2) => `<tr><td>${esc(r2.distributor)}</td><td class="n">${r2.open_unpaid_tu} tu</td><td class="n">${r2.limit_tu} tu</td></tr>`).join("")}<tr><td><b>Total open</b></td><td class="n"><b>${ex.total_open_unpaid_tu} tu</b></td><td></td></tr></tbody></table></div>
          <p class="sub">${esc(ex.note)}</p>
          <h3 style="margin-top:12px">Take a passport from another distributor</h3>
          <div class="row"><button class="ghost" id="chal">Make a fresh challenge</button><span class="mono" id="nonce"></span></div>
          <p class="sub">The shop gives its passport for this challenge (Verify page). Paste it here. Each challenge works once and expires in 15 minutes.</p>
          <textarea id="ppin" placeholder="Paste a passport JSON" aria-label="Passport JSON"></textarea>
          <div class="row" style="margin-top:8px"><button id="ppgo">Check and accept</button></div><div class="msg" id="pmsg" hidden role="status" style="margin-top:8px"></div>
        </section>
      </div>

      <section class="card card-pad" style="margin-bottom:18px">
        <div class="card-head"><div><div class="eyebrow">Real Fiber payments</div><div class="card-title">Funder payouts</div></div></div>
        <p class="sub">Each real payment's funder share is paid from this distributor's node to the funder's node. If the funder is offline or there is no route, it stays owed and is retried; nothing is dropped.</p>
        <div class="scroll"><table><thead><tr><th>Sale payment</th><th class="n">Amount</th><th>State</th><th class="n">Tries</th><th>Note</th></tr></thead><tbody>${payouts.map((o) => `<tr><td class="mono">${esc(short(o.sale_payment_hash))}</td><td class="n">${o.amount_tu} tu</td><td>${o.state === "PAID" ? chip("emerald", "Paid over Fiber") : chip("crimson", "Owed, retrying")}</td><td class="n">${o.attempts}</td><td>${esc(o.last_error || "")}</td></tr>`).join("") || '<tr><td colspan="5" class="sub">No real sales yet.</td></tr>'}</tbody></table></div>
      </section>

      <section class="card card-pad">
        <div class="card-head"><div><div class="eyebrow">Tamper-evident log</div><div class="card-title">Recent activity</div></div>
          <div class="filter-chips noprint" role="group" aria-label="Filter the log">
            <button class="filter-btn ${filter === "ALL" ? "active" : ""}" data-filter="ALL">All (${log.length})</button>
            <button class="filter-btn ${filter === "REAL" ? "active" : ""}" data-filter="REAL">Real (${log.length - mockCount})</button>
            <button class="filter-btn ${filter === "MOCK" ? "active" : ""}" data-filter="MOCK">Mock seed (${mockCount})</button></div></div>
        <div class="row-list">
          ${filtered.map((e) => `<button class="feed-row" data-log="${e.index}"><div style="display:flex;align-items:center;gap:12px;min-width:0"><div class="feed-icon ${(FEED[e.event_type] || [""])[0]}">${(FEED[e.event_type] || ["", SVG.box])[1]}</div>
            <div style="min-width:0"><div style="font-size:13.5px;font-weight:700;display:flex;align-items:center;gap:7px;flex-wrap:wrap"><span>${TITLE[e.event_type] || e.event_type}</span>${sourceChip(e)} ${signedChip(e)}</div>
            <div style="font-size:12px;color:var(--ink-muted);margin-top:2px">${what(e)}</div>
            <div style="font-size:11.5px;color:var(--ink-faint);margin-top:2px">#${e.index} · ${relTime(e.timestamp)} · <span class="mono">${short(e.hash)}</span></div></div></div>${amountOf(e)}</button>`).join("") || '<p class="sub">Nothing in this filter yet.</p>'}
        </div>
        <div class="row noprint" style="margin-top:12px"><button class="ghost" id="csv">${SVG.download} Download CSV statement</button><button class="ghost" id="print">Print / save as PDF</button></div>
      </section>`;
    $("#csv").onclick = async () => {
      const r2 = await fetch(`/api/statement.csv?l=${getLedger()}`, { headers: { authorization: `Bearer ${sessionStorage.getItem("consign-token")}` } });
      const a = document.createElement("a"); a.href = URL.createObjectURL(await r2.blob()); a.download = `consign-${getLedger()}.csv`; a.click();
    };
    $("#print").onclick = () => print();
    $("#chal").onclick = () => act(async () => { const r2 = await api("/api/challenge", {}); $("#nonce").textContent = r2.nonce; });
    $("#ppgo").onclick = () => act(async () => {
      let passport; try { passport = JSON.parse($("#ppin").value); } catch { throw new Error("That is not valid JSON."); }
      const r2 = await api("/api/passport/accept", { passport, nonce: $("#nonce").textContent });
      say($("#pmsg"), `Accepted. A ledger ${r2.ledger} now exists and starts at Bronze.`, "ok"); toast("Passport accepted");
    }, $("#pmsg"));
  }

  const itemOptions = () => data.s.items.map((i) => `<option value="${i.sku}">${esc(i.name)} (${i.wholesale} tu)</option>`).join("");
  const sheets = {
    restock() {
      openSheet("Propose a delivery", `<p class="sub">Blocked when unpaid stock here plus at other distributors plus this order is over the limit, or while missing stock is unsettled. The shop owner co-signs to confirm receipt.</p>
        <label class="field-lbl" for="rsku">Item</label><select class="select" id="rsku">${itemOptions()}</select>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px"><div><label class="field-lbl" for="rqty">Units</label><input class="input" id="rqty" type="number" min="1" max="200" value="5"></div>
        <div><label class="field-lbl" for="rbatch">Batch (optional)</label><input class="input" id="rbatch" placeholder="auto"></div></div>
        <label class="field-lbl" for="rexp" style="margin-top:12px">Expiry (optional)</label><input class="input" id="rexp" type="date">
        <div class="msg" id="rmsg" hidden role="status" style="margin-top:12px"></div>`, `<button class="ghost" id="cancel">Cancel</button><button id="rgo">Propose delivery</button>`);
      $("#cancel").onclick = closeSheet;
      $("#rgo").onclick = () => act(async () => { await api("/api/restock", { sku: $("#rsku").value, qty: Number($("#rqty").value), batch: $("#rbatch").value || undefined, expiry: $("#rexp").value || undefined }); closeSheet(); toast("Delivery proposed. It enters the log when the shop owner co-signs."); }, $("#rmsg"));
    },
    rates() {
      openSheet("Rates for this shop", `<p class="sub">Set by the distributor and written into the log as a signed entry. A change applies to future sales, restocks and counts only; past sales keep the rate they were made under.</p>
        <label class="field-lbl" for="fpct">Funder share of each wholesale payment (%, 0 to 90)</label><input class="input" id="fpct" type="number" min="0" max="90" step="1" value="${data.s.funder_pct}">
        <label class="field-lbl" for="tpct" style="margin-top:12px">Spoilage tolerance for damaged or expired stock (% of delivered, 0 to 10)</label><input class="input" id="tpct" type="number" min="0" max="10" step="1" value="${data.s.tolerance_pct}">
        <div class="msg" id="setmsg" hidden role="status" style="margin-top:12px"></div>`, `<button class="ghost" id="cancel">Cancel</button><button id="setsave">Save rates</button>`);
      $("#cancel").onclick = closeSheet;
      $("#setsave").onclick = () => act(async () => { await api("/api/settings", { funder_pct: Number($("#fpct").value), tolerance_pct: Number($("#tpct").value) }); closeSheet(); toast("Saved and logged. Future sales use the new rates."); }, $("#setmsg"));
    },
    shrink() {
      openSheet("Simulate shrink", `<p class="sub">Stands in for a shopkeeper selling stock for cash without recording it ${chip("neutral", "Simulated")}. The system only finds out at the next count, taken on the Stock count page.</p>
        <label class="field-lbl" for="ssku">Item</label><select class="select" id="ssku">${itemOptions()}</select>
        <label class="field-lbl" for="sqty" style="margin-top:12px">Units</label><input class="input" id="sqty" type="number" min="1" max="50" value="2">
        <div class="msg" id="cmsg" hidden role="status" style="margin-top:12px"></div>`, `<button class="ghost" id="cancel">Cancel</button><button id="sgo">Shop sells off the books</button>`);
      $("#cancel").onclick = closeSheet;
      $("#sgo").onclick = () => act(async () => { const r2 = await api("/api/sim/shrink", { sku: $("#ssku").value, qty: Number($("#sqty").value) }); closeSheet(); toast(`Simulated: ${r2.simulated_lost} unit(s) sold off the books. Nothing shows it until the rep counts.`); }, $("#cmsg"));
    },
    score() {
      const s = data.s;
      openSheet("How the score is built", `<div class="scroll"><table><thead><tr><th>Part</th><th class="n">Weight</th><th class="n">Points</th></tr></thead><tbody>${s.score.parts.map((p) => `<tr><td><b>${esc(p.name)}</b><div class="sub" style="margin:2px 0 0">${esc(p.how)}</div></td><td class="n">${p.weight}</td><td class="n">${p.points}</td></tr>`).join("")}</tbody></table></div>
        <p class="sub" style="margin-top:12px">Tiers: ${s.tiers.map((t) => `${esc(t.name)}${t.min >= 0 ? ` from ${t.min} points` : ""}, limit ${t.limit} tu`).join(" · ")}.</p>
        ${[...s.score.notes, s.score.capped ? "Missing stock is unsettled, so the tier is capped at Bronze and restocking is frozen until the shop pays for it." : ""].filter(Boolean).map((n) => `<div class="msg" style="margin-top:8px">${esc(n)}</div>`).join("")}`, "", true);
    },
    log(i) {
      const e = data.log.find((x) => x.index === Number(i)); if (!e) return;
      const p = { ...e.payload }; const signed = p.signed; delete p.signed;
      openSheet(`Entry #${e.index}: ${TITLE[e.event_type] || e.event_type}`, `<div class="kv"><span class="kv-k">Time</span><span class="kv-v">${new Date(e.timestamp).toLocaleString()}</span></div>
        <div class="kv"><span class="kv-k">Source</span><span class="kv-v">${e.payload.is_mock ? "Mock seed history" : e.event_type === "SALE" ? "Real Fiber payment" : "Recorded by the system"}</span></div>
        <div class="kv"><span class="kv-k">Signatures</span><span class="kv-v">${signed ? (signed.unsigned_by_shop ? "Distributor only (shop did not sign)" : "Distributor and shop") : "None needed"}</span></div>
        <h3 style="margin-top:14px">Hash</h3><div class="chain-code">${esc(e.hash)}</div><h3 style="margin-top:12px">Previous hash</h3><div class="chain-code">${esc(e.prev_hash)}</div>
        <h3 style="margin-top:12px">Payload</h3><div class="chain-code">${esc(JSON.stringify(p, null, 2))}</div>`, "", true);
    },
    async anchor() {
      try { toast("Publishing the log root to CKB testnet…"); const r2 = await api("/api/anchor", {}); toast(`Anchored on CKB testnet: ${short(r2.tx_hash)}`); } catch (e) { toast(e.message, true); }
      refresh();
    },
  };

  const act = async (fn, el) => { try { await fn(); } catch (e) { if (el && el.isConnected) say(el, e.message, "bad"); else toast(e.message, true); } refresh(); };
  document.addEventListener("click", (ev) => {
    const t = ev.target.closest("[data-act],[data-ack],[data-final],[data-rej],[data-filter],[data-log]"); if (!t) return;
    const d = t.dataset;
    if (d.act) return sheets[d.act]?.();
    if (d.log) return sheets.log(d.log);
    if (d.filter) { filter = d.filter; return data && render(); }
    if (d.ack) act(async () => { await api("/api/ops/ack", { id: d.ack }); toast("Co-signed and logged."); });
    if (d.final) act(async () => { await api("/api/ops/finalize", { id: d.final }); toast("Logged without the shop's signature, and marked that way."); });
    if (d.rej) act(async () => { await api("/api/ops/reject", { id: d.rej }); toast("Rejected."); });
  });
  document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches(".score-card")) { e.preventDefault(); sheets.score(); } });

  async function refresh() {
    try {
      const [s, { log }, ob] = await Promise.all([api("/api/state"), api(`/api/log?l=${getLedger()}`), api("/api/portfolio")]);
      const [ex, an] = await Promise.all([api(`/api/exposure?shop=${s.shop.id}`), api(`/api/anchors?l=${getLedger()}`)]);
      data = { s, log, ob, ex, an };
      // do not redraw the page while someone is typing in it
      if (!first && app.contains(document.activeElement) && document.activeElement.matches("textarea,input")) return;
      render(); first = false;
    } catch (e) { if (first) app.innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; }
  }
  await refresh(); setInterval(refresh, 4000);
}

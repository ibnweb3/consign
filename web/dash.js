import { api, $, esc, short, boot, say, getLedger } from "/common.js";
const me = await boot("index.html", ["distributor_admin"]);
if (me) start();

const badge = (e) => e.payload.is_mock ? '<span class="badge b-mock">Mock: Seed History</span>' : (e.event_type === "SALE" ? '<span class="badge b-real">Real Fiber payment</span>' : "");
const signedBadge = (e) => { const s = e.payload.signed; if (!s) return ""; return s.unsigned_by_shop ? '<span class="badge b-bad">Shop did not sign</span>' : '<span class="badge b-real">Signed by both</span>'; };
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

async function start() {
  $("#csv").href = "#"; $("#csv").onclick = async (ev) => {
    ev.preventDefault();
    const r = await fetch(`/api/statement.csv?l=${getLedger()}`, { headers: { authorization: `Bearer ${sessionStorage.getItem("consign-token")}` } });
    const a = document.createElement("a"); a.href = URL.createObjectURL(await r.blob()); a.download = `consign-${getLedger()}.csv`; a.click();
  };
  $("#print").onclick = () => print();
  let first = true;
  async function refresh() {
    const [s, { log }, ob] = await Promise.all([api("/api/state"), api(`/api/log?l=${getLedger()}`), api("/api/portfolio")]);
    const [ex, an] = await Promise.all([api(`/api/exposure?shop=${s.shop.id}`), api(`/api/anchors?l=${getLedger()}`)]);
    if (document.activeElement !== $("#fpct") && document.activeElement !== $("#tpct")) { $("#fpct").value = s.funder_pct; $("#tpct").value = s.tolerance_pct; }
    $("#title").textContent = `${s.dist.name}: ${s.shop.name}`;
    $("#score").textContent = s.score.total;
    $("#tier").textContent = `${s.score.tier} tier${s.score.capped ? " (capped by missing stock)" : ""}`;
    $("#expo").textContent = `${s.exposure} tu`;
    const total = s.exposure + s.other_exposure, over = total > s.score.limit;
    $("#expobar").style.width = Math.min(100, (total / s.score.limit) * 100) + "%"; $("#expobar").classList.toggle("over", over);
    $("#limit").textContent = `Limit ${s.score.limit} tu. Room to restock: ${Math.max(0, s.score.limit - total)} tu.`;
    $("#otherexpo").textContent = s.other_exposure ? `Plus ${s.other_exposure} tu unpaid at other distributors, counted against the same limit.` : "";
    $("#owed").textContent = `${s.owed_to_funder} tu`;
    $("#funder").textContent = `Owed to the funder right now. ${s.funder_paid_count} payout(s) already sent over Fiber. Funder takes ${s.funder_pct}% of each wholesale payment.`;
    $("#float").textContent = s.channel.ok ? `${s.channel.ready} ready` : "offline";
    $("#chan").textContent = s.channel.ok ? `${s.channel.shop_side_ckb.toFixed(2)} CKB on the shops' side, ${s.channel.distributor_side_ckb.toFixed(2)} CKB on this node's side. ${s.channel.outpoints.length} distinct funding outpoint(s).` : "This distributor's Fiber node is not reachable.";
    $("#anomaly").innerHTML = s.anomaly.flag ? `<div class="msg bad"><b>Spot check suggested.</b> ${esc(s.anomaly.reason)}</div>` : "";
    $("#parts").innerHTML = s.score.parts.map((p) => `<tr><td>${p.name}</td><td class="n">${p.weight}</td><td class="n">${p.points}</td><td>${esc(p.how)}</td></tr>`).join("");
    $("#tiers").textContent = "Tiers: " + s.tiers.map((t) => `${t.name}${t.min >= 0 ? ` from ${t.min} points` : ""}, limit ${t.limit} tu`).join(" · ") + ".";
    $("#notes").innerHTML = [...s.score.notes, s.score.capped ? "Missing stock is unsettled, so the tier is capped at Bronze and restocking is frozen until the shop pays for it." : ""].filter(Boolean).map((n) => `<div class="msg" style="margin-top:6px">${esc(n)}</div>`).join("");
    $("#opsbox").hidden = !s.ops.length;
    $("#ops").innerHTML = s.ops.map((o) => `<tr><td>${esc(o.type === "COUNT" ? `Blind count (${o.fields.variance_units} unit(s) short) by ${o.by}` : o.type === "RESTOCK" ? `Deliver ${o.fields.qty} × ${o.fields.sku}` : `Return ${o.fields.qty} × ${o.fields.sku} (${o.fields.reason})`)}</td>
      <td>${o.signed_by.map((x) => `<span class="tag">${esc(x)}</span>`).join("")}</td>
      <td>${o.status === "WAITING_DISTRIBUTOR" ? `<button data-ack="${o.id}">Co-sign return</button>` : o.can_finalize ? `<button class="warn" data-final="${o.id}">Finalize without the shop</button>` : `<span class="sub">Waiting for the shop owner (${s.ack_timeout_s} s grace)</span>`}
        <button class="ghost" data-rej="${o.id}">Reject</button></td></tr>`).join("");
    if (first) { const opts = s.items.map((i) => `<option value="${i.sku}">${esc(i.name)} (${i.wholesale} tu)</option>`).join(""); $("#rsku").innerHTML = opts; $("#ssku").innerHTML = opts; first = false; }
    $("#stock").innerHTML = s.items.map((i) => `<tr><td>${esc(i.name)}</td><td class="n">${i.wholesale} tu</td><td class="n">${i.delivered}</td><td class="n">${i.sold}</td><td class="n">${i.returned}</td><td class="n">${i.tolerated}</td><td class="n">${i.open || 0}</td><td class="n">${i.expected_on_shelf}</td><td class="n">${i.physical_on_shelf}</td></tr>`).join("");
    $("#expo-rows").innerHTML = ex.rows.map((r) => `<tr><td>${esc(r.distributor)}</td><td class="n">${r.open_unpaid_tu} tu</td><td class="n">${r.limit_tu} tu</td></tr>`).join("") + `<tr><td><b>Total open</b></td><td class="n"><b>${ex.total_open_unpaid_tu} tu</b></td><td></td></tr>`;
    $("#expo-note").textContent = ex.note;
    $("#inv").innerHTML = s.invariants.checks.map((c) => `<li class="${c.ok ? "ok-text" : "bad-text"}">${c.ok ? "✓" : "✗"} ${esc(c.name)} <span class="sub">${esc(c.detail)}</span></li>`).join("");
    $("#chainnote").textContent = s.chain.ok ? `Chain intact: ${s.chain.length} entries, head ${short(s.chain.head)}. Re-check it yourself on the Verify page.` : `Chain BROKEN at entry ${s.chain.brokenAt}.`;
    $("#anch").innerHTML = an.anchors.length ? an.anchors.slice(-4).reverse().map((a) => `<li>Entries 0–${a.height - 1} · root <span class="mono">${esc(short(a.root))}</span> · tx <span class="mono">${esc(short(a.tx_hash))}</span></li>`).join("") : "<li>Not anchored yet.</li>";
    $("#payouts").innerHTML = ob.outbox.filter((o) => o.ledger === getLedger()).reverse().slice(0, 10).map((o) => `<tr><td class="mono">${esc(short(o.sale_payment_hash))}</td><td class="n">${o.amount_tu} tu</td><td>${o.state === "PAID" ? '<span class="badge b-real">Paid over Fiber</span>' : '<span class="badge b-bad">Owed, retrying</span>'}</td><td>${o.attempts}</td><td>${esc(o.last_error || "")}</td></tr>`).join("") || '<tr><td colspan="5" class="sub">No real sales yet.</td></tr>';
    $("#log").innerHTML = log.slice(-25).reverse().map((e) => `<tr><td>${e.index}</td><td>${new Date(e.timestamp).toLocaleString()}</td><td>${e.event_type}</td><td>${what(e)} ${badge(e)} ${signedBadge(e)}</td><td class="mono">${short(e.hash)}</td></tr>`).join("");
  }
  const act = async (fn, el, okText) => { try { await fn(); if (okText) say(el, okText, "ok"); } catch (e) { say(el, e.message, "bad"); } refresh(); };
  $("#rgo").onclick = () => act(async () => { await api("/api/restock", { sku: $("#rsku").value, qty: Number($("#rqty").value), batch: $("#rbatch").value || undefined, expiry: $("#rexp").value || undefined }); }, $("#rmsg"), "Delivery proposed. It enters the log when the shop owner co-signs.");
  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("button"); if (!b) return;
    if (b.dataset.ack) act(() => api("/api/ops/ack", { id: b.dataset.ack }), $("#omsg"), "Co-signed and logged.");
    if (b.dataset.final) act(() => api("/api/ops/finalize", { id: b.dataset.final }), $("#omsg"), "Logged without the shop's signature, and marked that way.");
    if (b.dataset.rej) act(() => api("/api/ops/reject", { id: b.dataset.rej }), $("#omsg"), "Rejected.");
  });
  $("#setsave").onclick = () => act(() => api("/api/settings", { funder_pct: Number($("#fpct").value), tolerance_pct: Number($("#tpct").value) }), $("#setmsg"), "Saved and logged. Future sales use the new rates.");
  $("#shrink").onclick = () => act(async () => { const r = await api("/api/sim/shrink", { sku: $("#ssku").value, qty: Number($("#sqty").value) }); say($("#cmsg"), `Simulated: the shop sold ${r.simulated_lost} unit(s) off the books. Nothing in the system shows it until the rep counts.`); }, $("#cmsg"));
  $("#chal").onclick = () => act(async () => { const r = await api("/api/challenge", {}); $("#nonce").textContent = r.nonce; }, $("#pmsg"));
  $("#ppgo").onclick = () => act(async () => {
    let passport; try { passport = JSON.parse($("#ppin").value); } catch { throw new Error("That is not valid JSON."); }
    const r = await api("/api/passport/accept", { passport, nonce: $("#nonce").textContent });
    say($("#pmsg"), `Accepted. A ledger ${r.ledger} now exists and starts at Bronze.`, "ok");
  }, $("#pmsg"));
  $("#anchor").onclick = () => act(async () => { const r = await api("/api/anchor", {}); say($("#amsg"), `Published to CKB testnet: ${r.tx_hash}`, "ok"); }, $("#amsg"));
  await refresh(); setInterval(() => refresh().catch(() => {}), 4000);
}

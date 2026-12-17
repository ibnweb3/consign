import { api, $, esc, short, boot, UI } from "/common.js";
const me = await boot("funder.html", ["funder", "distributor_admin"]);
if (me) {
  const badge = (cls, t) => `<span class="badge ${cls}">${t}</span>`;
  async function refresh() {
    const p = await api("/api/portfolio");
    const sum = (k) => p.ledgers.reduce((a, l) => a + l[k], 0), paid = p.outbox.filter((o) => o.state === "PAID").reduce((a, o) => a + o.amount_tu, 0);
    const ok = p.ledgers.every((l) => l.chain_ok && l.invariants_ok);
    UI.setConnectionStatus(ok ? "online" : "offline", ok ? "Books and chains OK" : "A check failed");
    $("#summary").innerHTML = `<div class="card"><span class="card-eyebrow">Backed stock still unpaid</span><div class="metric-num tabular">${sum("exposure")} tu</div><div class="list-meta">Across ${p.ledgers.length} shop ledger(s).</div></div>
      <div class="card"><span class="card-eyebrow">Owed to the funder now</span><div class="metric-num tabular">${sum("owed_tu")} tu</div><div class="list-meta">Queued or retrying over Fiber.</div></div>
      <div class="card"><span class="card-eyebrow">Paid to the funder</span><div class="metric-num tabular">${paid} tu</div><div class="list-meta">${sum("paid_payouts")} payout(s) received over Fiber.</div></div>
      <div class="card"><span class="card-eyebrow">Books and chains</span><div class="metric-num ${ok ? "ok-text" : "bad-text"}">${ok ? "All OK" : "Check failed"}</div><div class="list-meta">Chain hashes and double-entry checks on every ledger.</div></div>`;
    $("#rows").innerHTML = p.ledgers.map((l) => `<tr><td>${esc(l.shop)}</td><td>${esc(l.dist)}</td><td>${esc(l.tier)} (${l.score})</td><td class="n">${l.exposure} tu</td><td class="n">${l.limit} tu</td><td class="n">${l.open_variance}</td><td class="n">${l.owed_tu} tu</td><td class="n">${l.paid_payouts}</td><td>${l.chain_ok && l.invariants_ok ? badge("badge-live", "OK") : badge("badge-danger", "Failed")}</td></tr>`).join("");
    $("#ob").innerHTML = p.outbox.slice().reverse().slice(0, 15).map((o) => `<tr><td class="mono">${esc(short(o.sale_payment_hash))}</td><td>${esc(o.ledger)}</td><td class="n">${o.amount_tu} tu</td><td>${o.state === "PAID" ? badge("badge-live", "Paid") : badge("badge-danger", "Owed, retrying")}</td><td class="n">${o.attempts}</td><td>${esc(o.last_error || "")}</td></tr>`).join("") || '<tr><td colspan="6" class="list-meta">No payouts yet.</td></tr>';
  }
  await refresh(); setInterval(() => refresh().catch(() => {}), 4000);
}

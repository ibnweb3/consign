import { api, $, esc, short, boot } from "/common.js";
const me = await boot("funder.html", ["funder", "distributor_admin"]);
if (me) {
  async function refresh() {
    const p = await api("/api/portfolio");
    const sum = (k) => p.ledgers.reduce((a, l) => a + l[k], 0), paid = p.outbox.filter((o) => o.state === "PAID").reduce((a, o) => a + o.amount_tu, 0);
    const ok = p.ledgers.every((l) => l.chain_ok && l.invariants_ok);
    $("#summary").innerHTML = `<div class="card"><h3>Backed stock still unpaid</h3><div class="big">${sum("exposure")} tu</div><p class="sub">Across ${p.ledgers.length} shop ledger(s).</p></div>
      <div class="card"><h3>Owed to the funder now</h3><div class="big">${sum("owed_tu")} tu</div><p class="sub">Queued or retrying over Fiber.</p></div>
      <div class="card"><h3>Paid to the funder</h3><div class="big">${paid} tu</div><p class="sub">${sum("paid_payouts")} payout(s) received over Fiber.</p></div>
      <div class="card"><h3>Books and chains</h3><div class="big ${ok ? "ok-text" : "bad-text"}">${ok ? "All OK" : "Check failed"}</div><p class="sub">Chain hashes and double-entry checks on every ledger.</p></div>`;
    $("#rows").innerHTML = p.ledgers.map((l) => `<tr><td>${esc(l.shop)}</td><td>${esc(l.dist)}</td><td>${esc(l.tier)} (${l.score})</td><td class="n">${l.exposure} tu</td><td class="n">${l.limit} tu</td><td class="n">${l.open_variance}</td><td class="n">${l.owed_tu} tu</td><td class="n">${l.paid_payouts}</td><td>${l.chain_ok && l.invariants_ok ? '<span class="badge b-real">Chain and books OK</span>' : '<span class="badge b-bad">Check failed</span>'}</td></tr>`).join("");
    $("#ob").innerHTML = p.outbox.slice().reverse().slice(0, 15).map((o) => `<tr><td class="mono">${esc(short(o.sale_payment_hash))}</td><td>${esc(o.ledger)}</td><td class="n">${o.amount_tu} tu</td><td>${o.state === "PAID" ? '<span class="badge b-real">Paid</span>' : '<span class="badge b-bad">Owed</span>'}</td><td class="n">${o.attempts}</td><td>${esc(o.last_error || "")}</td></tr>`).join("") || '<tr><td colspan="6" class="sub">No payouts yet.</td></tr>';
  }
  await refresh(); setInterval(() => refresh().catch(() => {}), 4000);
}

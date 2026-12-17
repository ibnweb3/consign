import { api, $, esc, short, boot } from "/common.js";
const me = await boot("funder.html", ["funder", "distributor_admin"]);
if (me) {
  async function refresh() {
    const p = await api("/api/portfolio");
    $("#rows").innerHTML = p.ledgers.map((l) => `<tr><td>${esc(l.shop)}</td><td>${esc(l.dist)}</td><td>${esc(l.tier)} (${l.score})</td><td class="n">${l.exposure} tu</td><td class="n">${l.limit} tu</td><td class="n">${l.open_variance}</td><td class="n">${l.owed_tu} tu</td><td class="n">${l.paid_payouts}</td><td>${l.chain_ok && l.invariants_ok ? '<span class="badge b-real">Chain and books OK</span>' : '<span class="badge b-bad">Check failed</span>'}</td></tr>`).join("");
    $("#ob").innerHTML = p.outbox.slice().reverse().slice(0, 15).map((o) => `<tr><td class="mono">${esc(short(o.sale_payment_hash))}</td><td>${esc(o.ledger)}</td><td class="n">${o.amount_tu} tu</td><td>${o.state === "PAID" ? '<span class="badge b-real">Paid</span>' : '<span class="badge b-bad">Owed</span>'}</td><td class="n">${o.attempts}</td><td>${esc(o.last_error || "")}</td></tr>`).join("") || '<tr><td colspan="6" class="sub">No payouts yet.</td></tr>';
  }
  await refresh(); setInterval(() => refresh().catch(() => {}), 4000);
}

import { api, $, esc, short, head, say, money } from "/common.js";
$("#head").innerHTML = head("index.html");

const badge = (e) => e.payload.is_mock ? '<span class="badge b-mock">Mock: Seed History</span>'
  : (e.event_type === "SALE" ? '<span class="badge b-real">Real Fiber payment</span>' : "");
const what = (e) => {
  const p = e.payload;
  switch (e.event_type) {
    case "SALE": return `${p.qty} × ${esc(p.sku)} sold, ${p.wholesale_amount} tu wholesale paid`;
    case "RESTOCK": return `${p.qty} × ${esc(p.sku)} delivered (${p.wholesale_value} tu)`;
    case "STOCK_COUNT": return p.variance_units === 0 ? "Shelf counted, nothing missing" : `Shelf counted, ${p.variance_units} unit(s) missing`;
    case "VARIANCE": return `${p.missing_units} × ${esc(p.sku)} missing (expected ${p.expected}, counted ${p.counted}), ${p.value_at_wholesale} tu`;
    case "VARIANCE_SETTLED": return `${p.settled_units} × ${esc(p.sku)} paid for, variance settled`;
    default: return "";
  }
};

const locked = () => !sessionStorage.getItem("consign-admin");
function applyLock() {
  const l = locked();
  $("#lockstate").textContent = l ? "Viewing only." : "Distributor actions unlocked.";
  $("#unlock").textContent = l ? "Unlock actions" : "Lock again";
  for (const id of ["#rgo", "#count", "#shrink"]) $(id).disabled = l;
}
$("#unlock").onclick = async () => {
  if (!locked()) { sessionStorage.removeItem("consign-admin"); $("#pw").value = ""; say($("#lmsg"), ""); applyLock(); return; }
  sessionStorage.setItem("consign-admin", $("#pw").value);
  try { await api("/api/auth-check", {}); say($("#lmsg"), "Unlocked.", "ok"); }
  catch (e) { sessionStorage.removeItem("consign-admin"); say($("#lmsg"), "Wrong password.", "bad"); }
  applyLock();
};

async function refresh() {
  const [s, { log }] = await Promise.all([api("/api/state"), api("/api/log")]);
  $("#score").textContent = s.score.total;
  $("#tier").textContent = `${s.score.tier} tier${s.score.capped ? " (capped by missing stock)" : ""}`;
  $("#expo").textContent = money(s.exposure);
  const over = s.exposure > s.score.limit;
  $("#expobar").style.width = Math.min(100, (s.exposure / s.score.limit) * 100) + "%";
  $("#expobar").classList.toggle("over", over);
  $("#limit").textContent = `Limit ${s.score.limit} tu. Room to restock: ${Math.max(0, s.score.limit - s.exposure)} tu.`;
  $("#funder").textContent = money(s.funder_outstanding);
  $("#float").textContent = s.channel.ok ? `${s.channel.shop_float_ckb.toFixed(2)} CKB` : "offline";
  $("#chan").textContent = s.channel.ok ? `Total on the shops' side across ${s.channel.ready} ready channel(s) (demo shop plus browser shops). Testnet channel size, not a sizing recommendation.` : "Distributor Fiber node not reachable.";
  $("#parts").innerHTML = s.score.parts.map((p) => `<tr><td>${p.name}</td><td class="n">${p.weight}</td><td class="n">${p.points}</td><td>${esc(p.how)}</td></tr>`).join("");
  $("#tiers").textContent = "Tiers: " + s.tiers.map((t) => `${t.name} from ${t.min} points, limit ${t.limit} tu`).join(" · ") + ".";
  $("#capnote").innerHTML = s.score.capped ? '<div class="msg bad">Missing stock is unsettled, so the tier is capped at Bronze and restocking is frozen until the shop pays for it.</div>' : "";
  $("#stock").innerHTML = s.items.map((i) => `<tr><td>${esc(i.name)}</td><td class="n">${i.wholesale} tu</td><td class="n">${i.delivered}</td><td class="n">${i.sold}</td><td class="n">${i.expected_on_shelf}</td><td class="n">${i.open || 0}</td><td class="n">${i.physical_on_shelf}</td></tr>`).join("");
  if (!$("#rsku").options.length) {
    const opts = s.items.map((i) => `<option value="${i.sku}">${esc(i.name)} (${i.wholesale} tu)</option>`).join("");
    $("#rsku").innerHTML = opts; $("#ssku").innerHTML = opts;
  }
  const sales = log.filter((e) => e.event_type === "SALE").slice(-12).reverse();
  $("#split").innerHTML = sales.map((e) => { const p = e.payload; return `<tr><td>${e.index}</td><td>${esc(p.sku)} × ${p.qty}</td><td class="n">${p.wholesale_amount}</td><td class="n">${p.distributor_share}</td><td class="n">${p.funder_repayment}</td><td class="n">${p.shop_margin}</td><td>${p.is_mock ? '<span class="badge b-mock">Mock: Seed History</span>' : '<span class="mono">' + esc(short(p.fiber_payment_hash)) + "</span>"}</td></tr>`; }).join("");
  $("#chainnote").textContent = s.chain.ok ? `Chain intact: ${s.chain.length} entries, head ${short(s.chain.head)}. Check it yourself on the Verify page.` : `Chain BROKEN at entry ${s.chain.brokenAt}.`;
  $("#log").innerHTML = log.slice(-25).reverse().map((e) => `<tr><td>${e.index}</td><td>${new Date(e.timestamp).toLocaleString()}</td><td>${e.event_type}</td><td>${what(e)} ${badge(e)}</td><td class="mono">${short(e.hash)}</td></tr>`).join("");
}

$("#rgo").onclick = async () => {
  try { const r = await api("/api/restock", { sku: $("#rsku").value, qty: Number($("#rqty").value) }); say($("#rmsg"), `Sent ${r.event.payload.qty} unit(s). Funder advance ${r.event.payload.funder_advance} tu (simulated).`, "ok"); }
  catch (e) { say($("#rmsg"), e.message, "bad"); }
  refresh();
};
$("#count").onclick = async () => {
  try { const r = await api("/api/count", { physical: true });
    say($("#cmsg"), r.totalMissing ? `Count done: ${r.totalMissing} unit(s) missing. Variance logged, restocking frozen.` : "Count done: shelf matches the books.", r.totalMissing ? "bad" : "ok"); }
  catch (e) { say($("#cmsg"), e.message, "bad"); }
  refresh();
};
$("#shrink").onclick = async () => {
  try { const r = await api("/api/sim/shrink", { sku: $("#ssku").value, qty: Number($("#sqty").value) }); say($("#cmsg"), `Simulated: shop sold ${r.simulated_lost} unit(s) off the books. The system does not know until the next count.`); }
  catch (e) { say($("#cmsg"), e.message, "bad"); }
  refresh();
};
applyLock(); refresh(); setInterval(() => refresh().catch(() => {}), 3000);

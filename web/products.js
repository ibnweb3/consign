// Products and stock: the distributor's catalog. Add a product (POST /api/catalog) and send stock to the shop (POST /api/restock).
import { api, $, esc, boot, say, toast, openSheet, closeSheet, prodArt, UI, cleanName, humanError } from "/common.js";
const me = await boot("products.html", ["distributor_admin"]);
if (me) {
  const CATS = { drinks: ["🥤", "Drinks"], snacks: ["🍪", "Snacks"], food: ["🍚", "Food"], household: ["🧼", "Household"], care: ["🧴", "Personal care"], other: ["📦", "Other"] };
  let s = null, filter = "all";
  const catOf = (i) => i.category || (/water|juice|drink|milk/i.test(i.name) ? "drinks" : /biscuit|snack/i.test(i.name) ? "snacks" : /soap/i.test(i.name) ? "household" : "other");
  async function refresh() { s = await api("/api/state"); draw(); }
  function draw() {
    const frozen = s.items.some((i) => i.open > 0);
    UI.setConnectionStatus(s.channel?.ok ? "online" : "offline", s.channel?.ok ? `${s.channel.ready} channel${s.channel.ready === 1 ? "" : "s"} ready` : "Fiber offline");
    $(".page-sub").textContent = `${cleanName(s.shop.name)} · Add what you distribute, then send stock.`;
    $("#products-freeze").hidden = !frozen;
    const value = s.items.reduce((a, i) => a + i.expected_on_shelf * i.wholesale, 0);
    $("#strip").innerHTML = [["Products", s.items.length, "in your catalog"], ["Stock value", `${value} tu`, "unpaid, at wholesale"], ["Room to restock", `${Math.max(0, s.score.limit - s.exposure - s.other_exposure)} tu`, frozen ? "frozen: missing stock" : `credit limit ${s.score.limit} tu`]]
      .map(([k, v, n]) => `<div class="stat"><span>${k}</span><b class="tabular">${v}</b><small>${esc(n)}</small></div>`).join("");
    const used = [...new Set(s.items.map(catOf))];
    $("#cats").innerHTML = ["all", ...used].map((c) => `<button type="button" class="chip" aria-pressed="${filter === c}" data-c="${c}">${c === "all" ? "All" : `${CATS[c][0]} ${CATS[c][1]}`}</button>`).join("");
    $("#cats").querySelectorAll(".chip").forEach((b) => (b.onclick = () => { filter = b.dataset.c; draw(); }));
    const list = s.items.filter((i) => filter === "all" || catOf(i) === filter);
    $("#grid").innerHTML = list.map((i) => `<article class="product">
        <div class="product-top">${prodArt(i)}${i.custom ? '<span class="badge badge-live">New</span>' : ""}</div>
        <h3>${esc(i.name)}</h3>
        <div class="product-prices tabular"><span>Wholesale <b>${i.wholesale} tu</b></span><span>Retail <b>${i.retail} tu</b></span></div>
        <div class="product-margin tabular">Shop earns ${i.retail - i.wholesale} tu per unit</div>
        <div class="product-stock"><div><b class="tabular">${i.expected_on_shelf}</b><small>on shelf</small></div><div><b class="tabular">${i.delivered}</b><small>delivered</small></div><div><b class="tabular">${i.sold}</b><small>sold</small></div></div>
        <button type="button" class="btn-graphic" data-send="${i.sku}" ${frozen ? "disabled" : ""}>${frozen ? "Restock frozen" : "Send stock"}</button>
        <div class="list-meta mono-break">Barcode ${esc(i.barcode)}</div>
      </article>`).join("") || `<div class="empty-state" style="grid-column:1 / -1"><p style="margin:0 0 10px">No products in this category yet.</p><button type="button" class="btn btn-sm" id="btn-empty-act">${filter === "all" ? "+ Add product" : "Show all products"}</button></div>`;
    $("#grid").querySelectorAll("[data-send]").forEach((b) => (b.onclick = () => sendSheet(b.dataset.send)));
    const emptyBtn = $("#btn-empty-act");
    if (emptyBtn) emptyBtn.onclick = () => { if (filter === "all") newSheet(); else { filter = "all"; draw(); } };
  }
  function sendSheet(sku) {
    const i = s.items.find((x) => x.sku === sku);
    openSheet(`Send ${i.name}`, `<form id="send-form" class="stack-md">
      <div class="row" style="flex-wrap:nowrap"><div class="sku-thumb">${prodArt(i)}</div><div><div class="list-title">${esc(i.name)}</div><div class="list-meta">${i.wholesale} tu wholesale per unit</div></div></div>
      <div class="field"><label for="q">How many units?</label><input class="input tabular" id="q" type="number" min="1" step="1" value="10" inputmode="numeric" required></div>
      <div class="field"><label for="bt">Batch or lot (optional)</label><input class="input" id="bt" maxlength="30" autocomplete="off" spellcheck="false"></div>
      <div class="field"><label for="ex">Expiry date (optional)</label><input class="input" id="ex" type="date"></div>
      <div class="msg tabular" id="tot" role="status"></div><div class="msg" id="sm" hidden role="status"></div>
      <div class="row-between" style="gap:10px;flex-wrap:wrap"><button type="button" class="btn" id="c">Cancel</button><button type="submit" class="btn-graphic" id="go">Propose delivery</button></div>
    </form>`);
    const upd = () => { const q = Number($("#q").value || 0); const room = Math.max(0, s.score.limit - s.exposure - s.other_exposure); $("#tot").textContent = `${q} × ${i.wholesale} = ${q * i.wholesale} tu. Room under the credit limit: ${room} tu.`; $("#tot").className = `msg ${q * i.wholesale > room ? "bad" : "ok"}`; };
    $("#q").oninput = upd; upd(); $("#c").onclick = closeSheet;
    $("#send-form").onsubmit = async (ev) => {
      ev.preventDefault();
      const btn = $("#go"); btn.disabled = true;
      try { await api("/api/restock", { sku, qty: Number($("#q").value), batch: $("#bt").value || undefined, expiry: $("#ex").value || undefined }); closeSheet(); toast("Delivery proposed. It enters the log when the shop owner co-signs."); refresh(); }
      catch (e) { say($("#sm"), humanError(e), "bad"); }
      finally { if (btn.isConnected) btn.disabled = false; }
    };
  }
  function newSheet() {
    openSheet("Add a product", `<form id="new-form" class="stack-md">
      <div class="field"><label for="n">Product name</label><input class="input" id="n" maxlength="40" placeholder="e.g. Indomie noodles 70 g" autocomplete="off" spellcheck="false" required></div>
      <div class="field"><label>Category</label><div class="filter-row" id="pc">${Object.entries(CATS).map(([k, [e, t]], x) => `<button type="button" class="chip" data-k="${k}" aria-pressed="${x === 0}">${e} ${t}</button>`).join("")}</div></div>
      <div class="two"><div class="field"><label for="w">Wholesale price (tu)</label><input class="input tabular" id="w" type="number" min="1" step="1" inputmode="numeric" required></div>
      <div class="field"><label for="r">Retail price (tu)</label><input class="input tabular" id="r" type="number" min="2" step="1" inputmode="numeric" required></div></div>
      <div class="field"><label for="b">Barcode (optional, 6 to 14 digits)</label><input class="input" id="b" inputmode="numeric" maxlength="14" autocomplete="off" spellcheck="false"></div>
      <div class="msg tabular" id="mg" role="status">Enter both prices to see the shop's margin.</div><div class="msg" id="pm" hidden role="status"></div>
      <div class="row-between" style="gap:10px;flex-wrap:wrap"><button type="button" class="btn" id="c">Cancel</button><button type="submit" class="btn-graphic" id="go">Add product</button></div>
    </form>`);
    let cat = "drinks";
    $("#pc").querySelectorAll(".chip").forEach((b) => (b.onclick = () => { cat = b.dataset.k; $("#pc").querySelectorAll(".chip").forEach((x) => x.setAttribute("aria-pressed", x === b)); }));
    const upd = () => { const w = Number($("#w").value), r = Number($("#r").value); if (w && r) { $("#mg").textContent = r > w ? `The shop earns ${r - w} tu per unit (${Math.round(((r - w) / r) * 100)}% of retail).` : "Retail must be higher than wholesale."; $("#mg").className = `msg ${r > w ? "ok" : "bad"}`; } };
    $("#w").oninput = upd; $("#r").oninput = upd; $("#c").onclick = closeSheet;
    if (matchMedia("(hover: hover)").matches) setTimeout(() => $("#n")?.focus(), 50);
    $("#new-form").onsubmit = async (ev) => {
      ev.preventDefault();
      const btn = $("#go"); btn.disabled = true;
      try { const r = await api("/api/catalog", { name: $("#n").value, category: cat, wholesale: Number($("#w").value), retail: Number($("#r").value), barcode: $("#b").value || undefined }); closeSheet(); toast(`${r.product.name} added. Send stock to put it on the shop's shelf.`); await refresh(); }
      catch (e) { say($("#pm"), humanError(e), "bad"); }
      finally { if (btn.isConnected) btn.disabled = false; }
    };
  }
  $("#btn-new").onclick = newSheet;
  await refresh(); setInterval(refresh, 8000);
}

import { api, $, esc, short, boot, say, sha256Hex, scanOnce, UI, prodArt, REASON_LABEL, cleanName, humanError, toast } from "/common.js";
const me = await boot("rep.html", ["field_rep", "distributor_admin"]);
if (me) {
  const s = await api("/api/state");
  UI.setConnectionStatus("online", "Ready to count");
  $(".page-sub").textContent = `${cleanName(s.shop.name)} · Count the shelf. Expected numbers stay hidden.`;
  const CLASSES = ["SOLD_UNLOGGED", "DAMAGED", "EXPIRED", "SHORT"];
  $("#rows").innerHTML = s.items.map((i) => `<tr data-sku="${i.sku}" data-bc="${esc(i.barcode)}"><td><div class="row" style="flex-wrap:nowrap"><div class="sku-thumb">${prodArt(i)}</div><div><b>${esc(i.name)}</b><div class="mono list-meta">${esc(i.barcode)}</div></div></div></td>
    <td class="n"><input class="input tabular" type="number" min="0" step="1" inputmode="numeric" aria-label="Counted ${esc(i.name)}" style="width:90px;margin-left:auto"></td>
    <td><select class="select" aria-label="Reason for ${esc(i.name)}"><option value="">Not short</option>${CLASSES.map((c) => `<option value="${c}">${REASON_LABEL[c]}</option>`).join("")}</select></td></tr>`).join("");
  let photoHash = "";
  $("#photo").onchange = async (e) => { const f = e.target.files[0]; photoHash = f ? await sha256Hex(await f.arrayBuffer()) : ""; $("#hash").textContent = photoHash ? `Photo hashed (${short(photoHash)})` : ""; };
  const focusBarcode = (code) => {
    const row = [...document.querySelectorAll("#rows tr")].find((r) => r.dataset.bc === code.trim());
    if (!row) return say($("#bmsg"), "No item has that barcode.", "bad");
    say($("#bmsg"), "", ""); row.querySelector("input").focus(); row.querySelector("input").select();
  };
  $("#bc").addEventListener("keydown", (e) => { if (e.key === "Enter") focusBarcode($("#bc").value); });
  $("#scan").onclick = async () => { try { $("#vid").hidden = false; const c = await scanOnce($("#vid")); $("#bc").value = c; focusBarcode(c); } catch (e) { say($("#bmsg"), humanError(e), "bad"); } $("#vid").hidden = true; };
  $("#fill").onclick = async () => {
    try { const r = await api("/api/sim/shelf"); document.querySelectorAll("#rows tr").forEach((tr) => { tr.querySelector("input").value = r.shelf[tr.dataset.sku]; }); }
    catch (e) { toast(humanError(e), true); }
  };
  $("#count-form").onsubmit = async (ev) => {
    ev.preventDefault();
    const counts = {}, classes = {};
    for (const tr of document.querySelectorAll("#rows tr")) {
      const v = tr.querySelector("input").value; if (v === "") return say($("#msg"), "Enter a count for every item.", "bad");
      counts[tr.dataset.sku] = Number(v); const c = tr.querySelector("select").value; if (c) classes[tr.dataset.sku] = c;
    }
    const btn = $("#submit"); btn.disabled = true;
    try { const r = await api("/api/count", { counts, classes, photo_sha256: photoHash });
      say($("#msg"), r.op.fields.variance_units ? `Submitted: ${r.op.fields.variance_units} unit(s) short. Waiting for the shop owner to co-sign.` : "Submitted: shelf matches the books. Waiting for the shop owner to co-sign.", "ok"); }
    catch (e) { say($("#msg"), humanError(e), "bad"); }
    finally { btn.disabled = false; }
  };
}

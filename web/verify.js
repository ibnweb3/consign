import { api, $, esc, short, head } from "/common.js";
$("#head").innerHTML = head("verify.html");

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const sha = async (s) => toHex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

let headHash = null, chainOk = false, passportJson = null;

async function checkChain() {
  const { log } = await api("/api/log");
  let prev = "GENESIS", bad = -1;
  const rows = [];
  for (const e of log) {
    const calc = await sha(`${e.index}${e.timestamp}${e.event_type}${JSON.stringify(e.payload)}${e.prev_hash}`);
    const ok = e.prev_hash === prev && calc === e.hash && bad === -1;
    if (!ok && bad === -1) bad = e.index;
    rows.push(`<tr><td>${e.index}</td><td>${e.event_type}${e.payload.is_mock ? ' <span class="badge b-mock">Mock</span>' : ""}</td><td class="mono">${esc(short(e.hash))}</td><td>${bad === -1 || e.index < bad ? "✓" : "✗"}</td></tr>`);
    prev = e.hash;
  }
  chainOk = bad === -1; headHash = log.length ? log[log.length - 1].hash : "GENESIS";
  $("#rows").innerHTML = rows.slice(-30).reverse().join("");
  const box = $("#chain");
  box.className = `msg ${chainOk ? "ok" : "bad"}`;
  box.textContent = chainOk ? `Chain intact. ${log.length} entries, each hash recomputed here. Head ${short(headHash)}.` : `Chain broken at entry ${bad}. Something was changed after it was written.`;
}

async function verifySig(who, text, s) {
  try {
    const key = await crypto.subtle.importKey("spki", fromHex(s.public_key), { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, fromHex(s.signature), enc.encode(text));
  } catch (e) { return null; } // browser without Ed25519 support
}

async function showPassport(p) {
  const text = JSON.stringify(p.body);
  const d = await verifySig("distributor", text, p.signatures.distributor);
  const c = await verifySig("consign", text, p.signatures.consign);
  await checkChain();
  const sigLine = (n, r) => r === null ? `${n}: this browser cannot check Ed25519 signatures` : `${n}: signature ${r ? "valid ✓" : "INVALID ✗"}`;
  const anchored = p.body.chain.head === headHash && p.body.chain.length > 0;
  const b = p.body;
  $("#pp").innerHTML = `
    <div class="msg ${d && c ? "ok" : "bad"}">${sigLine("Distributor", d)}<br>${sigLine("Consign", c)}<br>Log head ${anchored ? "matches the live log ✓" : "differs from the live log (log has grown since issue)"}</div>
    <div class="grid" style="margin-top:10px"><div class="card"><h3>Score</h3><div class="big">${b.score}</div><p class="sub">${b.tier} tier, limit ${b.limit_tu} tu${b.tier_capped_by_open_variance ? " (capped: missing stock unsettled)" : ""}</p></div>
    <div class="card"><h3>Evidence</h3><p>${b.real_sale_entries} real Fiber sale(s)<br>${b.mock_sale_entries} <span class="badge b-mock">Mock: Seed History</span> sale entries<br>${b.chain.length} log entries</p></div></div>
    <h3 style="margin-top:12px">Payment hashes (real sales and settlements)</h3><p class="mono">${b.fiber_payment_hashes.length ? b.fiber_payment_hashes.map(esc).join("<br>") : "None yet."}</p>
    <h3>Read this before trusting it</h3><ul>${b.caveats.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  passportJson = JSON.stringify(p, null, 2);
  $("#dl").disabled = false;
}

$("#issue").onclick = async () => showPassport(await api("/api/passport"));
$("#dl").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([passportJson], { type: "application/json" }));
  a.download = "consign-passport.json"; a.click();
};
checkChain();

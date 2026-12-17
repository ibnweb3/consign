import { api, $, esc, short, boot, getLedger } from "/common.js";
const me = await boot("verify.html", ["*"], true);
const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const sha = async (s) => toHex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const shaBytes = async (hex) => toHex(await crypto.subtle.digest("SHA-256", fromHex(hex.replace(/^0x/, ""))));
const node = (a, b) => sha(a + b);
async function merkleRoot(leaves) {
  if (!leaves.length) return sha("EMPTY");
  let level = leaves.slice();
  while (level.length > 1) { const next = []; for (let i = 0; i < level.length; i += 2) next.push(await node(level[i], level[i + 1] ?? level[i])); level = next; }
  return level[0];
}
async function verifyProof(leaf, proof, root) { let h = leaf; for (const p of proof) h = p.left ? await node(p.hash, h) : await node(h, p.hash); return h === root; }
async function verifySig(pub, text, sig) {
  try { const key = await crypto.subtle.importKey("spki", fromHex(pub), { name: "Ed25519" }, false, ["verify"]); return await crypto.subtle.verify({ name: "Ed25519" }, key, fromHex(sig), typeof text === "string" ? enc.encode(text) : text); }
  catch { return null; } // browser without Ed25519
}

const ledgers = (await api("/api/ledgers")).ledgers;
let current = getLedger() && ledgers.find((l) => l.id === getLedger()) ? getLedger() : ledgers[0].id;
$("#lsel").innerHTML = ledgers.map((l) => `<option value="${esc(l.id)}" ${l.id === current ? "selected" : ""}>${esc(l.shop)} with ${esc(l.dist)} (${l.entries} entries)</option>`).join("");
$("#lsel").onchange = (e) => { current = e.target.value; checkAll(); };

let log = [], headHash = "GENESIS", chainOk = false, passportJson = null;
async function checkChain() {
  ({ log } = await api(`/api/log?l=${current}`));
  let prev = "GENESIS", bad = -1; const rows = [];
  for (const e of log) {
    const calc = await sha(`${e.index}${e.timestamp}${e.event_type}${JSON.stringify(e.payload)}${e.prev_hash}`);
    const ok = e.prev_hash === prev && calc === e.hash && bad === -1;
    if (!ok && bad === -1) bad = e.index;
    rows.push(`<tr><td>${e.index}</td><td>${e.event_type}${e.payload.is_mock ? ' <span class="badge b-mock">Mock</span>' : ""}${e.payload.signed ? " ✍" : ""}</td><td class="mono">${esc(short(e.hash))}</td><td>${bad === -1 || e.index < bad ? "✓" : "✗"}</td></tr>`);
    prev = e.hash;
  }
  chainOk = bad === -1; headHash = log.length ? log[log.length - 1].hash : "GENESIS";
  $("#rows").innerHTML = rows.slice(-30).reverse().join("");
  $("#chain").className = `msg ${chainOk ? "ok" : "bad"}`;
  $("#chain").textContent = chainOk ? `Chain intact. ${log.length} entries, each hash recomputed here. Head ${short(headHash)}.` : `Chain broken at entry ${bad}. Something was changed after it was written.`;
  // dual signatures on restocks, counts, variances and returns
  let good = 0, badSig = 0, unsigned = 0, skipped = false;
  for (const e of log.filter((x) => x.payload.signed)) {
    const { signed, ...fields } = e.payload;
    const type = e.event_type, digest = await sha(JSON.stringify({ type, ...fields }));
    if (digest !== signed.digest) { badSig++; continue; }
    const d = await verifySig(signed.distributor.pub, digest, signed.distributor.sig);
    const s = signed.shop ? await verifySig(signed.shop.pub, digest, signed.shop.sig) : null;
    if (d === null) { skipped = true; continue; }
    if (!d || (signed.shop && !s)) badSig++; else if (!signed.shop) { if (type !== "SETTINGS") unsigned++; else good++; } else good++;
  }
  const box = $("#sigs"); box.hidden = false;
  box.className = `msg ${badSig ? "bad" : "ok"}`;
  box.textContent = skipped ? "This browser cannot check Ed25519 signatures." : `${good} entries signed by both distributor and shop, all valid.${unsigned ? ` ${unsigned} finalized without the shop's signature (marked in the log).` : ""}${badSig ? ` ${badSig} entries FAIL their signature check.` : ""}`;
}

async function checkAnchors() {
  const { anchors } = await api(`/api/anchors?l=${current}`);
  if (!anchors.length) { $("#anch").innerHTML = '<p class="sub">No anchors yet. The distributor publishes one from the dashboard, or automatically every 10 new entries.</p>'; return; }
  const out = [];
  for (const a of anchors.slice(-5).reverse()) {
    const root = await merkleRoot(log.slice(0, a.height).map((e) => e.hash));
    const matches = root === a.root;
    let chain = { found: false };
    try { chain = await api(`/api/anchor/check?tx=${a.tx_hash}`); } catch { /* public node unreachable */ }
    const onchainOk = chain.found && (() => { try { const d = JSON.parse(chain.data); return d.r === a.root && d.h === a.height; } catch { return false; } })();
    out.push(`<tr><td>0–${a.height - 1}</td><td class="mono">${esc(short(a.root))}</td><td>${matches ? '<span class="ok-text">matches this log ✓</span>' : '<span class="bad-text">DOES NOT match this log ✗</span>'}</td>
      <td class="mono"><a href="https://pudge.explorer.nervos.org/transaction/${a.tx_hash}" target="_blank" rel="noopener">${esc(short(a.tx_hash))}</a></td>
      <td>${chain.found ? (onchainOk ? `<span class="ok-text">on CKB testnet, ${esc(chain.status)} ✓</span>` : '<span class="bad-text">on chain but data differs ✗</span>') : "not found on the public node yet"}</td></tr>`);
  }
  $("#anch").innerHTML = `<div class="scroll"><table><thead><tr><th>Entries</th><th>Root</th><th>Recomputed here</th><th>Transaction</th><th>On chain</th></tr></thead><tbody>${out.join("")}</tbody></table></div>`;
}

async function showPassport(p) {
  const b = p.body, text = JSON.stringify(b);
  const d = await verifySig(p.signatures.distributor.public_key, text, p.signatures.distributor.signature);
  const s = await verifySig(p.signatures.shop.public_key, text, p.signatures.shop.signature);
  const c = await verifySig(p.signatures.consign.public_key, text, p.signatures.consign.signature);
  const keysMatch = p.signatures.distributor.public_key === b.issued_by.pub && p.signatures.shop.public_key === b.subject.pub;
  const sigLine = (n, r) => r === null ? `${n}: this browser cannot check Ed25519` : `${n}: signature ${r ? "valid ✓" : "INVALID ✗"}`;
  const expired = Date.parse(b.valid_until) < Date.now();
  let status = null; try { status = await api(b.revoked_check_url); } catch { /* offline */ }
  let anchorLine = "No anchor in this passport.";
  if (b.anchor) {
    const proofOk = await verifyProof(b.anchor.entry_hash, b.anchor.inclusion_proof, b.anchor.merkle_root);
    anchorLine = `Anchor on CKB testnet tx ${short(b.anchor.tx_hash)} covering ${b.anchor.height} entries: inclusion proof ${proofOk ? "valid ✓" : "INVALID ✗"}.`;
  }
  const proofs = [];
  for (const sp of b.sample_payment_proofs) proofs.push(sp.payment_preimage ? `${short(sp.payment_hash)}: SHA-256 of the preimage ${(await shaBytes(sp.payment_preimage)) === sp.payment_hash.replace(/^0x/, "") ? "equals the payment hash ✓" : "does NOT match ✗"}` : `${short(sp.payment_hash)}: no preimage given`);
  const stale = status && (!status.current || status.revoked);
  $("#pp").innerHTML = `
    <div class="msg ${d && s && c && keysMatch && !expired && !stale ? "ok" : "bad"}">${sigLine("Distributor", d)}<br>${sigLine("Shop", s)}<br>${sigLine("Consign", c)}<br>
      ${expired ? "EXPIRED " : "Valid until "}${esc(new Date(b.valid_until).toLocaleString())}<br>
      Passport #${b.passport_seq}. ${status ? (status.current ? "Still the latest one ✓" : `A newer one exists (#${status.latest_seq}) ✗`) : "Could not reach the status check."}
      ${status?.revoked ? `<br>Marked unusable now: ${esc(status.revoked_reason)} ✗` : ""}<br>
      Challenge inside: ${b.verifier_nonce ? `<span class="mono">${esc(b.verifier_nonce)}</span>` : "none (a verifier should always supply one)"}</div>
    <div class="grid" style="margin-top:10px"><div class="card"><h3>Score</h3><div class="big">${b.score}</div><p class="sub">${esc(b.tier)} tier, limit ${b.limit_tu} tu${b.tier_capped_by_open_variance ? " (capped: missing stock unsettled)" : ""}</p></div>
    <div class="card"><h3>Evidence</h3><p>${b.real_sale_entries} real Fiber sale(s), ${b.mock_sale_entries} <span class="badge b-mock">Mock</span> staged sale(s)<br>${b.chain.length} log entries</p></div>
    <div class="card"><h3>Wash-trading signals</h3><p>${b.signals.independent_distributors_with_real_sales} distributor(s) with real sales<br>Median ${b.signals.median_days_delivery_to_payment} day(s) from delivery to payment<br>${b.signals.unique_channel_funding_outpoints ?? "?"} distinct channel funding outpoint(s)</p></div></div>
    <h3 style="margin-top:12px">History anchor</h3><p>${esc(anchorLine)}</p>
    <h3>Payment proofs</h3><p class="mono">${proofs.length ? proofs.map(esc).join("<br>") : "No real payments yet."}</p>
    <h3>Read this before trusting it</h3><ul class="list">${b.caveats.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  passportJson = JSON.stringify(p, null, 2); $("#dl").disabled = false;
}
$("#issue").onclick = async () => {
  if (!me?.user) { $("#imsg").hidden = false; $("#imsg").className = "msg bad"; $("#imsg").textContent = "Sign in as the shop owner or a distributor admin to issue a passport."; return; }
  try { $("#imsg").hidden = true; await showPassport(await api(`/api/passport?l=${current}${$("#nonce").value ? `&nonce=${encodeURIComponent($("#nonce").value.trim())}` : ""}`)); }
  catch (e) { $("#imsg").hidden = false; $("#imsg").className = "msg bad"; $("#imsg").textContent = e.message; }
};
$("#pcheck").onclick = async () => { try { await showPassport(JSON.parse($("#pin").value)); } catch (e) { $("#imsg").hidden = false; $("#imsg").className = "msg bad"; $("#imsg").textContent = `Could not read that passport: ${e.message}`; } };
$("#dl").onclick = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([passportJson], { type: "application/json" })); a.download = "consign-passport.json"; a.click(); };
async function checkAll() { await checkChain(); await checkAnchors(); }
checkAll();

import { api, $, esc, short, boot, getLedger, SVG, toast } from "/common.js";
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

let log = [], headHash = "GENESIS", chainOk = false, passportJson = null, showAll = false, open = new Set();
async function checkChain() {
  ({ log } = await api(`/api/log?l=${current}`));
  // View-only demonstration: change one payload in this page's memory so the recomputed hash no longer matches.
  if ($("#tamper").checked && log.length > 2) { const k = Math.floor(log.length / 2); log = log.map((e, i) => i === k ? { ...e, payload: { ...e.payload, tampered_in_browser: true } } : e); }
  let prev = "GENESIS", bad = -1; const checks = [];
  for (const e of log) {
    const calc = await sha(`${e.index}${e.timestamp}${e.event_type}${JSON.stringify(e.payload)}${e.prev_hash}`);
    const ok = e.prev_hash === prev && calc === e.hash && bad === -1;
    if (!ok && bad === -1) bad = e.index;
    checks.push(bad === -1 || e.index < bad);
    prev = e.hash;
  }
  chainOk = bad === -1; headHash = log.length ? log[log.length - 1].hash : "GENESIS";
  const shown = showAll ? log : log.slice(-8);
  $("#chaintitle").textContent = `${log.length} linked entries`;
  $("#more").hidden = log.length <= 8; $("#more").textContent = showAll ? "Show only the latest 8" : `Show all ${log.length} entries`;
  $("#rows").innerHTML = shown.slice().reverse().map((e) => { const ok = checks[e.index], isOpen = open.has(e.index); const p = { ...e.payload }; delete p.signed;
    return `<div class="chain-node"><div class="chain-col"><div class="chain-dot ${ok ? "" : "bad"}"></div><div class="chain-stem ${ok ? "" : "bad"}"></div></div>
      <div class="chain-card ${ok ? "" : "bad"}" data-ent="${e.index}" role="button" tabindex="0" aria-expanded="${isOpen}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="mono" style="color:var(--ink-faint)">#${e.index}</span><strong style="font-size:13px">${esc(e.event_type)}</strong>${e.payload.is_mock ? '<span class="chip chip-neutral">Mock</span>' : e.event_type === "SALE" ? '<span class="chip chip-emerald">Real Fiber</span>' : ""}${e.payload.signed ? '<span class="chip chip-emerald">Signed</span>' : ""}</div><span class="chip ${ok ? "chip-emerald" : "chip-crimson"}">${ok ? "Valid" : "Broken"}</span></div>
        <div class="mono chain-sub" style="margin-top:4px">${esc(short(e.hash))} · ${new Date(e.timestamp).toLocaleString()}</div>
        ${isOpen ? `<div class="chain-code">${esc(JSON.stringify({ hash: e.hash, prev_hash: e.prev_hash, payload: p }, null, 2))}</div>` : ""}</div></div>`; }).join("");
  const v = $("#verdict"); v.className = `chip ${chainOk ? "chip-emerald" : "chip-crimson"}`; v.textContent = chainOk ? "Valid chain" : `Broken at #${bad}`;
  renderCardFront();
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
  box.textContent = skipped ? "This browser cannot check Ed25519 signatures." : !good && !unsigned && !badSig ? "No dual-signed entries in this ledger yet. Restocks, counts and returns appear here once both sides sign." : `${good} entries signed by both distributor and shop, all valid.${unsigned ? ` ${unsigned} finalized without the shop's signature (marked in the log).` : ""}${badSig ? ` ${badSig} entries FAIL their signature check.` : ""}`;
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

let lastPassport = null;
function renderCardFront() {
  const p = lastPassport, b = p?.body, tampered = !chainOk;
  const front = $("#pFront"), back = $("#pBack"); front.classList.toggle("tampered", tampered); back.classList.toggle("tampered", tampered);
  const row = (k, val) => `<div><div style="font-size:10px;letter-spacing:.07em;text-transform:uppercase;opacity:.6">${k}</div><div style="font-weight:800;font-size:16px;margin-top:2px">${val}</div></div>`;
  front.innerHTML = b ? `<div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.85"><span>Consign · Passport #${b.passport_seq}</span><span>${esc(b.tier)}</span></div>
      <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px"><div><div style="font-size:24px;font-weight:800;letter-spacing:-.02em">${esc(b.subject.name || b.subject.id)}</div><div style="font-size:12px;opacity:.7;margin-top:2px">${esc(b.issued_by.name || "")} · limit ${b.limit_tu} tu</div></div><div style="font-size:52px;font-weight:800;letter-spacing:-.04em;line-height:1">${b.score}</div></div>
      <div class="p-stats">${row("Real sales", b.real_sale_entries)}${row("Mock sales", b.mock_sale_entries)}${row("Log entries", b.chain.length)}</div>
      <div style="font-size:12px;display:flex;justify-content:space-between;gap:10px"><span style="color:${tampered ? "#ff9a9f" : "#7be3b5"};font-weight:700">${tampered ? "Chain check failing" : "Chain intact"}</span><span style="opacity:.65">Tap to flip</span></div>`
    : `<div style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.85">Consign · Passport</div>
      <div><div style="font-size:22px;font-weight:800;letter-spacing:-.02em">No passport loaded</div><div style="font-size:13px;opacity:.75;margin-top:6px;max-width:30ch">Issue one below (shop owner or distributor admin signs in first), or paste one someone gave you. It is checked here, in your browser.</div></div>
      <div style="font-size:12px;color:${tampered ? "#ff9a9f" : "#7be3b5"};font-weight:700">${tampered ? "Chain check failing" : "Chain intact"} · ${log.length} entries</div>`;
  back.innerHTML = b ? `<div style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.85">Signatures and validity</div>
      <div style="display:grid;gap:8px;font-size:12.5px">${["distributor", "shop", "consign"].map((k) => `<div style="display:flex;justify-content:space-between;gap:10px"><span style="text-transform:capitalize">${k}</span><span class="mono" style="opacity:.8">${esc(short(p.signatures[k].public_key))}</span></div>`).join("")}
      <div style="display:flex;justify-content:space-between"><span>Valid until</span><span>${esc(new Date(b.valid_until).toLocaleDateString())}</span></div>
      <div style="display:flex;justify-content:space-between;gap:10px"><span>Challenge</span><span class="mono">${b.verifier_nonce ? esc(short(b.verifier_nonce)) : "none"}</span></div></div>
      <div style="font-size:12px;opacity:.65">Full results are listed under the card.</div>`
    : `<div style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;opacity:.85">What is checked</div><div style="font-size:13px;opacity:.85;display:grid;gap:6px"><span>Every log hash, recomputed</span><span>Distributor and shop signatures</span><span>The Merkle root against CKB</span><span>Expiry, challenge and revocation</span></div><div></div>`;
}
async function showPassport(p) {
  lastPassport = p;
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
  passportJson = JSON.stringify(p, null, 2); $("#dl").disabled = false; $("#copy").disabled = false; renderCardFront();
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

// ---------- card and explorer controls ----------
$("#flip").onclick = () => $("#pFlip").classList.toggle("flipped");
$("#pFlip").onclick = () => $("#pFlip").classList.toggle("flipped");
$("#recheck").onclick = async () => { await checkAll(); toast(chainOk ? "Chain re-checked: every hash recomputed and valid." : "Chain check failed.", !chainOk); };
$("#copy").onclick = async () => { try { await navigator.clipboard.writeText(passportJson); toast("Passport JSON copied"); } catch { toast("Could not copy. Use Download instead.", true); } };
$("#tamper").onchange = () => checkAll();
$("#more").onclick = () => { showAll = !showAll; checkChain(); };
$("#rows").addEventListener("click", (e) => { const c = e.target.closest("[data-ent]"); if (!c) return; const i = Number(c.dataset.ent); open.has(i) ? open.delete(i) : open.add(i); checkChain(); });
$("#rows").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { const c = e.target.closest("[data-ent]"); if (c) { e.preventDefault(); c.click(); } } });
const tilt = $("#pTilt");
tilt.addEventListener("pointermove", (e) => { if (e.pointerType !== "mouse") return; const b = tilt.getBoundingClientRect(), px = (e.clientX - b.left) / b.width, py = (e.clientY - b.top) / b.height; tilt.style.setProperty("--ry", `${(px - 0.5) * 9}deg`); tilt.style.setProperty("--rx", `${(0.5 - py) * 9}deg`); tilt.style.setProperty("--mx", `${px * 100}%`); tilt.style.setProperty("--my", `${py * 100}%`); });
tilt.addEventListener("pointerleave", () => { tilt.style.setProperty("--ry", "0deg"); tilt.style.setProperty("--rx", "0deg"); });

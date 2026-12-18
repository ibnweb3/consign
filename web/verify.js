// Passport and verify. The handoff pack's layout (verify.html). Every check runs in this browser:
// SHA-256 hash recompute, Ed25519 signatures, Merkle root against the CKB anchor, passport expiry, challenge and revocation.
import { api, $, esc, short, boot, getLedger, toast, UI, cleanName, humanError } from "/common.js";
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
// The exact serialization the server hashes with.
const entryHash = (e) => sha(`${e.index}${e.timestamp}${e.event_type}${JSON.stringify(e.payload)}${e.prev_hash}`);

const setText = (id, v) => { const el = $(id); if (el) el.textContent = String(v ?? "—"); };
const say = (el, text, kind) => { if (!el) return; el.hidden = !text; el.className = `msg ${kind || ""}`; el.textContent = text; };

const canIssue = !!(me?.user && ["distributor_admin", "shop_owner"].includes(me.user.role));
$("#issue-form").hidden = !canIssue;
$("#passport-signin-note").hidden = canIssue;

const ledgers = (await api("/api/ledgers")).ledgers;
let current = getLedger() && ledgers.find((l) => l.id === getLedger()) ? getLedger() : (ledgers[0]?.id || "");
$("#lsel").innerHTML = ledgers.length
  ? ledgers.map((l) => `<option value="${esc(l.id)}" ${l.id === current ? "selected" : ""}>${esc(cleanName(l.shop))} · ${esc(cleanName(l.dist))} (${l.entries})</option>`).join("")
  : '<option value="">No public ledgers yet</option>';
$("#lsel").disabled = !ledgers.length;

let log = [], headHash = "GENESIS", chainOk = false, firstBad = -1, tampered = false, showAll = false, lastPassport = null, passportOk = null, passportJson = null;

function syncPassportControls() {
  const has = !!lastPassport;
  $("#btn-verify-passport").disabled = !has;
  $("#btn-copy-passport").disabled = !has;
  $("#btn-download-passport").disabled = !has;
  $("#passport-controls-hint").hidden = has;
}

function resetPassportUi() {
  lastPassport = null; passportOk = null; passportJson = null;
  setText("#passport-kicker", "Consign Credit Passport");
  setText("#passport-shop-name", "No passport loaded");
  setText("#passport-shop-id", "Issue one below, or paste one someone gave you");
  setText("#passport-tier", "—");
  setText("#passport-score", "—");
  setText("#passport-limit", "—");
  setText("#passport-volume", "—");
  setText("#passport-shrinkage", "—");
  setText("#passport-payments", "—");
  setText("#passport-issued-at", "valid until: —");
  setText("#passport-head-hash", "—");
  setText("#passport-sig", "—");
  $("#passport-qr").innerHTML = '<span style="font-size:10px;text-align:center;font-weight:700">—</span>';
  $("#passport-json-pre").textContent = "No passport loaded yet.";
  $("#pp").innerHTML = "";
  setText("#check-sig-status", "Not loaded");
  $("#check-sig-status").style.color = "";
  setText("#check-sig-meta", "Load a passport to check it");
  syncPassportControls();
}

$("#lsel").onchange = (e) => {
  current = e.target.value;
  tampered = false;
  const b = $("#btn-tamper-toggle");
  b.classList.remove("is-active-toggle");
  b.textContent = "Simulate Tamper (View Only)";
  resetPassportUi();
  checkAll();
};

// ---------- chain ----------
async function checkChain() {
  ({ log } = await api(`/api/log?l=${current}`));
  // View-only demonstration: change one payload in this page's memory so the recomputed hash no longer matches.
  if (tampered && log.length > 2) { const k = Math.floor(log.length / 2); log = log.map((e, i) => i === k ? { ...e, payload: { ...e.payload, tampered_in_browser: true } } : e); }
  const res = await UI.verifyChain(log, entryHash);
  chainOk = res.valid; firstBad = res.results.find((r) => !r.valid)?.index ?? -1;
  headHash = log.length ? log[log.length - 1].hash : "GENESIS";
  const real = log.filter((e) => e.payload.fiber_payment_hash && !e.payload.is_mock).length;

  // The pack's explorer shows a "Fiber Proof" badge for any entry carrying a payment hash; mock seed history has a placeholder, so hide it there.
  const view = (showAll ? log : log.slice(-8)).slice().reverse().map((e) => e.payload.is_mock ? { ...e, payload: { ...e.payload, fiber_payment_hash: undefined } } : e);
  UI.renderChainEntries(view, res.results);
  setText("#chaintitle", `Hash-Chain Explorer · ${log.length} linked entries`);
  $("#more").hidden = log.length <= 8; $("#more").textContent = showAll ? "Show only the latest 8" : `Show all ${log.length} entries`;

  setText("#check-chain-status", chainOk ? "Valid" : "Invalid");
  $("#check-chain-status").style.color = chainOk ? "var(--accent)" : "var(--danger)";
  setText("#check-chain-meta", chainOk ? `${log.length} entries, every hash recomputed here. Head ${short(headHash)}` : `Broken at entry #${firstBad}. Something was changed after it was written.`);
  setText("#check-fiber-count", real);
  paintBanner(); paintCard();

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
  const box = $("#sigs"); box.hidden = false; box.className = `msg ${badSig ? "bad" : "ok"}`;
  box.textContent = skipped ? "This browser cannot check Ed25519 signatures." : !good && !unsigned && !badSig ? "No dual-signed entries in this ledger yet. Restocks, counts and returns appear here once both sides sign." : `${good} entries signed by both distributor and shop, all valid.${unsigned ? ` ${unsigned} finalized without the shop's signature (marked in the log).` : ""}${badSig ? ` ${badSig} entries FAIL their signature check.` : ""}`;
}
function paintBanner() {
  if (!current) {
    const ok = passportOk !== false;
    $("#verify-status-banner").dataset.state = passportOk == null ? "idle" : (ok ? "valid" : "invalid");
    setText("#verify-status-title", passportOk === false ? "Passport check failed" : passportOk ? "Passport verified" : "No ledger selected");
    setText("#verify-status-detail", passportOk ? "Passport signatures, expiry and challenge are valid." : passportOk === false ? "At least one signature, expiry, revocation or key check failed." : "Sign in or paste a signed passport JSON below to verify it in your browser.");
    const b = $("#passport-status-badge");
    b.textContent = passportOk == null ? "Ready" : (ok ? "Valid" : "Invalid");
    b.className = `badge ${passportOk == null ? "badge-neutral" : (ok ? "badge-live" : "badge-danger")}`;
    UI.setConnectionStatus(ok ? "online" : "offline", passportOk == null ? "Local verifier ready" : (ok ? "Passport valid" : "Passport invalid"));
    return;
  }
  const allOk = chainOk && passportOk !== false;
  $("#verify-status-banner").dataset.state = allOk ? "valid" : "invalid";
  setText("#verify-status-title", !chainOk ? "Integrity check failed" : passportOk === false ? "Passport check failed" : passportOk ? "Chain & passport verified" : "Chain verified");
  setText("#verify-status-detail", !chainOk ? (tampered ? `Broken at #${firstBad}: one entry was changed in this page's memory (view only), so its recomputed hash no longer matches.` : `Broken at #${firstBad}. Something was changed after it was written.`) : `All ${log.length} entries intact, each hash recomputed here.${passportOk ? " Passport signatures, expiry and challenge are valid." : lastPassport ? "" : " Issue or paste a passport to check it too."}`);
  const b = $("#passport-status-badge"); b.textContent = allOk ? "Valid" : "Invalid"; b.className = `badge ${allOk ? "badge-live" : "badge-danger"}`;
  UI.setConnectionStatus(chainOk ? "online" : "offline", chainOk ? "Verified locally" : "Check failed");
}
function paintCard() {
  const p = lastPassport, b = p?.body;
  $("#passport-card").classList.toggle("is-invalid", (!!current && !chainOk) || passportOk === false);
  if (!b) { return; }
  setText("#passport-kicker", `Consign Credit Passport #${b.passport_seq}`);
  setText("#passport-shop-name", cleanName(b.subject.name || b.subject.shop));
  setText("#passport-shop-id", `Issued by ${cleanName(b.issued_by.name || b.issued_by.dist || "")}`);
  setText("#passport-tier", `${b.tier} Tier`);
  setText("#passport-score", b.score); setText("#passport-limit", `${b.limit_tu} tu`);
  setText("#passport-volume", b.real_sale_entries); setText("#passport-shrinkage", b.mock_sale_entries); setText("#passport-payments", b.chain.length);
  setText("#passport-issued-at", `valid until ${new Date(b.valid_until).toLocaleDateString()}`);
  setText("#passport-head-hash", b.chain.head || headHash);
  setText("#passport-sig", ["distributor", "shop", "consign"].map((k) => short(p.signatures[k].public_key)).join(" · "));
  $("#passport-qr").innerHTML = UI.renderVisualCodeSvg(p.signatures.distributor.signature || b.chain.head);
  $("#passport-json-pre").textContent = JSON.stringify(p, null, 2);
}

// ---------- anchors ----------
async function checkAnchors() {
  const { anchors } = await api(`/api/anchors?l=${current}`);
  if (!anchors.length) { $("#anch").innerHTML = '<p class="sub">No anchors yet. The distributor publishes one from the overview, or automatically every 10 new entries.</p>'; return; }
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

// ---------- passport ----------
async function showPassport(p) {
  lastPassport = p;
  syncPassportControls();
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
  passportOk = !!(d && s && c && keysMatch && !expired && !stale);
  $("#pp").innerHTML = `
    <div class="msg ${passportOk ? "ok" : "bad"}">${sigLine("Distributor", d)}<br>${sigLine("Shop", s)}<br>${sigLine("Consign", c)}<br>
      ${expired ? "EXPIRED " : "Valid until "}${esc(new Date(b.valid_until).toLocaleString())}<br>
      Passport #${b.passport_seq}. ${status ? (status.current ? "Still the latest one ✓" : `A newer one exists (#${status.latest_seq}) ✗`) : "Could not reach the status check."}
      ${status?.revoked ? `<br>Marked unusable now: ${esc(status.revoked_reason)} ✗` : ""}<br>
      Challenge inside: ${b.verifier_nonce ? `<span class="mono">${esc(b.verifier_nonce)}</span>` : "none (a verifier should always supply one)"}</div>
    <div class="grid-3" style="margin-top:12px"><div class="card"><span class="card-eyebrow">Score</span><div class="metric-num">${b.score}</div><p class="list-meta">${esc(b.tier)} tier, limit ${b.limit_tu} tu${b.tier_capped_by_open_variance ? " (capped: missing stock unsettled)" : ""}</p></div>
    <div class="card"><span class="card-eyebrow">Evidence</span><p style="margin:6px 0 0">${b.real_sale_entries} real Fiber sale(s), ${b.mock_sale_entries} <span class="badge badge-mock">Mock</span> staged sale(s)<br>${b.chain.length} log entries</p></div>
    <div class="card"><span class="card-eyebrow">Wash-trading signals</span><p style="margin:6px 0 0">${b.signals.independent_distributors_with_real_sales} distributor(s) with real sales<br>Median ${b.signals.median_days_delivery_to_payment} day(s) from delivery to payment<br>${b.signals.unique_channel_funding_outpoints ?? "?"} distinct channel funding outpoint(s)</p></div></div>
    <h3 class="card-eyebrow" style="margin-top:14px;display:block">History anchor</h3><p class="sub">${esc(anchorLine)}</p>
    <h3 class="card-eyebrow" style="margin-top:10px;display:block">Payment proofs</h3><p class="mono sub mono-break">${proofs.length ? proofs.map(esc).join("<br>") : "No real payments yet."}</p>
    <h3 class="card-eyebrow" style="margin-top:10px;display:block">Read this before trusting it</h3><ul class="sub" style="padding-left:18px">${b.caveats.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  passportJson = JSON.stringify(p, null, 2);
  setText("#check-sig-status", passportOk ? "Valid" : "Invalid"); $("#check-sig-status").style.color = passportOk ? "var(--accent)" : "var(--danger)";
  setText("#check-sig-meta", passportOk ? "Distributor, shop and Consign signatures valid; not expired; latest and not revoked" : "At least one signature, expiry, revocation or key check failed");
  paintBanner(); paintCard();
}
const imsg = (text, kind = "bad") => say($("#imsg"), text, kind);
$("#issue-form").onsubmit = async (ev) => {
  ev.preventDefault();
  if (!canIssue) return imsg("Sign in as the shop owner or a distributor admin to issue a passport.");
  const btn = $("#issue"); btn.disabled = true;
  try { imsg(""); await showPassport(await api(`/api/passport?l=${current}${$("#nonce").value ? `&nonce=${encodeURIComponent($("#nonce").value.trim())}` : ""}`)); }
  catch (e) { imsg(humanError(e)); }
  finally { btn.disabled = false; }
};
$("#pcheck").onclick = async () => {
  try { imsg(""); await showPassport(JSON.parse($("#pin").value)); }
  catch (e) { imsg(e instanceof SyntaxError ? "That is not valid passport JSON." : `Could not read that passport: ${humanError(e)}`); }
};

// ---------- controls (the pack binds these ids to the hooks) ----------
async function checkAll() {
  if (!current) {
    $("#btn-verify-chain").disabled = true;
    $("#btn-tamper-toggle").disabled = true;
    setText("#check-chain-status", "—");
    setText("#check-chain-meta", "No ledger loaded");
    setText("#check-fiber-count", "0");
    $("#chain-list").innerHTML = '<div class="empty-state">No public ledger yet. Sign in as a shop or distributor, or paste a passport below.</div>';
    $("#anch").innerHTML = '<p class="sub">No ledger selected.</p>';
    paintBanner();
    if (lastPassport) await showPassport(lastPassport);
    return;
  }
  $("#btn-verify-chain").disabled = false;
  $("#btn-tamper-toggle").disabled = false;
  try {
    await checkChain();
    await checkAnchors();
    if (lastPassport) await showPassport(lastPassport);
  } catch (e) {
    $("#verify-status-banner").dataset.state = "invalid";
    setText("#verify-status-title", "Could not verify");
    setText("#verify-status-detail", humanError(e));
    UI.setConnectionStatus("offline", "Check failed");
  }
}
window.ConsignHooks.onVerifyChain = async () => { await checkAll(); toast(chainOk ? "Chain re-checked: every hash recomputed and valid." : "Chain check failed.", !chainOk); };
window.ConsignHooks.onVerifyPassport = async () => { if (!lastPassport) return; await showPassport(lastPassport); toast(passportOk ? "Passport verified." : "Passport check failed.", !passportOk); };
window.ConsignHooks.onCopyPassport = () => { if (passportJson) UI.copyText(passportJson, $("#btn-copy-passport")); };
window.ConsignHooks.onDownloadPassport = () => { if (!passportJson) return; const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([passportJson], { type: "application/json" })); a.download = "consign-passport.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
$("#btn-tamper-toggle").onclick = async () => {
  tampered = !tampered; const b = $("#btn-tamper-toggle");
  b.classList.toggle("is-active-toggle", tampered); b.textContent = tampered ? "Reset Tamper View" : "Simulate Tamper (View Only)";
  await checkAll();
};
$("#more").onclick = () => { showAll = !showAll; checkChain(); };
resetPassportUi();
await checkAll();

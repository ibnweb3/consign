// Consign server. Multi-tenant: several distributors, shops and one funder, each with their own
// keys and role. It owns the hash-chained logs, issues one-time Fiber invoices, checks payments,
// pays the funder over Fiber, anchors log roots on CKB testnet and serves the pages.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createServer as createVite } from "vite";
import {
  CATALOG, ASSETS, VARIANCE_CLASSES, PASSPORT_DAYS, TIERS, FUNDER_PCT, TOLERANCE_PCT,
  append, verifyChain, derive, score, restockCheck, split, advanceOf, toleranceCap,
  invariants, merkleRoot, merkleProof, anomaly, sha256,
} from "./ledger.mjs";
import { NODES, rpc, nodeUp, readyChannels, big } from "./fiber.mjs";
import { makeAnchorKit } from "./anchor.mjs";
import { createBot } from "./telegram.mjs";
import { ccc } from "@ckb-ccc/core";
import os from "node:os";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.CONSIGN_DATA || path.join(ROOT, "data");
fs.mkdirSync(path.join(DATA, "ledgers"), { recursive: true });
const PORT = Number(process.env.PORT || 5173);
// CONSIGN_MODE=install is the installed edition: no demo people or demo shops, two Fiber nodes on this computer, reachable on the local network.
const INSTALL = process.env.CONSIGN_MODE === "install";
const HOST = process.env.HOST || "127.0.0.1";
const ASSET = ASSETS[process.env.ASSET || "ckb"];
const ACK_TIMEOUT_MS = Number(process.env.ACK_TIMEOUT_MS ?? 120_000); // shop has this long to co-sign before the distributor may finalize alone
const OFFLINE_CAP_UNITS = 10; // a till with no signal may queue at most this many units before it must settle
const SVC_PEERS = {
  A: process.env.SVC_PEER || "/ip4/127.0.0.1/tcp/8249/ws/p2p/Qma5W124jaYsM7aEv315UnpjjEtSeppnKcdj18FuVELBuc",
  B: process.env.SVC_PEER_B || "",
};
const DAY = 86_400_000;

// ---------- storage ----------
const file = (n) => path.join(DATA, n);
const load = (n, fb) => { try { return JSON.parse(fs.readFileSync(file(n), "utf8")); } catch { return fb; } };
const save = (n, v) => { fs.writeFileSync(file(n) + ".tmp", JSON.stringify(v, null, 2)); fs.renameSync(file(n) + ".tmp", file(n)); };

// Products the distributor adds are kept in data/catalog.json and merged into CATALOG at start-up.
// The catalog is shared by every distributor on this server (a known simplification for the demo).
const CATEGORIES = { drinks: "🥤", snacks: "🍪", food: "🍚", household: "🧼", care: "🧴", other: "📦" };
Object.assign(CATALOG, load("catalog.json", {}));
const DISTS = INSTALL ? {} : { A: { id: "A", name: "Northgate Distributors [Mock identity]" }, B: { id: "B", name: "Eastline Wholesale [Mock identity]" } };
const SHOPS = INSTALL ? {} : { shop1: { id: "shop1", name: "Mama Ngozi Provisions [Mock identity]" }, shop2: { id: "shop2", name: "Bright Corner Store [Mock identity]" } };
const DEMO_PW = process.env.CONSIGN_ADMIN_PW || "consign-demo"; // public on purpose: testnet demo
const USERS = [
  { id: "adminA", role: "distributor_admin", dist: "A", label: "Distributor admin (Northgate)" },
  { id: "adminB", role: "distributor_admin", dist: "B", label: "Distributor admin (Eastline)" },
  { id: "rep1", role: "field_rep", dist: "A", shops: ["shop1", "shop2"], label: "Field rep (Northgate route)" },
  { id: "owner1", role: "shop_owner", shop: "shop1", label: "Shop owner (Mama Ngozi)" },
  { id: "cashier1", role: "shop_cashier", shop: "shop1", label: "Shop cashier (Mama Ngozi)" },
  { id: "owner2", role: "shop_owner", shop: "shop2", label: "Shop owner (Bright Corner)" },
  { id: "funder1", role: "funder", label: "External funder (read only)" },
].map((u) => ({ ...u, pw: DEMO_PW, demo: true }));
if (INSTALL) USERS.splice(0);
let sessions = load("sessions.json", {});

// ---------- accounts people create themselves (data/accounts.json) ----------
// A new distributor gets its own id, invite code, signing keys and admin login. Its Fiber payments run on the shared demo node A
// (a real distributor would run their own node). Passwords are stored as salted scrypt hashes, never as text.
let ACC = load("accounts.json", { dists: {}, shops: {}, users: [] });
const hashPw = (pw) => { const salt = crypto.randomBytes(16).toString("hex"); return `${salt}:${crypto.scryptSync(pw, salt, 32).toString("hex")}`; };
const pwMatches = (u, pw) => {
  if (u.pw) return u.pw === pw;
  const [salt, want] = String(u.pwh || ":").split(":"), got = crypto.scryptSync(String(pw), salt, 32).toString("hex");
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
};
const saveAccounts = () => save("accounts.json", ACC);
function wireDist(id) { NODES[id] = { ...NODES.A, alias: "A" }; SVC_PEERS[id] = SVC_PEERS.A; }
Object.assign(DISTS, ACC.dists); Object.assign(SHOPS, ACC.shops); USERS.push(...ACC.users);
for (const id of Object.keys(ACC.dists)) wireDist(id);

// keys: one ed25519 pair per signing party
let keys = load("keys.json", {});
const PARTIES = ["consign", "dist:A", "dist:B", "shop:shop1", "shop:shop2", ...Object.keys(ACC.dists).map((d) => `dist:${d}`), ...Object.keys(ACC.shops).map((s) => `shop:${s}`)];
for (const who of PARTIES) {
  // migrate the old single-distributor key names
  if (!keys[who] && who === "dist:A" && keys.distributor) keys[who] = keys.distributor;
  if (!keys[who]) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    keys[who] = { pub: publicKey.export({ type: "spki", format: "der" }).toString("hex"), priv: privateKey.export({ type: "pkcs8", format: "der" }).toString("hex") };
  }
}
save("keys.json", keys);
const signWith = (who, text) => crypto.sign(null, Buffer.from(text), crypto.createPrivateKey({ key: Buffer.from(keys[who].priv, "hex"), format: "der", type: "pkcs8" })).toString("hex");

// ---------- ledgers ----------
const MOCK_HASH = "MOCK-SEED-HISTORY";
function saleBody(sku, qty, hash, isMock, extra = {}, pct = FUNDER_PCT) {
  const c = CATALOG[sku], wholesale = qty * c.wholesale;
  return { sku, qty, retail_price: c.retail, wholesale_amount: wholesale, shop_margin: qty * (c.retail - c.wholesale),
    ...split(wholesale, pct), funder_pct: pct, fiber_payment_hash: hash, is_simulated_split: !!isMock, is_mock: !!isMock, ...extra };
}
function seedLog() {
  const l = []; const t0 = Date.parse(new Date(Date.now() - 6 * DAY).toISOString().slice(0, 10) + "T09:00:00Z"); let step = 0;
  const ts = () => new Date(t0 + step++ * DAY / 4).toISOString();
  for (const [sku, qty] of Object.entries({ "WATER-500ML": 40, "BISCUIT-PACK": 30, "SOAP-BAR": 12 }))
    append(l, "RESTOCK", { sku, qty, wholesale_value: qty * CATALOG[sku].wholesale, funder_advance: advanceOf(qty * CATALOG[sku].wholesale), batch: "SEED-1", expiry: null, is_mock: true, note: "[Mock: Seed History]" }, ts());
  for (let cycle = 0; cycle < 3; cycle++) {
    for (const [sku, qty] of [["WATER-500ML", 10], ["BISCUIT-PACK", 8], ["SOAP-BAR", 3]]) append(l, "SALE", saleBody(sku, qty, MOCK_HASH, true), ts());
    append(l, "STOCK_COUNT", { sku: "ALL", counted: "all items", variance_units: 0, is_mock: true, note: "[Mock: Seed History]" }, ts());
  }
  return l;
}
const ledgers = {};
const lid = (d, s) => `${d}__${s}`;
function openLedger(id, create) {
  if (ledgers[id]) return ledgers[id];
  const [dist, shop] = id.split("__");
  if (!DISTS[dist] || !SHOPS[shop]) return null;
  let rec = load(`ledgers/${id}.json`, null);
  if (!rec) {
    if (!create) return null;
    rec = { log: id === lid("A", "shop1") ? seedLog() : [], sim: { lost: {} } };
    save(`ledgers/${id}.json`, rec);
  }
  ledgers[id] = { id, dist, shop, log: rec.log, sim: rec.sim || { lost: {} } };
  return ledgers[id];
}
const persistLedger = (L) => save(`ledgers/${L.id}.json`, { log: L.log, sim: L.sim });
// migrate the single-tenant data from the previous version, then make sure the demo ledgers exist
if (!fs.existsSync(file("ledgers/A__shop1.json")) && fs.existsSync(file("log.json"))) fs.renameSync(file("log.json"), file("old-log.json.bak"));
if (!INSTALL) { openLedger(lid("A", "shop1"), true); openLedger(lid("A", "shop2"), true); }
for (const f of fs.readdirSync(path.join(DATA, "ledgers"))) if (f.endsWith(".json")) openLedger(f.replace(".json", ""), false);
const allLedgers = () => Object.values(ledgers);

// shared state stores
let pending = load("pending.json", {});       // one-time invoices by payment hash
let ops = load("ops.json", {});               // proposals waiting for the other party's signature
let outbox = load("outbox.json", {});         // funder payouts by sale/settlement payment hash
let reconcile = load("reconcile.json", []);   // payments that arrived but could not be logged
let registry = load("registry.json", { passports: {}, challenges: {}, accepted: {} });
let anchors = load("anchors.json", []);
const saveAll = () => { save("pending.json", pending); save("ops.json", ops); save("outbox.json", outbox); save("reconcile.json", reconcile); save("registry.json", registry); save("anchors.json", anchors); save("sessions.json", sessions); };
const usedHashes = () => { const s = new Set(); for (const L of allLedgers()) for (const e of L.log) { const h = e.payload.fiber_payment_hash; if (h && h !== MOCK_HASH) s.add(h); } return s; };

// serial lock so two requests can never write the same log at once
let chain = Promise.resolve();
const locked = (fn) => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };

// ---------- signing events (dual signature) ----------
const digestOf = (type, fields) => sha256(JSON.stringify({ type, ...fields }));
function sign(party, digest) { return { pub: keys[party].pub, sig: signWith(party, digest) }; }
function withSigs(type, fields, sigs) {
  const digest = digestOf(type, fields);
  return { ...fields, signed: { digest, ...sigs } };
}

// ---------- registry: exposure across distributors, passports ----------
const exposureOf = (shop, exceptLedger) => allLedgers().filter((L) => L.shop === shop && L.id !== exceptLedger).reduce((a, L) => a + derive(L.log).exposure, 0);
function ctxOf(L) {
  const d = derive(L.log), sc = score(d), other = exposureOf(L.shop, L.id);
  return { d, sc, other };
}
const physicalShelf = (L, d, k) => d.sku[k].on_shelf - d.sku[k].open - (L.sim.lost[k] || 0);

// ---------- Fiber: channels, liquidity ----------
async function channelInfo(dist) {
  try {
    const ready = await readyChannels(dist);
    return { ok: true, ready: ready.length,
      shop_side_ckb: Number(ready.reduce((a, c) => a + big(c.remote_balance), 0n)) / 1e8,
      distributor_side_ckb: Number(ready.reduce((a, c) => a + big(c.local_balance), 0n)) / 1e8,
      outpoints: [...new Set(ready.map((c) => c.channel_outpoint).filter(Boolean))] };
  } catch (e) { return { ok: false, error: String(e.message || e), outpoints: [] }; }
}
async function liquidity(L) {
  // float = what the shop side can still send. Demo shop node when available.
  let floatCkb = null, err = null, pubkey = null;
  try {
    pubkey = (await rpc(L.dist, "node_info", {})).pubkey;
    const ready = (await readyChannels("shop")).filter((c) => c.pubkey === pubkey);
    floatCkb = Number(ready.reduce((a, c) => a + big(c.local_balance), 0n)) / 1e8;
  } catch (e) { err = String(e.message || e); }
  const d = derive(L.log, Date.now());
  const since = Date.now() - 7 * DAY, real = L.log.filter((e) => e.event_type === "SALE" && !e.payload.is_mock && Date.parse(e.timestamp) >= since);
  const basis = real.length ? "last 7 days of real sales" : "no real sales this week, using the seed history average";
  const weekTu = real.length ? real.reduce((a, e) => a + e.payload.wholesale_amount, 0)
    : L.log.filter((e) => e.event_type === "SALE").reduce((a, e) => a + e.payload.wholesale_amount, 0) / 3;
  const dailyTu = weekTu / (real.length ? 7 : 1.5);
  const needTu = Math.ceil(dailyTu * 3);
  const floatTu = floatCkb == null ? null : Math.floor(floatCkb * 100);
  return { available: floatCkb != null, error: err, float_tu: floatTu, three_day_need_tu: needTu, basis,
    low: floatTu != null && floatTu < needTu, rotate_amount_ckb: 500 };
}

// ---------- invoices and payment verification ----------
async function makeInvoice(L, { kind, sku, qty, order_id }) {
  const c = CATALOG[sku];
  if (!c) throw httpErr(400, "Unknown item.");
  if (!Number.isInteger(qty) || qty < 1 || qty > 50) throw httpErr(400, "Quantity must be a whole number from 1 to 50.");
  order_id = String(order_id || crypto.randomUUID()).slice(0, 64);
  // idempotent per order: asking again for the same order returns the same open invoice
  const existing = Object.entries(pending).find(([, p]) => p.ledger === L.id && p.order_id === order_id);
  if (existing) {
    const [h, p] = existing;
    if (p.done || Date.now() > p.expires_at) throw httpErr(409, p.done ? "That order is already paid and logged." : "That order's invoice expired. Start a new order.");
    return { invoice: p.invoice, payment_hash: h, amount_tu: p.amountTu, units: p.qty, order_id, expires_at: p.expires_at, reused: true };
  }
  const d = derive(L.log), s = d.sku[sku];
  let units = qty;
  if (kind === "sale") {
    if (qty > s.on_shelf - s.open) throw httpErr(400, `Only ${s.on_shelf - s.open} unit(s) of ${c.name} are on the shelf.`);
  } else if (kind === "settle") {
    if (s.open < 1) throw httpErr(400, "No missing stock to settle for this item.");
    units = Math.min(qty, s.open); // partial settlement allowed
  } else throw httpErr(400, "Unknown kind.");
  const amountTu = units * c.wholesale;
  const preimage = "0x" + crypto.randomBytes(32).toString("hex");
  const inv = await rpc(L.dist, "new_invoice", {
    amount: "0x" + (BigInt(amountTu) * ASSET.atomicPerTu).toString(16), currency: "Fibt",
    description: `consign ${L.id} ${kind} ${sku} x${units} order ${order_id}`.slice(0, 120),
    payment_preimage: preimage, hash_algorithm: "sha256", expiry: "0xe10",
    ...(ASSET.udt ? { udt_type_script: ASSET.udt } : {}),
  });
  const hash = inv.invoice.data.payment_hash;
  if (sha256Hex(preimage) !== hash.replace(/^0x/, "")) throw httpErr(500, "Node returned an invoice whose hash does not match our preimage. Refusing to use it.");
  const expires_at = Date.now() + 3600_000;
  pending[hash] = { ledger: L.id, kind, sku, qty: units, amountTu, order_id, created: Date.now(), expires_at, done: false, preimage, invoice: inv.invoice_address };
  saveAll();
  return { invoice: inv.invoice_address, payment_hash: hash, amount_tu: amountTu, units, order_id, expires_at };
}
const sha256Hex = (hex) => crypto.createHash("sha256").update(Buffer.from(hex.replace(/^0x/, ""), "hex")).digest("hex");

const confirmPayment = (hash) => locked(async () => {
  const p = pending[hash];
  if (!p) throw httpErr(404, "Unknown invoice.");
  const L = ledgers[p.ledger];
  if (p.done) return { already: true, event: L.log.find((e) => e.payload.fiber_payment_hash === hash) };
  if (usedHashes().has(hash)) throw httpErr(409, "This payment hash is already in a log. Replay refused.");
  const inv = await rpc(L.dist, "get_invoice", { payment_hash: hash });
  if (inv.status !== "Paid") throw httpErr(402, `Invoice is ${inv.status}, not Paid. No log entry written.`);
  const expectedAtomic = "0x" + (BigInt(p.amountTu) * ASSET.atomicPerTu).toString(16);
  if (big(inv.invoice.amount) !== big(expectedAtomic)) throw httpErr(409, "Paid amount does not match what this order should cost. Not logged.");
  if (sha256Hex(p.preimage) !== hash.replace(/^0x/, "")) throw httpErr(409, "Preimage check failed. Not logged.");
  const d = derive(L.log), s = d.sku[p.sku];
  let e;
  if (p.kind === "sale") {
    if (p.qty > s.on_shelf - s.open) { // paid, but the shelf changed under it: park it for a human instead of dropping it
      p.done = true; reconcile.push({ payment_hash: hash, ledger: L.id, reason: "Paid after stock fell below the order.", at: new Date().toISOString(), order_id: p.order_id }); saveAll();
      throw httpErr(409, "Paid, but stock changed in the meantime. Parked for reconciliation, nothing lost.");
    }
    e = append(L.log, "SALE", saleBody(p.sku, p.qty, hash, false, { order_id: p.order_id, preimage_proof: p.preimage }, d.settings.funder_pct));
  } else {
    e = append(L.log, "VARIANCE_SETTLED", { sku: p.sku, settled_units: p.qty, wholesale_amount: p.amountTu, funder_repayment: split(p.amountTu, d.settings.funder_pct).funder_repayment, fiber_payment_hash: hash, order_id: p.order_id, preimage_proof: p.preimage });
  }
  p.done = true; persistLedger(L); saveAll(); checkInvariantsNow(L);
  kickPayouts();
  return { event: e };
});

let lastInvariant = {};
function checkInvariantsNow(L) { lastInvariant[L.id] = { at: new Date().toISOString(), ...invariantsLite(L) }; }
const invariantsLite = (L) => { const r = invariants(L.log); return { ok: r.ok, failed: r.checks.filter((c) => !c.ok).map((c) => c.name) }; };

// ---------- demo shop: a second Fiber node on the server so a visitor can try a sale at once ----------
const lastDemo = {};
async function demoPay(L, body) {
  if (Date.now() - (lastDemo[L.id] || 0) < 1500) throw httpErr(429, "One demo payment at a time. Try again in a moment.");
  lastDemo[L.id] = Date.now();
  const pubkey = (await rpc(L.dist, "node_info", {})).pubkey;
  const ch = (await readyChannels("shop")).filter((c) => c.pubkey === pubkey);
  if (!ch.length) throw httpErr(503, "The demo shop has no ready Fiber channel to this distributor.");
  const inv = await makeInvoice(L, body);
  if (inv.reused) throw httpErr(409, "That order already has an open invoice.");
  let sent;
  try { sent = await rpc("shop", "send_payment", { invoice: inv.invoice }, 15000); }
  catch (e) {
    // a timeout does not mean the payment failed: ask the node before doing anything else
    try { sent = await rpc("shop", "get_payment", { payment_hash: inv.payment_hash }); }
    catch { throw httpErr(502, `Could not send: ${e.message}. Nothing was logged.`); }
  }
  let status = sent.status;
  for (let i = 0; i < 40 && status !== "Success" && status !== "Failed"; i++) {
    await new Promise((r) => setTimeout(r, 500));
    status = (await rpc("shop", "get_payment", { payment_hash: inv.payment_hash })).status;
  }
  if (status !== "Success") throw httpErr(502, `Fiber payment ${status}. Nothing was logged.`);
  const done = await confirmPayment(inv.payment_hash);
  return { ...done, amount_tu: inv.amount_tu, payment_hash: inv.payment_hash };
}

// ---------- funder payouts over Fiber, with a durable retry queue ----------
let funderPub = null;
async function payoutOnce() {
  try { funderPub = funderPub || (await rpc("funder", "node_info", {})).pubkey; } catch { funderPub = null; }
  for (const L of allLedgers()) {
    const d = derive(L.log);
    for (const o of d.owed) {
      const key = o.sale_payment_hash;
      const rec = (outbox[key] ||= { ledger: L.id, amount_tu: o.amount, state: "OWED", attempts: 0, created: new Date().toISOString() });
      if (rec.state === "PAID") continue;
      if (rec.next_at && Date.now() < rec.next_at) continue;
      if (!funderPub) { rec.last_error = "Funder node not reachable. The obligation stays on the books and will be retried."; rec.next_at = Date.now() + 10_000; continue; }
      try {
        if (rec.state === "SENDING" && rec.payment_hash) { // a send was started before: look it up first, never blindly resend
          const st = await rpc(L.dist, "get_payment", { payment_hash: rec.payment_hash }).catch(() => null);
          if (st?.status === "Success") { await finishPayout(L, key, rec); continue; }
          if (st?.status === "Inflight" || st?.status === "Created") { rec.next_at = Date.now() + 3000; continue; }
        }
        rec.attempts++;
        const sent = await rpc(L.dist, "send_payment", {
          target_pubkey: funderPub, amount: "0x" + (BigInt(o.amount) * ASSET.atomicPerTu).toString(16), keysend: true,
          ...(ASSET.udt ? { udt_type_script: ASSET.udt } : {}),
        }, 20000);
        rec.state = "SENDING"; rec.payment_hash = sent.payment_hash; saveAll();
        let status = sent.status;
        for (let i = 0; i < 30 && status !== "Success" && status !== "Failed"; i++) {
          await new Promise((r) => setTimeout(r, 500));
          status = (await rpc(L.dist, "get_payment", { payment_hash: sent.payment_hash })).status;
        }
        if (status === "Success") await finishPayout(L, key, rec);
        else if (status === "Failed") { rec.state = "OWED"; rec.last_error = "Fiber payment to the funder failed (no route or liquidity). Retrying."; rec.payment_hash = null; rec.next_at = Date.now() + 15_000; }
      } catch (e) { rec.last_error = String(e.message || e); rec.next_at = Date.now() + 15_000; }
      saveAll();
    }
  }
}
async function finishPayout(L, saleHash, rec) {
  await locked(async () => {
    if (derive(L.log).owed.every((o) => o.sale_payment_hash !== saleHash)) { rec.state = "PAID"; return; }
    append(L.log, "FUNDER_PAID", { sale_payment_hash: saleHash, funder_payment_hash: rec.payment_hash, amount: rec.amount_tu, funder_pubkey: funderPub });
    persistLedger(L); rec.state = "PAID"; rec.last_error = null; saveAll();
  });
}
let payoutRunning = false;
async function kickPayouts() { if (payoutRunning) return; payoutRunning = true; try { await payoutOnce(); } finally { payoutRunning = false; } }
setInterval(() => kickPayouts().catch(() => {}), 8000);

// ---------- proposals that need two signatures ----------
const newOpId = () => crypto.randomBytes(6).toString("hex");
function proposeRestock(L, user, { sku, qty, batch, expiry }) {
  const { d, sc, other } = ctxOf(L);
  const chk = restockCheck(d, sc, sku, qty, other);
  if (!chk.ok) throw httpErr(409, chk.reason);
  if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) throw httpErr(400, "Expiry must look like 2027-03-31.");
  const fields = { sku, qty, wholesale_value: chk.order, funder_advance: advanceOf(chk.order, d.settings.funder_pct), is_simulated_split: true,
    batch: String(batch || `B${Date.now().toString(36).toUpperCase()}`).slice(0, 24), expiry: expiry || null };
  const id = newOpId();
  const digest = digestOf("RESTOCK", fields);
  ops[id] = { id, ledger: L.id, type: "RESTOCK", fields, sigs: { distributor: sign(`dist:${L.dist}`, digest) }, by: user.id, created: Date.now(), status: "WAITING_SHOP" };
  saveAll(); return ops[id];
}
function proposeCount(L, user, { counts, classes = {}, photo_sha256 }) {
  if (!/^[0-9a-f]{64}$/.test(String(photo_sha256 || ""))) throw httpErr(400, "A shelf photo is required: its SHA-256 hash is logged, the image stays with the rep.");
  const { d } = ctxOf(L);
  const rows = [];
  for (const k of Object.keys(CATALOG)) {
    const counted = counts?.[k];
    if (!Number.isInteger(counted) || counted < 0 || counted > 100000) throw httpErr(400, `Enter a whole number for ${CATALOG[k].name}.`);
    const expected = d.sku[k].on_shelf - d.sku[k].open;
    const missing = Math.max(0, expected - counted);
    if (missing > 0 && !VARIANCE_CLASSES.includes(classes[k])) throw httpErr(400, `${CATALOG[k].name}: pick a reason (${VARIANCE_CLASSES.join(", ")}).`);
    rows.push({ sku: k, expected, counted, missing, class: missing ? classes[k] : null });
  }
  const fields = { sku: "ALL", counted: rows.map(({ sku, expected, counted, class: c }) => ({ sku, expected, counted, class: c })),
    variance_units: rows.reduce((a, r) => a + r.missing, 0), blind: true, photo_sha256, rep: user.id, counted_at: new Date().toISOString() };
  const id = newOpId();
  const digest = digestOf("STOCK_COUNT", fields);
  ops[id] = { id, ledger: L.id, type: "COUNT", fields, rows, sigs: { distributor: sign(`dist:${L.dist}`, digest) }, by: user.id, created: Date.now(), status: "WAITING_SHOP" };
  saveAll(); return ops[id];
}
function proposeReturn(L, user, { sku, qty, reason }) {
  const { d } = ctxOf(L);
  if (!CATALOG[sku]) throw httpErr(400, "Unknown item.");
  if (!Number.isInteger(qty) || qty < 1) throw httpErr(400, "Quantity must be a whole number.");
  if (qty > d.sku[sku].on_shelf - d.sku[sku].open) throw httpErr(400, "You cannot return more than the unpaid stock on hand.");
  const fields = { sku, qty, reason: String(reason || "unspecified").slice(0, 60) };
  const id = newOpId();
  ops[id] = { id, ledger: L.id, type: "RETURN", fields, sigs: { shop: sign(`shop:${L.shop}`, digestOf("RETURN", fields)) }, by: user.id, created: Date.now(), status: "WAITING_DISTRIBUTOR" };
  saveAll(); return ops[id];
}
function applyOp(L, op, { unsignedByShop = false } = {}) {
  const out = [];
  const primary = { RESTOCK: "RESTOCK", RETURN: "RETURN", COUNT: "STOCK_COUNT" }[op.type];
  const stamp = (type, fields) => {
    // the primary event keeps the signatures the parties gave; events derived from it (variances) are signed afresh over their own digest
    const digest = digestOf(type, fields), reuse = type === primary;
    const sigs = {
      distributor: reuse && op.sigs.distributor ? op.sigs.distributor : sign(`dist:${L.dist}`, digest),
      shop: unsignedByShop ? null : (reuse && op.sigs.shop ? op.sigs.shop : sign(`shop:${L.shop}`, digest)),
    };
    return withSigs(type, fields, { ...sigs, ...(unsignedByShop ? { unsigned_by_shop: true } : {}) });
  };
  if (op.type === "RESTOCK") {
    const { d, sc, other } = ctxOf(L);
    const chk = restockCheck(d, sc, op.fields.sku, op.fields.qty, other);
    if (!chk.ok) throw httpErr(409, chk.reason);
    out.push(append(L.log, "RESTOCK", stamp("RESTOCK", op.fields)));
  } else if (op.type === "RETURN") {
    out.push(append(L.log, "RETURN", stamp("RETURN", op.fields)));
  } else if (op.type === "COUNT") {
    out.push(append(L.log, "STOCK_COUNT", stamp("STOCK_COUNT", op.fields)));
    const d0 = derive(L.log);
    for (const r of op.rows.filter((r) => r.missing > 0)) {
      let tolerated = 0;
      if (r.class === "DAMAGED" || r.class === "EXPIRED") tolerated = Math.min(r.missing, Math.max(0, toleranceCap(d0.sku[r.sku].delivered, d0.settings.tolerance_pct) - d0.sku[r.sku].tolerated));
      for (const [units, tol] of [[tolerated, true], [r.missing - tolerated, false]]) {
        if (!units) continue;
        const f = { sku: r.sku, expected: r.expected, counted: r.counted, missing_units: units, class: r.class, tolerated: tol, value_at_wholesale: units * CATALOG[r.sku].wholesale, count_digest: op.sigs.distributor ? digestOf("STOCK_COUNT", op.fields) : null };
        out.push(append(L.log, "VARIANCE", stamp("VARIANCE", f)));
      }
    }
    // the lost-stock simulation: a count turns hidden loss into booked variance
    for (const r of op.rows.filter((r) => r.missing > 0)) L.sim.lost[r.sku] = Math.max(0, (L.sim.lost[r.sku] || 0) - r.missing);
  }
  op.status = "DONE"; persistLedger(L); saveAll(); checkInvariantsNow(L);
  return out;
}

// ---------- passports ----------
function passport(L, nonce) {
  const { d, sc } = ctxOf(L), chainRes = verifyChain(L.log);
  const rec = (registry.passports[L.id] ||= { seq: 0, revoked: false });
  rec.seq += 1;
  const leaves = L.log.map((e) => e.hash), root = merkleRoot(leaves);
  const lastAnchor = [...anchors].reverse().find((a) => a.ledger === L.id) || null;
  const independent = new Set(allLedgers().filter((x) => x.shop === L.shop && derive(x.log).realSales > 0).map((x) => x.dist));
  const realSales = L.log.filter((e) => e.event_type === "SALE" && !e.payload.is_mock);
  const body = {
    version: 2, passport_seq: rec.seq, ledger: L.id,
    subject: { shop: L.shop, name: SHOPS[L.shop].name, pub: keys[`shop:${L.shop}`].pub },
    issued_by: { dist: L.dist, name: DISTS[L.dist].name, pub: keys[`dist:${L.dist}`].pub },
    issued_at: new Date().toISOString(), valid_until: new Date(Date.now() + PASSPORT_DAYS * DAY).toISOString(),
    verifier_nonce: nonce || null,
    revoked_check_url: `/api/passport/status?l=${L.id}&seq=${rec.seq}`,
    score: sc.total, tier: sc.tier, limit_tu: sc.limit, tier_capped_by_open_variance: sc.capped,
    parts: sc.parts.map((p) => ({ name: p.name, weight: p.weight, points: p.points })),
    chain: { length: chainRes.length, head: chainRes.head, merkle_root: root },
    anchor: lastAnchor ? { tx_hash: lastAnchor.tx_hash, height: lastAnchor.height, merkle_root: lastAnchor.root,
      entry_hash: L.log[lastAnchor.height - 1]?.hash, inclusion_proof: merkleProof(L.log.slice(0, lastAnchor.height).map((e) => e.hash), lastAnchor.height - 1) } : null,
    signals: {
      independent_distributors_with_real_sales: independent.size,
      median_days_delivery_to_payment: d.medianDays,
      unique_channel_funding_outpoints: null, // filled in below, from the distributor's node
      real_sale_count: d.realSales, mock_sale_count: d.mockSales,
    },
    sample_payment_proofs: realSales.slice(-3).map((e) => ({ payment_hash: e.payload.fiber_payment_hash, payment_preimage: e.payload.preimage_proof || null, hash_algorithm: "sha256" })),
    fiber_payment_hashes: d.realHashes,
    real_sale_entries: d.realSales, mock_sale_entries: d.mockSales,
    caveats: [
      "A payment hash shows a Fiber payment reached the distributor's node. It does not prove the goods, or that the two parties are independent.",
      "Fiber payments are off-chain. Only the log root is anchored on CKB, not each payment.",
      "A new funder should start this shop at the lowest tier. This passport shortens the climb, it does not skip it.",
      "Entries marked mock are staged seed history, not real trade.",
      "Check the revoked_check_url and the nonce before relying on this. A stale passport is not proof of today's standing.",
    ],
  };
  return { body, rec };
}
async function signPassport(L, nonce) {
  const { body } = passport(L, nonce);
  const ch = await channelInfo(L.dist); body.signals.unique_channel_funding_outpoints = ch.outpoints.length;
  saveAll();
  const text = JSON.stringify(body);
  return { body, signatures: {
    distributor: { public_key: keys[`dist:${L.dist}`].pub, signature: signWith(`dist:${L.dist}`, text) },
    shop: { public_key: keys[`shop:${L.shop}`].pub, signature: signWith(`shop:${L.shop}`, text) },
    consign: { public_key: keys.consign.pub, signature: signWith("consign", text) },
  } };
}
const verifySig = (pubHex, text, sigHex) => crypto.verify(null, Buffer.from(text), crypto.createPublicKey({ key: Buffer.from(pubHex, "hex"), format: "der", type: "spki" }), Buffer.from(sigHex, "hex"));
function acceptPassport(user, p, nonce) {
  const L = openLedger(lid(user.dist, p?.body?.subject?.shop), true);
  const b = p?.body;
  if (!b || !p.signatures) throw httpErr(400, "That is not a passport.");
  const text = JSON.stringify(b);
  const issuerPub = keys[`dist:${b.issued_by.dist}`]?.pub;
  if (b.subject?.pub !== keys[`shop:${b.subject?.shop}`]?.pub) throw httpErr(400, "Unknown shop key on this passport.");
  if (!issuerPub || issuerPub !== b.issued_by.pub || b.issued_by.dist === user.dist) throw httpErr(400, "Passport must come from a different, known distributor.");
  try {
    if (!verifySig(p.signatures.distributor.public_key, text, p.signatures.distributor.signature) || p.signatures.distributor.public_key !== issuerPub) throw 0;
    if (!verifySig(p.signatures.shop.public_key, text, p.signatures.shop.signature) || p.signatures.shop.public_key !== b.subject.pub) throw 0;
  } catch { throw httpErr(400, "A signature on this passport does not verify. Rejected."); }
  if (Date.parse(b.valid_until) < Date.now()) throw httpErr(400, "This passport has expired.");
  const ch = registry.challenges[user.dist]?.[nonce];
  if (!nonce || !ch || ch.used || Date.now() > ch.expires) throw httpErr(400, "Passport must answer a fresh challenge from you (unknown, used or expired).");
  if (b.verifier_nonce !== nonce) throw httpErr(400, "The passport was not issued against your challenge.");
  const status = passportStatus(b.ledger, b.passport_seq);
  if (!status.current || status.revoked) throw httpErr(409, status.revoked ? "The issuer has revoked this passport." : `A newer passport (#${status.latest_seq}) exists, ask for that one.`);
  ch.used = true;
  const e = append(L.log, "PASSPORT_ACCEPTED", { from_distributor: DISTS[b.issued_by.dist].name, from_dist: b.issued_by.dist, passport_seq: b.passport_seq,
    passport_digest: sha256(text), tier_claimed: b.tier, score_claimed: b.score, valid_until: b.valid_until, nonce });
  persistLedger(L); saveAll();
  return { ledger: L.id, event: e };
}
function passportStatus(ledgerId, seq) {
  const rec = registry.passports[ledgerId] || { seq: 0, revoked: false };
  const L = ledgers[ledgerId]; let standing = null;
  if (L) { const { d, sc } = ctxOf(L); standing = { tier_now: sc.tier, score_now: sc.total, open_variance_units: d.openVariance }; }
  return { ledger: ledgerId, latest_seq: rec.seq, asked_seq: Number(seq) || null, current: Number(seq) === rec.seq, revoked: !!rec.revoked || (standing?.open_variance_units > 0), revoked_reason: rec.revoked ? "revoked by issuer" : (standing?.open_variance_units > 0 ? "shop has unsettled missing stock right now" : null), standing };
}

// ---------- anchors on CKB ----------
const anchorKit = makeAnchorKit(DATA);
async function anchorLedger(L) {
  return locked(async () => {
    const last = [...anchors].reverse().find((a) => a.ledger === L.id);
    const height = L.log.length;
    if (last && last.height === height) throw httpErr(409, "Nothing new since the last anchor.");
    const root = merkleRoot(L.log.map((e) => e.hash));
    let r;
    try { r = await anchorKit.publish({ dist: L.dist, shop: L.shop, height, root, prev: last?.tx_hash }); }
    catch (e) { throw httpErr(502, `Could not publish the anchor: ${e.message}`); }
    const a = { ledger: L.id, height, root, tx_hash: r.tx_hash, prev: last?.tx_hash || null, at: new Date().toISOString(), data: r.data };
    anchors.push(a); saveAll(); return a;
  });
}
// nightly: re-run every invariant on every ledger and write a report an accountant can open
function nightlyChecks() {
  const report = { at: new Date().toISOString(), ledgers: {} };
  for (const L of allLedgers()) {
    const r = invariants(L.log), chainRes = verifyChain(L.log);
    report.ledgers[L.id] = { chain_ok: chainRes.ok, invariants_ok: r.ok, failed: r.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`) };
    if (!r.ok || !chainRes.ok) console.error(`[nightly] ${L.id} FAILED`, report.ledgers[L.id]);
  }
  save("invariant-report.json", report); return report;
}
setInterval(nightlyChecks, 24 * 3600_000).unref(); setTimeout(nightlyChecks, 5000).unref();
setInterval(async () => { // nightly style: anchor any ledger that grew by 10+ entries since its last anchor
  for (const L of allLedgers()) {
    const last = [...anchors].reverse().find((a) => a.ledger === L.id);
    if (L.log.length - (last?.height || 0) >= 10) { try { await anchorLedger(L); } catch {} }
  }
}, 6 * 3600_000).unref();

// ---------- state views ----------
async function state(L, user) {
  const { d, sc, other } = ctxOf(L), chainRes = verifyChain(L.log);
  const inv = invariants(L.log, d);
  const full = ["distributor_admin", "shop_owner", "funder"].includes(user.role);
  const items = Object.entries(CATALOG).map(([k, c]) => ({ sku: k, name: c.name, retail: c.retail, barcode: c.barcode, category: c.category || null, icon: c.icon || null, custom: !!c.custom,
    ...(full ? { wholesale: c.wholesale, delivered: d.sku[k].delivered, sold: d.sku[k].sold, returned: d.sku[k].returned, tolerated: d.sku[k].tolerated, open: d.sku[k].open,
      expected_on_shelf: d.sku[k].on_shelf - d.sku[k].open } : { on_shelf: d.sku[k].on_shelf - d.sku[k].open }),
    ...(user.role === "distributor_admin" ? { physical_on_shelf: physicalShelf(L, d, k) } : {}) }));
  const base = { install: INSTALL, offline_cap_units: OFFLINE_CAP_UNITS, ledger: L.id, dist: DISTS[L.dist], shop: SHOPS[L.shop], role: user.role, items, asset: { symbol: ASSET.symbol, note: ASSET.note } };
  if (!full) return base;
  const chInfo = await channelInfo(L.dist);
  const myOps = Object.values(ops).filter((o) => o.ledger === L.id && ["WAITING_SHOP", "WAITING_DISTRIBUTOR"].includes(o.status));
  return { ...base, unit_note: `1 ${ASSET.symbol} = ${ASSET.note}. No real value.`,
    exposure: d.exposure, other_exposure: other, score: sc, tiers: TIERS, funder_pct: d.settings.funder_pct, tolerance_pct: d.settings.tolerance_pct,
    funder_outstanding: Math.round(d.exposure * d.settings.funder_pct / 100), owed_to_funder: d.owed.reduce((a, o) => a + o.amount, 0), owed_count: d.owed.length, funder_paid_count: d.funderPaidCount,
    open_variance: d.openVariance, real_sales: d.realSales, mock_sales: d.mockSales, imported: d.imported,
    chain: chainRes, channel: chInfo, restock_frozen: d.openVariance > 0,
    invariants: { ok: inv.ok, checks: inv.checks }, anomaly: anomaly(d),
    ops: myOps.map(({ id, type, fields, status, sigs, created, by }) => ({ id, type, fields, status, by, created, signed_by: Object.keys(sigs).filter((k) => sigs[k]), can_finalize: type !== "RETURN" && status === "WAITING_SHOP" && Date.now() - created >= ACK_TIMEOUT_MS })),
    ack_timeout_s: ACK_TIMEOUT_MS / 1000, reconcile: reconcile.filter((r) => r.ledger === L.id),
  };
}

// ---------- http ----------
function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }
const readJson = (req) => new Promise((res, rej) => {
  let b = ""; req.on("data", (c) => { b += c; if (b.length > 4e5) rej(httpErr(413, "Too large")); });
  req.on("end", () => { try { res(b ? JSON.parse(b) : {}); } catch { rej(httpErr(400, "Bad JSON")); } });
});
const send = (res, code, obj, headers = {}) => { res.writeHead(code, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(obj)); };
function userFrom(req) {
  const t = (req.headers.authorization || "").replace(/^Bearer /, "");
  const s = sessions[t]; if (!s) return null;
  return USERS.find((u) => u.id === s.id) || null;
}
// ---------- first-run setup (installed edition) ----------
// The installed edition runs two Fiber nodes on this computer: the distributor's node (receives wholesale payments) and a till node
// that pays on behalf of the shops. The setup page funds them from the testnet faucet and opens the channel between them.
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function peerIdOf(pubkeyHex) { // Fiber peer id = base58 of a sha256 multihash of the compressed public key
  const buf = Buffer.concat([Buffer.from([0x12, 0x20]), crypto.createHash("sha256").update(Buffer.from(pubkeyHex.replace(/^0x/, ""), "hex")).digest()]);
  let n = BigInt("0x" + buf.toString("hex")), s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  return s;
}
const ckbClient = new ccc.ClientPublicTestnet();
async function walletOf(node) {
  const info = await rpc(node, "node_info", {}, 6000), s = info.default_funding_lock_script;
  const script = ccc.Script.from({ codeHash: s.code_hash, hashType: s.hash_type, args: s.args });
  let ckb = null; try { ckb = Number(await ckbClient.getBalance([script])) / 1e8; } catch { /* the public CKB node did not answer */ }
  return { pubkey: info.pubkey, address: ccc.Address.fromScript(script, ckbClient).toString(), ckb };
}
const lanUrls = () => Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => `http://${i.address}:${PORT}`);
async function setupStatus() {
  const out = { install: INSTALL, dist: null, till: null, anchor: null, channel: { ready: 0, pending: 0 }, has_account: ACC.users.length > 0, telegram: { enabled: typeof bot !== "undefined" && !!bot, bot: TG_NAME }, lan: lanUrls(), min_channel_ckb: 520 };
  try { out.dist = await walletOf("A"); } catch { /* node not up yet */ }
  try { out.till = await walletOf("shop"); } catch { /* node not up yet */ }
  try { out.anchor = { address: await anchorKit.address(), ckb: await anchorKit.balance() }; } catch { /* chain unreachable */ }
  if (out.dist && out.till) {
    try {
      const chs = (await rpc("shop", "list_channels", {})).channels.filter((c) => c.pubkey === out.dist.pubkey);
      out.channel.ready = chs.filter((c) => c.state.state_name === "ChannelReady").length; out.channel.pending = chs.length - out.channel.ready;
    } catch { /* till node busy */ }
  }
  return out;
}
async function claimFaucet(address) {
  const r = await fetch("https://faucet-api.nervos.org/claim_events", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ claim_event: { address_hash: address, amount: "10000" } }) });
  if (!r.ok) throw httpErr(502, `The testnet faucet said ${r.status}. It allows one claim per address per day. Try again later.`);
}
function startSession(u) {
  const token = crypto.randomBytes(18).toString("hex"); sessions[token] = { id: u.id, at: Date.now() }; saveAll();
  return { token, user: { id: u.id, role: u.role, label: u.label, dist: u.dist, shop: u.shop } };
}
const cleanText = (s) => String(s || "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
function checkAccount(body) {
  const username = String(body.username || "").trim().toLowerCase(), pw = String(body.password || "");
  if (!/^[a-z0-9_]{3,24}$/.test(username)) throw httpErr(400, "Pick a username of 3 to 24 letters, numbers or underscores.");
  if (pw.length < 8 || pw.length > 72) throw httpErr(400, "Use a password of at least 8 characters.");
  if (USERS.some((u) => u.id.toLowerCase() === username)) throw httpErr(409, "That username is taken. Pick another.");
  return { username, pw };
}
const newId = (prefix, taken) => { for (;;) { const id = prefix + crypto.randomBytes(3).toString("hex").toUpperCase().slice(0, 5); if (!taken[id]) return id; } };
function ensureKeys(who) {
  if (keys[who]) return;
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  keys[who] = { pub: publicKey.export({ type: "spki", format: "der" }).toString("hex"), priv: privateKey.export({ type: "pkcs8", format: "der" }).toString("hex") };
  save("keys.json", keys);
}
function scopeLedger(user, L) {
  if (!L) throw httpErr(404, "Unknown ledger.");
  const ok = user.role === "funder" ? true
    : user.role === "distributor_admin" ? user.dist === L.dist
    : user.role === "field_rep" ? user.dist === L.dist && user.shops.includes(L.shop)
    : user.shop === L.shop;
  if (!ok) throw httpErr(403, "Your role cannot reach this ledger.");
  return L;
}
const mine = (user) => allLedgers().filter((L) => { try { scopeLedger(user, L); return true; } catch { return false; } });
const R = (roles, fn) => ({ roles, fn });
const ADMIN = ["distributor_admin"], OWNER = ["shop_owner"], TILL = ["shop_owner", "shop_cashier"], REP = ["field_rep", "distributor_admin"], READ = ["distributor_admin", "shop_owner", "funder"];
const pub = null;

// ---------- Telegram bot (starts only when a bot token is present) ----------
// Put the token from @BotFather in data/telegram-token.txt (or the TELEGRAM_BOT_TOKEN variable). Without it the app works as before.
let TG_NAME = process.env.TELEGRAM_BOT_NAME || "ConsignOnFiber_Bot";
const tgToken = (process.env.TELEGRAM_BOT_TOKEN || (() => { try { return fs.readFileSync(file("telegram-token.txt"), "utf8"); } catch { return ""; } })()).trim();
const userName = (u) => u.label.match(/\(([^)]+)\)/)?.[1] || u.label;
const plain = (s) => String(s).replace(/\s*\[Mock identity\]/g, "");
const ledgerLabel = (L) => `${plain(SHOPS[L.shop].name)} with ${plain(DISTS[L.dist].name)}`;
const waitingOn = (o, user) => ["WAITING_SHOP", "WAITING_DISTRIBUTOR"].includes(o.status) && mine(user).some((L) => L.id === o.ledger)
  && ((o.status === "WAITING_SHOP" && user.role === "shop_owner") || (o.status === "WAITING_DISTRIBUTOR" && user.role === "distributor_admin"));
function opText(o) {
  const L = ledgers[o.ledger], f = o.fields || {};
  if (o.type === "RESTOCK") return { title: "Delivery waiting for your signature", body: `${f.qty} × ${CATALOG[f.sku]?.name || f.sku} (${f.wholesale_value} tu) for ${ledgerLabel(L)}.` };
  if (o.type === "COUNT") return { title: "Stock count waiting for your signature", body: `A shelf count for ${ledgerLabel(L)} needs both signatures.` };
  return { title: "Return waiting for your signature", body: `A stock return for ${ledgerLabel(L)} needs both signatures.` };
}
function describeEvent(L, e) {
  const p = e.payload, name = CATALOG[p.sku]?.name || p.sku, where = ledgerLabel(L);
  if (e.event_type === "SALE") return { title: "Sale paid over Fiber", body: `${p.qty} × ${name}: ${p.wholesale_amount} tu went to ${plain(DISTS[L.dist].name)}. Shop margin ${p.shop_margin} tu.` };
  if (e.event_type === "RESTOCK") return { title: "Delivery confirmed", body: `${p.qty} × ${name} (${p.wholesale_value} tu) is on the shelf. ${where}.` };
  if (e.event_type === "VARIANCE" && !p.tolerated) return { title: "Count found missing stock", body: `${p.missing_units} × ${name} missing (${p.value_at_wholesale} tu). ${where}. Restocking pauses until it is settled.` };
  if (e.event_type === "VARIANCE_SETTLED") return { title: "Missing stock settled", body: `${p.settled_units} units paid for. ${where}.` };
  return null;
}
const tgApi = {
  userById: (id) => { const u = USERS.find((x) => x.id === id); return u ? { ...u, name: userName(u) } : null; },
  ledgersOf: async (user) => mine(user).map((L) => {
    const { d, sc } = ctxOf(L);
    return { label: ledgerLabel(L), exposure: d.exposure, limit: sc.limit, tier: sc.tier, score: sc.total,
      stock: Object.entries(CATALOG).filter(([k]) => d.sku[k].delivered > 0).map(([k, c]) => ({ name: c.name, on_shelf: d.sku[k].on_shelf - d.sku[k].open })) };
  }),
  pendingFor: async (user) => Object.values(ops).filter((o) => waitingOn(o, user)).map((o) => ({ id: o.id, ...opText(o) })),
  ack: (user, id) => routes["POST /api/ops/ack"].fn({ user, L: null, q: {}, body: { id } }),
  reject: (user, id) => { if (![...OWNER, ...ADMIN].includes(user.role)) throw httpErr(403, "Your role cannot reject this."); return routes["POST /api/ops/reject"].fn({ user, L: null, q: {}, body: { id } }); },
  // Called every few seconds. Walks the logs and waiting items past the saved position and returns what people should hear about.
  scan(cursor) {
    cursor.len ||= {}; cursor.ops ||= {};
    const first = !cursor.init, out = [];
    const people = (L, roles) => USERS.filter((u) => roles.includes(u.role) && ((u.role === "distributor_admin" && u.dist === L.dist) || (u.role !== "distributor_admin" && u.shop === L.shop))).map((u) => u.id);
    for (const L of allLedgers()) {
      for (let i = cursor.len[L.id] ?? (first ? L.log.length : 0); i < L.log.length; i++) {
        const e = L.log[i]; if (e.payload.is_mock) continue;
        const ev = describeEvent(L, e); if (ev) out.push({ ...ev, recipients: people(L, ["distributor_admin", "shop_owner", "shop_cashier"]) });
      }
      cursor.len[L.id] = L.log.length;
    }
    for (const o of Object.values(ops)) {
      if (cursor.ops[o.id]) continue;
      cursor.ops[o.id] = 1;
      if (first || !["WAITING_SHOP", "WAITING_DISTRIBUTOR"].includes(o.status) || !ledgers[o.ledger]) continue;
      out.push({ ...opText(o), op_id: o.id, recipients: people(ledgers[o.ledger], [o.status === "WAITING_SHOP" ? "shop_owner" : "distributor_admin"]) });
    }
    cursor.init = true;
    return out;
  },
};
const makeBot = (token, name) => createBot({ dataDir: DATA, token, botName: name, apiBase: process.env.TELEGRAM_API_BASE || undefined, api: tgApi, log: (...a) => console.log(...a) });
let bot = tgToken ? makeBot(tgToken, TG_NAME) : null;

const routes = {
  "POST /api/login": R(pub, async ({ body }) => {
    const want = String(body.id || "").trim().toLowerCase();
    const u = USERS.find((x) => x.id.toLowerCase() === want && pwMatches(x, body.pw));
    if (!u) throw httpErr(401, "Wrong username or password.");
    return startSession(u);
  }),
  "POST /api/signup/distributor": R(pub, async ({ body }) => locked(async () => {
    const business = cleanText(body.business), { username, pw } = checkAccount(body);
    if (business.length < 2) throw httpErr(400, "Enter your business name (at least 2 letters).");
    if (Object.keys(ACC.dists).length >= 40) throw httpErr(503, "This demo has reached its sign-up limit. Use the demo roles instead.");
    const id = newId("D", DISTS);
    DISTS[id] = ACC.dists[id] = { id, name: business };
    ensureKeys(`dist:${id}`); wireDist(id);
    const u = { id: username, role: "distributor_admin", dist: id, label: `Distributor admin (${business})`, pwh: hashPw(pw) };
    USERS.push(u); ACC.users.push(u); saveAccounts(); saveAll();
    return startSession(u);
  })),
  "POST /api/signup/shop": R(pub, async ({ body }) => locked(async () => {
    const name = cleanText(body.shop), { username, pw } = checkAccount(body), code = String(body.code || "").trim().toUpperCase();
    if (name.length < 2) throw httpErr(400, "Enter your shop name (at least 2 letters).");
    if (!ACC.dists[code]) throw httpErr(404, "No distributor has that invite code. Ask your distributor for theirs.");
    if (Object.keys(ACC.shops).length >= 200) throw httpErr(503, "This demo has reached its sign-up limit. Use the demo roles instead.");
    const id = newId("S", SHOPS);
    SHOPS[id] = ACC.shops[id] = { id, name };
    ensureKeys(`shop:${id}`); openLedger(lid(code, id), true);
    const u = { id: username, role: "shop_owner", shop: id, label: `Shop owner (${name})`, pwh: hashPw(pw) };
    USERS.push(u); ACC.users.push(u); saveAccounts(); saveAll();
    return startSession(u);
  })),
  "GET /api/demo-users": R(pub, async () => ({ password: DEMO_PW, users: USERS.filter((u) => u.demo).map(({ id, role, label }) => ({ id, role, label })) })),
  "GET /api/me": R(["*"], async ({ user }) => ({ user: { id: user.id, role: user.role, label: user.label, dist: user.dist, shop: user.shop },
    ledgers: mine(user).map((L) => ({ id: L.id, dist: DISTS[L.dist].name, shop: SHOPS[L.shop].name, tier: score(derive(L.log)).tier })) })),
  "GET /api/state": R(["*"], async ({ user, L }) => state(scopeLedger(user, L), user)),
  "GET /api/log": R(pub, async ({ L }) => { if (!L) throw httpErr(404, "Unknown ledger."); return { ledger: L.id, log: L.log, chain: verifyChain(L.log) }; }),
  "GET /api/ledgers": R(pub, async ({ user }) => ({ ledgers: allLedgers().filter((L) => !(ACC.dists[L.dist] || ACC.shops[L.shop]) || (user && mine(user).includes(L))).map((L) => ({ id: L.id, dist: DISTS[L.dist].name, shop: SHOPS[L.shop].name, entries: L.log.length })) })),
  "GET /api/peer": R(pub, async ({ q }) => { const dist = q.d === "B" ? "B" : "A"; return { address: SVC_PEERS[dist] || null, pubkey: (await rpc(dist, "node_info", {})).pubkey, dist }; }),
  "POST /api/faucet": R(pub, async ({ body }) => {
    if (!/^ckt1[a-z0-9]{40,200}$/.test(String(body.address || ""))) throw httpErr(400, "Bad address.");
    const r = await fetch("https://faucet-api.nervos.org/claim_events", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ claim_event: { address_hash: body.address, amount: "10000" } }) });
    if (!r.ok) throw httpErr(502, `Faucet said ${r.status}. Try again in a minute.`);
    return { ok: true };
  }),
  "GET /api/setup": R(pub, async () => setupStatus()),
  "POST /api/setup/telegram": R(pub, async ({ body }) => {
    if (!INSTALL) throw httpErr(403, "Setup runs only on an installed copy.");
    if (bot) throw httpErr(409, "A Telegram bot is already connected. To change it, delete telegram-token.txt in the data folder and restart.");
    const token = String(body.token || "").trim();
    if (!/^\d{6,12}:[\w-]{30,60}$/.test(token)) throw httpErr(400, "That does not look like a bot token. It looks like 123456789:AAH... and comes from @BotFather.");
    let j; try { j = await (await fetch(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(10000) })).json(); } catch { throw httpErr(503, "Could not reach Telegram. Check the internet and try again."); }
    if (!j.ok) throw httpErr(400, "Telegram did not accept that token. Copy it again from @BotFather.");
    fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(file("telegram-token.txt"), token + "\n");
    TG_NAME = j.result.username; bot = makeBot(token, TG_NAME); bot.start();
    return { ok: true, bot: TG_NAME };
  }),
  "POST /api/setup/fund": R(pub, async ({ body }) => {
    if (!INSTALL) throw httpErr(403, "Setup runs only on an installed copy.");
    const st = await setupStatus(), address = { till: st.till?.address, dist: st.dist?.address, anchor: st.anchor?.address }[body.who];
    if (!address) throw httpErr(400, "That wallet is not ready yet. Wait a few seconds and try again.");
    await claimFaucet(address); return { ok: true };
  }),
  "POST /api/setup/channel": R(pub, async () => {
    if (!INSTALL) throw httpErr(403, "Setup runs only on an installed copy.");
    const st = await setupStatus();
    if (!st.dist || !st.till) throw httpErr(503, "The Fiber nodes are still starting. Try again in a few seconds.");
    if (st.channel.ready || st.channel.pending) throw httpErr(409, "A channel is already open or opening.");
    if ((st.till.ckb ?? 0) < st.min_channel_ckb) throw httpErr(409, `The till wallet needs at least ${st.min_channel_ckb} CKB first. Use "Get test CKB".`);
    try { await rpc("shop", "connect_peer", { address: `/ip4/127.0.0.1/tcp/${process.env.DIST_P2P_PORT || 8248}/p2p/${peerIdOf(st.dist.pubkey)}` }); } catch { /* may already be connected */ }
    let r, last;
    for (let i = 0; i < 8 && !r; i++) { // the two nodes need a moment after connecting before they have swapped features
      try { r = await rpc("shop", "open_channel", { pubkey: st.dist.pubkey, funding_amount: "0xBA43B7400", public: false }); }
      catch (e) { last = e; await new Promise((ok) => setTimeout(ok, 1500)); }
    }
    if (!r) throw httpErr(503, `The nodes could not connect yet (${String(last?.message || last).slice(0, 90)}). Try again in a few seconds.`);
    return { opened: r.temporary_channel_id };
  }),
  "GET /api/telegram": R(["*"], async ({ user }) => ({ enabled: !!bot, bot: TG_NAME, linked: bot ? bot.isLinked(user.id) : false })),
  "POST /api/telegram/code": R(["*"], async ({ user }) => { if (!bot) throw httpErr(503, "The Telegram bot is not set up on this server."); return bot.makeCode(user.id); }),
  "POST /api/telegram/unlink": R(["*"], async ({ user }) => { bot?.unlink(user.id); return { ok: true }; }),
  // till
  "POST /api/invoice": R(TILL, async ({ user, L, body }) => {
    if (body.kind === "settle" && user.role !== "shop_owner") throw httpErr(403, "Only the shop owner can pay for missing stock.");
    return makeInvoice(scopeLedger(user, L), body);
  }),
  "POST /api/confirm": R(TILL, async ({ user, L, body }) => { scopeLedger(user, L); return confirmPayment(body.payment_hash); }),
  "POST /api/demo-sale": R(TILL, async ({ user, L, body }) => {
    if (body.kind === "settle" && user.role !== "shop_owner") throw httpErr(403, "Only the shop owner can pay for missing stock.");
    return demoPay(scopeLedger(user, L), body);
  }),
  "GET /api/liquidity": R([...OWNER, ...ADMIN], async ({ user, L }) => liquidity(scopeLedger(user, L))),
  "POST /api/liquidity/rotate": R(OWNER, async ({ user, L }) => {
    L = scopeLedger(user, L);
    const pubkey = (await rpc(L.dist, "node_info", {})).pubkey;
    const r = await rpc("shop", "open_channel", { pubkey, funding_amount: "0xBA43B7400", public: false });
    return { opened: r.temporary_channel_id, note: "A second 500 CKB channel is opening. Payments keep using the old one until it is ready; then close the drained one cooperatively." };
  }),
  // two-signature operations
  "POST /api/restock": R(ADMIN, async ({ user, L, body }) => { const op = proposeRestock(scopeLedger(user, L), user, body); return { op }; }),
  "POST /api/count": R(REP, async ({ user, L, body }) => ({ op: proposeCount(scopeLedger(user, L), user, body) })),
  "POST /api/return": R(OWNER, async ({ user, L, body }) => ({ op: proposeReturn(scopeLedger(user, L), user, body) })),
  "POST /api/ops/ack": R([...OWNER, ...ADMIN], (ctx) => locked(async () => {
    const { user, body } = ctx, op = ops[body.id];
    if (!op || op.status === "DONE") throw httpErr(404, "No such waiting item.");
    const L = scopeLedger(user, ledgers[op.ledger]);
    if (op.status === "WAITING_SHOP" && user.role !== "shop_owner") throw httpErr(403, "The shop owner has to co-sign this.");
    if (op.status === "WAITING_DISTRIBUTOR" && user.role !== "distributor_admin") throw httpErr(403, "The distributor has to co-sign this.");
    const digest = digestOf(op.type === "COUNT" ? "STOCK_COUNT" : op.type, op.fields);
    if (op.status === "WAITING_SHOP") op.sigs.shop = sign(`shop:${L.shop}`, digest); else op.sigs.distributor = sign(`dist:${L.dist}`, digest);
    return { entries: applyOp(L, op) };
  })),
  "POST /api/ops/reject": R([...OWNER, ...ADMIN], (ctx) => locked(async () => {
    const op = ops[ctx.body.id]; if (!op || op.status === "DONE") throw httpErr(404, "No such waiting item.");
    scopeLedger(ctx.user, ledgers[op.ledger]); op.status = "REJECTED"; saveAll(); return { ok: true };
  })),
  "POST /api/ops/finalize": R(ADMIN, (ctx) => locked(async () => {
    const op = ops[ctx.body.id]; if (!op || op.status !== "WAITING_SHOP" || op.type === "RETURN") throw httpErr(404, "Nothing to finalize.");
    const L = scopeLedger(ctx.user, ledgers[op.ledger]);
    if (Date.now() - op.created < ACK_TIMEOUT_MS) throw httpErr(409, `The shop still has ${Math.ceil((ACK_TIMEOUT_MS - (Date.now() - op.created)) / 1000)} s to co-sign.`);
    return { entries: applyOp(L, op, { unsignedByShop: true }) };
  })),
  // demo controls (distributor admin only)
  "POST /api/settings": R(ADMIN, (ctx) => locked(async () => {
    const L = scopeLedger(ctx.user, ctx.L), f = ctx.body.funder_pct, t = ctx.body.tolerance_pct;
    if (!Number.isInteger(f) || f < 0 || f > 90) throw httpErr(400, "Funder share must be a whole number from 0 to 90.");
    if (!Number.isInteger(t) || t < 0 || t > 10) throw httpErr(400, "Spoilage tolerance must be a whole number from 0 to 10.");
    const cur = derive(L.log).settings;
    if (cur.funder_pct === f && cur.tolerance_pct === t) throw httpErr(409, "Those are already the current settings.");
    const fields = { funder_pct: f, tolerance_pct: t, previous: cur, applies_to: "future sales, restocks and counts only", set_by: ctx.user.id };
    const e = append(L.log, "SETTINGS", withSigs("SETTINGS", fields, { distributor: sign(`dist:${L.dist}`, digestOf("SETTINGS", fields)), shop: null }));
    persistLedger(L); saveAll(); return { event: e };
  })),
  "POST /api/sim/shrink": R(ADMIN, async ({ user, L, body }) => {
    L = scopeLedger(user, L); const d = derive(L.log);
    if (!CATALOG[body.sku]) throw httpErr(400, "Unknown item.");
    const room = physicalShelf(L, d, body.sku);
    if (room < 1) throw httpErr(400, "Nothing left on the shelf to lose.");
    const n = Math.min(Math.max(1, Number(body.qty) || 1), room);
    L.sim.lost[body.sku] = (L.sim.lost[body.sku] || 0) + n; persistLedger(L);
    return { simulated_lost: n };
  }),
  "POST /api/catalog": R(ADMIN, (ctx) => locked(async () => {
    const b = ctx.body, name = String(b.name || "").trim().slice(0, 40), wholesale = b.wholesale, retail = b.retail;
    if (name.length < 2) throw httpErr(400, "Give the product a name of at least 2 characters.");
    if (!Number.isInteger(wholesale) || wholesale < 1 || wholesale > 100000) throw httpErr(400, "Wholesale price must be a whole number of at least 1 tu.");
    if (!Number.isInteger(retail) || retail <= wholesale || retail > 1000000) throw httpErr(400, "Retail price must be a whole number above the wholesale price, or the shop earns no margin.");
    const category = CATEGORIES[b.category] ? b.category : "other";
    const sku = name.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28);
    if (!sku) throw httpErr(400, "Use letters or numbers in the name.");
    if (CATALOG[sku]) throw httpErr(409, "A product with that name already exists.");
    let barcode = String(b.barcode || "").trim();
    if (barcode && !/^\d{6,14}$/.test(barcode)) throw httpErr(400, "A barcode is 6 to 14 digits, or leave it empty.");
    if (!barcode) barcode = String(6001234500000 + 100 + Object.keys(CATALOG).length * 7 + 3);
    if (Object.values(CATALOG).some((c) => c.barcode === barcode)) throw httpErr(409, "That barcode is already used by another product.");
    CATALOG[sku] = { name, retail, wholesale, barcode, category, icon: CATEGORIES[category], custom: true };
    save("catalog.json", Object.fromEntries(Object.entries(CATALOG).filter(([, c]) => c.custom)));
    return { sku, product: CATALOG[sku] };
  })),
  "GET /api/sim/shelf": R(REP, async ({ user, L }) => { L = scopeLedger(user, L); const d = derive(L.log); return { note: "Simulated: what is physically on the shelf. Only used by the demo.", shelf: Object.fromEntries(Object.keys(CATALOG).map((k) => [k, physicalShelf(L, d, k)])) }; }),
  "POST /api/sim/reset": R(ADMIN, async () => {
    if (process.env.ALLOW_RESET !== "1") throw httpErr(403, "Reset disabled. Start with ALLOW_RESET=1.");
    for (const id of Object.keys(ledgers)) delete ledgers[id];
    for (const f of fs.readdirSync(path.join(DATA, "ledgers"))) fs.unlinkSync(path.join(DATA, "ledgers", f));
    for (const k of Object.keys(CATALOG)) if (CATALOG[k].custom) delete CATALOG[k]; save("catalog.json", {});
    for (const id of Object.keys(ACC.dists)) { delete DISTS[id]; delete NODES[id]; delete SVC_PEERS[id]; delete keys[`dist:${id}`]; }
    for (const id of Object.keys(ACC.shops)) { delete SHOPS[id]; delete keys[`shop:${id}`]; }
    for (const u of ACC.users) USERS.splice(USERS.indexOf(u), 1);
    ACC = { dists: {}, shops: {}, users: [] }; saveAccounts(); save("keys.json", keys);
    pending = {}; ops = {}; outbox = {}; reconcile = []; registry = { passports: {}, challenges: {}, accepted: {} }; anchors = [];
    if (!INSTALL) { openLedger(lid("A", "shop1"), true); openLedger(lid("A", "shop2"), true); } saveAll(); return { ok: true };
  }),
  // passports and the exposure registry
  "GET /api/passport": R([...OWNER, ...ADMIN], async ({ user, L, q }) => signPassport(scopeLedger(user, L), q.nonce || null)),
  "POST /api/challenge": R(ADMIN, async ({ user }) => {
    const nonce = crypto.randomBytes(12).toString("hex");
    (registry.challenges[user.dist] ||= {})[nonce] = { expires: Date.now() + 15 * 60_000, used: false }; saveAll();
    return { nonce, valid_minutes: 15 };
  }),
  "POST /api/passport/accept": R(ADMIN, async ({ user, body }) => acceptPassport(user, body.passport, body.nonce)),
  "POST /api/passport/revoke": R(ADMIN, async ({ user, L }) => { L = scopeLedger(user, L); (registry.passports[L.id] ||= { seq: 0 }).revoked = true; saveAll(); return { ok: true }; }),
  "GET /api/passport/status": R(pub, async ({ q }) => passportStatus(q.l, q.seq)),
  "GET /api/exposure": R(["*"], async ({ user, q }) => {
    const shop = user.role === "shop_owner" || user.role === "shop_cashier" ? user.shop : q.shop;
    if (!SHOPS[shop]) throw httpErr(400, "Unknown shop.");
    const rows = allLedgers().filter((L) => L.shop === shop).map((L) => ({ distributor: DISTS[L.dist].name, dist: L.dist, open_unpaid_tu: derive(L.log).exposure, limit_tu: score(derive(L.log)).limit }));
    const total = rows.reduce((a, r) => a + r.open_unpaid_tu, 0);
    return { shop: SHOPS[shop].name, rows, total_open_unpaid_tu: total, note: "Restocking checks this total, so one shop cannot draw its limit from every distributor at once." };
  }),
  "POST /api/onboard": R(ADMIN, async ({ user, body }) => { if (!SHOPS[body.shop]) throw httpErr(400, "Unknown shop."); const L = openLedger(lid(user.dist, body.shop), true); return { ledger: L.id }; }),
  // integrity
  "GET /api/invariants/report": R(["*"], async () => load("invariant-report.json", null)),
  "GET /api/invariants": R(["*"], async ({ user, L }) => { L = scopeLedger(user, L); const r = invariants(L.log); return { ok: r.ok, checks: r.checks, journal: r.journal.balances }; }),
  "POST /api/anchor": R(ADMIN, async ({ user, L }) => anchorLedger(scopeLedger(user, L))),
  "GET /api/anchors": R(pub, async ({ q }) => ({ anchors: anchors.filter((a) => !q.l || a.ledger === q.l), address: await anchorKit.address() })),
  "GET /api/anchor/check": R(pub, async ({ q }) => { if (!/^0x[0-9a-f]{64}$/.test(q.tx || "")) throw httpErr(400, "Bad tx hash."); return anchorKit.check(q.tx); }),
  // funder and statements
  "GET /api/portfolio": R(["funder", ...ADMIN], async ({ user }) => ({
    asset: ASSET.symbol,
    ledgers: mine(user).map((L) => { const { d, sc, other } = ctxOf(L); return { ledger: L.id, dist: DISTS[L.dist].name, shop: SHOPS[L.shop].name, tier: sc.tier, score: sc.total, limit: sc.limit, exposure: d.exposure, open_variance: d.openVariance, owed_tu: d.owed.reduce((a, o) => a + o.amount, 0), paid_payouts: d.funderPaidCount, chain_ok: verifyChain(L.log).ok, invariants_ok: invariants(L.log, d).ok }; }),
    outbox: Object.entries(outbox).filter(([, o]) => mine(user).some((L) => L.id === o.ledger)).map(([h, o]) => ({ sale_payment_hash: h, ...o })),
  })),
  "GET /api/statement.csv": R(["*"], async ({ user, L }) => {
    L = scopeLedger(user, L);
    const rows = [["index", "time", "event", "sku", "qty", "wholesale_tu", "funder_tu", "payment_hash", "mock", "entry_hash"]];
    for (const e of L.log) { const p = e.payload; rows.push([e.index, e.timestamp, e.event_type, p.sku ?? "", p.qty ?? p.settled_units ?? p.missing_units ?? "", p.wholesale_amount ?? p.wholesale_value ?? p.value_at_wholesale ?? p.amount ?? "", p.funder_repayment ?? "", p.fiber_payment_hash ?? p.sale_payment_hash ?? "", p.is_mock ? "mock" : "", e.hash]); }
    return { __csv: rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n") };
  }),
};

const vite = await createVite({ root: path.join(ROOT, "web"), configFile: path.join(ROOT, "vite.config.js"), server: { middlewareMode: true }, appType: "mpa" });

http.createServer(async (req, res) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  const url = new URL(req.url, "http://x");
  const key = `${req.method} ${url.pathname}`, h = routes[key];
  if (!h) return vite.middlewares(req, res, () => { res.writeHead(404); res.end("Not found"); });
  try {
    const user = userFrom(req);
    if (h.roles) {
      if (!user) throw httpErr(401, "Sign in first (top of the page).");
      if (!h.roles.includes("*") && !h.roles.includes(user.role)) throw httpErr(403, `Your role (${user.role.replace("_", " ")}) cannot do this.`);
    }
    const q = Object.fromEntries(url.searchParams);
    const L = q.l ? ledgers[q.l] : (user ? defaultLedger(user) : ledgers[lid("A", "shop1")]);
    const body = req.method === "POST" ? await readJson(req) : {};
    const out = await h.fn({ user, L, q, body });
    if (out && out.__csv !== undefined) { res.writeHead(200, { "content-type": "text/csv", "content-disposition": `attachment; filename="consign-${q.l || "statement"}.csv"` }); return res.end(out.__csv); }
    send(res, 200, out);
  } catch (e) { send(res, e.status || 500, { error: String(e.message || e) }); }
}).listen(PORT, HOST, () => console.log(`Consign on http://127.0.0.1:${PORT}`));
function defaultLedger(user) { return mine(user)[0] || ledgers[lid("A", "shop1")]; }
setTimeout(() => kickPayouts().catch(() => {}), 3000);
bot?.start();

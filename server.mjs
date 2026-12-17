// Consign server: the distributor's side. It owns the log, creates Fiber invoices on the
// distributor's node, checks that they were really paid, and serves the pages.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createServer as createVite } from "vite";
import {
  CATALOG, UNIT_SHANNONS, append, verifyChain, derive, score, restockCheck, split, TIERS, FUNDER_SHARE,
} from "./ledger.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, "data");
fs.mkdirSync(DATA, { recursive: true });
const PORT = Number(process.env.PORT || 5173);
const RPC = process.env.FIBER_RPC || "http://127.0.0.1:8247"; // the distributor's Fiber node
const ADMIN_PW = process.env.CONSIGN_ADMIN_PW || "consign-demo"; // public on purpose: this is a testnet demo
const DEMO_SHOP_RPC = process.env.DEMO_SHOP_RPC || "http://127.0.0.1:8257"; // server-side demo shop node
const SVC_PEER = process.env.SVC_PEER || "/ip4/127.0.0.1/tcp/8249/ws/p2p/Qma5W124jaYsM7aEv315UnpjjEtSeppnKcdj18FuVELBuc";

// ---------- storage ----------
const file = (n) => path.join(DATA, n);
const load = (n, fallback) => { try { return JSON.parse(fs.readFileSync(file(n), "utf8")); } catch { return fallback; } };
const save = (n, v) => fs.writeFileSync(file(n), JSON.stringify(v, null, 2));
let log = load("log.json", null);
let sim = load("sim.json", { lost: {} }); // simulation only: off-book sales the system cannot see
let pending = load("pending.json", {}); // invoices we created, by payment hash

const MOCK_HASH = "MOCK-SEED-HISTORY";
function seed() {
  const l = [];
  const t0 = Date.parse("2026-11-20T09:00:00Z");
  let step = 0;
  const ts = () => new Date(t0 + step++ * 86_400_000 / 4).toISOString();
  const restock = { "WATER-500ML": 40, "BISCUIT-PACK": 30, "SOAP-BAR": 12 };
  for (const [sku, qty] of Object.entries(restock))
    append(l, "RESTOCK", { sku, qty, wholesale_value: qty * CATALOG[sku].wholesale, is_mock: true, note: "[Mock: Seed History]" }, ts());
  for (let cycle = 0; cycle < 3; cycle++) {
    for (const [sku, qty] of [["WATER-500ML", 10], ["BISCUIT-PACK", 8], ["SOAP-BAR", 3]]) {
      const c = CATALOG[sku];
      append(l, "SALE", saleBody(sku, qty, MOCK_HASH, true), ts());
    }
    append(l, "STOCK_COUNT", { sku: "ALL", counted: "all items", variance_units: 0, is_mock: true, note: "[Mock: Seed History]" }, ts());
  }
  return l;
}
function saleBody(sku, qty, hash, isMock) {
  const c = CATALOG[sku];
  const wholesale = qty * c.wholesale;
  return {
    sku, qty, retail_price: c.retail, wholesale_amount: wholesale, shop_margin: qty * (c.retail - c.wholesale),
    ...split(wholesale), fiber_payment_hash: hash, is_simulated_split: true, is_mock: !!isMock,
  };
}
if (!log) { log = seed(); save("log.json", log); }

// ---------- Fiber RPC ----------
let rpcId = 1;
async function rpc(method, params = {}, url = RPC) {
  const r = await fetch(url, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params: [params] }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
const hexToBig = (h) => BigInt(h);

async function channelInfo() {
  try {
    const { channels } = await rpc("list_channels", {});
    const ready = channels.filter((c) => c.state.state_name === "ChannelReady");
    const shopBalance = ready.reduce((a, c) => a + hexToBig(c.remote_balance), 0n);
    return { ok: true, channels: channels.length, ready: ready.length, shop_float_ckb: Number(shopBalance) / 1e8,
      distributor_ckb: Number(ready.reduce((a, c) => a + hexToBig(c.local_balance), 0n)) / 1e8 };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}

// ---------- demo shop: a second Fiber node run on the server so a visitor can try a sale at once ----------
let lastDemo = 0;
async function demoShopInfo() {
  try {
    const { channels } = await rpc("list_channels", {}, DEMO_SHOP_RPC);
    const ready = channels.filter((c) => c.state.state_name === "ChannelReady");
    return { available: ready.length > 0, float_ckb: Number(ready.reduce((a, c) => a + hexToBig(c.local_balance), 0n)) / 1e8 };
  } catch { return { available: false, float_ckb: 0 }; }
}
async function demoPay(body) {
  if (Date.now() - lastDemo < 1500) throw httpErr(429, "One demo payment at a time. Try again in a moment.");
  lastDemo = Date.now();
  const info = await demoShopInfo();
  if (!info.available) throw httpErr(503, "The demo shop's Fiber channel is not ready.");
  const inv = await makeInvoice(body);
  const sent = await rpc("send_payment", { invoice: inv.invoice }, DEMO_SHOP_RPC);
  let status = sent.status;
  for (let i = 0; i < 40 && status !== "Success" && status !== "Failed"; i++) {
    await new Promise((r) => setTimeout(r, 500));
    status = (await rpc("get_payment", { payment_hash: sent.payment_hash }, DEMO_SHOP_RPC)).status;
  }
  if (status !== "Success") throw httpErr(502, `Fiber payment ${status}. Nothing was logged.`);
  const done = await confirmPayment(inv.payment_hash);
  return { ...done, amount_tu: inv.amount_tu, payment_hash: inv.payment_hash };
}

// ---------- keys for the passport ----------
let keys = load("keys.json", null);
if (!keys) {
  keys = {};
  for (const who of ["distributor", "consign"]) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    keys[who] = { pub: publicKey.export({ type: "spki", format: "der" }).toString("hex"),
      priv: privateKey.export({ type: "pkcs8", format: "der" }).toString("hex") };
  }
  save("keys.json", keys);
}
const signWith = (who, text) => crypto.sign(null, Buffer.from(text), crypto.createPrivateKey({
  key: Buffer.from(keys[who].priv, "hex"), format: "der", type: "pkcs8" })).toString("hex");

// ---------- state ----------
function physicalShelf(d, k) { return d.sku[k].on_shelf - d.sku[k].open - (sim.lost[k] || 0); }
async function state() {
  const d = derive(log), sc = score(d);
  const chain = verifyChain(log);
  const items = Object.entries(CATALOG).map(([k, c]) => ({
    sku: k, ...c, ...d.sku[k], expected_on_shelf: d.sku[k].on_shelf - d.sku[k].open,
    physical_on_shelf: physicalShelf(d, k), // simulation view: only a real count reveals this
  }));
  return {
    unit_note: "1 tu (test unit) = 0.01 CKB on Fiber testnet. No real value.",
    items, exposure: d.exposure, score: sc, tiers: TIERS, funder_share: FUNDER_SHARE,
    funder_outstanding: Math.round(d.exposure * FUNDER_SHARE * 100) / 100,
    open_variance: d.openVariance, real_sales: d.realSales, mock_sales: d.mockSales,
    chain, channel: await channelInfo(),
    restock_frozen: d.openVariance > 0,
  };
}

// ---------- actions ----------
function commit() { save("log.json", log); save("sim.json", sim); save("pending.json", pending); }

async function makeInvoice({ kind, sku, qty }) {
  const c = CATALOG[sku];
  if (!c) throw httpErr(400, "Unknown item.");
  if (!Number.isInteger(qty) || qty < 1 || qty > 50) throw httpErr(400, "Quantity must be a whole number from 1 to 50.");
  const d = derive(log);
  const s = d.sku[sku];
  let units = qty;
  if (kind === "sale") {
    if (qty > s.on_shelf - s.open) throw httpErr(400, `Only ${s.on_shelf - s.open} unit(s) of ${c.name} are on the shelf.`);
  } else if (kind === "settle") {
    if (s.open < 1) throw httpErr(400, "No missing stock to settle for this item.");
    units = s.open;
  } else throw httpErr(400, "Unknown kind.");
  const amountTu = units * c.wholesale;
  const preimage = "0x" + crypto.randomBytes(32).toString("hex");
  const inv = await rpc("new_invoice", {
    amount: "0x" + (BigInt(amountTu) * UNIT_SHANNONS).toString(16), currency: "Fibt",
    description: `consign ${kind} ${sku} x${units}`, payment_preimage: preimage, expiry: "0xe10",
  });
  const hash = inv.invoice.data.payment_hash;
  pending[hash] = { kind, sku, qty: units, amountTu, created: Date.now(), done: false };
  commit();
  return { invoice: inv.invoice_address, payment_hash: hash, amount_tu: amountTu, units };
}

async function confirmPayment(hash) {
  const p = pending[hash];
  if (!p) throw httpErr(404, "Unknown invoice.");
  if (p.done) return { already: true, event: log.find((e) => e.payload.fiber_payment_hash === hash) };
  const inv = await rpc("get_invoice", { payment_hash: hash });
  if (inv.status !== "Paid") throw httpErr(402, `Invoice is ${inv.status}, not Paid. No log entry written.`);
  p.done = true;
  let e;
  if (p.kind === "sale") e = append(log, "SALE", saleBody(p.sku, p.qty, hash, false));
  else e = append(log, "VARIANCE_SETTLED", { sku: p.sku, settled_units: p.qty, wholesale_amount: p.amountTu, fiber_payment_hash: hash });
  commit();
  return { event: e };
}

function restock({ sku, qty }) {
  const d = derive(log), sc = score(d);
  const chk = restockCheck(d, sc, sku, qty);
  if (!chk.ok) throw httpErr(409, chk.reason);
  const e = append(log, "RESTOCK", { sku, qty, wholesale_value: chk.order, funder_advance: Math.round(chk.order * FUNDER_SHARE * 100) / 100, is_simulated_split: true });
  commit();
  return { event: e };
}

function stockCount({ physical }) {
  const d = derive(log);
  const results = [];
  for (const k of Object.keys(CATALOG)) {
    const expected = d.sku[k].on_shelf - d.sku[k].open;
    const counted = physical ? physicalShelf(d, k) : null;
    if (counted === null) continue;
    const missing = Math.max(0, expected - counted);
    results.push({ sku: k, expected, counted, missing });
  }
  const totalMissing = results.reduce((a, r) => a + r.missing, 0);
  const entries = [append(log, "STOCK_COUNT", { sku: "ALL", counted: results.map((r) => ({ sku: r.sku, expected: r.expected, counted: r.counted })), variance_units: totalMissing })];
  for (const r of results.filter((r) => r.missing > 0))
    entries.push(append(log, "VARIANCE", { sku: r.sku, expected: r.expected, counted: r.counted, missing_units: r.missing, value_at_wholesale: r.missing * CATALOG[r.sku].wholesale }));
  commit();
  return { entries, totalMissing };
}

function passport() {
  const d = derive(log), sc = score(d), chain = verifyChain(log);
  const body = {
    version: 1,
    subject: "Demo shop [Mock identity]",
    issued_by: "Demo distributor [Mock identity]",
    issued_at: new Date().toISOString(),
    score: sc.total, tier: sc.tier, limit_tu: sc.limit, tier_capped_by_open_variance: sc.capped,
    parts: sc.parts.map((p) => ({ name: p.name, weight: p.weight, points: p.points })),
    chain: { length: chain.length, head: chain.head },
    fiber_payment_hashes: d.realHashes,
    real_sale_entries: d.realSales, mock_sale_entries: d.mockSales,
    caveats: [
      "A payment hash shows a Fiber payment was made to the distributor's node. It does not prove the goods or that the two parties are independent.",
      "A new funder should start this shop at the lowest tier. This passport shortens the climb, it does not skip it.",
      "Entries marked mock are staged seed history, not real trade.",
    ],
  };
  const text = JSON.stringify(body);
  return { body, signatures: {
    distributor: { public_key: keys.distributor.pub, signature: signWith("distributor", text) },
    consign: { public_key: keys.consign.pub, signature: signWith("consign", text) },
  } };
}

// ---------- http ----------
function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }
const readJson = (req) => new Promise((res, rej) => {
  let b = ""; req.on("data", (c) => { b += c; if (b.length > 1e5) rej(httpErr(413, "Too large")); });
  req.on("end", () => { try { res(b ? JSON.parse(b) : {}); } catch { rej(httpErr(400, "Bad JSON")); } });
});
const send = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };

const ADMIN_ONLY = new Set(["POST /api/restock", "POST /api/count", "POST /api/sim/shrink", "POST /api/sim/reset"]);
const routes = {
  "POST /api/auth-check": async () => ({ ok: true }),
  "GET /api/demo-shop": async () => demoShopInfo(),
  "POST /api/demo-sale": async (b) => demoPay(b),
  "GET /api/state": async () => state(),
  "GET /api/log": async () => ({ log, chain: verifyChain(log) }),
  "GET /api/peer": async () => ({ address: SVC_PEER, pubkey: (await rpc("node_info", {})).pubkey }),
  "POST /api/faucet": async (b) => {
    if (!/^ckt1[a-z0-9]{40,200}$/.test(String(b.address || ""))) throw httpErr(400, "Bad address.");
    const r = await fetch("https://faucet-api.nervos.org/claim_events", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ claim_event: { address_hash: b.address, amount: "10000" } }) });
    if (!r.ok) throw httpErr(502, `Faucet said ${r.status}. Try again in a minute.`);
    return { ok: true };
  },
  "GET /api/passport": async () => passport(),
  "POST /api/invoice": async (b) => makeInvoice(b),
  "POST /api/confirm": async (b) => confirmPayment(b.payment_hash),
  "POST /api/restock": async (b) => restock(b),
  "POST /api/count": async (b) => stockCount(b),
  "POST /api/sim/shrink": async (b) => {
    const d = derive(log);
    if (!CATALOG[b.sku]) throw httpErr(400, "Unknown item.");
    const room = physicalShelf(d, b.sku);
    const n = Math.min(Math.max(1, Number(b.qty) || 1), room);
    if (room < 1) throw httpErr(400, "Nothing left on the shelf to lose.");
    sim.lost[b.sku] = (sim.lost[b.sku] || 0) + n; commit();
    return { simulated_lost: n };
  },
  "POST /api/sim/reset": async () => { if (process.env.ALLOW_RESET === "1") { log = seed(); sim = { lost: {} }; pending = {}; commit(); return { ok: true }; } throw httpErr(403, "Reset disabled. Start with ALLOW_RESET=1."); },
};

const vite = await createVite({ root: path.join(ROOT, "web"), configFile: path.join(ROOT, "vite.config.js"), server: { middlewareMode: true }, appType: "mpa" });

http.createServer(async (req, res) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  const url = new URL(req.url, "http://x");
  const key = `${req.method} ${url.pathname}`;
  const h = routes[key];
  if (h) {
    try {
      if ((ADMIN_ONLY.has(key) || key === "POST /api/auth-check") && req.headers["x-admin-key"] !== ADMIN_PW)
        throw httpErr(401, "Distributor password needed. Unlock distributor actions on the dashboard."); send(res, 200, await h(req.method === "POST" ? await readJson(req) : {})); }
    catch (e) { send(res, e.status || 500, { error: String(e.message || e) }); }
    return;
  }
  vite.middlewares(req, res, () => { res.writeHead(404); res.end("Not found"); });
}).listen(PORT, "127.0.0.1", () => console.log(`Consign on http://127.0.0.1:${PORT}`));

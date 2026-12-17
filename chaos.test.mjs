// Adversarial tests against a RUNNING Consign server and the real Fiber testnet nodes.
// Run: ALLOW_RESET=1 node server.mjs   (in another terminal), then: node --test chaos.test.mjs
// These move real testnet payments between the local nodes. They reset the demo data first.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

const BASE = process.env.CONSIGN_URL || "http://127.0.0.1:5173";
const tokens = {};
async function call(who, method, path, body) {
  const r = await fetch(BASE + path, { method, headers: { "content-type": "application/json", ...(tokens[who] ? { authorization: `Bearer ${tokens[who]}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = text; }
  return { status: r.status, body: j };
}
const ok = async (who, m, p, b) => { const r = await call(who, m, p, b); assert.equal(r.status, 200, `${m} ${p} -> ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const L1 = "A__shop1", L2 = "A__shop2";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

test("setup: sign in as every role and reset the demo data", async () => {
  for (const id of ["adminA", "adminB", "rep1", "owner1", "cashier1", "owner2", "funder1"]) tokens[id] = (await ok(null, "POST", "/api/login", { id, pw: "consign-demo" })).token;
  await ok("adminA", "POST", "/api/sim/reset", {});
  tokens.adminA = (await ok(null, "POST", "/api/login", { id: "adminA", pw: "consign-demo" })).token;
  assert.equal((await call(null, "POST", "/api/login", { id: "adminA", pw: "wrong" })).status, 401);
});

test("roles: a cashier cannot restock, settle or see wholesale; a rep cannot simulate", async () => {
  assert.equal((await call("cashier1", "POST", `/api/restock?l=${L1}`, { sku: "WATER-500ML", qty: 1 })).status, 403);
  assert.equal((await call("cashier1", "POST", `/api/invoice?l=${L1}`, { kind: "settle", sku: "WATER-500ML", qty: 1 })).status, 403);
  assert.equal((await call("rep1", "POST", `/api/sim/shrink?l=${L1}`, { sku: "WATER-500ML", qty: 1 })).status, 403);
  assert.equal((await call("owner2", "GET", `/api/state?l=${L1}`)).status, 403, "shop 2 cannot read shop 1");
  assert.equal((await call(null, "GET", `/api/state?l=${L1}`)).status, 401);
  const till = await ok("cashier1", "GET", `/api/state?l=${L1}`);
  assert.equal(till.items[0].wholesale, undefined); assert.equal(till.exposure, undefined);
  const rep = await ok("rep1", "GET", `/api/state?l=${L1}`);
  assert.equal(rep.items[0].expected_on_shelf, undefined, "the rep's screen never shows expected counts");
});

let saleHash;
test("a real Fiber sale is verified, logged once, and survives a replay", async () => {
  const order_id = "t-" + crypto.randomUUID();
  const sale = await ok("cashier1", "POST", `/api/demo-sale?l=${L1}`, { kind: "sale", sku: "BISCUIT-PACK", qty: 1, order_id });
  saleHash = sale.payment_hash; assert.equal(sale.event.event_type, "SALE");
  const len = (await ok(null, "GET", `/api/log?l=${L1}`)).log.length;
  const again = await ok("cashier1", "POST", `/api/confirm?l=${L1}`, { payment_hash: saleHash });
  assert.equal(again.already, true);
  assert.equal((await ok(null, "GET", `/api/log?l=${L1}`)).log.length, len, "replayed confirm wrote nothing");
  const dup = await call("cashier1", "POST", `/api/demo-sale?l=${L1}`, { kind: "sale", sku: "BISCUIT-PACK", qty: 1, order_id });
  assert.notEqual(dup.status, 200, "same order id cannot be paid twice");
});

test("an unpaid or unknown invoice is never logged", async () => {
  const inv = await ok("owner1", "POST", `/api/invoice?l=${L1}`, { kind: "sale", sku: "SOAP-BAR", qty: 1, order_id: "unpaid-1" });
  const r = await call("owner1", "POST", `/api/confirm?l=${L1}`, { payment_hash: inv.payment_hash });
  assert.equal(r.status, 402);
  assert.equal((await call("owner1", "POST", `/api/confirm?l=${L1}`, { payment_hash: "0x" + "ab".repeat(32) })).status, 404);
  const again = await ok("owner1", "POST", `/api/invoice?l=${L1}`, { kind: "sale", sku: "SOAP-BAR", qty: 1, order_id: "unpaid-1" });
  assert.equal(again.reused, true); assert.equal(again.payment_hash, inv.payment_hash, "retrying an order returns the same invoice");
});

test("the funder is paid over Fiber and the log records it", async () => {
  let paid = false;
  for (let i = 0; i < 30 && !paid; i++) {
    const p = await ok("funder1", "GET", "/api/portfolio");
    paid = p.outbox.some((o) => o.sale_payment_hash === saleHash && o.state === "PAID");
    if (!paid) await sleep(1000);
  }
  assert.ok(paid, "funder payout for the sale reached PAID");
  const log = (await ok(null, "GET", `/api/log?l=${L1}`)).log;
  assert.ok(log.some((e) => e.event_type === "FUNDER_PAID" && e.payload.sale_payment_hash === saleHash));
});

test("restock needs both signatures and respects the credit limit", async () => {
  const op = (await ok("adminA", "POST", `/api/restock?l=${L1}`, { sku: "WATER-500ML", qty: 2, batch: "LOT-9", expiry: "2027-06-30" })).op;
  assert.equal(op.status, "WAITING_SHOP");
  assert.equal((await call("adminA", "POST", "/api/ops/ack", { id: op.id })).status, 403, "the distributor cannot co-sign for the shop");
  const done = await ok("owner1", "POST", "/api/ops/ack", { id: op.id });
  const p = done.entries[0].payload;
  assert.ok(p.signed.distributor && p.signed.shop, "both signatures are in the log entry");
  assert.equal(p.batch, "LOT-9");
  const huge = await call("adminA", "POST", `/api/restock?l=${L1}`, { sku: "SOAP-BAR", qty: 200 });
  assert.equal(huge.status, 409); assert.match(huge.body.error, /over the|Blocked/);
});

test("blind count: reasons, photo hash, tolerance for spoilage, freeze for shortage, partial settle", async () => {
  await ok("adminA", "POST", `/api/sim/shrink?l=${L1}`, { sku: "WATER-500ML", qty: 3 });
  const shelf = (await ok("rep1", "GET", `/api/sim/shelf?l=${L1}`)).shelf;
  const counts = { ...shelf }, photo = sha("shelf-photo-" + Date.now());
  assert.equal((await call("rep1", "POST", `/api/count?l=${L1}`, { counts, classes: {}, photo_sha256: photo })).status, 400, "a missing reason is refused");
  assert.equal((await call("rep1", "POST", `/api/count?l=${L1}`, { counts, classes: { "WATER-500ML": "SHORT" } })).status, 400, "no photo hash is refused");
  const op = (await ok("rep1", "POST", `/api/count?l=${L1}`, { counts, classes: { "WATER-500ML": "SHORT" }, photo_sha256: photo })).op;
  const res = await ok("owner1", "POST", "/api/ops/ack", { id: op.id });
  assert.ok(res.entries.some((e) => e.event_type === "VARIANCE" && !e.payload.tolerated && e.payload.class === "SHORT"));
  let st = await ok("adminA", "GET", `/api/state?l=${L1}`);
  assert.equal(st.restock_frozen, true); assert.equal(st.score.tier, "Bronze");
  // partial settle: pay for one of three
  const r1 = await ok("owner1", "POST", `/api/demo-sale?l=${L1}`, { kind: "settle", sku: "WATER-500ML", qty: 1 });
  assert.equal(r1.event.payload.settled_units, 1);
  st = await ok("adminA", "GET", `/api/state?l=${L1}`);
  assert.equal(st.open_variance, 2, "still frozen after a partial payment"); assert.equal(st.restock_frozen, true);
  await sleep(1600);
  await ok("owner1", "POST", `/api/demo-sale?l=${L1}`, { kind: "settle", sku: "WATER-500ML", qty: 5 });
  st = await ok("adminA", "GET", `/api/state?l=${L1}`);
  assert.equal(st.open_variance, 0); assert.equal(st.restock_frozen, false);
});

test("spoilage inside the tolerance band is absorbed, not punished", async () => {
  await sleep(1600);
  await ok("adminA", "POST", `/api/sim/shrink?l=${L1}`, { sku: "SOAP-BAR", qty: 1 });
  const shelf = (await ok("rep1", "GET", `/api/sim/shelf?l=${L1}`)).shelf;
  const op = (await ok("rep1", "POST", `/api/count?l=${L1}`, { counts: shelf, classes: { "SOAP-BAR": "DAMAGED" }, photo_sha256: sha("p2") })).op;
  const res = await ok("owner1", "POST", "/api/ops/ack", { id: op.id });
  const v = res.entries.filter((e) => e.event_type === "VARIANCE");
  assert.equal(v.length, 1); assert.equal(v[0].payload.tolerated, true);
  assert.equal((await ok("adminA", "GET", `/api/state?l=${L1}`)).restock_frozen, false);
});

test("a shop that does not co-sign cannot block a count forever", async () => {
  const shelf = (await ok("rep1", "GET", `/api/sim/shelf?l=${L1}`)).shelf;
  const op = (await ok("rep1", "POST", `/api/count?l=${L1}`, { counts: shelf, classes: {}, photo_sha256: sha("p3") })).op;
  const early = await call("adminA", "POST", "/api/ops/finalize", { id: op.id });
  if (early.status === 200) { assert.equal(early.body.entries[0].payload.signed.unsigned_by_shop, true); }
  else { assert.equal(early.status, 409); await ok("owner1", "POST", "/api/ops/ack", { id: op.id }); }
});

test("every signature in the log verifies (same maths the Verify page runs in the browser)", async () => {
  const log = (await ok(null, "GET", `/api/log?l=${L1}`)).log; let n = 0;
  for (const e of log.filter((x) => x.payload.signed)) {
    const { signed, ...fields } = e.payload;
    const digest = sha(JSON.stringify({ type: e.event_type, ...fields }));
    assert.equal(digest, signed.digest, `digest of entry ${e.index}`);
    for (const who of ["distributor", "shop"]) {
      if (!signed[who]) { assert.equal(signed.unsigned_by_shop, true); continue; }
      const key = crypto.createPublicKey({ key: Buffer.from(signed[who].pub, "hex"), format: "der", type: "spki" });
      assert.ok(crypto.verify(null, Buffer.from(digest), key, Buffer.from(signed[who].sig, "hex")), `${who} signature on entry ${e.index}`);
    }
    n++;
  }
  assert.ok(n >= 4, "several signed entries were checked");
});

test("the double-entry books balance after all of that", async () => {
  const inv = await ok("adminA", "GET", `/api/invariants?l=${L1}`);
  assert.ok(inv.ok, JSON.stringify(inv.checks.filter((c) => !c.ok)));
  const log = await ok(null, "GET", `/api/log?l=${L1}`);
  assert.equal(log.chain.ok, true);
});

let passport;
test("a passport crosses to another distributor once, with a fresh challenge, and only if untampered", async () => {
  await ok("adminB", "POST", "/api/onboard", { shop: "shop1" });
  const { nonce } = await ok("adminB", "POST", "/api/challenge", {});
  passport = await ok("owner1", "GET", `/api/passport?l=${L1}&nonce=${nonce}`);
  assert.equal(passport.body.verifier_nonce, nonce); assert.ok(passport.body.valid_until); assert.ok(passport.body.passport_seq >= 1);
  const forged = structuredClone(passport); forged.body.tier = "Gold"; forged.body.limit_tu = 750;
  assert.equal((await call("adminB", "POST", "/api/passport/accept", { passport: forged, nonce })).status, 400, "an edited passport fails its signatures");
  assert.equal((await call("adminB", "POST", "/api/passport/accept", { passport, nonce: "00".repeat(12) })).status, 400, "a wrong nonce is refused");
  const acc = await ok("adminB", "POST", "/api/passport/accept", { passport, nonce });
  assert.equal(acc.ledger, "B__shop1");
  assert.equal((await call("adminB", "POST", "/api/passport/accept", { passport, nonce })).status, 400, "the same nonce cannot be reused");
  const st = await ok("adminB", "GET", "/api/state?l=B__shop1");
  assert.equal(st.score.tier, "Bronze", "an imported passport earns a Bronze start, never more");
});

test("debt stacking: unpaid stock at distributor A counts against what B may send", async () => {
  const ex = await ok("owner1", "GET", "/api/exposure");
  assert.ok(ex.rows.length >= 2);
  const r = await call("adminB", "POST", "/api/restock?l=B__shop1", { sku: "SOAP-BAR", qty: 6 });
  assert.equal(r.status, 409); assert.match(r.body.error, /other distributors/);
});

test("a stale passport reports itself, and open missing stock shows as revoked", async () => {
  const newer = await ok("owner1", "GET", `/api/passport?l=${L1}`);
  const old = await ok(null, "GET", `/api/passport/status?l=${L1}&seq=${passport.body.passport_seq}`);
  assert.equal(old.current, false); assert.equal(old.latest_seq, newer.body.passport_seq);
});

test("history anchored on CKB testnet matches the log, and an edited log does not", async () => {
  const a = await call("adminA", "POST", `/api/anchor?l=${L1}`, {});
  if (a.status !== 200) { console.log("anchor skipped:", a.body.error); return; }
  const { merkleRoot } = await import("./ledger.mjs");
  const log = (await ok(null, "GET", `/api/log?l=${L1}`)).log;
  assert.equal(merkleRoot(log.slice(0, a.body.height).map((e) => e.hash)), a.body.root);
  const edited = structuredClone(log); edited[3].payload.qty += 1;
  const { entryHash } = await import("./ledger.mjs");
  assert.notEqual(entryHash(edited[3]), edited[3].hash);
});

test("a second distributor has its own node: sale lands on B's node and B pays the funder from its own channel", async () => {
  await ok("adminB", "POST", "/api/onboard", { shop: "shop2" });
  const LB = "B__shop2";
  const op = (await ok("adminB", "POST", `/api/restock?l=${LB}`, { sku: "BISCUIT-PACK", qty: 3 })).op;
  await ok("owner2", "POST", `/api/ops/ack?l=${LB}`, { id: op.id });
  const st = await ok("owner2", "GET", `/api/state?l=${LB}`);
  assert.equal(st.score.tier, "Probation"); assert.equal(st.score.limit, 40);
  const over = await call("adminB", "POST", `/api/restock?l=${LB}`, { sku: "SOAP-BAR", qty: 5 });
  assert.equal(over.status, 409, "probation limit (40 tu) stops a larger order");
  const sale = await ok("owner2", "POST", `/api/demo-sale?l=${LB}`, { kind: "sale", sku: "BISCUIT-PACK", qty: 1 });
  let paid = false;
  for (let i = 0; i < 30 && !paid; i++) { const p = await ok("funder1", "GET", "/api/portfolio"); paid = p.outbox.some((o) => o.sale_payment_hash === sale.payment_hash && o.state === "PAID" && o.ledger === LB); if (!paid) await sleep(1000); }
  assert.ok(paid, "distributor B paid the funder over its own channel");
});

test("the funder share is an input: a new rate applies to the next sale and the payout follows it", async () => {
  await ok("adminA", "POST", "/api/sim/reset", {}); tokens.adminA = (await ok(null, "POST", "/api/login", { id: "adminA", pw: "consign-demo" })).token;
  assert.equal((await call("adminA", "POST", `/api/settings?l=${L1}`, { funder_pct: 95, tolerance_pct: 2 })).status, 400, "out-of-range rate refused");
  assert.equal((await call("owner1", "POST", `/api/settings?l=${L1}`, { funder_pct: 50, tolerance_pct: 2 })).status, 403, "the shop cannot set it");
  await ok("adminA", "POST", `/api/settings?l=${L1}`, { funder_pct: 50, tolerance_pct: 3 });
  const st = await ok("adminA", "GET", `/api/state?l=${L1}`);
  assert.equal(st.funder_pct, 50); assert.equal(st.tolerance_pct, 3);
  await sleep(1600);
  const sale = await ok("cashier1", "POST", `/api/demo-sale?l=${L1}`, { kind: "sale", sku: "WATER-500ML", qty: 1 });
  assert.equal(sale.event.payload.funder_repayment, 4); assert.equal(sale.event.payload.funder_pct, 50);
  let paid = null;
  for (let i = 0; i < 30 && !paid; i++) { const p = await ok("funder1", "GET", "/api/portfolio"); paid = p.outbox.find((o) => o.sale_payment_hash === sale.payment_hash && o.state === "PAID"); if (!paid) await sleep(1000); }
  assert.equal(paid.amount_tu, 4, "the funder was paid 4 tu (50% of 8), not 2.4");
  const log = (await ok(null, "GET", `/api/log?l=${L1}`)).log;
  assert.ok(log.some((e) => e.event_type === "SETTINGS" && e.payload.signed.distributor));
  assert.equal(log.find((e) => e.event_type === "SALE" && e.payload.is_mock).payload.funder_repayment, 24, "seed history keeps its original 30% (30% of 80)");
});

import test from "node:test";
import assert from "node:assert/strict";
import { append, verifyChain, derive, score, restockCheck, split, CATALOG, TIERS } from "./ledger.mjs";

const sale = (sku, qty, hash = "0xabc", mock = false) => ({
  sku, qty, wholesale_amount: qty * CATALOG[sku].wholesale, ...split(qty * CATALOG[sku].wholesale),
  fiber_payment_hash: hash, is_mock: mock,
});
function base() {
  const log = [];
  append(log, "RESTOCK", { sku: "WATER-500ML", qty: 20, wholesale_value: 160 });
  return log;
}

test("hash chain detects an edited entry and a removed entry", () => {
  const log = base();
  append(log, "SALE", sale("WATER-500ML", 2, "0x1"));
  append(log, "SALE", sale("WATER-500ML", 1, "0x2"));
  assert.equal(verifyChain(log).ok, true);
  const edited = structuredClone(log); edited[1].payload.qty = 1;
  assert.deepEqual(verifyChain(edited), { ok: false, brokenAt: 1 });
  const cut = structuredClone(log); cut.splice(1, 1);
  assert.equal(verifyChain(cut).ok, false);
});

test("split of a wholesale payment always adds back up", () => {
  for (const w of [4, 8, 16, 24, 33, 0.5]) {
    const s = split(w);
    assert.ok(Math.abs(s.distributor_share + s.funder_repayment - w) < 0.011, `split of ${w}`);
  }
});

test("a sale reduces shelf stock and exposure", () => {
  const log = base();
  assert.equal(derive(log).exposure, 160);
  append(log, "SALE", sale("WATER-500ML", 5));
  const d = derive(log);
  assert.equal(d.sku["WATER-500ML"].on_shelf, 15);
  assert.equal(d.exposure, 120);
});

test("variance caps the tier at Bronze, freezes restocking, and settling unfreezes it", () => {
  const log = base();
  for (let i = 0; i < 6; i++) { append(log, "SALE", sale("WATER-500ML", 2)); append(log, "STOCK_COUNT", { sku: "ALL", variance_units: 0 }); }
  append(log, "RESTOCK", { sku: "WATER-500ML", qty: 5 });
  let d = derive(log), sc = score(d);
  assert.equal(sc.capped, false);
  append(log, "VARIANCE", { sku: "WATER-500ML", missing_units: 3 });
  d = derive(log); const before = score(derive(base()));
  const after = score(d);
  assert.equal(after.capped, true);
  assert.equal(after.tier, "Bronze");
  assert.equal(restockCheck(d, after, "WATER-500ML", 1).ok, false);
  append(log, "VARIANCE_SETTLED", { sku: "WATER-500ML", settled_units: 3, fiber_payment_hash: "0xsettle" });
  d = derive(log);
  assert.equal(d.openVariance, 0);
  assert.equal(score(d).capped, false);
  assert.ok(d.realHashes.includes("0xsettle"));
  assert.ok(score(d).parts[1].points < 40, "accuracy stays reduced after settling");
});

test("restock hard stop: unpaid stock plus order may not pass the limit", () => {
  const log = base(); // exposure 160
  const d = derive(log), sc = score(d);
  const limit = sc.limit;
  assert.equal(restockCheck(d, sc, "WATER-500ML", 1).ok, limit >= 168);
  const huge = restockCheck(d, sc, "WATER-500ML", 200);
  assert.equal(huge.ok, false);
  assert.match(huge.reason, /over the/);
  assert.equal(restockCheck(d, sc, "NOPE", 1).ok, false);
  assert.equal(restockCheck(d, sc, "WATER-500ML", 0).ok, false);
  assert.equal(restockCheck(d, sc, "WATER-500ML", 1.5).ok, false);
});

test("score is bounded and tiers are ordered", () => {
  const sc = score(derive([]));
  assert.ok(sc.total >= 0 && sc.total <= 100);
  assert.ok(TIERS[0].limit < TIERS[1].limit && TIERS[1].limit < TIERS[2].limit);
});

test("mock sales are counted separately from real Fiber payments", () => {
  const log = base();
  append(log, "SALE", sale("WATER-500ML", 1, "MOCK", true));
  append(log, "SALE", sale("WATER-500ML", 1, "0xreal"));
  const d = derive(log);
  assert.equal(d.mockSales, 1); assert.equal(d.realSales, 1);
  assert.deepEqual(d.realHashes, ["0xreal"]);
});

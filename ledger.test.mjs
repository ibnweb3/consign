import test from "node:test";
import assert from "node:assert/strict";
import { append, verifyChain, derive, score, restockCheck, split, CATALOG, TIERS, invariants, journal, advanceOf, merkleRoot, merkleProof, verifyProof, toleranceCap, anomaly } from "./ledger.mjs";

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
  for (const w of [4, 8, 16, 24, 33, 1]) {
    const s = split(w);
    assert.equal(s.distributor_share + s.funder_repayment, w, `split of ${w}`);
    assert.ok(Number.isInteger(s.funder_repayment));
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
  assert.ok(TIERS.every((t, i) => i === 0 || TIERS[i - 1].limit < t.limit));
});

test("mock sales are counted separately from real Fiber payments", () => {
  const log = base();
  append(log, "SALE", sale("WATER-500ML", 1, "MOCK", true));
  append(log, "SALE", sale("WATER-500ML", 1, "0xreal"));
  const d = derive(log);
  assert.equal(d.mockSales, 1); assert.equal(d.realSales, 1);
  assert.deepEqual(d.realHashes, ["0xreal"]);
});

const withCleanHistory = () => {
  const log = base();
  for (let i = 0; i < 6; i++) { append(log, "SALE", sale("WATER-500ML", 2, "0xs" + i)); append(log, "STOCK_COUNT", { sku: "ALL", variance_units: 0 }); }
  return log;
};
test("a new shop starts on Probation with a small limit", () => {
  const sc = score(derive(base()));
  assert.equal(sc.tier, "Probation"); assert.equal(sc.limit, 40);
});
test("an accepted passport skips Probation but only reaches Bronze", () => {
  const log = base(); append(log, "PASSPORT_ACCEPTED", { from_distributor: "Distributor A", tier: "Gold" });
  const sc = score(derive(log));
  assert.equal(sc.tier, "Bronze");
});
test("spoilage inside the tolerance band does not freeze or hurt the shop", () => {
  const log = withCleanHistory();
  const cap = toleranceCap(derive(log).sku["WATER-500ML"].delivered);
  append(log, "VARIANCE", { sku: "WATER-500ML", missing_units: cap, class: "DAMAGED", tolerated: true });
  const d = derive(log);
  assert.equal(d.openVariance, 0); assert.equal(d.sku["WATER-500ML"].tolerated, cap);
  assert.equal(score(d).capped, false);
  assert.ok(invariants(log).ok);
});
test("partial settlement reduces open variance without unfreezing", () => {
  const log = withCleanHistory();
  append(log, "VARIANCE", { sku: "WATER-500ML", missing_units: 3, class: "SHORT" });
  append(log, "VARIANCE_SETTLED", { sku: "WATER-500ML", settled_units: 1, wholesale_amount: 8, fiber_payment_hash: "0xp1" });
  let d = derive(log);
  assert.equal(d.openVariance, 2); assert.equal(score(d).capped, true);
  append(log, "VARIANCE_SETTLED", { sku: "WATER-500ML", settled_units: 2, wholesale_amount: 16, fiber_payment_hash: "0xp2" });
  d = derive(log); assert.equal(d.openVariance, 0);
});
test("a return lowers unpaid stock", () => {
  const log = withCleanHistory(); const before = derive(log).exposure;
  append(log, "RETURN", { sku: "WATER-500ML", qty: 2, reason: "expired" });
  assert.equal(derive(log).exposure, before - 16); assert.ok(invariants(log).ok);
});
test("hysteresis: after missing stock, climbing back needs clean counts in a row", () => {
  const log = withCleanHistory();
  for (let i = 0; i < 3; i++) { append(log, "SALE", sale("WATER-500ML", 1, "0xz" + i)); }
  append(log, "RESTOCK", { sku: "WATER-500ML", qty: 20, wholesale_value: 160 });
  append(log, "VARIANCE", { sku: "WATER-500ML", missing_units: 1, class: "SHORT" });
  append(log, "VARIANCE_SETTLED", { sku: "WATER-500ML", settled_units: 1, wholesale_amount: 8, fiber_payment_hash: "0xh" });
  let sc = score(derive(log));
  assert.equal(sc.tier, "Bronze"); assert.ok(sc.notes.length >= 1 || sc.total < 60);
});
test("invariants catch a journal that does not match the books", () => {
  const log = withCleanHistory();
  const r = invariants(log); assert.ok(r.ok, JSON.stringify(r.checks.filter((c) => !c.ok)));
  const dup = structuredClone(log); dup.push({ ...dup[1], index: dup.length, event_type: "SALE", payload: { ...dup[1].payload } });
  assert.equal(invariants(dup).ok, false);
});
test("every journal entry balances", () => {
  for (const r of journal(withCleanHistory()).rows) {
    assert.equal(r.lines.reduce((a, l) => a + (l.dr || 0), 0), r.lines.reduce((a, l) => a + (l.cr || 0), 0));
  }
});
test("merkle proofs verify and fail when a leaf is changed", () => {
  const leaves = Array.from({ length: 7 }, (_, i) => "h" + i); const root = merkleRoot(leaves);
  for (let i = 0; i < 7; i++) assert.ok(verifyProof(leaves[i], merkleProof(leaves, i), root));
  assert.equal(verifyProof("forged", merkleProof(leaves, 3), root), false);
});
test("restock check counts unpaid stock held at other distributors", () => {
  const log = withCleanHistory(); const d = derive(log), sc = score(d);
  assert.equal(restockCheck(d, sc, "BISCUIT-PACK", 1, 0).ok, true);
  assert.equal(restockCheck(d, sc, "BISCUIT-PACK", 1, 10_000).ok, false);
});
test("velocity anomaly flags a dead day", () => {
  const now = Date.parse("2026-12-14T12:00:00Z"); // Monday
  const log = base();
  for (const day of ["2026-11-30", "2026-12-07"]) append(log, "SALE", sale("WATER-500ML", 6, "0x" + day), day + "T10:00:00Z");
  assert.equal(anomaly(derive(log, now), now).flag, true);
});

test("the funder share is a setting: it changes future payouts, never past ones", () => {
  const log = withCleanHistory();
  assert.equal(derive(log).settings.funder_pct, 30);
  append(log, "SETTINGS", { funder_pct: 50, tolerance_pct: 4, previous: { funder_pct: 30, tolerance_pct: 2 } });
  const d = derive(log);
  assert.equal(d.settings.funder_pct, 50); assert.equal(d.settings.tolerance_pct, 4);
  assert.equal(split(8, 50).funder_repayment, 4); assert.equal(split(8).funder_repayment, 2);
  assert.equal(advanceOf(100, 50), 50);
  log.push; append(log, "VARIANCE", { sku: "WATER-500ML", missing_units: 1, class: "SHORT" });
  append(log, "VARIANCE_SETTLED", { sku: "WATER-500ML", settled_units: 1, wholesale_amount: 8, funder_repayment: 4, fiber_payment_hash: "0xset" });
  assert.equal(derive(log).owed.find((o) => o.sale_payment_hash === "0xset").amount, 4);
  assert.ok(invariants(log).ok);
});

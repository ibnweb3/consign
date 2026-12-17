// Consign ledger: the hash-chained log, the state derived from it, and the score.
// Everything here is plain deterministic code. No AI, no randomness.
import { createHash } from "node:crypto";

export const UNIT_SHANNONS = 1_000_000n; // 1 test unit (tu) = 0.01 CKB on testnet. No real value.
export const FUNDER_SHARE = 0.3; // simulated: funder's slice of each wholesale payment

export const CATALOG = {
  "WATER-500ML": { name: "Water 500 ml", retail: 10, wholesale: 8 },
  "BISCUIT-PACK": { name: "Biscuit pack", retail: 5, wholesale: 4 },
  "SOAP-BAR": { name: "Soap bar", retail: 20, wholesale: 16 },
};

export const TIERS = [
  { name: "Bronze", min: 0, limit: 100 },
  { name: "Silver", min: 60, limit: 300 },
  { name: "Gold", min: 85, limit: 750 },
];

export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const entryHash = (e) =>
  sha256(`${e.index}${e.timestamp}${e.event_type}${JSON.stringify(e.payload)}${e.prev_hash}`);

export function append(log, event_type, payload, timestamp = new Date().toISOString()) {
  const prev = log.length ? log[log.length - 1].hash : "GENESIS";
  const e = { index: log.length, timestamp, event_type, payload, prev_hash: prev };
  e.hash = entryHash(e);
  log.push(e);
  return e;
}

export function verifyChain(log) {
  let prev = "GENESIS";
  for (let i = 0; i < log.length; i++) {
    const e = log[i];
    if (e.index !== i || e.prev_hash !== prev || entryHash(e) !== e.hash) return { ok: false, brokenAt: i };
    prev = e.hash;
  }
  return { ok: true, head: prev, length: log.length };
}

// Money split of one wholesale payment (rounded to 2 decimals).
export function split(wholesale) {
  const funder = Math.round(wholesale * FUNDER_SHARE * 100) / 100;
  return { distributor_share: Math.round((wholesale - funder) * 100) / 100, funder_repayment: funder };
}

// Rebuild everything from the log. The log is the only source of truth.
export function derive(log) {
  const sku = {};
  for (const k of Object.keys(CATALOG)) sku[k] = { delivered: 0, sold: 0, variance: 0, written_off: 0, open: 0 };
  let realSales = 0, mockSales = 0, cleanCounts = 0, countsTotal = 0, openVariance = 0;
  let settledValue = 0, varianceUnitsTotal = 0;
  const realHashes = [];
  for (const e of log) {
    const p = e.payload, s = sku[p.sku];
    if (e.event_type === "RESTOCK" && s) s.delivered += p.qty;
    if (e.event_type === "SALE" && s) {
      s.sold += p.qty;
      settledValue += p.wholesale_amount;
      if (p.is_mock) mockSales++; else { realSales++; realHashes.push(p.fiber_payment_hash); }
    }
    if (e.event_type === "STOCK_COUNT") {
      countsTotal++;
      if (p.variance_units === 0) cleanCounts++;
    }
    if (e.event_type === "VARIANCE" && s) {
      s.variance += p.missing_units; s.open += p.missing_units; varianceUnitsTotal += p.missing_units; openVariance += p.missing_units;
    }
    if (e.event_type === "VARIANCE_SETTLED" && s) {
      s.sold += p.settled_units; s.written_off += p.settled_units; s.open -= p.settled_units; openVariance -= p.settled_units; realHashes.push(p.fiber_payment_hash);
    }
  }
  let exposure = 0, delivered = 0, sold = 0;
  for (const [k, s] of Object.entries(sku)) {
    s.on_shelf = s.delivered - s.sold;
    exposure += s.on_shelf * CATALOG[k].wholesale;
    delivered += s.delivered; sold += s.sold;
  }
  return { sku, exposure, delivered, sold, realSales, mockSales, cleanCounts, countsTotal,
    openVariance, settledValue, varianceUnitsTotal, realHashes };
}

// Score 0-100. Three weighted parts that map straight to the log.
export function score(d) {
  const velocityRatio = d.delivered ? Math.min(1, d.sold / d.delivered) : 0;
  const velocity = 40 * velocityRatio;
  const varianceRate = d.delivered ? d.varianceUnitsTotal / d.delivered : 0;
  const accuracy = 40 * (1 - Math.min(1, varianceRate * 10));
  const tenure = 10 * Math.min(1, d.cleanCounts / 6) + 10 * Math.min(1, d.settledValue / 2000);
  const total = Math.round(velocity + accuracy + tenure);
  let tier = [...TIERS].reverse().find((t) => total >= t.min);
  const capped = d.openVariance > 0; // open variance caps the tier at Bronze until settled
  if (capped) tier = TIERS[0];
  return {
    total, tier: tier.name, limit: tier.limit, capped,
    parts: [
      { name: "Payment velocity", weight: 40, points: round1(velocity),
        how: `${d.sold} of ${d.delivered} delivered units paid for (${pct(velocityRatio)}). Full marks at 100%.` },
      { name: "Stock accuracy", weight: 40, points: round1(accuracy),
        how: `${d.varianceUnitsTotal} unit(s) missing at counts out of ${d.delivered} delivered (${pct(varianceRate)}). Every 1% missing costs 4 points; 10% or more scores zero.` },
      { name: "Tenure and volume", weight: 20, points: round1(tenure),
        how: `${d.cleanCounts} clean stock count(s) (10 points at 6) and ${d.settledValue} tu settled (10 points at 2000 tu).` },
    ],
  };
}
const round1 = (n) => Math.round(n * 10) / 10;
const pct = (r) => `${Math.round(r * 1000) / 10}%`;

// Restock rule: the hard stop that ties the score to what the shop can order.
export function restockCheck(d, sc, sku, qty) {
  const item = CATALOG[sku];
  if (!item) return { ok: false, reason: "Unknown item." };
  if (!Number.isInteger(qty) || qty < 1 || qty > 200) return { ok: false, reason: "Quantity must be a whole number from 1 to 200." };
  if (d.openVariance > 0)
    return { ok: false, reason: `Restocking is frozen: ${d.openVariance} unit(s) are missing from the last count and not yet settled.` };
  const order = qty * item.wholesale;
  if (d.exposure + order > sc.limit)
    return { ok: false, reason: `Blocked: unpaid stock ${d.exposure} tu + this order ${order} tu is over the ${sc.tier} limit of ${sc.limit} tu. More sales must settle first.` };
  return { ok: true, order };
}

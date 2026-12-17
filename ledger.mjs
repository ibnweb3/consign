// Consign ledger: the hash-chained log, the state derived from it, the double-entry journal
// and the score. Everything here is plain deterministic code. No AI, no randomness.
// All money is an integer number of "tu" (test units). 1 tu = 1,000,000 shannons = 0.01 CKB on
// Fiber testnet. With the RUSD adapter, 1 tu = 1,000,000 atomic RUSD units (0.01 RUSD).
import { createHash } from "node:crypto";

export const ASSETS = {
  ckb: { symbol: "tu", note: "test unit, 0.01 CKB on testnet", atomicPerTu: 1_000_000n, udt: null },
  rusd: {
    symbol: "tu-RUSD", note: "0.01 RUSD on testnet (100,000,000 atomic = 1 RUSD)", atomicPerTu: 1_000_000n,
    udt: {
      code_hash: "0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a", hash_type: "type",
      args: "0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b",
    },
  },
};
export const FUNDER_PCT = 30; // funder's slice of each wholesale payment, in percent (integer maths)
export const FUNDER_SHARE = FUNDER_PCT / 100;
export const TOLERANCE_PCT = 2; // spoilage band for DAMAGED / EXPIRED, percent of delivered units per item
export const VARIANCE_CLASSES = ["SOLD_UNLOGGED", "DAMAGED", "EXPIRED", "SHORT"];
export const HALF_LIFE_DAYS = 30; // recency decay for the score
export const PASSPORT_DAYS = 7;

export const CATALOG = {
  "WATER-500ML": { name: "Water 500 ml", retail: 10, wholesale: 8, barcode: "6001234500011" },
  "BISCUIT-PACK": { name: "Biscuit pack", retail: 5, wholesale: 4, barcode: "6001234500028" },
  "SOAP-BAR": { name: "Soap bar", retail: 20, wholesale: 16, barcode: "6001234500035" },
};

export const TIERS = [
  { name: "Probation", min: -1, limit: 40 },
  { name: "Bronze", min: 0, limit: 100 },
  { name: "Silver", min: 60, limit: 300 },
  { name: "Gold", min: 85, limit: 750 },
];
const TIER = Object.fromEntries(TIERS.map((t) => [t.name, t]));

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

// ---------- Merkle tree over entry hashes (used for the CKB anchors and passport proofs) ----------
const node = (a, b) => sha256(a + b);
export function merkleRoot(leaves) {
  if (!leaves.length) return sha256("EMPTY");
  let level = leaves.slice();
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(node(level[i], level[i + 1] ?? level[i]));
    level = next;
  }
  return level[0];
}
export function merkleProof(leaves, index) {
  const proof = [];
  let level = leaves.slice(), i = index;
  while (level.length > 1) {
    const sib = i % 2 === 0 ? (level[i + 1] ?? level[i]) : level[i - 1];
    proof.push({ hash: sib, left: i % 2 === 1 });
    const next = [];
    for (let k = 0; k < level.length; k += 2) next.push(node(level[k], level[k + 1] ?? level[k]));
    level = next; i = Math.floor(i / 2);
  }
  return proof;
}
export function verifyProof(leaf, proof, root) {
  let h = leaf;
  for (const p of proof) h = p.left ? node(p.hash, h) : node(h, p.hash);
  return h === root;
}

// Money split of one wholesale payment, integer maths only.
export function split(wholesale, pct = FUNDER_PCT) {
  const funder = Math.round((wholesale * pct) / 100);
  return { distributor_share: wholesale - funder, funder_repayment: funder };
}
export const advanceOf = (value, pct = FUNDER_PCT) => Math.round((value * pct) / 100);
export const toleranceCap = (deliveredUnits, pct = TOLERANCE_PCT) => Math.max(1, Math.floor((deliveredUnits * pct) / 100));

const DAY = 86_400_000;
const weight = (ts, now) => Math.pow(0.5, Math.max(0, now - Date.parse(ts)) / DAY / HALF_LIFE_DAYS);

// Rebuild everything from the log. The log is the only source of truth.
export function derive(log, now = Date.now()) {
  const sku = {};
  for (const k of Object.keys(CATALOG))
    sku[k] = { delivered: 0, sold: 0, returned: 0, tolerated: 0, variance: 0, written_off: 0, open: 0 };
  let realSales = 0, mockSales = 0, cleanCounts = 0, countsTotal = 0, openVariance = 0;
  let settledValue = 0, varianceUnitsTotal = 0, varianceEvents = 0, cleanStreak = 0, imported = null;
  let wDelivered = 0, wSold = 0, wVar = 0;
  let settings = { funder_pct: FUNDER_PCT, tolerance_pct: TOLERANCE_PCT };
  const realHashes = [], batches = [], salesByDay = {}, owedFunder = {}, funderPaid = {};
  const fifo = Object.fromEntries(Object.keys(CATALOG).map((k) => [k, []]));
  const latencies = []; // {days, units}
  const consume = (k, units, ts) => {
    let need = units;
    while (need > 0 && fifo[k].length) {
      const h = fifo[k][0], take = Math.min(h.units, need);
      latencies.push({ days: Math.max(0, (Date.parse(ts) - Date.parse(h.ts)) / DAY), units: take });
      h.units -= take; need -= take; if (h.units === 0) fifo[k].shift();
    }
  };
  for (const e of log) {
    const p = e.payload, s = sku[p.sku], w = weight(e.timestamp, now);
    if (e.event_type === "RESTOCK" && s) {
      s.delivered += p.qty; wDelivered += p.qty * w; fifo[p.sku].push({ ts: e.timestamp, units: p.qty });
      batches.push({ sku: p.sku, qty: p.qty, batch: p.batch || null, expiry: p.expiry || null });
    }
    if (e.event_type === "RETURN" && s) { s.returned += p.qty; wDelivered -= p.qty * w; }
    if (e.event_type === "SALE" && s) {
      s.sold += p.qty; wSold += p.qty * w; settledValue += p.wholesale_amount;
      consume(p.sku, p.qty, e.timestamp);
      const day = e.timestamp.slice(0, 10); salesByDay[day] = (salesByDay[day] || 0) + p.qty;
      if (p.is_mock) mockSales++; else { realSales++; realHashes.push(p.fiber_payment_hash); }
      if (!p.is_mock) owedFunder[p.fiber_payment_hash] = p.funder_repayment;
    }
    if (e.event_type === "STOCK_COUNT") {
      countsTotal++;
      if (p.variance_units === 0) { cleanCounts++; cleanStreak++; } else cleanStreak = 0;
    }
    if (e.event_type === "VARIANCE" && s) {
      if (p.tolerated) { s.tolerated += p.missing_units; }
      else {
        s.variance += p.missing_units; s.open += p.missing_units; varianceUnitsTotal += p.missing_units;
        openVariance += p.missing_units; varianceEvents++; wVar += p.missing_units * w;
      }
    }
    if (e.event_type === "VARIANCE_SETTLED" && s) {
      s.sold += p.settled_units; s.written_off += p.settled_units; s.open -= p.settled_units; openVariance -= p.settled_units;
      consume(p.sku, p.settled_units, e.timestamp); realHashes.push(p.fiber_payment_hash);
      owedFunder[p.fiber_payment_hash] = p.funder_repayment ?? split(p.wholesale_amount, settings.funder_pct).funder_repayment;
    }
    if (e.event_type === "SETTINGS") settings = { funder_pct: p.funder_pct, tolerance_pct: p.tolerance_pct };
    if (e.event_type === "FUNDER_PAID") funderPaid[p.sale_payment_hash] = p;
    if (e.event_type === "PASSPORT_ACCEPTED") imported = p;
  }
  let exposure = 0, delivered = 0, sold = 0;
  for (const [k, s] of Object.entries(sku)) {
    s.on_shelf = s.delivered - s.sold - s.returned - s.tolerated;
    exposure += s.on_shelf * CATALOG[k].wholesale;
    delivered += s.delivered - s.returned; sold += s.sold;
  }
  latencies.sort((a, b) => a.days - b.days);
  const totalU = latencies.reduce((a, l) => a + l.units, 0);
  let acc = 0, medianDays = 0;
  for (const l of latencies) { acc += l.units; if (acc >= totalU / 2) { medianDays = l.days; break; } }
  const owed = Object.entries(owedFunder).filter(([h]) => !funderPaid[h]).map(([h, amount]) => ({ sale_payment_hash: h, amount }));
  return { sku, exposure, delivered, sold, realSales, mockSales, cleanCounts, countsTotal, cleanStreak,
    openVariance, settledValue, varianceUnitsTotal, varianceEvents, realHashes, batches, salesByDay,
    wDelivered, wSold, wVar, settings, medianDays: Math.round(medianDays * 100) / 100, imported, owed,
    funderPaidCount: Object.keys(funderPaid).length };
}

// Score 0-100. Three weighted parts that map straight to the log. Recent events count more
// (half-life 30 days) and slow unit-level payment trims the velocity part.
export function score(d) {
  const ratio = d.wDelivered > 0 ? Math.min(1, d.wSold / d.wDelivered) : 0;
  const slow = d.medianDays > 14 ? Math.max(0.5, 14 / d.medianDays) : 1;
  const velocity = 40 * ratio * slow;
  const varianceRate = d.wDelivered > 0 ? d.wVar / d.wDelivered : 0;
  const accuracy = 40 * (1 - Math.min(1, varianceRate * 10));
  const tenure = 10 * Math.min(1, d.cleanCounts / 6) + 10 * Math.min(1, d.settledValue / 2000);
  const total = Math.round(velocity + accuracy + tenure);
  let tier = [...TIERS].filter((t) => t.min >= 0).reverse().find((t) => total >= t.min);
  const notes = [];
  if (d.cleanCounts < 2) {
    tier = d.imported ? TIER.Bronze : TIER.Probation;
    notes.push(d.imported
      ? `Probation skipped because a passport from ${d.imported.from_distributor} was accepted. Tier held at Bronze.`
      : "Probation: fewer than 2 clean stock counts so far. Small starter limit until the shop proves itself.");
  } else if (d.varianceEvents > 0) {
    // hysteresis: a tier goes down at once on missing stock, but climbs back only after clean counts in a row
    const need = tier.name === "Gold" ? 3 : tier.name === "Silver" ? 2 : 0;
    if (d.cleanStreak < need) {
      const was = tier.name;
      tier = TIER.Bronze;
      notes.push(`Held at Bronze (would be ${was}): after missing stock a shop needs ${need} clean counts in a row. It has ${d.cleanStreak}.`);
    }
  }
  const capped = d.openVariance > 0;
  if (capped) { tier = TIER.Bronze; }
  return {
    total, tier: tier.name, limit: tier.limit, capped, notes,
    parts: [
      { name: "Payment velocity", weight: 40, points: round1(velocity),
        how: `${Math.round(d.wSold * 10) / 10} of ${Math.round(d.wDelivered * 10) / 10} recency-weighted units paid (${pct(ratio)}). Median ${d.medianDays} day(s) from delivery to payment${slow < 1 ? `, slow so the part is trimmed to ${pct(slow)}` : ""}. Full marks at 100% paid.` },
      { name: "Stock accuracy", weight: 40, points: round1(accuracy),
        how: `${d.varianceUnitsTotal} unit(s) missing beyond tolerance (${pct(varianceRate)} recency-weighted). Every 1% missing costs 4 points; 10% or more scores zero. Damaged or expired stock inside the ${d.settings.tolerance_pct}% band is not counted.` },
      { name: "Tenure and volume", weight: 20, points: round1(tenure),
        how: `${d.cleanCounts} clean stock count(s) (10 points at 6) and ${d.settledValue} tu settled (10 points at 2000 tu).` },
    ],
  };
}
const round1 = (n) => Math.round(n * 10) / 10;
const pct = (r) => `${Math.round(r * 1000) / 10}%`;

// Restock rule: the hard stop that ties the score to what the shop can order.
// otherExposure = unpaid stock this shop holds with other distributors (from the exposure registry).
export function restockCheck(d, sc, sku, qty, otherExposure = 0) {
  const item = CATALOG[sku];
  if (!item) return { ok: false, reason: "Unknown item." };
  if (!Number.isInteger(qty) || qty < 1 || qty > 200) return { ok: false, reason: "Quantity must be a whole number from 1 to 200." };
  if (d.openVariance > 0)
    return { ok: false, reason: `Restocking is frozen: ${d.openVariance} unit(s) are missing from the last count and not yet settled.` };
  const order = qty * item.wholesale;
  const total = d.exposure + otherExposure + order;
  if (total > sc.limit)
    return { ok: false, reason: `Blocked: unpaid stock ${d.exposure} tu${otherExposure ? ` here + ${otherExposure} tu at other distributors` : ""} + this order ${order} tu is over the ${sc.tier} limit of ${sc.limit} tu. More sales must settle first.` };
  return { ok: true, order };
}

// ---------- double-entry journal ----------
// Every business event becomes balanced debit/credit lines. Balances are rebuilt from the log.
export const ACCOUNTS = {
  INVENTORY: "Unpaid Consigned Inventory (asset)",
  STOCK: "Distributor Stock Out (asset contra)",
  FLOAT: "Channel Float received (asset)",
  FUNDER: "Funder Principal (liability)",
  SHRINK: "Tolerated Shrinkage (expense)",
};
export function journal(log) {
  let pct = FUNDER_PCT;
  const rows = [];
  const post = (e, memo, lines) => rows.push({ index: e.index, event: e.event_type, memo, mock: !!e.payload.is_mock, lines });
  for (const e of log) {
    const p = e.payload;
    if (e.event_type === "SETTINGS") pct = p.funder_pct;
    if (e.event_type === "RESTOCK") {
      post(e, "Stock sent on consignment", [{ acct: "INVENTORY", dr: p.wholesale_value }, { acct: "STOCK", cr: p.wholesale_value }]);
      const adv = p.funder_advance ?? advanceOf(p.wholesale_value, pct);
      post(e, "Funder working-capital advance", [{ acct: "FLOAT", dr: adv }, { acct: "FUNDER", cr: adv }]);
    } else if (e.event_type === "SALE") {
      post(e, "Wholesale paid on sale", [{ acct: "FLOAT", dr: p.wholesale_amount }, { acct: "INVENTORY", cr: p.wholesale_amount }]);
      post(e, "Funder repayment due", [{ acct: "FUNDER", dr: p.funder_repayment }, { acct: "FLOAT", cr: p.funder_repayment }]);
    } else if (e.event_type === "VARIANCE_SETTLED") {
      post(e, "Missing stock paid for", [{ acct: "FLOAT", dr: p.wholesale_amount }, { acct: "INVENTORY", cr: p.wholesale_amount }]);
      const f = p.funder_repayment ?? split(p.wholesale_amount, pct).funder_repayment;
      post(e, "Funder repayment due", [{ acct: "FUNDER", dr: f }, { acct: "FLOAT", cr: f }]);
    } else if (e.event_type === "RETURN") {
      const v = p.qty * CATALOG[p.sku].wholesale;
      post(e, "Stock returned to distributor", [{ acct: "STOCK", dr: v }, { acct: "INVENTORY", cr: v }]);
    } else if (e.event_type === "VARIANCE" && p.tolerated) {
      const v = p.missing_units * CATALOG[p.sku].wholesale;
      post(e, "Tolerated spoilage absorbed by distributor", [{ acct: "SHRINK", dr: v }, { acct: "INVENTORY", cr: v }]);
    }
  }
  const bal = Object.fromEntries(Object.keys(ACCOUNTS).map((a) => [a, { dr: 0, cr: 0 }]));
  for (const r of rows) for (const l of r.lines) { bal[l.acct].dr += l.dr || 0; bal[l.acct].cr += l.cr || 0; }
  return { rows, balances: bal };
}

// Invariant checker: runs on every write and nightly. Every check is a plain equation on the log.
export function invariants(log, d = derive(log)) {
  const j = journal(log), b = j.balances;
  const checks = [];
  const sumDr = Object.values(b).reduce((a, x) => a + x.dr, 0), sumCr = Object.values(b).reduce((a, x) => a + x.cr, 0);
  checks.push({ name: "Debits equal credits", ok: sumDr === sumCr, detail: `${sumDr} debit, ${sumCr} credit` });
  const inv = b.INVENTORY.dr - b.INVENTORY.cr;
  checks.push({ name: "Journal inventory equals unpaid stock", ok: inv === d.exposure, detail: `journal ${inv} tu, derived ${d.exposure} tu` });
  let qtyOk = true; const bad = [];
  for (const [k, s] of Object.entries(d.sku)) {
    const unpaid = s.delivered - s.sold - s.returned - s.tolerated;
    if (unpaid !== s.on_shelf || unpaid < 0 || s.open > unpaid) { qtyOk = false; bad.push(k); }
  }
  checks.push({ name: "Unpaid units = restocked − sold − returned − tolerated", ok: qtyOk, detail: qtyOk ? "every item matches and none is negative" : `mismatch on ${bad.join(", ")}` });
  const seen = new Set(); let dup = null;
  for (const e of log) { const h = e.payload.fiber_payment_hash; if (h && h !== "MOCK-SEED-HISTORY") { if (seen.has(h)) dup = h; seen.add(h); } }
  checks.push({ name: "Every Fiber payment hash used once", ok: !dup, detail: dup ? `repeated ${dup.slice(0, 12)}…` : `${seen.size} distinct hash(es)` });
  const paid = log.filter((e) => (e.event_type === "SALE" && !e.payload.is_mock) || e.event_type === "VARIANCE_SETTLED")
    .reduce((a, e) => a + e.payload.wholesale_amount, 0);
  const floatIn = j.rows.filter((r) => !r.mock && /^(Wholesale paid|Missing stock paid)/.test(r.memo))
    .reduce((a, r) => a + r.lines.filter((l) => l.acct === "FLOAT").reduce((x, l) => x + (l.dr || 0), 0), 0);
  checks.push({ name: "Channel float in = verified Fiber payments", ok: paid === floatIn, detail: `journal ${floatIn} tu, payments ${paid} tu from ${seen.size} hash(es)` });
  return { ok: checks.every((c) => c.ok), checks, journal: j };
}

// Velocity anomaly: today's sales far below the shop's normal for that weekday triggers a spot check.
export function anomaly(d, now = Date.now()) {
  const today = new Date(now).toISOString().slice(0, 10), dow = new Date(now).getUTCDay();
  const past = Object.entries(d.salesByDay).filter(([day]) => day !== today && new Date(day).getUTCDay() === dow).map(([, n]) => n);
  if (past.length < 2) return { flag: false, reason: "Not enough same-weekday history yet." };
  const avg = past.reduce((a, b) => a + b, 0) / past.length, todayN = d.salesByDay[today] || 0;
  if (todayN < avg * 0.4) return { flag: true, reason: `Only ${todayN} unit(s) sold today against about ${Math.round(avg)} on a normal ${["Sun","Mon","Tue","Wed","Thu","Fri","Sat"][dow]}. Send a spot check.` };
  return { flag: false, reason: `Sales today (${todayN}) are in line with a normal day (about ${Math.round(avg)}).` };
}

# Consign

**Consign lets a distributor leave stock with a small shop on credit, and lets the shop pay for each item the moment it sells, over the Fiber Network on CKB. Every delivery and payment goes into a signed log, and that log becomes the shop's credit score and loan limit.**

> **In one paragraph (for humans and agents):** Consign is a web app plus a Fiber/CKB backend. A distributor delivers stock to a shop on credit. The shop co-signs the delivery. When the shop sells an item, it pays the distributor the wholesale price over a real Fiber payment. Each event is added to a hash-chained, double-signed log. From that log, Consign computes a score out of 100, a tier (Probation, Bronze, Silver, Gold) and a credit limit, which caps how much unpaid stock a shop may hold. A fingerprint of the log is anchored on CKB testnet so history can be checked later. It runs on testnet only.

**Try it:** open the hosted demo (only up while the builder's computer is on): https://consign.ibnweb3lab.workers.dev
Sign in with any demo user on the page. The shared demo password is `consign-demo` (testnet, public on purpose).

---

## The problem

Small shops get stock on credit from distributors. It is tracked in a notebook and on trust. Nobody can prove what was delivered, what sold, or what was paid, so the shop never builds a credit history and the distributor cannot safely give it more.

## How it works, in five steps

1. **Deliver.** The distributor proposes a delivery (for example, 5 bottles of water).
2. **Co-sign.** The shop confirms it. Nothing counts until both sides have signed the same record. Now the stock is "on credit" and the shop owes its wholesale price.
3. **Sell and pay.** When the shop sells an item, it pays the distributor the wholesale price right then, over a **Fiber** payment. The payment hash goes into the log.
4. **Log.** Every event is added to a hash-chained log signed by both sides. Change one entry and the chain breaks.
5. **Score and limit.** The log is turned into a score, a tier and a credit limit. The distributor sees stock, unpaid amounts and tier. The shop gets a signed credit passport that can be checked in any browser.

## How Fiber and CKB are used (and why it does not work without them)

| | What it does in Consign | Without it |
|---|---|---|
| **Fiber Network** | Moves the payment for every sale from the shop to the distributor, instantly, inside an open channel. A single payment needs no on-chain transaction. The server only logs a sale after the Fiber node reports the invoice as paid and the amount matches. | There is no per-sale payment. The shop would owe a lump sum at the end, and the log would have no proof of payment. Consign would just be a notebook again. |
| **CKB** | Holds the Fiber channels' funds, and holds the **anchors**: a small cell with a fingerprint (Merkle root) of the log. The Verify page recomputes the root in the browser and compares it with the chain. | The log could be quietly rewritten, and no outsider could check that history existed at a given time. |

Plain limits: Fiber only moves payments. It does **not** store records. The full records stay on the distributor's computer. CKB holds only the fingerprint, with no names or amounts (a keyed tag, the log length, the root and the previous anchor transaction).

## The loan and the score

There is no cash loan. **The loan is the stock itself, left on credit.** What the shop owes is the stock it has not paid for yet.

The score is out of 100 and is built only from real activity:

| Part | Points | What it measures |
|---|---|---|
| Payment velocity | 40 | How much of the delivered stock has been paid for, and how fast |
| Stock accuracy | 40 | Missing stock is penalised. 10% or more missing scores zero. Damaged or expired stock inside the tolerance is not |
| Tenure and volume | 20 | Clean stock counts, and how much has been settled |

The score sets the tier, and the tier sets the **credit limit** (the most unpaid stock the shop may hold):

| Tier | Needs | Limit (test units) |
|---|---|---|
| Probation | fewer than 2 clean stock counts | 40 |
| Bronze | any score | 100 |
| Silver | score 60 or more | 300 |
| Gold | score 85 or more | 750 |

Rules that keep it honest:
- Every sale pays the debt down.
- A delivery that would push unpaid stock over the limit is **blocked**, with the reason shown.
- If a count finds missing stock, the shop drops to Bronze and **restocking freezes** until the missing stock is settled. A tier climbs back only after clean counts in a row.
- Unpaid stock at **every** distributor counts against one shop's limit, so a shop cannot borrow from many distributors at once.
- A passport signed by one distributor can be accepted by another. The new distributor starts the shop at Bronze, never higher.

1 test unit (tu) = 0.01 CKB on testnet. It has no real value.

## How to use it

Pick one. The first needs nothing installed.

**1. Hosted demo (fastest).** Open https://consign.ibnweb3lab.workers.dev and use "Just looking? Try the public demo", or sign up:
- **New distributor:** enter a business name and a password. You get an **invite code** for your shops.
- **Join as a shop:** enter the distributor's invite code, your shop name and a password.
- Then: the distributor opens **Products**, adds products, and uses **Restock Shop**. The shop opens **Shop Till**, co-signs the delivery, picks an item and presses **Record Sale & Pay Wholesale**. The **Passport** page verifies the log and issues the credit passport.

**2. Windows installer.** Run `Consign-Setup.exe` (build it with `installer\build.ps1`). It installs the app and creates two new Fiber nodes on your computer. A setup page gets free test CKB from the faucet, opens the payment channel, then lets you create your distributor account. Windows may warn because the installer is unsigned: choose More info, then Run anyway. Shops on the same Wi-Fi open the address the setup page shows.

**3. From source.** Needs a recent Node (the builder used v24) and the Fiber node program `fnn` v0.10.1. `Start-Consign.bat` starts the four-node demo layout, then open http://127.0.0.1:5173.

**Telegram (optional).** In the app open Account, then Connect Telegram. You get alerts for deliveries waiting for your signature, confirmed deliveries, paid sales and missing stock. Commands: `/stock`, `/owed`, `/score`, `/pending`, `/unlink`. Co-sign or reject a delivery with a button. Bot: @ConsignOnFiber_Bot. It works only while the server computer is on.

## Features

- Double-signed deliveries, counts and returns (ed25519). Nothing counts until both sides sign.
- Real Fiber payment per sale, with replay and wrong-amount protection.
- Hash-chained log, double-entry journal, and checks that run on every write.
- Merkle-root anchors on CKB testnet, with a public verifier page.
- Score, tiers, credit limit and a signed credit passport.
- Blind stock counts, tolerance for damaged or expired stock, returns, batches and expiry.
- Products page, offline till queue, CSV export, Telegram bot, Windows installer.
- Funder view: a funder's share of each sale is paid from the distributor's node to the funder's node over Fiber (keysend).

## What is real and what is simulated

**Real:** Fiber payments between separate nodes, CKB anchors, signatures, the log, the score and the limit.

**Simulated or not done:**
- Customer sales are staged ("Demo customer"). The seed history is mock and labelled.
- The funder's up-front advance is a ledger entry only. The repayment per sale is real.
- Testnet money only. No fiat, no cash-out, no licensing.
- Signing keys are held by the server in this demo. A real deployment would sign on the user's device.
- The "exposure registry" that stops debt stacking is one trusted Consign server, not a decentralised oracle.
- A full restore from backup is not proven on the builder's Windows machine.
- The installed edition uses one shared till node for all shops and has no funder node.
- The hosted demo works only while the builder's computer, the nodes and the tunnel are on.

## For agents and developers

- Server: `server.mjs` (Node, plain JSON API, serves `web/` through Vite on port 5173). Ledger rules: `ledger.mjs`. Fiber RPC: `fiber.mjs`. CKB anchors: `anchor.mjs`. Telegram bot: `telegram.mjs`.
- Auth: `POST /api/login` with `{"id": "...", "pw": "..."}` returns a token. Send it as `Authorization: Bearer <token>`.
- Main routes: `POST /api/signup/distributor`, `POST /api/signup/shop`, `GET /api/state`, `POST /api/restock`, `POST /api/ops/ack`, `POST /api/demo-sale` (body `{"kind":"sale","sku":"WATER-500ML","qty":1,"order_id":"x"}`), `POST /api/anchor`, `GET /api/passport`, `GET /api/ledgers`.
- Demo users (password `consign-demo`): `adminA`, `adminB`, `rep1`, `owner1`, `cashier1`, `owner2`, `funder1`.
- Tests: `node --test ledger.test.mjs` (19 pure tests). `node --test chaos.test.mjs` (17 tests against live nodes; needs the server running with `ALLOW_RESET=1`).
- Never commit `data/` (keys, tokens, the Telegram token). It is git-ignored.
- `FACTS.md` lists every verified claim and every limit in more detail.

Built for the Nervos "Show Me the Use Case" Fiber Network hackathon.

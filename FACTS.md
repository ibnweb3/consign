# Consign: facts for the README (you write the README; this is only what is true)

## What is real (verified on Fiber/CKB testnet, with the commands to repeat it)
- Four separate Fiber nodes (fnn v0.10.1): Distributor A, Distributor B, a demo shop node, a funder node. Every one has Biscuit RPC auth on, with a least-privilege token per caller.
- A sale = one-time invoice (sha256 hash, server checks the preimage), the shop pays over Fiber, the server logs it only after the node says Paid and the amount matches. Replays, wrong amounts and unpaid invoices are refused.
- The funder's 30% share is paid from the distributor's node to the funder's node over Fiber (keysend) and logged. If the funder is down it stays owed and retries (tested: no route while down, paid after restart).
- Two distributors, each with its own node and keys, shops that hold a ledger with each. A passport signed by A, answering B's one-time challenge, is accepted by B; B starts the shop at Bronze, never higher.
- Unpaid stock at every distributor counts against one shop's limit (debt stacking blocked).
- Restocks, counts, returns and the variances they create are signed by both distributor and shop (ed25519). The Verify page re-checks every hash and signature in the browser.
- Log roots are anchored on CKB testnet in small cells. The Verify page recomputes the Merkle root and compares it with the on-chain data.
- Double-entry journal and invariant checks (debits = credits, journal = unpaid stock, no duplicate payment hash, units reconcile) run on every write, nightly, and on the funder page.
- Blind counts (no expected number on the rep screen), shelf-photo SHA-256 in the log, reasons, 2% spoilage tolerance, partial settlement, returns, batch and expiry, probation tier, recency decay, hysteresis, spot-check flag.
- Offline till queue in IndexedDB; queued sales change nothing until Fiber confirms.
- Tests: `node --test ledger.test.mjs` (18 pure tests), `node --test chaos.test.mjs` (16 live tests against the real nodes; needs the server running with ALLOW_RESET=1).

## What is simulated or not done (say so in the README)
- Customer sales are staged ("Demo customer"). The seed history is mock and labelled.
- The funder's up-front advance on a restock is a ledger entry only; the repayment per sale is real.
- Money is testnet CKB (1 tu = 0.01 CKB). RUSD is wired in (ASSET=rusd) and the node accepts a RUSD invoice, but no RUSD payment was made: getting RUSD needs the JoyID faucet by hand.
- Shop and distributor signing keys are held by the server in this demo. A real deployment signs on the user's device.
- The exposure registry is one trusted Consign server, not a decentralised oracle.
- Backups: encryption, versioning and the stale-restore refusal are tested. Fiber's own `--restore` failed on this Windows machine with an OS permission error, so a full restore is NOT proven.
- Not built: LSP/watchtower for phone shops (rc builds only), live force-close recovery test, automatic cooperative-close of drained channels (the app opens a replacement channel; closing the old one is manual), Fiber `custom_records` (not used).
- Browser-own-node shop mode was not re-tested after the multi-tenant rewrite. The demo-shop mode was.
- Only the demo distributor B has no public tunnel, so browser shops can only join distributor A.
- No fiat or naira cash-out, no licensing, one funder.
- Public demo passwords on purpose (testnet). The demo works only while the laptop, the four nodes and the tunnels are up.

// Mints Biscuit tokens for the Fiber node RPCs. Each node only accepts tokens signed by the
// public key in its config, and each token carries only the permissions that caller needs.
// Usage: node mint-biscuit.mjs   (creates data/biscuit-key.json once, then data/biscuit-tokens.json)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BiscuitBuilder, PrivateKey, SignatureAlgorithm } from "@biscuit-auth/biscuit-wasm";
const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "data");
fs.mkdirSync(DATA, { recursive: true });
const keyFile = path.join(DATA, "biscuit-key.json");
let priv;
if (fs.existsSync(keyFile)) priv = PrivateKey.fromString(JSON.parse(fs.readFileSync(keyFile, "utf8")).private);
else { priv = new PrivateKey(SignatureAlgorithm.Ed25519); fs.writeFileSync(keyFile, JSON.stringify({ private: priv.toString() })); }
const pub = priv.getPublicKey().toString();
const rw = (r) => [["read", r], ["write", r]];
const SCOPES = { // least privilege per node
  A: [["read", "node"], ["read", "channels"], ...rw("invoices"), ...rw("payments")],
  B: [["read", "node"], ["read", "channels"], ...rw("invoices"), ...rw("payments")],
  shop: [["read", "node"], ["read", "channels"], ["write", "channels"], ...rw("payments")],
  funder: [["read", "node"]],
  backup: [["write", "admin"], ["read", "admin"], ["read", "channels"]], // used only by backup.mjs
};
const expires = new Date(Date.now() + 30 * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");
const tokens = {};
for (const [node, scope] of Object.entries(SCOPES)) {
  const b = new BiscuitBuilder();
  b.addCode(`${scope.map(([a, r]) => `${a}("${r}");`).join("\n")}\ncheck if time($time), $time <= ${expires};`);
  tokens[node] = b.build(priv).toBase64();
}
fs.writeFileSync(path.join(DATA, "biscuit-tokens.json"), JSON.stringify({ public_key: pub, expires, tokens }, null, 2));
console.log("public key for the node configs:", pub);
process.exit(0);

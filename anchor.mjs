// Anchors a ledger's Merkle root on CKB testnet. One small cell per anchor, data = compact JSON.
// Anyone can read the transaction on the public chain and compare the root with the log they hold,
// so a distributor cannot quietly rewrite history and re-sign it.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ccc } from "@ckb-ccc/core";

export function makeAnchorKit(dataDir) {
  const keyFile = path.join(dataDir, "anchor-key.json");
  let key;
  try { key = JSON.parse(fs.readFileSync(keyFile, "utf8")).priv; } catch {
    key = "0x" + crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(keyFile, JSON.stringify({ priv: key }));
  }
  const client = new ccc.ClientPublicTestnet();
  const signer = new ccc.SignerCkbPrivateKey(client, key);
  const address = async () => (await signer.getRecommendedAddress());
  const balance = async () => Number(await signer.getBalance()) / 1e8;
  async function publish({ dist, shop, height, root, prev }) {
    // The public chain gets a keyed tag, not the distributor or shop id. Only the holder of the anchor key can link a tag to a shop.
    const tag = crypto.createHmac("sha256", key).update(`${dist}:${shop}`).digest("hex").slice(0, 32);
    const body = JSON.stringify({ v: 2, t: tag, h: height, r: root, p: prev || null });
    const lock = (await signer.getRecommendedAddressObj()).script;
    const tx = ccc.Transaction.from({ outputs: [{ lock }], outputsData: [ccc.hexFrom(ccc.bytesFrom(body, "utf8"))] });
    await tx.completeInputsByCapacity(signer);
    await tx.completeFeeBy(signer, 1000);
    const hash = await signer.sendTransaction(tx);
    return { tx_hash: hash, data: body };
  }
  async function check(txHash) {
    const r = await client.getTransaction(txHash);
    if (!r) return { found: false };
    const data = ccc.bytesTo(ccc.bytesFrom(r.transaction.outputsData[0]), "utf8");
    return { found: true, status: r.status, block_number: r.blockNumber != null ? String(r.blockNumber) : null, data };
  }
  return { address, balance, publish, check };
}

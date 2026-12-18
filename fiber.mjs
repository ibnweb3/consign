// Thin client for the Fiber nodes this app talks to. Each node is a separate fnn process.
// If a Biscuit token is set for a node (FIBER_TOKEN_<NAME>), it is sent as a bearer token,
// so the node can refuse every RPC call that does not carry it.
export const NODES = {
  A: { name: "Distributor A", rpc: process.env.FIBER_RPC || "http://127.0.0.1:8247" },
  B: { name: "Distributor B", rpc: process.env.FIBER_RPC_B || "http://127.0.0.1:8277" },
  shop: { name: "Demo shop node", rpc: process.env.DEMO_SHOP_RPC || "http://127.0.0.1:8257" },
  funder: { name: "Funder node", rpc: process.env.FUNDER_RPC || "http://127.0.0.1:8267" },
};
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
let FILE_TOKENS = {};
try { FILE_TOKENS = JSON.parse(fs.readFileSync(path.join(process.env.CONSIGN_DATA || path.join(path.dirname(fileURLToPath(import.meta.url)), "data"), "biscuit-tokens.json"), "utf8")).tokens; } catch { /* auth not set up: nodes then run without it */ }
let rpcId = 1;
export async function rpc(node, method, params = {}, timeoutMs = 20000) {
  const n = NODES[node];
  if (!n) throw new Error(`unknown node ${node}`);
  const tokenName = n.alias || node; // accounts created at run time share the demo node A and its token
  const token = process.env[`FIBER_TOKEN_${tokenName.toUpperCase()}`] || FILE_TOKENS[tokenName];
  const r = await fetch(n.rpc, {
    method: "POST", signal: AbortSignal.timeout(timeoutMs),
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params: [params] }),
  });
  const text = await r.text();
  let j; try { j = JSON.parse(text); } catch { throw new Error(`${method}: node answered ${r.status} ${text.slice(0, 80)}`); }
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
export const nodeUp = async (node) => { try { await rpc(node, "node_info", {}, 4000); return true; } catch { return false; } };
export const readyChannels = async (node) =>
  (await rpc(node, "list_channels", {})).channels.filter((c) => c.state.state_name === "ChannelReady");
export const big = (h) => BigInt(h);

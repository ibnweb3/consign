// Edits one entry of a COPY of the log in memory and shows that the chain check catches it.
import fs from "node:fs";
import { verifyChain } from "./ledger.mjs";
const log = JSON.parse(fs.readFileSync(new URL("./data/log.json", import.meta.url), "utf8"));
console.log("as written:", JSON.stringify(verifyChain(log)).slice(0, 80));
log[8].payload.qty = 1;
console.log("after quietly editing entry 8:", JSON.stringify(verifyChain(log)));

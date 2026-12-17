// Encrypted, versioned backups of a Fiber node's database, with a guard against restoring a stale one.
// fnn writes a database snapshot into <node>/fiber/backups/<timestamp>/db each time it starts.
//   node backup.mjs snapshot ../svc            take the newest snapshot, encrypt it, give it the next version number
//   node backup.mjs list ../svc
//   node backup.mjs restore ../svc [version]   refuses anything but the newest version unless told otherwise
// BACKUP_PASSPHRASE must be set. Restoring an old state over newer signed commitments can lose funds;
// Fiber itself marks restored channels "Stale" so they are not used until they sync.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "data", "backups");
const [cmd, nodeDirArg, versionArg, ...flags] = process.argv.slice(2);
const pass = process.env.BACKUP_PASSPHRASE;
if (!cmd || !nodeDirArg) { console.log("usage: node backup.mjs snapshot|list|restore <nodeDir> [version] [--allow-stale]"); process.exit(1); }
if (!pass && cmd !== "list") { console.log("Set BACKUP_PASSPHRASE first."); process.exit(1); }
const nodeDir = path.resolve(nodeDirArg), name = path.basename(nodeDir);
const dir = path.join(OUT, name); fs.mkdirSync(dir, { recursive: true });
const indexFile = path.join(dir, "index.json");
const index = fs.existsSync(indexFile) ? JSON.parse(fs.readFileSync(indexFile, "utf8")) : { backups: [] };
const walk = (d, base = d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name), base) : [{ rel: path.relative(base, path.join(d, e.name)), data: fs.readFileSync(path.join(d, e.name)).toString("base64") }]);
const keyFor = (salt) => crypto.scryptSync(pass, salt, 32);

if (cmd === "snapshot") {
  const bdir = path.join(nodeDir, "fiber", "backups");
  const snaps = fs.readdirSync(bdir).filter((x) => /^\d+$/.test(x)).sort((a, b) => Number(b) - Number(a));
  if (!snaps.length) { console.log("No snapshot found. Start the node once so fnn writes one."); process.exit(1); }
  const src = path.join(bdir, snaps[0]);
  const last = index.backups[index.backups.length - 1];
  if (last && last.source === snaps[0]) { console.log(`Already backed up as version ${last.version}.`); process.exit(0); }
  const plain = Buffer.from(JSON.stringify(walk(src)));
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", keyFor(salt), iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  const version = (last?.version || 0) + 1, file = `v${version}.enc`;
  fs.writeFileSync(path.join(dir, file), JSON.stringify({ salt: salt.toString("hex"), iv: iv.toString("hex"), tag: c.getAuthTag().toString("hex"), data: enc.toString("base64") }));
  index.backups.push({ version, file, source: snaps[0], taken_at: new Date(Number(snaps[0])).toISOString(), plain_sha256: crypto.createHash("sha256").update(plain).digest("hex") });
  fs.writeFileSync(indexFile, JSON.stringify(index, null, 2));
  console.log(`Backup version ${version} written (${file}), from snapshot ${snaps[0]}.`);
} else if (cmd === "list") {
  console.table(index.backups.map(({ version, taken_at, source }) => ({ version, taken_at, source })));
} else if (cmd === "restore") {
  const newest = index.backups[index.backups.length - 1];
  const want = versionArg && !versionArg.startsWith("--") ? Number(versionArg) : newest?.version;
  const rec = index.backups.find((b) => b.version === want);
  if (!rec) { console.log("No such backup version."); process.exit(1); }
  if (rec.version < newest.version && !flags.includes("--allow-stale") && versionArg !== "--allow-stale") {
    console.log(`REFUSED: version ${rec.version} is older than version ${newest.version}. Restoring a stale state while newer commitments exist can lose funds. Pass --allow-stale only if you accept that.`); process.exit(2);
  }
  try { fetch; } catch {}
  const blob = JSON.parse(fs.readFileSync(path.join(dir, rec.file), "utf8"));
  const d = crypto.createDecipheriv("aes-256-gcm", keyFor(Buffer.from(blob.salt, "hex")), Buffer.from(blob.iv, "hex")); d.setAuthTag(Buffer.from(blob.tag, "hex"));
  let plain; try { plain = Buffer.concat([d.update(Buffer.from(blob.data, "base64")), d.final()]); } catch { console.log("Wrong passphrase, or the backup was tampered with."); process.exit(3); }
  if (crypto.createHash("sha256").update(plain).digest("hex") !== rec.plain_sha256) { console.log("Backup content hash mismatch."); process.exit(3); }
  const tmp = fs.mkdtempSync(path.join(dir, "restore-"));
  for (const f of JSON.parse(plain)) { const p = path.join(tmp, f.rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.from(f.data, "base64")); }
  console.log(`Decrypted version ${rec.version} to ${tmp}. Stop the node, then run:`);
  const cmdline = [path.join(nodeDir, "fnn.exe"), "-c", path.join(nodeDir, "config.yml"), "-d", nodeDir, "--restore", tmp];
  console.log(cmdline.map((x) => (x.includes(" ") ? `"${x}"` : x)).join(" "));
  if (flags.includes("--run")) { console.log(execFileSync(cmdline[0], cmdline.slice(1), { env: process.env }).toString()); }
}

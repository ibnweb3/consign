// Telegram bot for Consign. It talks to Telegram by long polling, so it needs no public address.
// A person links their Consign account with a one-time code (no password ever goes into Telegram), then gets alerts
// and can ask for stock, what is owed and their score, or co-sign a waiting delivery with a button.
// The business logic stays in the server: this module only receives what it needs through `api`.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no look-alike characters

export function createBot({ dataDir, token, botName, apiBase = "https://api.telegram.org", api, log = () => {} }) {
  const file = path.join(dataDir, "telegram.json");
  let db = { links: {}, cursor: {}, offset: 0 };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch { /* first run */ }
  const save = () => { fs.writeFileSync(file + ".tmp", JSON.stringify(db, null, 2)); fs.renameSync(file + ".tmp", file); };
  const codes = new Map(); // one-time link codes, kept in memory only
  let running = false, timer = null;

  async function call(method, body, timeout = 35000) {
    let r;
    try { r = await fetch(`${apiBase}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) }); }
    catch (e) { throw new Error(`telegram ${method}: ${e.name === "TimeoutError" ? "timed out" : "network error"}`); }
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(`telegram ${method}: ${j.description || r.status}`);
    return j.result;
  }
  const send = (chat, text, extra = {}) => call("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra }, 15000).catch((e) => log(e.message));
  const buttons = (opId) => ({ reply_markup: { inline_keyboard: [[{ text: "Co-sign", callback_data: `ack:${opId}` }, { text: "Reject", callback_data: `rej:${opId}` }]] } });

  // ----- linking -----
  const chatsOf = (userId) => Object.entries(db.links).filter(([, u]) => u === userId).map(([c]) => c);
  function makeCode(userId) {
    for (const [c, v] of codes) if (v.exp < Date.now() || v.userId === userId) codes.delete(c);
    const code = Array.from(crypto.randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
    codes.set(code, { userId, exp: Date.now() + 10 * 60_000 });
    return { code, link: `https://t.me/${botName}?start=${code}`, expires_minutes: 10 };
  }
  function unlink(userId) { for (const c of chatsOf(userId)) delete db.links[c]; save(); }

  const HELP = "Commands:\n/stock  what is on the shelf\n/owed  what is unpaid and your credit limit\n/score  your tier and score\n/pending  deliveries waiting for you\n/unlink  disconnect this chat";

  async function link(chat, raw) {
    const code = String(raw || "").trim().toUpperCase(), c = codes.get(code);
    if (!c || c.exp < Date.now()) return send(chat, "That code is not valid or has expired. In Consign, open Account and choose Connect Telegram for a new one.");
    codes.delete(code);
    const user = api.userById(c.userId); if (!user) return send(chat, "That account no longer exists.");
    db.links[chat] = user.id; save();
    return send(chat, `Connected as <b>${esc(user.name)}</b>.\n\n${esc(HELP)}`);
  }

  // ----- commands -----
  const lines = (arr) => arr.join("\n");
  async function onText(chat, text) {
    const [head, ...rest] = text.trim().split(/\s+/), cmd = head.toLowerCase().replace(/@.*$/, "");
    if (cmd === "/start" && rest.length) return link(chat, rest[0]);
    const user = api.userById(db.links[chat]);
    if (!user) return send(chat, `Hi. I am the Consign bot. To connect, open Consign, choose Account, then Connect Telegram, and tap the link it shows.`);
    if (cmd === "/start" || cmd === "/help") return send(chat, `You are connected as <b>${esc(user.name)}</b>.\n\n${esc(HELP)}`);
    if (cmd === "/unlink") { unlink(user.id); return send(chat, "Disconnected. You will not get alerts here any more."); }
    const ledgers = await api.ledgersOf(user);
    if (!ledgers.length) return send(chat, "You have no shops yet. Share your invite code with your first shop.");
    if (cmd === "/stock") return send(chat, lines(ledgers.map((l) => `<b>${esc(l.label)}</b>\n${l.stock.length ? l.stock.map((s) => `${esc(s.name)}: ${s.on_shelf}`).join("\n") : "No stock yet."}`)).replace(/\n(?=<b>)/g, "\n\n"));
    if (cmd === "/owed") return send(chat, lines(ledgers.map((l) => `<b>${esc(l.label)}</b>\nUnpaid stock: ${l.exposure} tu\nCredit limit: ${l.limit} tu`)).replace(/\n(?=<b>)/g, "\n\n"));
    if (cmd === "/score") return send(chat, lines(ledgers.map((l) => `<b>${esc(l.label)}</b>\n${esc(l.tier)}, score ${l.score}`)).replace(/\n(?=<b>)/g, "\n\n"));
    if (cmd === "/pending") {
      const items = await api.pendingFor(user);
      if (!items.length) return send(chat, "Nothing is waiting for your signature.");
      for (const it of items) await send(chat, `<b>${esc(it.title)}</b>\n${esc(it.body)}`, buttons(it.id));
      return;
    }
    return send(chat, esc(HELP));
  }

  async function onCallback(q) {
    const chat = String(q.message?.chat?.id), user = api.userById(db.links[chat]);
    const [kind, id] = String(q.data || "").split(":");
    const done = async (text) => { await call("answerCallbackQuery", { callback_query_id: q.id, text: text.slice(0, 190) }, 10000).catch(() => {}); if (q.message) await call("editMessageReplyMarkup", { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }, 10000).catch(() => {}); await send(chat, esc(text)); };
    if (!user) return done("Connect your account first.");
    try {
      if (kind === "ack") { await api.ack(user, id); return done("Co-signed. Both signatures are in the log."); }
      if (kind === "rej") { await api.reject(user, id); return done("Rejected. Nothing was added to the log."); }
    } catch (e) { return done(`Could not do that: ${e.message}`); }
  }

  async function handle(u) {
    if (u.callback_query) return onCallback(u.callback_query);
    const m = u.message; if (!m?.text || m.chat?.type !== "private") return;
    return onText(String(m.chat.id), m.text);
  }

  // ----- alerts -----
  async function tick() {
    const events = await api.scan(db.cursor);
    save();
    for (const ev of events) for (const userId of ev.recipients) for (const chat of chatsOf(userId)) await send(chat, `<b>${esc(ev.title)}</b>\n${esc(ev.body)}`, ev.op_id ? buttons(ev.op_id) : {});
    return events.length;
  }

  // ----- lifecycle -----
  async function pollLoop() {
    while (running) {
      try {
        const ups = await call("getUpdates", { offset: db.offset ? db.offset + 1 : undefined, timeout: 25, allowed_updates: ["message", "callback_query"] }, 40000);
        for (const u of ups) { db.offset = u.update_id; try { await handle(u); } catch (e) { log("telegram handler:", e.message); } }
        if (ups.length) save();
      } catch (e) { log(e.message); await sleep(5000); }
    }
  }
  function start() {
    if (running) return; running = true;
    pollLoop();
    timer = setInterval(() => tick().catch((e) => log("telegram scan:", e.message)), 5000);
  }
  function stop() { running = false; clearInterval(timer); }
  return { start, stop, makeCode, unlink, isLinked: (userId) => chatsOf(userId).length > 0, handle, tick, link, _db: () => db };
}

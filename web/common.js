// Shared bits for every page: API calls with the signed-in session, the handoff pack's header/dock shell
// (consign-ui.css + consign-ui.js draw and animate it), sign-in, small helpers.
// window.ConsignUI comes from consign-ui.js, which every page loads before this module.
export const UI = window.ConsignUI;
// Product picture: the emoji the distributor picked with the category, or a sensible default by name.
const GUESS = [[/water|juice|drink|cola|milk|soda/i, "🥤", "drinks"], [/biscuit|cookie|snack|chip|candy|sweet/i, "🍪", "snacks"], [/rice|noodle|bread|oil|flour|sugar|salt|tomato|food|bean/i, "🍚", "food"], [/soap|detergent|bleach|clean|tissue/i, "🧼", "household"], [/cream|lotion|tooth|shampoo|care/i, "🧴", "care"]];
export function prodArt(i) {
  let icon = i.icon, cat = i.category;
  if (!icon) { const g = GUESS.find(([re]) => re.test(i.name || i.sku)); icon = g ? g[1] : "📦"; cat = g ? g[2] : "other"; }
  return `<span class="emoji-art cat-${cat || "other"}" aria-hidden="true">${icon}</span>`;
}

const tok = () => sessionStorage.getItem("consign-token");
export const getLedger = () => sessionStorage.getItem("consign-ledger");
export async function api(path, body) {
  const l = getLedger();
  const url = l && !/[?&]l=/.test(path) ? `${path}${path.includes("?") ? "&" : "?"}l=${l}` : path;
  const r = await fetch(url, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(tok() ? { authorization: `Bearer ${tok()}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
export const cleanName = (s) => String(s ?? "").replace(/\s*\[Mock identity\]\s*/gi, "").trim();
export const EVENT_TITLE = {
  SALE: "Sale",
  RESTOCK: "Delivery",
  RETURN: "Return",
  STOCK_COUNT: "Stock count",
  VARIANCE: "Missing stock",
  VARIANCE_SETTLED: "Missing stock paid",
  SETTINGS: "Rates changed",
  FUNDER_PAID: "Funder paid",
  PASSPORT_ACCEPTED: "Passport accepted",
  GENESIS: "Ledger opened"
};
export const REASON_LABEL = {
  SOLD_UNLOGGED: "Sold, not logged",
  DAMAGED: "Damaged",
  EXPIRED: "Expired",
  SHORT: "Missing"
};
export const ACTOR_LABEL = {
  adminA: "Northgate admin",
  adminB: "Eastline admin",
  rep1: "Field rep",
  owner1: "Mama Ngozi",
  cashier1: "Cashier",
  owner2: "Bright Corner",
  funder1: "Funder"
};
export const actorName = (id) => ACTOR_LABEL[id] || String(id || "");
export function skuName(sku, items) {
  const hit = items?.find((i) => i.sku === sku);
  if (hit?.name) return hit.name;
  return String(sku || "")
    .toLowerCase()
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
export function humanError(err) {
  const raw = String((err && err.message) || err || "").trim();
  const lower = raw.toLowerCase();
  if (!raw) return "Something went wrong. Please try again.";
  if (lower.includes("failed to fetch") || lower.includes("networkerror") || lower.includes("load failed") || lower.includes("econnrefused")) {
    return "Could not reach the server. Check your connection and try again.";
  }
  if (raw.includes("SOLD_UNLOGGED, DAMAGED, EXPIRED, SHORT")) {
    return raw.replace(/\(SOLD_UNLOGGED, DAMAGED, EXPIRED, SHORT\)/g, "(Sold not logged, Damaged, Expired, or Missing)");
  }
  if (lower === "bad json") return "That is not valid JSON.";
  if (lower.startsWith("sign in first")) return "Please sign in to continue.";
  if (/^faucet said \d+/i.test(raw)) return "The testnet faucet is busy right now. Try again in a minute.";
  if (/^could not publish the anchor:/i.test(raw)) return "Could not publish to CKB testnet right now. Try again in a moment.";
  if (/^could not send:/i.test(raw) || lower.includes("jsonrpc") || lower.includes("rpc error") || lower.includes("insufficient") || lower.includes("timeout") || lower.includes("timed out") || lower.includes("peer") || lower.includes("websocket")) {
    return UI.humanizeFiberError(raw.replace(/^Could not send:\s*/i, "").replace(/\.\s*Nothing was logged\.?$/i, ""));
  }
  return raw;
}

export const $ = (s, el = document) => el.querySelector(s);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const short = (h) => (h && h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h || "");
export const money = (n) => `${Math.round(n * 100) / 100} tu`;
export function say(el, text, kind = "") { if (!el) return; el.className = `msg ${kind}`; el.textContent = text; el.hidden = !text; }
export const sha256Hex = async (buf) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
export const relTime = (iso) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now"; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`; return `${Math.round(s / 86400)} d ago`;
};

// Apply the saved theme before first paint (consign-ui.js uses the same storage key).
// Light mode only.
document.documentElement.setAttribute("data-theme", "light"); try { localStorage.removeItem("consign_theme"); } catch { /* ignore */ }

// toast(message, isError): thin wrapper over the pack's toast(title, message, variant).
export function toast(msg, isErr = false) { UI.toast(msg, "", isErr ? "danger" : "success"); }
// A slide-over (desktop) or bottom sheet (phones) built on the pack's drawer. Body and foot are trusted markup built with esc().
export function openSheet(title, bodyHtml, footHtml = "") {
  UI.openDrawer(title, `${bodyHtml}${footHtml ? `<div class="row-between" style="gap:10px;flex-wrap:wrap;margin-top:6px">${footHtml}</div>` : ""}`);
}
export const closeSheet = () => UI.closeDrawer();

// ---------- pages and header ----------
const ICON = {
  "index.html": '<rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/>',
  "rep.html": '<rect x="5" y="4" width="14" height="17" rx="3"/><path d="M9 12.5l2 2 4-4.5"/>',
  "shop.html": '<path d="M6 2L3 6v14a2 2 0 002 2h14a2 2 0 002-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 01-8 0"/>',
  "funder.html": '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  "products.html": '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  "verify.html": '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>',
};
const PAGES = [
  ["index.html", "Overview", "Overview", ["distributor_admin"]],
  ["products.html", "Products", "Products", ["distributor_admin"]],
  ["rep.html", "Stock count", "Count", ["field_rep", "distributor_admin"]],
  ["shop.html", "Shop Till", "Shop Till", ["shop_owner", "shop_cashier"]],
  ["funder.html", "Funder", "Funder", ["funder", "distributor_admin"]],
  ["verify.html", "Passport", "Passport", ["*"]],
];
const isDemoUser = (id) => ["adminA", "adminB", "rep1", "owner1", "cashier1", "owner2", "funder1"].includes(id);
const ROLE_NAME = { distributor_admin: "Distributor admin", field_rep: "Field rep", shop_owner: "Shop owner", shop_cashier: "Shop cashier", funder: "External funder" };
const HOME = { distributor_admin: "/index.html", field_rep: "/rep.html", shop_owner: "/shop.html", shop_cashier: "/shop.html", funder: "/funder.html" };
const svg = (p) => `<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;

// Draws the header, ribbon, mobile dock and drawer, and a sign-in card when nobody is signed in or the role does not fit the page.
async function bootInner(active, allowed = ["*"], publicOk = false) {
  let me = null;
  if (tok()) { try { me = await api("/api/me"); } catch { sessionStorage.removeItem("consign-token"); } }
  const role = me?.user.role;
  const links = PAGES.filter(([h, , , r]) => {
    if (!me) return publicOk && h === "verify.html";
    if (role === "distributor_admin" && !me.ledgers.length) return h === "index.html" || h === "verify.html";
    return r.includes("*") || r.includes(role);
  });
  if (me) {
    const cur = getLedger();
    if (!me.ledgers.find((l) => l.id === cur)) sessionStorage.setItem("consign-ledger", me.ledgers[0]?.id || "");
  }
  const home = me ? HOME[role] : "/index.html";
  const initials = me ? (me.user.label.match(/\(([^)]+)\)/)?.[1] || me.user.label).split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() : "";
  document.body.classList.add("has-shell");
  const first = me ? cleanName(me.user.label.replace(/\s*\(.*\)/, "")) : "";
  const desktopNav = links.length > 1
    ? `<nav class="segmented-nav" aria-label="Main navigation"><span class="nav-pill" aria-hidden="true"></span>${links.map(([h, full]) => `<a href="/${h}" ${h === active ? 'aria-current="page"' : ""}>${full}</a>`).join("")}</nav>`
    : "";
  const showStatus = Boolean(me || publicOk);
  $("#head").innerHTML = `<div class="testnet-ribbon"><span class="badge badge-demo">Testnet</span><span>Fiber payments are real. Identities, customer sales and the funder advance are simulated.</span></div>
    <div class="topbar-wrap"><header class="topbar"><a href="${home}" class="brand"><span class="brand-mark" aria-hidden="true">${UI.icons.logo}</span><span class="brand-text"><b>Consign</b>${me ? `<small>${esc(first)}</small>` : `<small>${active === "setup.html" ? "First-time setup" : publicOk ? "Public verifier" : "Sign in"}</small>`}</span></a>
      ${desktopNav}
      <div class="header-actions">
        ${showStatus ? `<span class="status-pill" data-connection-pill data-state="pending"><span class="status-dot"></span><span data-connection-label>Connecting…</span></span>` : ""}
        ${me ? `<button type="button" class="who-btn" id="whoBtn" aria-label="Account and settings"><span class="avatar" aria-hidden="true">${esc(initials)}</span></button>` : (publicOk && active !== "setup.html" ? `<a href="/index.html" class="btn btn-sm">Sign in</a>` : "")}
      </div></header></div>`;
  const foot = $("#foot");
  foot.innerHTML = `${links.length > 1 ? `<nav class="mobile-dock" aria-label="Mobile navigation" style="grid-template-columns:repeat(${links.length},1fr)">${links.map(([h, , s]) => `<a href="/${h}" ${h === active ? 'aria-current="page"' : ""}>${svg(ICON[h])}${s}</a>`).join("")}</nav>` : ""}
    <div class="overlay drawer-overlay" id="consign-drawer" aria-hidden="true"><div class="drawer-panel" role="dialog" aria-modal="true"><div class="card-header"><h3 class="card-title" id="consign-drawer-title">Details</h3><button type="button" class="icon-btn" data-close-drawer aria-label="Close">×</button></div><div id="consign-drawer-body" class="stack-md"></div></div></div>`;
  UI.applyTheme(document.documentElement.getAttribute("data-theme") || "light");
  UI.positionNavPill(); document.fonts?.ready.then(UI.positionNavPill); setTimeout(UI.positionNavPill, 80);
  if (me) UI.setConnectionStatus("pending", "Signed in");
  if (me) {
    const tgSub = role === "shop_cashier"
      ? "Get sale and stock alerts in Telegram. No password is shared."
      : "Get alerts and co-sign deliveries from Telegram. No password is shared.";
    const openAccount = () => {
      openSheet("Account", `<div><div class="card-eyebrow">Signed in as</div><div style="font-weight:800;font-size:15px;margin-top:4px">${esc(cleanName(me.user.label))}</div><div class="sub">${esc(ROLE_NAME[role])}</div></div>
        ${role === "distributor_admin" && !isDemoUser(me.user.id) ? `<div class="account-section"><div class="card-eyebrow">Invite code for your shops</div><div class="row-inline" style="margin-top:4px"><span class="mono" style="font-weight:800;font-size:22px;letter-spacing:.06em">${esc(me.user.dist)}</span><button type="button" class="copy-btn" data-copy="${esc(me.user.dist)}">Copy</button></div><div class="sub">Shops enter this on the sign-in page under "Join as a shop".</div></div>` : ""}
        ${me.ledgers.length ? `<div class="field account-section"><label for="ledgersel">Shop and distributor</label><select class="select" id="ledgersel">${me.ledgers.map((l) => `<option value="${esc(l.id)}" ${l.id === getLedger() ? "selected" : ""}>${esc(cleanName(l.shop))} with ${esc(cleanName(l.dist))}</option>`).join("")}</select></div>` : ""}
        ${role !== "funder" && role !== "field_rep" ? '<div id="tg-box" class="stack-sm account-section"><div class="card-eyebrow">Telegram alerts</div><div class="sub" id="tg-text">Checking…</div><div class="row-inline" id="tg-actions"></div></div>' : ""}
        ${isDemoUser(me.user.id) ? '<p class="sub">Testnet demo using a shared public password.</p>' : ""}`,
        `<button class="btn btn-danger" id="signout">Sign out</button>`);
      const ls = $("#ledgersel"); if (ls) ls.onchange = (e) => { sessionStorage.setItem("consign-ledger", e.target.value); location.reload(); };
      $("#signout").onclick = signOut;
      if ($("#tg-box")) setupTelegram(false);
    };
    async function setupTelegram(checking = false, keepLink = null) {
      const text = $("#tg-text"), acts = $("#tg-actions");
      if (!text || !acts || !text.isConnected) return;
      try {
        const t = await api("/api/telegram");
        if (!text.isConnected) return;
        if (!t.enabled) { text.textContent = "Not set up on this server yet."; acts.innerHTML = ""; return; }
        if (t.linked) {
          text.textContent = "Connected. You get delivery, sale and missing-stock alerts in Telegram.";
          acts.innerHTML = '<button type="button" class="btn btn-sm" id="tg-off">Disconnect</button>';
          $("#tg-off").onclick = async () => {
            const btn = $("#tg-off"); btn.disabled = true;
            try { await api("/api/telegram/unlink", {}); toast("Telegram disconnected."); await setupTelegram(false); }
            catch (e) { toast(humanError(e), true); if (btn.isConnected) btn.disabled = false; }
          };
        } else if (checking && keepLink) {
          text.textContent = "Not linked yet — open the link and tap Start in Telegram, then tap I connected again.";
          acts.innerHTML = `<a class="btn-graphic" target="_blank" rel="noopener" href="${esc(keepLink)}">Open @${esc(t.bot)}</a><button type="button" class="btn" id="tg-done">I connected</button>`;
          $("#tg-done").onclick = () => setupTelegram(true, keepLink);
        } else {
          text.textContent = tgSub;
          acts.innerHTML = '<button type="button" class="btn-graphic" id="tg-on">Connect Telegram</button>';
          $("#tg-on").onclick = async () => {
            const btn = $("#tg-on"); btn.disabled = true;
            try {
              const c = await api("/api/telegram/code", {});
              if (!text.isConnected) return;
              text.textContent = "Open the link, then press Start in Telegram. It works once and expires in " + c.expires_minutes + " minutes.";
              acts.innerHTML = '<a class="btn-graphic" target="_blank" rel="noopener" id="tg-link">Open @' + esc(t.bot) + '</a><button type="button" class="btn" id="tg-done">I connected</button>';
              $("#tg-link").href = c.link;
              $("#tg-done").onclick = () => setupTelegram(true, c.link);
            } catch (e) { toast(humanError(e), true); if (btn.isConnected) btn.disabled = false; }
          };
        }
      } catch { if (text.isConnected) text.textContent = "Could not check Telegram right now."; }
    }
    $("#whoBtn").onclick = openAccount;
  }
  if (!me && publicOk) return { user: null, ledgers: [] };
  if (!me || !(allowed.includes("*") || allowed.includes(role))) { await signInCard(me, allowed); return null; }
  if (role === "distributor_admin" && !me.ledgers.length && active !== "verify.html") {
    document.title = "Consign – Invite your first shop";
    UI.setConnectionStatus("online", "Ready — share invite code");
    $("main").innerHTML = `<div class="login-wrap"><section class="card" style="padding:24px"><div class="card-eyebrow">Getting started</div><h1 class="page-title" style="margin-top:4px">Welcome, ${esc(me.user.label.match(/\(([^)]+)\)/)?.[1] || first)}</h1>
      <p class="sub">You have no shops yet. Give this invite code to your first shop. They open Consign, choose "Join as a shop" and enter it.</p>
      <div class="mono" id="invite" style="font-weight:800;font-size:30px;letter-spacing:.08em;margin:14px 0">${esc(me.user.dist)}</div>
      <div class="row-inline"><button type="button" class="btn-graphic" id="copy-invite">Copy invite code</button><button type="button" class="btn" id="refresh-shops">Check for shops</button></div>
      <ol class="sub" style="margin:16px 0 0;padding-left:18px;display:grid;gap:6px"><li>The shop joins with your code and gets its own ledger with you.</li><li>Once your first shop joins, refresh this page to open your dashboard, add products, and send stock.</li><li>Each sale the shop rings up pays you wholesale over Fiber.</li></ol></section></div>`;
    $("#copy-invite").onclick = () => UI.copyText(me.user.dist, $("#copy-invite"));
    $("#refresh-shops").onclick = () => location.reload();
    return null;
  }
  return me;
}

async function signInCard(me, allowed) {
  const main = $("main");
  document.title = me ? "Consign – Wrong role" : "Consign – Sign in";
  if (me) {
    main.innerHTML = `<div class="login-wrap"><section class="card" style="padding:24px"><div class="card-eyebrow">Wrong page for your role</div><h1 class="page-title" style="margin-top:4px">This page is not for you</h1>
      <p class="sub">You are signed in as ${esc(ROLE_NAME[me.user.role])}. This page is for: ${allowed.map((r) => ROLE_NAME[r] || r).join(", ")}.</p>
      <div class="row-inline" style="margin-top:14px"><a class="btn-graphic" href="${HOME[me.user.role]}">Go to my page</a><button type="button" class="btn" id="so2">Sign out</button></div></section></div>`;
    $("#so2").onclick = signOut; return;
  }
  const demo = await fetch("/api/demo-users").then((r) => r.json());
  const sub = { distributor_admin: "Sets rates, restocks, reads the books", field_rep: "Counts the shelf blind", shop_owner: "Runs the till, co-signs, pays", shop_cashier: "Rings up sales only", funder: "Read-only portfolio" };
  const field = (id, label, attrs = "") => `<div class="field"><label for="${id}">${label}</label><input class="input" id="${id}" ${attrs}></div>`;
  main.innerHTML = `<div class="login-wrap"><section class="card" style="padding:24px"><div class="card-eyebrow">Welcome</div><h1 class="page-title" style="margin-top:4px">Consign</h1>
    <p class="sub">Leave stock with a shop on credit. The shop pays wholesale on each sale, over Fiber.</p>
    <div class="filter-row auth-tabs" role="tablist" style="margin:14px 0"><button type="button" class="chip" role="tab" data-t="in" aria-selected="true" aria-pressed="true">Sign in</button><button type="button" class="chip" role="tab" data-t="dist" aria-selected="false" aria-pressed="false">New distributor</button><button type="button" class="chip" role="tab" data-t="shop" aria-selected="false" aria-pressed="false">Join as a shop</button></div>
    <form id="f-in" class="stack-md" data-panel="in">${field("in-u", "Username", 'autocomplete="username" autocapitalize="none" spellcheck="false" required')}${field("in-p", "Password", 'type="password" autocomplete="current-password" required')}<button type="submit" class="btn-graphic">Sign in</button></form>
    <form id="f-dist" class="stack-md" data-panel="dist" hidden><p class="sub">Create the account for your distribution business. You get an invite code to give your shops.</p>${field("d-b", "Business name", 'autocomplete="organization" maxlength="60" placeholder="e.g. Northgate Wholesale" required')}${field("d-u", "Choose a username", 'autocomplete="username" autocapitalize="none" spellcheck="false" minlength="3" maxlength="24" pattern="[a-zA-Z0-9_]{3,24}" title="3 to 24 letters, numbers, or underscores" placeholder="e.g. northgate_admin" required')}${field("d-p", "Choose a password (8+ characters)", 'type="password" autocomplete="new-password" minlength="8" required')}<button type="submit" class="btn-graphic">Create distributor account</button></form>
    <form id="f-shop" class="stack-md" data-panel="shop" hidden><p class="sub">Your distributor gives you an invite code. Enter it to open your shop's ledger with them.</p>${field("s-c", "Distributor invite code", 'autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="e.g. D4F2A1" required')}${field("s-n", "Shop name", 'maxlength="60" placeholder="e.g. Mama Ngozi Provisions" required')}${field("s-u", "Choose a username", 'autocomplete="username" autocapitalize="none" spellcheck="false" minlength="3" maxlength="24" pattern="[a-zA-Z0-9_]{3,24}" title="3 to 24 letters, numbers, or underscores" placeholder="e.g. mama_ngozi" required')}${field("s-p", "Choose a password (8+ characters)", 'type="password" autocomplete="new-password" minlength="8" required')}<button type="submit" class="btn-graphic">Open my shop</button></form>
    <div class="msg" id="lm" hidden role="status" style="margin-top:10px"></div>
    <details style="margin-top:18px"><summary class="sub" style="cursor:pointer;font-weight:700">Just looking? Try the public demo</summary>
      <p class="sub" style="margin-top:10px">Pick any demo role below to sign in (shared testnet password: <code>${esc(demo.password)}</code>).</p>
      <form id="f-demo"><div class="demo-who" role="group" aria-label="Demo users">${demo.users.map((u, i) => `<button type="button" class="pick" data-u="${u.id}" aria-pressed="${i === 0}">${esc(cleanName(u.label))}<small>${esc(sub[u.role] || ROLE_NAME[u.role])}</small></button>`).join("")}</div>
      <input type="hidden" id="lu" value="${demo.users[0]?.id || ""}"><input type="hidden" id="lp" value="${esc(demo.password)}"><button type="submit" class="btn-graphic" style="margin-top:8px">Enter the demo</button></form></details>
    <p class="sub" style="margin-top:14px;text-align:center"><a href="/verify.html" class="text-link">Or open the public passport verifier (no sign-in needed) →</a></p></section></div>`;
  if (!demo.users.length) main.querySelector("details")?.remove();
  const panels = [...main.querySelectorAll("[data-panel]")], chips = [...main.querySelectorAll("[data-t]")];
  chips.forEach((c) => c.onclick = () => { chips.forEach((x) => { const on = x === c; x.setAttribute("aria-pressed", String(on)); x.setAttribute("aria-selected", String(on)); }); panels.forEach((p) => { p.hidden = p.dataset.panel !== c.dataset.t; }); $("#lm").hidden = true; });
  main.querySelectorAll(".demo-who .pick").forEach((b) => b.onclick = () => { $("#lu").value = b.dataset.u; main.querySelectorAll(".demo-who .pick").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); });
  const submit = (form, path, bodyOf) => form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button[type=submit]"); btn.disabled = true;
    try {
      const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(bodyOf()) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error);
      sessionStorage.setItem("consign-token", j.token); sessionStorage.removeItem("consign-ledger");
      location.href = HOME[j.user.role];
    } catch (err) { say($("#lm"), humanError(err), "bad"); btn.disabled = false; }
  };
  submit($("#f-in"), "/api/login", () => ({ id: $("#in-u").value, pw: $("#in-p").value }));
  if ($("#f-demo")) submit($("#f-demo"), "/api/login", () => ({ id: $("#lu").value, pw: $("#lp").value }));
  submit($("#f-dist"), "/api/signup/distributor", () => ({ business: $("#d-b").value, username: $("#d-u").value, password: $("#d-p").value }));
  submit($("#f-shop"), "/api/signup/shop", () => ({ code: $("#s-c").value, shop: $("#s-n").value, username: $("#s-u").value, password: $("#s-p").value }));
}

const signOut = () => { sessionStorage.removeItem("consign-token"); sessionStorage.removeItem("consign-ledger"); location.href = "/index.html"; };

// Barcode helper: camera scan where the browser supports it, otherwise a text box (USB scanners type into it).
export async function scanOnce(video) {
  if (!("BarcodeDetector" in window)) throw new Error("This browser cannot scan with the camera. Type or paste the barcode instead.");
  const det = new BarcodeDetector({ formats: ["ean_13", "ean_8", "code_128", "upc_a"] });
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
  video.srcObject = stream; await video.play();
  try {
    for (let i = 0; i < 150; i++) {
      const found = await det.detect(video);
      if (found.length) return found[0].rawValue;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("No barcode seen. Try again.");
  } finally { stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; }
}

// The page body stays hidden until we know who is signed in, so a signed-out visitor never sees an empty dashboard first.
export async function boot(active, allowed = ["*"], publicOk = false) {
  const show = () => document.body.classList.add("boot-ready");
  const safety = setTimeout(show, 6000);
  try { return await bootInner(active, allowed, publicOk); } finally { clearTimeout(safety); show(); }
}

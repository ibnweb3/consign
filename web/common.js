// Shared bits: API calls with the signed-in session, the page header and nav, theme, sheets, toasts, sign-in, small helpers.
import { SVG } from "/art.js";
export { SVG };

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
export const $ = (s, el = document) => el.querySelector(s);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const short = (h) => (h && h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h || "");
export const money = (n) => `${Math.round(n * 100) / 100} tu`;
export function say(el, text, kind = "") { el.className = `msg ${kind}`; el.textContent = text; el.hidden = !text; }
export const sha256Hex = async (buf) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map((b) => b.toString(16).padStart(2, "0")).join("");
export const relTime = (iso) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 45) return "just now"; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`; return `${Math.round(s / 86400)} d ago`;
};

// ---------- fonts, theme ----------
if (!document.getElementById("consign-fonts")) {
  const l = document.createElement("link"); l.id = "consign-fonts"; l.rel = "stylesheet";
  l.href = "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap";
  document.head.append(l);
}
export function currentTheme() { return document.documentElement.getAttribute("data-theme") || "light"; }
export function applyTheme(t) {
  document.documentElement.setAttribute("data-theme", t);
  try { localStorage.setItem("consign-theme", t); } catch { /* private mode */ }
  const b = $("#themeBtn"); if (b) { b.innerHTML = t === "dark" ? SVG.sun : SVG.moon; b.setAttribute("aria-label", t === "dark" ? "Switch to light mode" : "Switch to dark mode"); }
}
(() => { let t = "light"; try { t = localStorage.getItem("consign-theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"); } catch { /* ignore */ } document.documentElement.setAttribute("data-theme", t); })();

// ---------- ripple, toasts, sheets ----------
document.addEventListener("pointerdown", (e) => {
  const host = e.target.closest(".ripple-host"); if (!host || host.disabled) return;
  const rect = host.getBoundingClientRect(), wave = document.createElement("span"), size = Math.max(rect.width, rect.height);
  wave.className = "ripple-wave" + (host.classList.contains("gbtn-primary") || host.classList.contains("gbtn-danger") ? "" : " dark-ripple");
  wave.style.width = wave.style.height = `${size}px`; wave.style.left = `${e.clientX - rect.left}px`; wave.style.top = `${e.clientY - rect.top}px`;
  host.appendChild(wave); setTimeout(() => wave.remove(), 540);
});
function ensureRoots() {
  if (!$("#overlayRoot")) document.body.insertAdjacentHTML("beforeend", '<div id="overlayRoot"></div><div class="toast-stack" id="toastStack" aria-live="polite"></div>');
}
export function toast(msg, isErr = false) {
  ensureRoots();
  const el = document.createElement("div"); el.className = "toast"; el.setAttribute("role", isErr ? "alert" : "status");
  el.innerHTML = `${isErr ? SVG.alert : SVG.check}<span>${esc(msg)}</span><div class="toast-bar" style="background:${isErr ? "var(--crimson)" : "var(--emerald)"}"></div>`;
  $("#toastStack").appendChild(el);
  setTimeout(() => { el.style.opacity = "0"; el.style.transform = "translateY(8px)"; el.style.transition = "all .2s ease"; setTimeout(() => el.remove(), 220); }, isErr ? 5200 : 2800);
}
export function closeSheet() { const r = $("#overlayRoot"); if (r) r.innerHTML = ""; }
// A slide-over on desktop, a bottom sheet on phones. bodyHtml and footHtml are trusted markup built with esc().
export function openSheet(title, bodyHtml, footHtml = "", drawer = false) {
  ensureRoots();
  $("#overlayRoot").innerHTML = `<div class="overlay ${drawer ? "drawer" : ""}" id="ov"><div class="${drawer ? "drawer-box" : "modal-box"}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="grab-handle"></div><div class="sheet-head"><div class="sheet-title">${esc(title)}</div><button class="icon-gbtn ripple-host" id="sheetx" aria-label="Close">${SVG.x}</button></div>
    <div class="sheet-body">${bodyHtml}</div>${footHtml ? `<div class="sheet-foot">${footHtml}</div>` : ""}</div></div>`;
  $("#ov").addEventListener("click", (e) => { if (e.target.id === "ov") closeSheet(); });
  $("#sheetx").onclick = closeSheet; $("#sheetx").focus();
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });

// ---------- pages and header ----------
const ICON = {
  "index.html": '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/>',
  "rep.html": '<rect x="5" y="4" width="14" height="17" rx="3"/><path d="M9 12.5l2 2 4-4.5"/>',
  "shop.html": '<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  "funder.html": '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  "verify.html": '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>',
};
const PAGES = [
  ["index.html", "Overview", ["distributor_admin"]],
  ["rep.html", "Stock count", ["field_rep", "distributor_admin"]],
  ["shop.html", "Shop till", ["shop_owner", "shop_cashier"]],
  ["funder.html", "Funder", ["funder", "distributor_admin"]],
  ["verify.html", "Passport & verify", ["*"]],
];
const SHORT = { "Passport & verify": "Verify" };
const ROLE_NAME = { distributor_admin: "Distributor admin", field_rep: "Field rep", shop_owner: "Shop owner", shop_cashier: "Shop cashier", funder: "External funder" };
const HOME = { distributor_admin: "/index.html", field_rep: "/rep.html", shop_owner: "/shop.html", shop_cashier: "/shop.html", funder: "/funder.html" };
const svgIcon = (p) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;

function placePills() {
  const mk = (navSel, pillSel) => {
    const n = $(navSel), p = $(pillSel); if (!n || !p || !n.getClientRects().length) return;
    const a = n.querySelector("[aria-current=page]"); if (!a) { p.style.display = "none"; return; }
    p.style.width = `${a.offsetWidth}px`; p.style.transform = `translateX(${a.offsetLeft}px)`;
  };
  mk("#desktopNav", "#desktopPill"); mk("#mobileNav", "#mobilePill");
}
addEventListener("resize", placePills);

// Draws the header, and a sign-in card when nobody is signed in or the role does not fit the page.
export async function boot(active, allowed = ["*"], publicOk = false) {
  let me = null;
  if (tok()) { try { me = await api("/api/me"); } catch { sessionStorage.removeItem("consign-token"); } }
  const role = me?.user.role;
  const links = PAGES.filter(([h, , r]) => !me ? (publicOk && h === "verify.html") : r.includes("*") || r.includes(role));
  if (me) {
    const cur = getLedger();
    if (!me.ledgers.find((l) => l.id === cur)) sessionStorage.setItem("consign-ledger", me.ledgers[0]?.id || "");
  }
  const home = me ? HOME[role] : "/verify.html";
  const initials = me ? (me.user.label.match(/\(([^)]+)\)/)?.[1] || me.user.label).split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() : "";
  $("#head").innerHTML = `<header class="header"><div class="header-inner">
    <a class="brand" href="${home}" aria-label="Consign home"><div class="brand-mark"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M9 12h6M12 9v6"/></svg></div>
      <div><div class="brand-name">Consign</div><div class="brand-tag">Fiber Testnet</div></div></a>
    <nav class="seg-nav" id="desktopNav" aria-label="Pages"><div class="seg-pill" id="desktopPill"></div>${links.map(([h, t]) => `<a class="seg-btn" href="/${h}" ${h === active ? 'aria-current="page"' : ""}>${t}</a>`).join("")}</nav>
    <div class="header-right">
      <span class="node-pill" title="Everything here runs on Fiber and CKB testnet. No real value." style="cursor:default"><span class="pulse-dot"></span>Testnet</span>
      <button class="icon-gbtn ripple-host" id="themeBtn"></button>
      ${me ? `<button class="node-pill who-btn ripple-host" id="whoBtn" aria-label="Account and settings"><span class="avatar" aria-hidden="true">${esc(initials)}</span><span>${esc(ROLE_NAME[role])}</span></button>` : ""}
    </div></div></header>
    <div class="notice-bar" role="note">Public testnet demo: sales are staged customers, seed history is labelled mock, payments between nodes are real testnet payments.</div>`;
  if (links.length) document.body.insertAdjacentHTML("beforeend", `<nav class="mobile-dock" id="mobileNav" aria-label="Pages"><div class="mobile-pill" id="mobilePill"></div>${links.map(([h, t]) => `<a class="mobile-tab" href="/${h}" style="text-decoration:none" ${h === active ? 'aria-current="page"' : ""}>${svgIcon(ICON[h])}<span>${SHORT[t] || t}</span></a>`).join("")}</nav>`);
  document.querySelectorAll(".mobile-tab[aria-current=page]").forEach((a) => a.classList.add("active"));
  ensureRoots(); applyTheme(currentTheme());
  $("#themeBtn").onclick = () => applyTheme(currentTheme() === "dark" ? "light" : "dark");
  addEventListener("keydown", (e) => { if (e.target.matches("input,select,textarea") || e.metaKey || e.ctrlKey) return; if (e.key === "t" || e.key === "T") $("#themeBtn").click(); });
  placePills(); document.fonts?.ready.then(placePills); setTimeout(placePills, 60);
  if (me) {
    $("#whoBtn").onclick = () => {
      openSheet("Account", `<div class="setting-block"><div class="eyebrow">Signed in as</div><div style="font-weight:800;font-size:15px">${esc(me.user.label)}</div><div class="sub">${esc(ROLE_NAME[role])}</div></div>
        ${me.ledgers.length ? `<div class="setting-block"><label class="field-lbl" for="ledgersel">Shop and distributor</label><select class="select" id="ledgersel">${me.ledgers.map((l) => `<option value="${esc(l.id)}" ${l.id === getLedger() ? "selected" : ""}>${esc(l.shop)} with ${esc(l.dist)}</option>`).join("")}</select></div>` : ""}
        <div class="setting-block"><div class="eyebrow">Appearance</div><button class="gbtn ripple-host" id="themeBtn2">${currentTheme() === "dark" ? SVG.sun : SVG.moon} Switch to ${currentTheme() === "dark" ? "light" : "dark"} mode</button></div>
        <p class="sub">Everything here is Fiber and CKB testnet. Demo users share one public password on purpose.</p>`,
        `<button class="gbtn gbtn-danger ripple-host" id="signout">Sign out</button>`);
      const ls = $("#ledgersel"); if (ls) ls.onchange = (e) => { sessionStorage.setItem("consign-ledger", e.target.value); location.reload(); };
      $("#themeBtn2").onclick = () => { applyTheme(currentTheme() === "dark" ? "light" : "dark"); closeSheet(); };
      $("#signout").onclick = () => { sessionStorage.removeItem("consign-token"); sessionStorage.removeItem("consign-ledger"); location.href = "/verify.html"; };
    };
  }
  if (!me && publicOk) return { user: null, ledgers: [] };
  if (!me || !(allowed.includes("*") || allowed.includes(role))) { await signInCard(me, allowed); return null; }
  return me;
}

async function signInCard(me, allowed) {
  const demo = await fetch("/api/demo-users").then((r) => r.json());
  const main = $("main");
  const sub = { distributor_admin: "Sets rates, restocks, reads the books", field_rep: "Counts the shelf blind", shop_owner: "Runs the till, co-signs, pays", shop_cashier: "Rings up sales only", funder: "Read-only portfolio" };
  main.innerHTML = `<div class="login-wrap"><section class="login-card card" style="padding:26px"><div class="eyebrow">${me ? "Wrong role for this page" : "Sign in"}</div><h1 style="margin-top:4px">${me ? "This page is not for your role" : "Choose who you are"}</h1>
    <p class="sub" style="margin-top:8px">${me ? `You are signed in as ${esc(ROLE_NAME[me.user.role])}. This page is for: ${allowed.map((r) => ROLE_NAME[r] || r).join(", ")}. Pick another demo user to continue.` : "This is a public testnet demo, so every demo user shares one password, shown here on purpose. Each role sees and can do different things."}</p>
    <form id="lf"><div class="demo-who" role="group" aria-label="Demo users">${demo.users.map((u, i) => `<button type="button" class="pick" data-u="${u.id}" aria-pressed="${i === 0}">${esc(u.label)}<small>${esc(sub[u.role] || ROLE_NAME[u.role])}</small></button>`).join("")}</div>
    <input type="hidden" id="lu" value="${demo.users[0].id}">
    <div class="row"><label>Password <input id="lp" type="text" value="${esc(demo.password)}" autocomplete="off" spellcheck="false" style="width:170px"></label><button type="submit">Sign in</button></div></form>
    <div class="msg" id="lm" hidden role="status" style="margin-top:10px"></div></section></div>`;
  main.querySelectorAll(".demo-who .pick").forEach((b) => b.onclick = () => { $("#lu").value = b.dataset.u; main.querySelectorAll(".demo-who .pick").forEach((x) => x.setAttribute("aria-pressed", String(x === b))); });
  $("#lf").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: $("#lu").value, pw: $("#lp").value }) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error);
      sessionStorage.setItem("consign-token", j.token); sessionStorage.removeItem("consign-ledger");
      location.href = HOME[j.user.role];
    } catch (err) { say($("#lm"), err.message, "bad"); }
  };
}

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

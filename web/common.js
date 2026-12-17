// Shared bits: API calls with the signed-in session, the page header, sign-in, small helpers.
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

const PAGES = [
  ["index.html", "Distributor", ["distributor_admin"]],
  ["rep.html", "Stock count", ["field_rep", "distributor_admin"]],
  ["shop.html", "Shop till", ["shop_owner", "shop_cashier"]],
  ["funder.html", "Funder", ["funder", "distributor_admin"]],
  ["verify.html", "Verify", ["*"]],
];
const ROLE_NAME = { distributor_admin: "Distributor admin", field_rep: "Field rep", shop_owner: "Shop owner", shop_cashier: "Shop cashier", funder: "External funder" };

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
  $("#head").innerHTML = `<header><div class="bar"><span class="brand">Consign</span>
    <nav aria-label="Pages">${links.map(([h, t]) => `<a href="/${h}" ${h === active ? 'aria-current="page"' : ""}>${t}</a>`).join("")}</nav>
    <span class="who">${me ? `${esc(ROLE_NAME[role])} · ${esc(me.user.label)}
      <label class="sr">Ledger <select id="ledgersel">${me.ledgers.map((l) => `<option value="${esc(l.id)}" ${l.id === getLedger() ? "selected" : ""}>${esc(l.shop)} with ${esc(l.dist)}</option>`).join("")}</select></label>
      <button class="ghost" id="signout">Sign out</button>` : ""}</span>
    <span class="unit">Fiber testnet. No real value.</span></div></header>`;
  if (me) {
    $("#ledgersel").onchange = (e) => { sessionStorage.setItem("consign-ledger", e.target.value); location.reload(); };
    $("#signout").onclick = () => { sessionStorage.removeItem("consign-token"); sessionStorage.removeItem("consign-ledger"); location.reload(); };
  }
  if (!me && publicOk) return { user: null, ledgers: [] };
  if (!me || !(allowed.includes("*") || allowed.includes(role))) { await signInCard(me, allowed); return null; }
  return me;
}

async function signInCard(me, allowed) {
  const demo = await fetch("/api/demo-users").then((r) => r.json());
  const main = $("main");
  main.innerHTML = `<section style="max-width:520px"><h1>${me ? "This page is not for your role" : "Sign in"}</h1>
    <p class="sub">${me ? `You are signed in as ${esc(ROLE_NAME[me.user.role])}. This page is for: ${allowed.map((r) => ROLE_NAME[r] || r).join(", ")}. Pick another demo user to continue.` : "This is a public testnet demo, so every demo user shares one password, shown here on purpose. Each role sees and can do different things."}</p>
    <form id="lf" class="row" style="margin-top:8px"><label>Demo user <select id="lu">${demo.users.map((u) => `<option value="${u.id}">${esc(u.label)}</option>`).join("")}</select></label>
    <label>Password <input id="lp" type="text" value="${esc(demo.password)}" autocomplete="off" spellcheck="false"></label><button type="submit">Sign in</button></form>
    <div class="msg" id="lm" hidden role="status"></div></section>`;
  $("#lf").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await fetch("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: $("#lu").value, pw: $("#lp").value }) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error);
      sessionStorage.setItem("consign-token", j.token); sessionStorage.removeItem("consign-ledger");
      const home = { distributor_admin: "/index.html", field_rep: "/rep.html", shop_owner: "/shop.html", shop_cashier: "/shop.html", funder: "/funder.html" }[j.user.role];
      location.href = home;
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

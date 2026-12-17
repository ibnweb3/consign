export async function api(path, body) {
  const admin = sessionStorage.getItem("consign-admin") || "";
  const r = await fetch(path, body ? { method: "POST", headers: { "content-type": "application/json", "x-admin-key": admin }, body: JSON.stringify(body) } : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
export const $ = (s, el = document) => el.querySelector(s);
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const short = (h) => (h && h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h || "");
export const money = (n) => `${Math.round(n * 100) / 100} tu`;
export function head(active) {
  const links = [["index.html", "Distributor"], ["shop.html", "Shop"], ["verify.html", "Verify and passport"]];
  return `<header><div class="bar"><span class="brand">Consign</span><nav aria-label="Pages">${links
    .map(([h, t]) => `<a href="/${h}" ${h === active ? 'aria-current="page"' : ""}>${t}</a>`).join("")}</nav>
    <span class="unit">Fiber testnet. 1 tu = 0.01 CKB, no real value.</span></div></header>`;
}
export function say(el, text, kind = "") { el.className = `msg ${kind}`; el.textContent = text; el.hidden = !text; }

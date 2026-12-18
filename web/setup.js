// First-run setup for the installed edition: fund the wallets from the testnet faucet, open the till-to-distributor channel.
import { api, $, esc, boot, toast, say, humanError } from "/common.js";
await boot("setup.html", ["*"], true);

const WALLETS = [
  { who: "till", name: "Till wallet", note: "Pays your distributor node on behalf of the shops. Needs 520 CKB or more." },
  { who: "dist", name: "Distributor node wallet", note: "Used when channels are opened toward your node." },
  { who: "anchor", name: "Anchor wallet", note: "Pays the tiny fee to publish your log fingerprint on CKB." },
];
let st = null;

const fmt = (n) => (n == null ? "checking…" : `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} CKB`);
function draw() {
  if (!st) return;
  const w = { till: st.till, dist: st.dist, anchor: st.anchor };
  $("#wallets").innerHTML = WALLETS.map(({ who, name, note }) => {
    const x = w[who], ok = x && x.ckb != null && x.ckb >= (who === "till" ? st.min_channel_ckb : 100);
    return `<div class="list-row" style="align-items:flex-start;gap:12px;flex-wrap:wrap">
      <div class="list-main" style="min-width:0"><div class="list-title">${esc(name)} <span class="badge ${ok ? "badge-live" : "badge-neutral"}">${ok ? "Ready" : "Needs funds"}</span></div>
        <div class="list-meta">${esc(note)}</div>
        <div class="list-meta mono" style="word-break:break-all">${x ? esc(x.address) : "Node is starting…"}</div></div>
      <div class="row-inline" style="gap:8px"><b class="tabular">${x ? fmt(x.ckb) : "—"}</b>
        <button type="button" class="btn btn-sm" data-fund="${who}" ${x ? "" : "disabled"}>Get test CKB</button></div></div>`;
  }).join("");
  const ch = st.channel, tillOk = st.till?.ckb != null && st.till.ckb >= st.min_channel_ckb;
  $("#channel").innerHTML = ch.ready
    ? '<span class="badge badge-live">Channel open</span> <span class="sub">The till can pay your node. You are ready.</span>'
    : ch.pending
      ? '<span class="badge badge-neutral">Opening…</span> <span class="sub">This takes about two minutes. You can leave this page open.</span>'
      : `<button type="button" class="btn-graphic" id="open-ch" ${tillOk ? "" : "disabled"}>Open channel</button>${tillOk ? "" : '<span class="sub" style="margin-left:10px">Fund the till wallet first.</span>'}`;
  $("#lan").innerHTML = st.lan.length ? `Shops on the same Wi-Fi can open <b>${st.lan.map(esc).join("</b> or <b>")}</b> in their browser.` : "";
  const tg = $("#tg");
  if (st.telegram?.enabled) tg.innerHTML = `<span class="badge badge-ok">Connected</span> <span class="sub">Bot @${esc(st.telegram.bot)}. After you create your account, open Account and choose Connect Telegram.</span>`;
  else if (!tg.querySelector("input")) tg.innerHTML = '<div class="field"><label for="tg-token">Bot token</label><input class="input" id="tg-token" type="password" autocomplete="off" spellcheck="false" placeholder="123456789:AAH..."></div><div class="row-inline"><button type="button" class="btn-graphic" id="tg-save">Connect bot</button></div>';
  $("#go").textContent = st.has_account ? "Go to sign in" : "Create my account";
}
async function refresh() { try { st = await api("/api/setup"); draw(); } catch (e) { say($("#msg"), humanError(e), "bad"); } }
document.addEventListener("click", async (e) => {
  if (e.target.closest("#tg-save")) {
    const btn = e.target.closest("#tg-save"); btn.disabled = true;
    try { const r = await api("/api/setup/telegram", { token: $("#tg-token").value }); toast("Telegram bot @" + r.bot + " connected."); await refresh(); }
    catch (err) { say($("#msg"), humanError(err), "bad"); btn.disabled = false; }
    return;
  }
  const f = e.target.closest("[data-fund]"), o = e.target.closest("#open-ch");
  if (!f && !o) return;
  const b = f || o; b.disabled = true;
  try {
    if (f) { await api("/api/setup/fund", { who: f.dataset.fund }); toast("Faucet claim sent. Funds arrive in about a minute."); }
    else { await api("/api/setup/channel", {}); toast("Channel opening. This takes about two minutes."); }
  } catch (err) { toast(humanError(err), true); }
  await refresh();
});
await refresh();
setInterval(refresh, 8000);

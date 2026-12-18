/* =========================================================
   Consign Shared UI Runtime — consign-ui.js
   Theme persistence, sliding pill nav, pointer-ripple
   physics, duotone inline SVG icons & SKU art, drawers,
   modals, toasts, 3D passport tilt/flip, deterministic
   QR matrix preview SVG, Web Crypto SHA-256 chain verifier,
   and clean window.ConsignHooks bridge.
   No server-sent event streams. Zero external dependencies.
   ========================================================= */

(function (global) {
  "use strict";

  const THEME_KEY = "consign_theme";

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function shortHash(hash, head = 8, tail = 6) {
    if (!hash || typeof hash !== "string") return "—";
    if (hash.length <= head + tail + 3) return hash;
    return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
  }

  /* ---------- Duotone Inline SVG Icons & Product Art ---------- */
  const icons = {
    logo: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L3 7v10l9 5 9-5V7l-9-5z"/><path d="M12 22V12"/><path d="M21 7l-9 5-9-5"/><circle cx="12" cy="12" r="2.2" fill="currentColor"/></svg>`,
    sun: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`,
    moon: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>`,
    copy: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>`,
    check: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>`
  };

  function skuArt(key) {
    const k = String(key || "").toLowerCase();
    if (k.includes("biscuit") || k.includes("cookie")) {
      return `<svg width="38" height="38" viewBox="0 0 40 40" fill="none"><rect x="7" y="10" width="26" height="20" rx="5" fill="#F6D5A0" stroke="#9F5D14" stroke-width="1.8"/><rect x="11" y="14" width="18" height="12" rx="3" fill="#FFF3DC" stroke="#C67D24" stroke-width="1.2"/><circle cx="16" cy="20" r="1.4" fill="#9F5D14"/><circle cx="20" cy="18" r="1.4" fill="#9F5D14"/><circle cx="24" cy="21" r="1.4" fill="#9F5D14"/></svg>`;
    }
    if (k.includes("water") || k.includes("bottle")) {
      return `<svg width="38" height="38" viewBox="0 0 40 40" fill="none"><rect x="16" y="4" width="8" height="5" rx="1.5" fill="#175CD3"/><path d="M14 12a3 3 0 013-3h6a3 3 0 013 3l1 4v17a3 3 0 01-3 3H16a3 3 0 01-3-3V16l1-4z" fill="#D6E8FF" stroke="#175CD3" stroke-width="1.8"/><rect x="13.5" y="18" width="13" height="8" rx="1.5" fill="#84B9FF" fill-opacity="0.7"/></svg>`;
    }
    if (k.includes("milk") || k.includes("tin")) {
      return `<svg width="38" height="38" viewBox="0 0 40 40" fill="none"><rect x="10" y="9" width="20" height="23" rx="4" fill="#E8F4EF" stroke="#0F5F4A" stroke-width="1.8"/><ellipse cx="20" cy="10" rx="10" ry="3" fill="#CFE9DE" stroke="#0F5F4A" stroke-width="1.6"/><path d="M10 21h20" stroke="#0F5F4A" stroke-width="1.5" stroke-dasharray="2.5 2"/><circle cx="20" cy="26.5" r="2.2" fill="#0F5F4A" fill-opacity="0.25"/></svg>`;
    }
    if (k.includes("noodle") || k.includes("ramen")) {
      return `<svg width="38" height="38" viewBox="0 0 40 40" fill="none"><rect x="8" y="11" width="24" height="19" rx="5" fill="#FFE4D6" stroke="#B42318" stroke-width="1.8"/><path d="M13 21c2-3 4 3 7 0s5 3 7 0" stroke="#B42318" stroke-width="1.8" stroke-linecap="round"/><path d="M13 25c2-2.5 4 2.5 7 0s5 2.5 7 0" stroke="#D96B52" stroke-width="1.5" stroke-linecap="round"/></svg>`;
    }
    if (k.includes("oil")) {
      return `<svg width="38" height="38" viewBox="0 0 40 40" fill="none"><rect x="15" y="4" width="10" height="5" rx="1.5" fill="#B4690E"/><path d="M13 13a3 3 0 013-3h8a3 3 0 013 3l2 5v14a3 3 0 01-3 3H14a3 3 0 01-3-3V18l2-5z" fill="#FCE7B2" stroke="#B4690E" stroke-width="1.8"/><path d="M20 19c2.5 3.4 4 5.2 4 7a4 4 0 11-8 0c0-1.8 1.5-3.6 4-7z" fill="#E59328" fill-opacity="0.65"/></svg>`;
    }
    return `<svg width="38" height="38" viewBox="0 0 40 40" fill="none"><path d="M20 6l12 6.5v15L20 34 8 27.5v-15L20 6z" fill="#E6ECE9" stroke="#0F5F4A" stroke-width="1.8"/><path d="M20 34V19.5M32 12.5L20 19.5 8 12.5" stroke="#0F5F4A" stroke-width="1.6"/></svg>`;
  }

  /* Deterministic 7x7 symmetric cryptographic identicon (visual hash fingerprint; not a scannable QR code). */
  function renderVisualCodeSvg(seedStr) {
    const str = String(seedStr || "consign");
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    const size = 7;
    const rects = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < 4; x++) {
        h ^= (x * 37 + y * 19 + 11) >>> 0;
        h = Math.imul(h, 16777619) >>> 0;
        if ((h & 1) === 1) {
          rects.push(`<rect x="${x}" y="${y}" width="0.86" height="0.86" rx="0.22" fill="currentColor"/>`);
          if (x < 3) {
            const mx = size - 1 - x;
            rects.push(`<rect x="${mx}" y="${y}" width="0.86" height="0.86" rx="0.22" fill="currentColor"/>`);
          }
        }
      }
    }
    if (!rects.length) {
      rects.push(`<rect x="2" y="2" width="3" height="3" rx="0.5" fill="currentColor"/>`);
    }
    return `<svg viewBox="-0.2 -0.2 ${size + 0.26} ${size + 0.26}" role="img" aria-label="Cryptographic hash fingerprint">${rects.join("")}</svg>`;
  }

  /* ---------- Theme ---------- */
  function getPreferredTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch {}
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    try { localStorage.setItem(THEME_KEY, theme); } catch {}
    document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
      btn.innerHTML = theme === "dark" ? icons.sun : icons.moon;
      btn.setAttribute("aria-label", `Switch to ${theme === "dark" ? "light" : "dark"} mode`);
      btn.setAttribute("title", `Switch to ${theme === "dark" ? "light" : "dark"} mode (T)`);
    });
  }

  function toggleTheme() {
    const root = document.documentElement;
    root.classList.add("no-transitions");
    const current = root.getAttribute("data-theme") || "light";
    applyTheme(current === "dark" ? "light" : "dark");
    void root.offsetHeight;
    root.classList.remove("no-transitions");
  }

  /* ---------- Sliding Pill Nav ---------- */
  function positionNavPill() {
    const nav = document.querySelector(".segmented-nav");
    if (!nav) return;
    const pill = nav.querySelector(".nav-pill");
    const active = nav.querySelector('a[aria-current="page"], a.is-active');
    if (!pill || !active) return;
    const navRect = nav.getBoundingClientRect();
    const actRect = active.getBoundingClientRect();
    if (!actRect.width) return;
    pill.style.width = `${actRect.width}px`;
    pill.style.transform = `translateX(${actRect.left - navRect.left - 4}px)`;
  }

  /* ---------- Pointer-Ripple Physics ---------- */
  function attachRipples() {
    document.addEventListener("pointerdown", (e) => {
      const target = e.target.closest(".btn, .btn-graphic, .tile-btn, .sku-card, [data-ripple]");
      if (!target || target.disabled) return;
      const rect = target.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 0.85;
      const ripple = document.createElement("span");
      ripple.className = "ripple-ink";
      ripple.style.width = `${size}px`;
      ripple.style.height = `${size}px`;
      ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
      ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
      target.appendChild(ripple);
      ripple.addEventListener("animationend", () => ripple.remove(), { once: true });
    });
  }

  /* ---------- Animated Rolling Counter ---------- */
  function animateNumber(el, target, opts = {}) {
    if (!el) return;
    const decimals = opts.decimals ?? 0;
    const prefix = opts.prefix ?? "";
    const suffix = opts.suffix ?? "";
    const duration = opts.duration ?? 420;
    const startVal = parseFloat(el.dataset.numVal ?? "0") || 0;
    const endVal = Number(target) || 0;
    el.dataset.numVal = String(endVal);
    const startTime = performance.now();

    function frame(now) {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const cur = startVal + (endVal - startVal) * eased;
      el.textContent = `${prefix}${cur.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
      })}${suffix}`;
      if (t < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  /* ---------- Toasts, Modals & Drawers ---------- */
  function toast(title, message = "", variant = "success") {
    let stack = document.getElementById("consign-toasts");
    if (!stack) {
      stack = document.createElement("div");
      stack.id = "consign-toasts";
      stack.className = "toast-stack";
      stack.setAttribute("aria-live", "polite");
      document.body.appendChild(stack);
    }
    const el = document.createElement("div");
    el.className = "toast";
    el.dataset.variant = variant;
    el.innerHTML = `<strong>${escapeHtml(title)}</strong>${message ? `<span>${escapeHtml(message)}</span>` : ""}<div class="toast-bar"></div>`;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transform = "translateY(8px)";
      el.style.transition = "opacity 0.2s ease, transform 0.2s ease";
      setTimeout(() => el.remove(), 220);
    }, 3600);
  }

  function openModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add("is-open");
    el.setAttribute("aria-hidden", "false");
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove("is-open");
    el.setAttribute("aria-hidden", "true");
  }

  function openDrawer(title, bodyHtml) {
    const overlay = document.getElementById("consign-drawer");
    if (!overlay) return;
    const titleEl = document.getElementById("consign-drawer-title");
    const bodyEl = document.getElementById("consign-drawer-body");
    if (titleEl) titleEl.textContent = title;
    if (bodyEl) bodyEl.innerHTML = bodyHtml;
    overlay.classList.add("is-open");
    overlay.setAttribute("aria-hidden", "false");
  }

  function closeDrawer() {
    const overlay = document.getElementById("consign-drawer");
    if (!overlay) return;
    overlay.classList.remove("is-open");
    overlay.setAttribute("aria-hidden", "true");
  }

  /* ---------- Clipboard Helper ---------- */
  async function copyText(text, btn) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    if (btn) {
      const prev = btn.innerHTML;
      btn.innerHTML = `${icons.check} Copied`;
      setTimeout(() => { btn.innerHTML = prev; }, 1400);
    } else {
      toast("Copied", shortHash(text, 12, 8), "success");
    }
  }

  /* ---------- 3D Passport Card Tilt & Flip ---------- */
  function initPassportCard() {
    const stage = document.getElementById("passport-stage");
    const card = document.getElementById("passport-card");
    if (!stage || !card) return;

    stage.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      const r = stage.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - 0.5;
      const py = (e.clientY - r.top) / r.height - 0.5;
      const baseFlip = card.classList.contains("is-flipped") ? 180 : 0;
      card.style.transform = `rotateY(${baseFlip + px * 10}deg) rotateX(${-py * 8}deg)`;
    });

    stage.addEventListener("pointerleave", () => {
      card.style.transform = "";
    });

    stage.addEventListener("click", (e) => {
      if (e.target.closest("button, a")) return;
      card.classList.toggle("is-flipped");
      card.style.transform = "";
    });

    const flipBtn = document.getElementById("btn-flip-passport");
    if (flipBtn) {
      flipBtn.addEventListener("click", () => {
        card.classList.toggle("is-flipped");
        card.style.transform = "";
      });
    }
  }

  /* ---------- Accordions (Setup & Hash Chain) ---------- */
  function initAccordion(toggleId, bodyId, labelId, openLabel = "Hide", closedLabel = "Show") {
    const btn = document.getElementById(toggleId);
    const body = document.getElementById(bodyId);
    const label = document.getElementById(labelId);
    if (!btn || !body) return;
    btn.addEventListener("click", () => {
      const expanded = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", String(!expanded));
      body.hidden = expanded;
      if (label) label.textContent = expanded ? closedLabel : openLabel;
    });
  }

  /* ---------- Web Crypto SHA-256 & Chain Verifier ---------- */
  async function sha256(str) {
    const buf = new TextEncoder().encode(str);
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  async function verifyChain(entries, computeHash) {
    const results = [];
    let allValid = true;
    let backedCount = 0;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const expectedPrev = i === 0 ? "GENESIS" : entries[i - 1].hash;
      const prevOk = i === 0
        ? (!entry.prev_hash || entry.prev_hash === "GENESIS" || entry.prev_hash === "0".repeat(64))
        : entry.prev_hash === expectedPrev;

      const canonical = computeHash
        ? await computeHash(entry)
        : await sha256(`${entry.index}${entry.timestamp}${entry.event_type}${JSON.stringify(entry.payload)}${entry.prev_hash}`);

      const hashOk = canonical === entry.hash;
      const entryOk = prevOk && hashOk;
      if (!entryOk) allValid = false;
      if (entry.payload && entry.payload.fiber_payment_hash) backedCount++;

      results.push({
        index: entry.index ?? i,
        prevOk,
        hashOk,
        valid: entryOk,
        computed: canonical,
        stored: entry.hash
      });
    }

    return { valid: allValid, total: entries.length, backedCount, results };
  }

  /* ---------- UI Hydrators (Bind Live State Easily) ---------- */
  function setConnectionStatus(state, label) {
    document.querySelectorAll("[data-connection-pill]").forEach((pill) => {
      pill.dataset.state = state; // "online" | "pending" | "offline"
      const txt = pill.querySelector("[data-connection-label]");
      if (txt) txt.textContent = label || state;
    });
  }

  function setCreditGauge(score) {
    const clamped = Math.max(0, Math.min(100, Number(score) || 0));
    const fg = document.getElementById("score-gauge-fg");
    const label = document.getElementById("score-gauge-label");
    if (fg) {
      const circumference = 2 * Math.PI * 27;
      fg.style.strokeDasharray = `${circumference}`;
      fg.style.strokeDashoffset = `${circumference * (1 - clamped / 100)}`;
      fg.style.stroke = clamped >= 75 ? "var(--accent-bright)" : clamped >= 50 ? "var(--warn)" : "var(--danger)";
    }
    if (label) animateNumber(label, clamped, { decimals: 0 });
  }

  function renderActivityChart(days) {
    const host = document.getElementById("activity-chart");
    if (!host || !Array.isArray(days)) return;
    if (!days.length || days.every((d) => !(Number(d.value) > 0))) {
      host.innerHTML = `<div class="empty-state" style="grid-column:1 / -1">No sales in the last 7 days yet.</div>`;
      return;
    }
    const max = Math.max(1, ...days.map((d) => Number(d.value) || 0));
    host.innerHTML = days
      .map((d) => {
        const val = Number(d.value) || 0;
        const pct = val > 0 ? Math.max(6, Math.round((val / max) * 100)) : 0;
        return `<div class="bar-col">
          <div class="bar-tip tabular">${escapeHtml(d.value)} ${escapeHtml(d.unit || "tu")}</div>
          <div class="bar-track"><div class="bar-fill${val === 0 ? " is-zero" : ""}" data-h="${pct}"></div></div>
          <span class="bar-day">${escapeHtml(d.label)}</span>
        </div>`;
      })
      .join("");
    requestAnimationFrame(() => {
      host.querySelectorAll(".bar-fill").forEach((b) => { b.style.height = `${b.dataset.h}%`; });
    });
  }

  function renderSkuGrid(skus, selectedSku, onSelect) {
    const host = document.getElementById("sku-grid");
    if (!host) return;
    if (!skus || !skus.length) {
      host.innerHTML = `<div class="empty-state" style="grid-column:1 / -1">Waiting for distributor stock catalog…</div>`;
      return;
    }
    host.innerHTML = skus
      .map((s) => {
        const active = s.sku === selectedSku ? "is-selected" : "";
        return `<button type="button" class="sku-card ${active}" data-sku="${escapeHtml(s.sku)}">
          <div class="sku-card-art">${skuArt(s.art || s.name || s.sku)}</div>
          <div>
            <div style="font-weight:700;font-size:13.5px">${escapeHtml(s.name)}</div>
            <div class="list-meta tabular">${escapeHtml(s.qty ?? "—")} on shelf</div>
          </div>
          <div class="row-between" style="margin-top:auto">
            <strong class="tabular" style="font-size:14.5px">${escapeHtml(s.wholesale)} ${escapeHtml(s.unit || "tu")}</strong>
            <span class="badge badge-live">+${escapeHtml(s.margin ?? 0)}</span>
          </div>
        </button>`;
      })
      .join("");

    host.querySelectorAll(".sku-card").forEach((card) => {
      card.addEventListener("click", () => {
        const found = skus.find((x) => x.sku === card.dataset.sku);
        if (found && onSelect) onSelect(found);
      });
    });
  }

  const CHAIN_EVENT_TITLE = {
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

  function renderChainEntries(entries, verificationResults = []) {
    const host = document.getElementById("chain-list");
    if (!host) return;
    if (!entries || !entries.length) {
      host.innerHTML = `<div class="empty-state">No log entries loaded yet.</div>`;
      return;
    }
    const byIndex = new Map(verificationResults.map((r) => [r.index, r]));
    host.innerHTML = entries
      .map((e, i) => {
        const idx = e.index ?? i;
        const vr = byIndex.get(idx);
        const stateAttr = vr ? String(vr.valid) : "unknown";
        const badgeHtml = vr
          ? vr.valid
            ? `<span class="badge badge-live">Valid</span>`
            : `<span class="badge badge-danger">Invalid</span>`
          : `<span class="badge badge-neutral">Unchecked</span>`;
        const fiberHash = e.payload && e.payload.fiber_payment_hash;
        const title = CHAIN_EVENT_TITLE[e.event_type] || e.event_type || "Entry";
        const when = e.timestamp ? new Date(e.timestamp).toLocaleString() : "";
        return `<div class="chain-entry" data-valid="${stateAttr}">
          <div class="row-between">
            <div class="row-wrap">
              <span class="badge badge-neutral mono">#${escapeHtml(idx)}</span>
              <strong>${escapeHtml(title)}</strong>
              ${fiberHash ? `<span class="badge badge-live">Fiber Proof</span>` : ""}
            </div>
            <div class="row-wrap">
              <span class="list-meta" title="${escapeHtml(e.timestamp || "")}">${escapeHtml(when)}</span>
              ${badgeHtml}
            </div>
          </div>
          <div class="chain-hash-grid">
            <div class="hash-chip"><span class="truncate">prev: ${escapeHtml(shortHash(e.prev_hash, 10, 6))}</span></div>
            <div class="hash-chip">
              <span class="truncate">hash: ${escapeHtml(shortHash(e.hash, 10, 6))}</span>
              <button type="button" class="copy-btn" data-copy="${escapeHtml(e.hash || "")}">Copy</button>
            </div>
          </div>
          ${fiberHash ? `<div class="row-wrap"><span class="hash-chip"><span class="truncate">fiber: ${escapeHtml(shortHash(fiberHash, 12, 8))}</span><button type="button" class="copy-btn" data-copy="${escapeHtml(fiberHash)}">Copy</button></span></div>` : ""}
        </div>`;
      })
      .join("");
  }


  /* ---------- Score Breakdown & Log Detail Drawer Helpers ---------- */
  function renderScoreBreakdownDrawer(data) {
    const score = Number(data?.score ?? 0);
    const tier = data?.tier || (score >= 75 ? "Gold" : score >= 50 ? "Silver" : "Bronze");
    const tierCls = tier === "Bronze" ? "is-bronze" : tier === "Silver" ? "is-silver" : "";
    const limit = data?.credit_limit ?? (tier === "Gold" ? 750 : tier === "Silver" ? 300 : 100);
    const unit = data?.unit || "tu";
    const vel = Number(data?.velocity_pts ?? 0);
    const acc = Number(data?.accuracy_pts ?? 0);
    const ten = Number(data?.tenure_pts ?? 0);
    const frozen = Boolean(data?.restock_frozen);
    const freezeReason = data?.freeze_reason || "Unresolved missing stock variance recorded.";

    const barRow = (label, pts, maxPts, desc) => {
      const pct = Math.max(0, Math.min(100, (pts / maxPts) * 100));
      const cls = pct < 40 ? "is-danger" : pct < 70 ? "is-warn" : "";
      return `<div class="score-breakdown-row">
        <div class="row-between">
          <strong>${escapeHtml(label)}</strong>
          <span class="tabular" style="font-weight:800">${escapeHtml(pts.toFixed ? pts.toFixed(1).replace(/\.0$/, "") : pts)} / ${maxPts}</span>
        </div>
        <div class="score-bar-track"><div class="score-bar-fill ${cls}" style="width:${pct}%"></div></div>
        <span class="list-meta">${escapeHtml(desc)}</span>
      </div>`;
    };

    const html = `
      <div class="row-between">
        <div>
          <span class="card-eyebrow">Deterministic Score</span>
          <div class="metric-num tabular" style="margin-top:2px">${escapeHtml(score)} <span style="font-size:15px;color:var(--text-muted)">/ 100</span></div>
        </div>
        <span class="drawer-tier-pill ${tierCls}">${escapeHtml(tier)} · ${escapeHtml(limit)} ${escapeHtml(unit)}</span>
      </div>
      ${frozen ? `<div class="freeze-banner"><div><strong>Restock Frozen</strong><div style="font-weight:500;margin-top:2px">${escapeHtml(freezeReason)}</div></div></div>` : ""}
      <div class="stack-sm">
        ${barRow("Payment Velocity", vel, 40, data?.velocity_note || "40 pts at <= 24h avg turnover; linear down to 0 at >= 168h.")}
        ${barRow("Stock Accuracy", acc, 40, data?.accuracy_note || "max(0, 40 * (1 - (shrinkage_rate * 5))). 20% shrinkage zeroes accuracy.")}
        ${barRow("Tenure & Volume", ten, 20, data?.tenure_note || "Up to 10 pts settled volume + up to 10 pts clean restock cycles.")}
      </div>
      <dl class="detail-kv tabular">
        <dt>Bronze (0–49)</dt><dd>100 ${escapeHtml(unit)} limit</dd>
        <dt>Silver (50–74)</dt><dd>300 ${escapeHtml(unit)} limit</dd>
        <dt>Gold (75–100)</dt><dd>750 ${escapeHtml(unit)} limit</dd>
      </dl>
    `;
    openDrawer("Credit Score Breakdown", html);
  }

  function renderLogDetailDrawer(entry) {
    const p = entry?.payload || {};
    const fiberHash = p.fiber_payment_hash || "";
    const rows = [
      ["Index", `#${entry?.index ?? "—"}`],
      ["Event Type", entry?.event_type || "—"],
      ["Timestamp", entry?.timestamp || "—"],
      ["SKU", p.sku || "—"],
      ["Quantity", p.qty ?? "—"]
    ];
    if (p.wholesale_amount != null) rows.push(["Wholesale", `${p.wholesale_amount} ${p.unit || "tu"}`]);
    if (p.distributor_share != null) rows.push(["Distributor Share", `${p.distributor_share} ${p.unit || "tu"} (simulated)`]);
    if (p.funder_repayment != null) rows.push(["Funder Repayment", `${p.funder_repayment} ${p.unit || "tu"} (simulated)`]);
    if (p.shop_margin != null) rows.push(["Shop Margin", `${p.shop_margin} ${p.unit || "tu"} (metric)`]);
    if (p.missing_units != null) rows.push(["Missing Units", `${p.missing_units}`]);
    if (p.note) rows.push(["Note", p.note]);

    const kvHtml = rows
      .map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd class="tabular">${escapeHtml(v)}</dd>`)
      .join("");

    const html = `
      <div class="row-wrap">
        <span class="badge badge-neutral mono">#${escapeHtml(entry?.index ?? "—")}</span>
        <span class="badge ${fiberHash ? "badge-live" : "badge-neutral"}">${fiberHash ? "Fiber Backed" : "Event Log"}</span>
        ${p.is_simulated_split ? `<span class="badge badge-sim">[Simulated Split]</span>` : ""}
        ${p.is_mock_seed ? `<span class="badge badge-mock">[Mock: Seed History]</span>` : ""}
      </div>
      <dl class="detail-kv">${kvHtml}</dl>
      <div class="stack-sm">
        <span class="card-eyebrow">Hash-Chain Link</span>
        <div class="hash-chip"><span class="truncate">prev: ${escapeHtml(entry?.prev_hash || "—")}</span></div>
        <div class="row-between" style="gap:6px">
          <span class="hash-chip" style="flex:1;min-width:0"><span class="truncate">hash: ${escapeHtml(entry?.hash || "—")}</span></span>
          <button type="button" class="copy-btn" data-copy="${escapeHtml(entry?.hash || "")}">Copy</button>
        </div>
        ${fiberHash ? `<div class="row-between" style="gap:6px">
          <span class="hash-chip" style="flex:1;min-width:0"><span class="truncate">fiber: ${escapeHtml(fiberHash)}</span></span>
          <button type="button" class="copy-btn" data-copy="${escapeHtml(fiberHash)}">Copy</button>
        </div>` : ""}
      </div>
      <div class="field">
        <label>Raw Payload JSON</label>
        <pre class="json-pre">${escapeHtml(JSON.stringify(entry, null, 2))}</pre>
      </div>
    `;
    openDrawer(`${entry?.event_type || "Log Entry"} #${entry?.index ?? ""}`, html);
  }

  /* ---------- Friendly Error Helper ---------- */
  function humanizeFiberError(err) {
    const raw = String((err && err.message) || err || "");
    const lower = raw.toLowerCase();
    if (lower.includes("insufficient") || lower.includes("balance") || lower.includes("not enough")) {
      return "Channel balance is too low for this sale. Top up your float or reduce quantity.";
    }
    if (lower.includes("timeout") || lower.includes("timed out")) {
      return "Payment confirmation timed out. Check the log before retrying so you do not pay twice.";
    }
    if (lower.includes("peer") || lower.includes("disconnect") || lower.includes("websocket") || lower.includes("wss")) {
      return "Peer tunnel is disconnected. Confirm the distributor node is running and retry.";
    }
    if (lower.includes("invoice") && lower.includes("expired")) {
      return "That payment invoice expired. Ring the sale again to generate a fresh invoice.";
    }
    return raw || "Payment failed. Check node status and try again.";
  }

  /* ---------- Keyboard Shortcuts ---------- */
  function initShortcuts() {
    document.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && e.target && e.target.getAttribute && e.target.getAttribute("role") === "button") {
        e.preventDefault();
        e.target.click();
        return;
      }
      if (e.key === "Escape") {
        closeDrawer();
        document.querySelectorAll(".overlay.is-open").forEach((m) => {
          m.classList.remove("is-open");
          m.setAttribute("aria-hidden", "true");
        });
        return;
      }
      const tag = (e.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || e.target.isContentEditable) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === "t" || e.key === "T") toggleTheme();
    });
  }

  /* ---------- Hook Registry (Wire Your Live Fiber Logic Here) ---------- */
  const defaultHooks = {
    onRestock: null,            // ({ sku, qty }) => Promise<void>
    onSubmitCount: null,        // ({ sku, countedQty }) => Promise<void>
    onSimulateShrinkage: null,  // () => Promise<void>
    onSettleVariance: null,     // () => Promise<void>
    onStartNode: null,          // () => Promise<void>
    onOpenChannel: null,        // () => Promise<void>
    onPaySale: null,            // ({ sku, qty }) => Promise<{ payment_hash, amount, remaining_balance }>
    onVerifyChain: null,        // () => Promise<void>
    onToggleTamper: null,       // (tampered: boolean) => Promise<void>
    onVerifyPassport: null,     // () => Promise<void>
    onCopyPassport: null,       // () => void
    onDownloadPassport: null    // () => void
  };

  global.ConsignHooks = Object.assign(defaultHooks, global.ConsignHooks || {});

  function callHook(name, ...args) {
    const fn = global.ConsignHooks && global.ConsignHooks[name];
    if (typeof fn === "function") {
      try {
        const res = fn(...args);
        if (res && typeof res.catch === "function") {
          res.catch((err) => toast("Action failed", humanizeFiberError(err), "danger"));
        }
        return res;
      } catch (err) {
        toast("Action failed", humanizeFiberError(err), "danger");
        return undefined;
      }
    }
    return undefined;
  }

  function wireDeclarativeControls() {
    document.addEventListener("click", (e) => {
      const copyEl = e.target.closest("[data-copy]");
      if (copyEl) {
        copyText(copyEl.dataset.copy, copyEl);
        return;
      }
      const openM = e.target.closest("[data-open-modal]");
      if (openM) {
        openModal(openM.dataset.openModal);
        return;
      }
      const closeM = e.target.closest("[data-close-modal]");
      if (closeM) {
        closeModal(closeM.dataset.closeModal);
        return;
      }
      if (e.target.closest("[data-close-drawer]")) {
        closeDrawer();
        return;
      }
      if (e.target.closest("[data-theme-toggle]")) {
        toggleTheme();
        return;
      }
      if (e.target.classList && e.target.classList.contains("overlay")) {
        e.target.classList.remove("is-open");
        e.target.setAttribute("aria-hidden", "true");
      }
    });

    /* Lightweight hook triggers if agent uses ConsignHooks directly */
    const bindClick = (id, hookName) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("click", () => { if (global.ConsignHooks[hookName]) callHook(hookName); });
    };
    bindClick("tile-shrink", "onSimulateShrinkage");
    bindClick("tile-settle", "onSettleVariance");
    bindClick("btn-start-node", "onStartNode");
    bindClick("btn-open-channel", "onOpenChannel");
    bindClick("btn-verify-chain", "onVerifyChain");
    bindClick("btn-verify-passport", "onVerifyPassport");
    bindClick("btn-copy-passport", "onCopyPassport");
    bindClick("btn-download-passport", "onDownloadPassport");
  }

  /* ---------- Boot ---------- */
  document.addEventListener("DOMContentLoaded", () => {
    applyTheme(getPreferredTheme());
    positionNavPill();
    attachRipples();
    initPassportCard();
    initAccordion("setup-toggle", "setup-body", "setup-chevron", "Hide", "Show");
    initAccordion("chain-toggle", "chain-body", "chain-chevron", "Hide chain", "Show chain");
    initShortcuts();
    wireDeclarativeControls();
    window.addEventListener("resize", positionNavPill);
    setTimeout(positionNavPill, 60);
  });

  global.ConsignUI = {
    icons,
    skuArt,
    renderVisualCodeSvg,
    escapeHtml,
    shortHash,
    applyTheme,
    toggleTheme,
    positionNavPill,
    animateNumber,
    toast,
    openModal,
    closeModal,
    openDrawer,
    closeDrawer,
    copyText,
    sha256,
    verifyChain,
    setConnectionStatus,
    setCreditGauge,
    renderActivityChart,
    renderSkuGrid,
    renderChainEntries,
    renderScoreBreakdownDrawer,
    renderLogDetailDrawer,
    humanizeFiberError
  };
})(window);

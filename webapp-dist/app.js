/* PS VIBE Telegram Mini App — Phase 3 full-feature SPA
 * Vue 3 (global build) + Vant 4 (UMD build) — no build step, static files only.
 *
 * Architecture:
 *   - window.PSV (api.js)  → auth + fetch helper
 *   - tiny hash router      → #/route → component mapping
 *   - Vant components registered globally via app.use(vant)
 *
 * Views map to sale-bot handlers (see final coverage matrix in deliverables).
 */
(function () {
  "use strict";

  // ── Myanmar/Unicode IME guard (owner 2026-09-29, Osmo) ───────────────────
  // Symptom: typing ONE Unicode (Myanmar) character into a text field produced
  // MANY characters ("တစ်လုံးရိုက် → အများကြီး").
  // Cause: Vant's Field is a CONTROLLED input — on every render it writes
  // `input.value = modelValue`. While an IME composition is in flight, Android
  // WebView treats that write as a reset and re-commits the composing text, so the
  // text multiplies. Keyboard open/close (visualViewport resize) also triggers
  // renders, which made it worse.
  // Fix: while the element reports `composing`, drop JS writes to `.value` — the
  // IME owns the text. Vant's compositionend handler then fires an `input` event and
  // the model syncs normally (unchanged behaviour).
  (function imeGuard() {
    if (window.__psvImeGuard) return;
    window.__psvImeGuard = 1;
    const origSet = {};
    const isTextEl = (t) => t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA");
    function wrap(proto, key) {
      try {
        const d = proto && Object.getOwnPropertyDescriptor(proto, "value");
        if (!d || !d.set) return;
        origSet[key] = d.set;
        Object.defineProperty(proto, "value", {
          configurable: true,
          enumerable: d.enumerable,
          get() { return d.get.call(this); },
          set(v) {
            if (this.composing && (Date.now() - (this.__psvImeStart || 0)) < 20000) {
              this.__psvImeSkipped = v;   // never touch the DOM mid-composition
              return;
            }
            d.set.call(this, v);
          },
        });
      } catch (_e) { /* keep native behaviour */ }
    }
    wrap(window.HTMLInputElement && HTMLInputElement.prototype, "input");
    wrap(window.HTMLTextAreaElement && HTMLTextAreaElement.prototype, "textarea");

    function harden(el) {
      if (!isTextEl(el) || el.__psvImeHard) return;
      el.__psvImeHard = 1;
      try {
        el.setAttribute("autocomplete", "off");
        el.setAttribute("autocorrect", "off");
        el.setAttribute("autocapitalize", "none");
        el.setAttribute("spellcheck", "false");
      } catch (_e) {}
    }

    // Capture phase → runs before Vant's own composition handlers. We only observe;
    // Vant/Vue stay in charge of clearing `composing` and syncing the model.
    document.addEventListener("compositionstart", (e) => {
      const t = e.target;
      if (!isTextEl(t)) return;
      if (!t.composing) t.composing = true;
      t.__psvImeStart = Date.now();
      harden(t);
    }, true);
    document.addEventListener("compositionend", (e) => {
      const t = e.target;
      if (!isTextEl(t)) return;
      const end = Date.now();
      const started = t.__psvImeStart || 0;
      t.__psvImeEnd = end;
      // NOTE (2026-09-29): we deliberately do NOT replay a dropped write here. Replaying a
      // dropped "" (which is what a stale Vant render writes) cleared the field right after
      // the IME committed a syllable → Osmo: "ရိုက်ရတာ အဆင်မပြေဘူး". Dropped writes simply
      // stay dropped; the next real render (after the model synced) writes the correct text.
      t.__psvImeSkipped = undefined;
      // Vant/Vue clear the flag in their own (bubble) handler — we run first, so we must
      // not clear it now or their compositionend → input dispatch would be skipped.
      // Safety net: if nothing cleared it (plain input, IME that never ends), release it
      // after the event finishes so the field can never stay "stuck composing".
      setTimeout(() => {
        try { if (t.composing && (t.__psvImeEnd || 0) === end && (t.__psvImeStart || 0) <= started) t.composing = false; } catch (_e) {}
      }, 0);
    }, true);
    // Blur always ends an IME session — drop a possibly stuck flag (no DOM write).
    document.addEventListener("blur", (e) => {
      const t = e.target;
      if (isTextEl(t)) { t.composing = false; t.__psvImeStart = 0; }
    }, true);
    document.addEventListener("focusin", (e) => harden(e.target), true);
  })();


  const { createApp, ref, reactive, computed, watch, onMounted, onUnmounted, nextTick } = Vue;
  const vant = window.vant;
  const PSV = window.PSV;
  const tg = PSV.getTg();

  // ── Shared confirm prompt (owner 2026-09-29) ─────────────────────────────
  // Plain DOM + inline styles: no framework, no stylesheet, no teleport target — it shows up
  // on every WebView (the Vant dialog did not render on the owner's phone). Used by Recipe &
  // Cost (deletes) and by the Inventory voucher view (undoing a wrong stock-in).
  function psvAskConfirm(title, message) {
    return new Promise(function (resolve) {
      var settled = false, wrap = null;
      function finish(v) {
        if (settled) return;
        settled = true;
        try { if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap); } catch (_e) {}
        resolve(v);
      }
      try {
        var existing = document.querySelector("[data-psv-confirm]");
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
        wrap = document.createElement("div");
        wrap.setAttribute("data-psv-confirm", "1");
        wrap.style.cssText = "position:fixed;left:0;right:0;top:0;bottom:0;z-index:2147483000;" +
          "background:rgba(3,7,18,.74);display:flex;align-items:center;justify-content:center;padding:18px;";
        var box = document.createElement("div");
        box.style.cssText = "width:100%;max-width:360px;max-height:78vh;overflow:auto;background:#111a2e;" +
          "border:1px solid #26304d;border-radius:16px;padding:18px 16px;color:#e5e9f2;font-family:inherit;" +
          "box-shadow:0 24px 60px rgba(0,0,0,.55);";
        var h = document.createElement("div");
        h.textContent = title || "";
        h.style.cssText = "font-weight:800;font-size:15px;margin:0 0 8px;color:#e5e9f2;";
        var m = document.createElement("div");
        m.textContent = message || "";
        m.style.cssText = "font-size:13px;line-height:1.65;color:#c3cbdd;white-space:pre-wrap;word-break:break-word;";
        var row = document.createElement("div");
        row.style.cssText = "display:flex;gap:8px;margin-top:16px;";
        function mk(label, primary) {
          var b = document.createElement("button");
          b.type = "button";
          b.textContent = label;
          b.style.cssText = "flex:1;min-height:46px;padding:10px 12px;border-radius:12px;font-size:14px;" +
            "font-weight:700;font-family:inherit;border:1px solid " + (primary ? "#ef4444" : "#2c3752") + ";" +
            "background:" + (primary ? "#ef4444" : "#1b2740") + ";color:" + (primary ? "#ffffff" : "#e5e9f2") + ";";
          return b;
        }
        var cancel = mk("မလုပ်တော့ဘူး", false), ok = mk("ဟုတ်ကဲ့ / OK", true);
        function onCancel(e) { try { e.stopPropagation(); } catch (_e) {} finish(false); }
        function onOk(e) { try { e.stopPropagation(); } catch (_e) {} finish(true); }
        cancel.addEventListener("click", onCancel);
        cancel.addEventListener("touchend", onCancel);
        ok.addEventListener("click", onOk);
        ok.addEventListener("touchend", onOk);
        wrap.addEventListener("click", function (e) { if (e.target === wrap) finish(false); });
        row.appendChild(cancel); row.appendChild(ok);
        box.appendChild(h); box.appendChild(m); box.appendChild(row);
        wrap.appendChild(box);
        document.body.appendChild(wrap);
        return;
      } catch (_e) {
        try { if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap); } catch (_e2) {}
        try { resolve(!!window.confirm(String(message || title || ""))); } catch (_e3) { resolve(false); }
      }
    });
  }

  // ── Keyboard inset for bottom sheets (owner 2026-09-29, Osmo) ─────────────
  // "ရိုက်ရတာ အဆင်မပြေဘူး" — with the on-screen keyboard up, the bottom sheet (Name +
  // Cancel/Add) sat partly under it. Publish the keyboard height as `--psv-kb`; style.css
  // lifts `.psv-pick` sheets by it. Works when the WebView resizes (inset ≈ 0) and when it
  // pans instead (inset > 0). Purely presentational — no data path is touched.
  (function keyboardInset() {
    const root = document.documentElement;
    const isTextEl = (t) => t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA");
    function update() {
      try {
        const vv = window.visualViewport;
        const kb = vv ? Math.max(0, (window.innerHeight || 0) - vv.height - vv.offsetTop) : 0;
        root.style.setProperty("--psv-kb", Math.round(kb) + "px");
      } catch (_e) {}
    }
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", update);
      window.visualViewport.addEventListener("scroll", update);
    }
    document.addEventListener("focusin", (e) => {
      const t = e.target;
      if (!isTextEl(t)) return;
      update();
      setTimeout(update, 250);
      setTimeout(() => {
        try {
          if (t.closest) t.scrollIntoView({ block: "center" });
        } catch (_e) {}
      }, 320);
    }, true);
    document.addEventListener("focusout", () => setTimeout(update, 150), true);
    update();
  })();

  // ── App vs Telegram mode ────────────────────────────────
  // App (standalone Android/WebView) mode = no Telegram initData. Mirrors the
  // inline head script in index.html. All premium styling is scoped under
  // html.psv-native, so the Telegram Mini App look is untouched.
  const NATIVE = !(tg && tg.initData);
  const TABS_TG = ["/", "/sales", "/members", "/bookings", "/more"];
  const TABS_NATIVE = ["/", "/sales", "/bookings", "/print", "/more"];

  // ── Theme sync ──────────────────────────────────────────
  function applyTheme() {
    const scheme = (tg && tg.colorScheme) || "dark";
    const root = document.documentElement;
    root.classList.toggle("dark", scheme === "dark");
    root.setAttribute("data-theme", scheme);
    const accent = (tg && tg.themeParams && tg.themeParams.button_color) || ((tg && tg.initData) ? "#6366f1" : "#f0b429");
    root.style.setProperty("--van-primary-color", accent);
  }
  applyTheme();
  if (tg && tg.onEvent) {
    try { tg.onEvent("themeChanged", applyTheme); } catch (_e) {}
  }

  // ── Shared helpers ──────────────────────────────────────
  const showToast = (msg, type) => PSV.toast(msg, type);
  const haptic = (t) => PSV.haptic(t);
  const fKs = (n) => PSV.fmtKs(n);
  // Rounded money (owner Osmo 2026-09-29 "ရှုပ်နေတယ်"): no more .97 / .6 decimals in lists
  const fKsR = (n) => PSV.fmtKs(Math.round(Number(n) || 0));
  // ── Payment-method display helpers (owner 2026-10-24: "Payment method တွေကာ
  // အပြင်မှာ မြငရအောင်") ─────────────────────────────
  // sales_daily.payment_method holds either a plain method ("Cash", "MMQR - CB")
  // or a split string ("Cash:10000|MMQR - CB:10000"). Deposit legs carry a
  // "(dep)" marker and are already netted out — the marker is stripped here.
  const payParts = (row) => {
    const pm = String((row && row.payment_method) || "").trim();
    if (!pm) return [];
    const out = [];
    for (const chunk of pm.split(/[|/]/)) {
      const part = chunk.trim();
      if (!part) continue;
      const m = /^(.*?):\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*$/.exec(part);
      const method = (m ? m[1] : part).replace(/\([^)]*\)/g, "").trim();
      if (!method) continue;
      out.push({ method: method, amount: m ? Number(m[2].replace(/,/g, "")) : null });
    }
    return out;
  };
  const shortPayMethod = (m) => {
    const s = String(m || "").trim();
    if (!s) return "";
    if (/mmqr/i.test(s)) return "MMQR";
    if (/cash/i.test(s)) return "Cash";
    if (/kpay/i.test(s)) return "KPay";
    if (/wave/i.test(s)) return "Wave";
    if (/aya/i.test(s)) return "AYA";
    if (/acm/i.test(s)) return "ACM";
    if (/kbz/i.test(s)) return "KBZ";
    return s.length > 12 ? s.slice(0, 12) : s;
  };
  // "Cash", "MMQR", or "Cash + MMQR" for a split row.
  const payLabel = (row) => {
    const names = [];
    for (const p of payParts(row)) {
      const n = shortPayMethod(p.method);
      if (n && names.indexOf(n) === -1) names.push(n);
    }
    return names.join(" + ");
  };
  // 💰 Payment BREAKDOWN per leg (owner 2026-10-24 22:12: "အဲ့မှာ payment
  // breakdown ပါ ပြပေးပါ") → [{label:"Cash 10,000"}, {label:"MMQR 5,000"}].
  // A plain "MMQR - CB" row takes the whole net; on a split the unlabelled
  // remainder (if any) is pinned to the first leg so the chips always add up.
  const payLegs = (row) => {
    const parts = payParts(row);
    if (!parts.length) return [];
    const net = Number((row && row.net) || 0) || 0;
    const known = parts.filter((p) => p.amount != null && p.amount > 0);
    const knownSum = known.reduce((a, p) => a + p.amount, 0);
    return parts.map((p, i) => {
      let amt = (p.amount != null && p.amount > 0) ? p.amount : 0;
      if (!amt && parts.length === 1) amt = net;
      else if (!amt && i === 0 && net - knownSum > 0.5) amt = net - knownSum;
      const name = shortPayMethod(p.method) || "Other";
      return { method: p.method, amount: Math.round(amt),
               label: name + (amt > 0 ? " " + fKs(Math.round(amt)) : "") };
    });
  };
  // Deposit / refund / forfeit chip captions (owner 2026-10-24 "Deposit/refund …
  // today sale ထဲ ပြပေးပါ").
  const txKindLabel = (k) => (k === "refund" ? "Refund" : k === "forfeit" ? "Forfeit" : "Deposit");
  const payChipClass = (label) => {
    const l = String(label || "").toLowerCase();
    if (l.indexOf("mmqr") !== -1) return "pv-paychip--mmqr";
    if (l.indexOf("cash") !== -1) return "pv-paychip--cash";
    return "";
  };
  // 🎁 Happy Hour 2+1 voucher display helpers (design B, 2026-10-08) — minutes → "X hrs"
  // and the free-Ks "value saved" (free_mins × base_rate × multiplier / 60). Display only.
  const d2pHours = (n) => { const h = Number(n) / 60; return (Number.isInteger(h) ? h : h.toFixed(1).replace(/\.0$/, "")) + " hr" + (h === 1 ? "" : "s"); };
  const d2pFreeKs = (d) => Math.round((Number(d && d.free_mins) || 0) * (Number(d && d.base_rate) || 0) * (Number(d && d.multiplier) || 1) / 60);
  // WAVE 3: several staff endpoints answer HTTP 200 with {success:false, error}
  // (the session move/swap guards do this). PSV.api only throws on non-2xx, so
  // unwrap those refusals into a real Error and surface the message verbatim.
  const asOk = (body) => {
    if (body && typeof body === "object" && body.success === false) {
      const e = new Error(body.error || body.message || "Request failed");
      if (body.code != null) e.code = body.code;
      throw e;
    }
    return body;
  };
  const isOwnerBlock = (e) => /owner|admin|not allowed|pin|403|manage/i.test(String((e && e.message) || e || ""));

  // ── 💾 Shared draft vouchers (server-backed, owner 2026-09-24) ──────────
  // Drafts were localStorage-only (per device), so a draft saved on one phone
  // was invisible to everyone else. Now stored in MySQL via /api/sales/drafts
  // so ALL staff see the same parked vouchers. Read path caches briefly; every
  // write goes through the server then reloads.
  const DraftStore = {
    async list() {
      try {
        const d = PSV.unwrap(await PSV.apiCached("/api/sales/drafts", {}, 10000));
        return (d && d.drafts) || [];
      } catch (_e) { return []; }
    },
    async save(draft) {
      const d = PSV.unwrap(await PSV.api("/api/sales/drafts", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          draft_id: draft.id, label: draft.label, total: draft.total,
          form: draft.form || {}, food: draft.food || []
        })
      }));
      return d && d.draft_id;
    },
    async remove(id) {
      try { await PSV.api("/api/sales/drafts/" + encodeURIComponent(id), { method: "DELETE" }); } catch (_e) {}
    },
    async clear() {
      const list = await DraftStore.list();
      for (const d of list) { await DraftStore.remove(d.id); }
    },
  };

  // ── Auth gate (standalone staff login) ──────────────────
  // Telegram path is NEVER gated (initData drives auth). Only the standalone
  // (no-initData) Android/WebView path shows the login screen.
  const authGate = ref(false); // true → show LoginScreen
  // 24h "HH:MM" → 12h "hh:mm AM/PM" (00:00→12:00 AM, 12:00→12:00 PM, 13:00→01:00 PM)
  const fmtHM = (m) => { const n = Math.max(0, Math.floor(Number(m) || 0)); const h = Math.floor(n / 60); const mm = String(n % 60).padStart(2, "0"); return String(h).padStart(2, "0") + ":" + mm; };
  const fmt12h = (v) => {
    if (!v) return "";
    const m = String(v).trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return String(v);
    const hh = parseInt(m[1], 10);
    const mm = m[2];
    if (isNaN(hh) || hh < 0 || hh > 23) return String(v);
    const mer = hh < 12 ? "AM" : "PM";
    const h12 = hh % 12 || 12;
    return String(h12).padStart(2, "0") + ":" + mm + " " + mer;
  };

  // ── Tiny Hash Router (WAVE 6: single-step back) ──────────
  // WAVE 6 — BACK. The app runs in a Capacitor WebView (remote URL) *and* in
  // Telegram/desktop. Android back must move exactly ONE step:
  //     close the top overlay  →  previous screen  →  previous tab  →  exit app.
  //   * navigation uses pushState/replaceState (same-document — never a reload);
  //   * root-tab → root-tab switches REPLACE (back must not walk every tab tap);
  //   * an in-app stack is the source of truth for router.back().
  const ROOT_TABS = ["/", "/sales", "/members", "/bookings", "/print", "/more"];
  const isRootTab = (p) => ROOT_TABS.indexOf(p) >= 0;
  let saleLeaveHook = null;  // Sales view registers an auto-draft-on-leave callback

  const router = {
    routes: {},
    current: ref("/"),
    query: ref({}),
    _stack: [],       // non-root breadcrumbs: [{path, hash}]
    _tabStack: [],    // root-tab history (Home → Sales → …)
    _overlays: [],    // LIFO overlay closers registered by open sheets/pickers/dialogs
    register(path, component, title) { this.routes[path] = component; this.routes[path + "__title"] = title; },
    title(path) { return this.routes[path + "__title"] || "PS VIBE"; },
    onlyPath(path) { const q = String(path || "").indexOf("?"); return q >= 0 ? String(path).slice(0, q) : String(path || ""); },
    // Parse "#/route?query" → update current + query refs. Returns the route.
    applyHash(h) {
      let s = String(h || "").replace(/^#/, "");
      let qs = "";
      const qi = s.indexOf("?");
      if (qi >= 0) { qs = s.slice(qi + 1); s = s.slice(0, qi); }
      const q = {};
      if (qs) qs.split("&").forEach((pair) => {
        if (!pair) return;
        const eq = pair.indexOf("=");
        const k = eq >= 0 ? pair.slice(0, eq) : pair;
        const v = eq >= 0 ? pair.slice(eq + 1) : "";
        try { q[decodeURIComponent(k)] = decodeURIComponent(v); } catch (_e) { q[k] = v; }
      });
      this.query.value = q;
      this.current.value = (!s || s === "/" || !this.routes[s]) ? "/" : s;
      return this.current.value;
    },
    resolve() { return this.applyHash(window.location.hash); },
    _write(how, path) {
      try {
        const st = { p: path };
        if (how === "push") history.pushState(st, "", "#" + path);
        else history.replaceState(st, "", "#" + path);
      } catch (_e) { try { window.location.hash = "#" + path; } catch (_e2) {} }
    },
    push(path) {
      const target = this.onlyPath(path);
      const cur = this.current.value;
      if (window.location.hash === "#" + path) { this.applyHash(window.location.hash); return; }
      // Root tab → root tab: REPLACE, so back does not replay every tab tap.
      if (isRootTab(cur) && isRootTab(target)) { this.replace(path, true); return; }
      // A "back to the screen we came from" push (PageHeader `back`) steps back
      // instead of stacking a duplicate entry.
      const top = this._stack[this._stack.length - 1];
      if (top && this.onlyPath(top.path) === target) { this._stack.pop(); this.replace(path); return; }
      if (cur) this._stack.push({ path: cur, hash: window.location.hash || "#" + cur });
      this._write("push", path);
      this.applyHash("#" + path);
    },
    replace(path, fromTab) {
      const target = this.onlyPath(path);
      const cur = this.current.value;
      if (cur === "/sales" && target !== "/sales" && saleLeaveHook) { try { saleLeaveHook(); } catch (_e) {} }
      if (fromTab && isRootTab(cur) && isRootTab(target) && cur !== target) {
        if (this._tabStack[this._tabStack.length - 1] !== cur) this._tabStack.push(cur);
        if (this._tabStack.length > 12) this._tabStack.shift();
      }
      this._write("replace", path);
      this.applyHash("#" + path);
    },
    // Views (via the global overlay mixin) register a closer while a sheet is open.
    pushOverlay(fn) { this._overlays.push(fn); },
    popOverlay(fn) { const i = this._overlays.lastIndexOf(fn); if (i >= 0) this._overlays.splice(i, 1); },
    closeTopOverlay() {
      const fn = this._overlays[this._overlays.length - 1];
      if (!fn) return false;
      let ok = true;
      try { ok = fn() !== false; } catch (_e) { ok = false; }
      const i = this._overlays.lastIndexOf(fn);
      if (i >= 0) this._overlays.splice(i, 1);
      return ok;
    },
    // ONE step back. Returns false when there is nowhere left (caller exits the app).
    back() {
      if (this.closeTopOverlay()) return true;
      if (this._stack.length) { this.replace(this._stack.pop().path); return true; }
      if (this._tabStack.length) { this.replace(this._tabStack.pop()); return true; }
      return false;
    },
    start() {
      // System/browser/WebView back. Keep the in-app stacks in sync with it.
      window.addEventListener("popstate", () => {
        const p = this.onlyPath(window.location.hash.replace(/^#/, "")) || "/";
        const last = this._stack[this._stack.length - 1];
        if (last && this.onlyPath(last.path) === p) this._stack.pop();
        else if (this._tabStack[this._tabStack.length - 1] === p) this._tabStack.pop();
        this.applyHash(window.location.hash);
      });
      window.addEventListener("hashchange", () => this.applyHash(window.location.hash));
      this.applyHash(window.location.hash);

      // Android (Capacitor) hardware/gesture back. @capacitor/app is already bundled
      // in the shipped shell, so wiring it here needs NO APK rebuild: registering a
      // listener stops Capacitor calling webView.goBack() itself, giving us full
      // control (single step, close sheets, exit only from a root tab).
      try {
        const Cap = window.Capacitor;
        const AppPlugin = Cap && Cap.Plugins && Cap.Plugins.App;
        if (AppPlugin && typeof AppPlugin.addListener === "function") {
          AppPlugin.addListener("backButton", () => {
            try { haptic("light"); } catch (_e) {}
            let handled = false;
            try { handled = router.back(); } catch (_e) { handled = false; }
            if (!handled) { try { AppPlugin.exitApp(); } catch (_e) {} }
          });
        }
      } catch (_e) { /* not a Capacitor shell */ }

      // Telegram hardware back key → same single-step logic.
      try {
        const tg = PSV.getTg();
        if (tg && tg.BackButton) {
          tg.BackButton.onClick(() => {
            try { haptic("light"); } catch (_e) {}
            let handled = false;
            try { handled = router.back(); } catch (_e) { handled = false; }
            if (!handled && tg.close) tg.close();
          });
          tg.BackButton.show();
        }
      } catch (_e) { /* non-Telegram env */ }
    },
  };

  // ── Native-shell push deep-link hook ────────────────────
  // The distributed Android shell (psv-native-bridge.js) can call
  // window.PSVOpenNotification("<id>") when the user taps an FCM notification.
  // The FCM data payload carries `notification_id` (set in api/fcm.py). We mark
  // the row read (best effort) and open the in-app notification center.
  window.PSVOpenNotification = function (id) {
    try {
      if (id != null && id !== "") {
        PSV.apiCached("/api/staff/notifications/" + encodeURIComponent(String(id)) + "/read", { method: "POST" }).catch(function () {});
      }
    } catch (_e) {}
    try { haptic("light"); router.push("/notifications"); } catch (_e2) {}
  };

  // ── Booking deep-link (push tap-through + notification items) ──
  // WAVE 1: a native push (`psv:push` DOM event) or a Notification Center row
  // carries `booking_id`. We stash it here and route to /bookings, whose view
  // opens the matching booking detail (fetching it if it's not in the list).
  const pendingBooking = ref(null);
  function openBooking(id) {
    const bid = (id === 0 || id) ? String(id) : "";
    if (!bid) { try { router.push("/bookings"); } catch (_e) {} return; }
    try { haptic("light"); } catch (_e) {}
    pendingBooking.value = bid;
    try { router.push("/bookings"); } catch (_e) {}
  }
  window.PSVOpenBooking = openBooking;

  // ── Native shell push tap-through (FCM) ─────────────────
  // psv-native-bridge.js dispatches window event `psv:push` with detail
  // { source, type, title, body, booking_id }. Route to the referenced booking
  // (or the live consoles board for session reminders).
  function handleNativePush(ev) {
    try {
      const d = (ev && ev.detail) || {};
      haptic("light");
      if (d.booking_id) { openBooking(d.booking_id); return; }
      const t = String(d.type || "");
      if (t.indexOf("session") >= 0) { router.push("/consoles"); return; }
      router.push("/notifications");
    } catch (_e) {}
  }
  window.addEventListener("psv:push", handleNativePush);

  // ── Reusable components ─────────────────────────────────
  const PageHeader = {
    props: { title: String, back: String, fixedBack: String },
    template: `
      <van-nav-bar :title="title" fixed placeholder :z-index="30" :border="false" @click-left="onBack">
        <template #left>
          <span style="display:inline-flex;align-items:center;gap:4px;font-weight:600;font-size:14px">
            <van-icon name="arrow-left" size="18" />Back
          </span>
        </template>
      </van-nav-bar>
    `,
    setup(props) {
      function onBack() {
        haptic("light");
        // Owner Osmo 2026-09-29: back must step ONE level. It used to always push
        // the fixed `back` destination (e.g. /more) so it jumped to the menu top.
        let stepped = false;
        try { stepped = router.back(); } catch (_e) { stepped = false; }
        if (stepped) return;
        const dest = props.fixedBack || props.back || "/more";
        router.push(dest);
      }
      return { onBack };
    },
  };

  // ── Reusable premium picker sheet (WAVE 5b) ─────────────
  // Native (standalone) mode ONLY — call sites keep their original van-picker in
  // Telegram mode, so the Mini App look never regresses. Markup/visual only:
  // it renders whatever array it is given (same data flow / API calls).
  const PSVPicker = {
    props: {
      show: Boolean,
      title: { type: String, default: "Select" },
      items: { type: Array, default: () => [] },   // [{value,label,sub,meta,avatar,icon,disabled}]
      modelValue: { type: [String, Number], default: "" },
      searchable: { type: Boolean, default: undefined },
      confirmText: { type: String, default: "Done" },
      emptyText: { type: String, default: "No matches" },
    },
    emits: ["update:show", "confirm", "cancel"],
    template: `
      <van-popup :show="show" position="bottom" round class="psv-pick" :style="{ maxHeight: '82vh' }"
                 :close-on-click-overlay="true" @update:show="(v) => $emit('update:show', v)">
        <div class="psv-pick__sheet">
          <div class="psv-pick__head">
            <div class="psv-pick__title">{{ title }}<span v-if="items.length" class="psv-pick__count">{{ items.length }}</span></div>
            <div class="psv-pick__acts">
              <button class="psv-pick__cancel" @click="close">Cancel</button>
              <button class="psv-pick__done" :disabled="!hasSel" @click="confirm">{{ confirmText }}</button>
            </div>
          </div>
          <div class="psv-pick__search" v-if="showSearch">
            <input class="psv-pick__input" type="search" v-model="q" placeholder="Search…" autocomplete="off" />
          </div>
          <div class="psv-pick__list">
            <template v-for="(it, idx) in filtered" :key="it.value">
            <div v-if="it.group && !q && (idx === 0 || filtered[idx - 1].group !== it.group)"
                 class="psv-pick__grp">{{ it.group }}</div>
            <div class="psv-pick__row"
                 :class="{ 'is-sel': it.value === sel, 'is-dim': it.disabled }" @click="choose(it)">
              <span v-if="it.avatar" class="psv-pick__av">{{ it.avatar }}</span>
              <span v-else class="psv-pick__ic">{{ it.icon || '•' }}</span>
              <div class="psv-pick__main">
                <div class="psv-pick__label">{{ it.label }}</div>
                <div v-if="it.sub || it.meta" class="psv-pick__sub">
                  <span v-if="it.sub">{{ it.sub }}</span>
                  <span v-if="it.meta" class="psv-pick__meta">{{ it.meta }}</span>
                </div>
              </div>
              <span v-if="it.value === sel" class="psv-pick__check">✓</span>
              <van-icon v-else name="arrow" class="psv-pick__chev" />
            </div>
            </template>
            <div v-if="!filtered.length" class="psv-pick__empty">
              <div class="psv-pick__emptyico">🔍</div>{{ emptyText }}
            </div>
          </div>
        </div>
      </van-popup>
    `,
    setup(props, { emit }) {
      const q = ref("");
      const sel = ref(props.modelValue);
      watch(() => props.modelValue, (v) => { sel.value = v; });
      watch(() => props.show, (v) => { if (v) { q.value = ""; sel.value = props.modelValue; } });
      const showSearch = computed(() => (props.searchable === undefined ? props.items.length > 8 : props.searchable));
      const filtered = computed(() => {
        const s = (q.value || "").trim().toLowerCase();
        if (!s) return props.items;
        return props.items.filter((it) => ((it.label || "") + " " + (it.sub || "") + " " + (it.value || "")).toLowerCase().includes(s));
      });
      const hasSel = computed(() => props.items.some((it) => it.value === sel.value && !it.disabled));
      function choose(it) { if (!it || it.disabled) return; haptic("light"); sel.value = it.value; }
      function confirm() { if (!hasSel.value) return; haptic("medium"); emit("confirm", sel.value); emit("update:show", false); }
      function close() { emit("update:show", false); emit("cancel"); }
      return { q, sel, showSearch, filtered, hasSel, choose, confirm, close };
    },
  };

  // ── 💾 Draft vouchers (owner 2026-09-20 16:23: "သီးသန့် စုပြပေးတာ ပို အဆင်ပြေမယ်") ──
  // A dedicated place for parked sale vouchers: staff fill a sale, park it as a draft while
  // the money is settled later, then Restore & finish it from here. Server-backed (shared).
  const Drafts = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Draft vouchers" back="/more" />
        <div class="pv-header" style="padding-top:0">
          <div>
            <div class="pv-hello">💾 {{ drafts.length }} draft{{ drafts.length === 1 ? '' : 's' }}</div>
            <div class="pv-staff-name">{{ fKs(total) }} Ks parked</div>
          </div>
          <van-button v-if="drafts.length" size="small" plain type="danger" @click="clearAll">Delete all</van-button>
        </div>
        <van-empty v-if="!drafts.length" description="No draft vouchers" />
        <div v-else style="padding:0 12px 24px">
          <div v-for="d in drafts" :key="d.id"
               style="background:var(--pv-card);border-radius:12px;padding:12px;margin-top:10px">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
              <div style="flex:1">
                <div style="font-weight:700">{{ d.label }}</div>
                <div style="color:var(--pv-muted);font-size:12px;margin-top:2px">Saved {{ d.at }}</div>
                <div style="color:var(--pv-muted);font-size:12px">{{ summary(d) }}</div>
              </div>
              <van-icon name="cross" style="color:var(--pv-danger);padding:4px" @click="remove(d.id)" />
            </div>
            <div style="margin-top:10px">
              <van-button size="small" type="primary" icon="play-circle-o" @click="restore(d)">Restore &amp; finish</van-button>
            </div>
          </div>
        </div>
      </div>
    `,
    setup() {
      const drafts = ref([]);
      function load() { DraftStore.list().then(function (arr) { drafts.value = arr; }); }
      const total = computed(() => drafts.value.reduce((a, d) => a + (Number(d.total) || 0), 0));
      function summary(d) {
        const f = d.form || {}; const bits = [];
        if (f.game_name) bits.push("🎮 " + f.game_name);
        if (Number(f.mins)) bits.push(f.mins + "m");
        if (f.payment_method) bits.push(f.payment_method);
        if ((d.food || []).length) bits.push((d.food || []).length + " food");
        return bits.join(" · ") || "—";
      }
      function remove(id) { DraftStore.remove(id).then(function () { load(); haptic("light"); showToast("Draft removed", "success"); }); }
      async function clearAll() {
        const okc = await confirmBox("Delete all drafts?", drafts.value.length + " parked draft voucher(s) will be removed for all staff.", "Delete all", "Cancel");
        if (!okc) return;
        await DraftStore.clear();
        load(); showToast("Drafts cleared", "success");
      }
      function restore(d) {
        try { PSV.pendingSaleDraft = d; } catch (_e) {}
        haptic("medium");
        router.push("/sales");
      }
      onMounted(load);
      return { drafts, total, summary, remove, clearAll, restore, fKs };
    },
  };

  // ── VIEW: Home / Dashboard ──────────────────────────────
  const Home = {
    template: `
      <div class="pv-page">
        <van-pull-refresh v-model="refreshing" @refresh="() => load(true)">
        <div class="pv-header psv-brandbar">
          <div>
            <img class="pv-brand-logo" src="psvibe-logo-ui.png?v=blue2" alt="PS VIBE" />
          </div>
        </div>
        <div class="pv-header psv-home-greet" style="padding-top:0;padding-bottom:8px">
          <div v-if="nativeMode" class="psv-home-id">
            <div class="psv-avatar psv-avatar--lg" style="overflow:hidden">
              <img v-if="$avatar()" :src="$avatar()" alt="" style="width:100%;height:100%;object-fit:cover" />
              <template v-else>{{ initials }}</template>
            </div>
            <div>
              <div class="pv-hello">Welcome 👋</div>
              <div class="pv-staff-name">{{ staffName }}</div>
              <div v-if="webLogin" class="pv-account-role">{{ staffRole }}</div>
            </div>
          </div>
          <div v-else>
            <div class="pv-hello">Welcome 👋</div>
            <div class="pv-staff-name">{{ staffName }}</div>
            <div v-if="webLogin" class="pv-account-role">{{ staffRole }}</div>
          </div>
          <div style="display:flex;align-items:center;gap:14px">
            <van-icon name="setting-o" size="22" style="cursor:pointer" @click="go('/me')" aria-label="Profile" />
            <div class="psv-bell" @click="goNotifications" aria-label="Notifications">
              <van-icon name="bell" size="22" />
              <span v-if="unread > 0" class="psv-bell__badge">{{ unread > 99 ? '99+' : unread }}</span>
            </div>
            <van-icon v-if="webLogin" name="revoke" size="20" @click="doLogout" style="color:var(--pv-danger);cursor:pointer" />
            <van-icon name="replay" size="22" @click="load(true)" style="color:var(--pv-muted);cursor:pointer" />
          </div>
        </div>

                  <div v-if="showStockAlert" class="psv-stock-alert" @click="go('/stock-alerts')">
            <span style="font-size:18px">⚠️</span>
            <div style="flex:1">
              <div style="font-weight:700;font-size:13px">Stock alert {{ stockAlerts }} ခု</div>
              <div style="font-size:11px;opacity:.85">{{ stockAlertOut }} ကုန် · {{ stockAlertLow }} နည်း · နှိပ်ပြီး ကြည့်ပါ</div>
            </div>
            <van-icon name="arrow" />
            <span class="psv-stock-alert__x" @click.stop="dismissStockAlerts" aria-label="Dismiss">
              <van-icon name="cross" />
            </span>
          </div>

        <van-skeleton title :row="3" v-if="loading" style="margin:12px 14px" />

        <template v-else>
          <div v-if="nativeMode" class="pv-stats pv-stats--premium">
            <div class="pv-stat pv-stat--accent"><div class="pv-stat__value">{{ fKs(summary.todayRevenue) }}</div><div class="pv-stat__label">Today's Sales (Ks)</div><div v-if="summary.walletNet > 0" style="font-size:10px;color:var(--pv-muted);margin-top:2px">incl. wallet {{ fKs(summary.walletNet) }}</div></div>
            <div class="pv-stat pv-stat--ok"><div class="pv-stat__value">{{ summary.activeConsoles }}</div><div class="pv-stat__label">Active Sessions</div></div>
            <div class="pv-stat"><div class="pv-stat__value">{{ summary.bookings }}</div><div class="pv-stat__label">Bookings</div></div>
            <div class="pv-stat pv-stat--warn"><div class="pv-stat__value">{{ summary.pendingBookings }}</div><div class="pv-stat__label">Pending Bookings</div></div>
            <div v-if="summary.refundRequests > 0" class="pv-stat pv-stat--danger"><div class="pv-stat__value">{{ summary.refundRequests }}</div><div class="pv-stat__label">Refund Requests</div></div>
          </div>
          <div v-else class="pv-stats">
            <div class="pv-stat pv-stat--accent"><div class="pv-stat__value">{{ fKs(summary.todayRevenue) }}</div><div class="pv-stat__label">Today's Revenue (Ks)</div><div v-if="summary.walletNet > 0" style="font-size:10px;color:var(--pv-muted);margin-top:2px">incl. wallet {{ fKs(summary.walletNet) }}</div></div>
            <div class="pv-stat pv-stat--teal"><div class="pv-stat__value">{{ summary.activeConsoles }}</div><div class="pv-stat__label">Active Consoles</div></div>
            <div class="pv-stat"><div class="pv-stat__value">{{ summary.todaySales }}</div><div class="pv-stat__label">Today's Sales</div></div>
            <div class="pv-stat"><div class="pv-stat__value">{{ summary.totalMembers }}</div><div class="pv-stat__label">Total Members</div></div>
          </div>

          <div class="pv-section-title">Quick Actions</div>
          <div class="pv-actions" :class="{ 'pv-actions--premium': nativeMode }">
            <div class="pv-action" @click="go('/sales')"><div class="pv-action__icon">💰</div><div class="pv-action__label">New Sale</div></div>
            <div class="pv-action" @click="openTopupEntry"><div class="pv-action__icon">➕</div><div class="pv-action__label">Top Up</div></div>
            <div class="pv-action" @click="go('/bookings')"><div class="pv-action__icon">📅</div><div class="pv-action__label">New Booking</div></div>
            <div class="pv-action" @click="go('/consoles')"><div class="pv-action__icon">🕹️</div><div class="pv-action__label">Consoles</div></div>
            <div class="pv-action" @click="go('/inventory')"><div class="pv-action__icon">📦</div><div class="pv-action__label">Inventory</div></div>
            <div class="pv-action" @click="go('/reports')"><div class="pv-action__icon">📊</div><div class="pv-action__label">Today</div></div>
            <div class="pv-action" @click="go('/members')"><div class="pv-action__icon">🆕</div><div class="pv-action__label">New Member</div></div>
            <div class="pv-action" @click="go('/food')"><div class="pv-action__icon">🍜</div><div class="pv-action__label">Food</div></div>
            <div class="pv-action" @click="go('/food-orders')"><div class="pv-action__icon">🍔</div><div class="pv-action__label">Session Food Order</div></div>
            <div class="pv-action" @click="go('/reconciliation')"><div class="pv-action__icon">🔁</div><div class="pv-action__label">{{ summary.reconcile > 0 ? 'Reconcile (' + summary.reconcile + ')' : 'Reconcile' }}</div></div>
          </div>
        </template>

        </van-pull-refresh>

        <van-popup v-model:show="topup.picker" position="bottom" round style="max-height:70vh">
          <van-search v-model="topup.q" placeholder="Search member" />
          <van-cell-group inset style="margin-top:8px">
            <van-cell v-for="m in topupFiltered" :key="m.id" :title="m.name || m.id" :label="'ID ' + (m.id||'-') + ' · ' + (m.phone||'-') + ' · ' + (m.wallet_balance ?? m.liability_mins ?? 0) + ' mins'" is-link @click="pickTopup(m)" />
          </van-cell-group>
        </van-popup>
        <van-dialog v-model:show="topup.dlg" :title="'Top Up — ' + (topup.member_name || topup.member_id)" show-cancel-button @confirm="confirmTopup">
          <div style="padding:16px">
            <van-field v-model.number="topup.amount" type="number" label="Amount (Ks)" placeholder="0" />
            <div style="margin-top:10px;padding:10px 12px;background:var(--pv-card);border-radius:8px;font-size:13px;line-height:1.7">
              <div>Base: <span class="pv-amount">{{ topupPreview.base }}</span> mins</div>
              <div>Bonus: <span class="pv-amount">+{{ topupPreview.bonus }}</span> mins <span style="color:var(--pv-muted)">({{ topupTier }})</span></div>
              <div style="font-weight:600;border-top:1px solid var(--pv-border, #eee);margin-top:4px;padding-top:4px">Total: <span class="pv-amount" style="font-size:15px">{{ topupPreview.total }}</span> mins</div>
            </div>
            <div style="margin-top:12px">
              <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 0">
                <span style="font-weight:600">Payment</span>
                <span style="color:var(--pv-muted);font-size:13px">Paid: <span class="pv-amount">{{ fKs(topupPaid) }}</span> / {{ fKs(topup.amount) }} Ks</span>
              </div>
              <div v-if="!topup.splits.length" style="padding:4px 0;color:var(--pv-muted)">No split — full amount on Cash</div>
              <div v-for="(s, i) in topup.splits" :key="i" style="display:flex;align-items:center;justify-content:space-between;padding:6px 10px;background:var(--pv-card);border-radius:8px;margin-bottom:6px">
                <span style="flex:1">{{ s.method }}</span>
                <span class="pv-amount" style="margin:0 10px">{{ fKs(s.amount) }} Ks</span>
                <van-icon name="cross" style="color:var(--pv-danger);padding:4px" @click="topupRemoveSplit(i)" />
              </div>
              <van-button size="small" plain type="primary" style="width:100%;margin-top:4px" @click="topupOpenPay">+ Add payment</van-button>
            </div>
          </div>
        </van-dialog>
        <PSVPicker v-model:show="topup.payPicker" title="Payment method"
                   :items="topup.payColumns.map((c) => ({ value: c.value, label: c.text }))"
                   :model-value="topup.pendingMethod"
                   @confirm="(v) => topupPickPay({ selectedOptions: [{ value: v }] })" />
        <van-popup v-model:show="topup.payAmountPicker" position="bottom" round>
          <div style="padding:14px 16px">
            <div style="font-weight:600;margin-bottom:10px">Amount for {{ topup.pendingMethod }} <span style="color:var(--pv-muted);font-weight:400">(remaining {{ fKs(topupRemaining) }} Ks)</span></div>
            <van-field v-model.number="topup.payAmountInput" type="number" label="Amount (Ks)" placeholder="0" />
            <div style="display:flex;gap:8px;margin-top:12px">
              <van-button block plain @click="topup.payAmountPicker=false">Cancel</van-button>
              <van-button block type="primary" @click="topupConfirmSplit">Add</van-button>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      const staffName = ref(PSV.getStaff().name || "");
      const webLogin = ref(PSV.usesWebLogin());
      const staffRole = ref(PSV.getStaff().role || "");
      // Owner 2026-11-06: stock alerts badge on Home (same feed as the apps).
      const stockAlerts = ref(0);
      const stockAlertOut = ref(0);
      const stockAlertLow = ref(0);
      const stockAlertDismissed = ref(Number(localStorage.getItem("psvStockAlertDismissed") || 0));
      const showStockAlert = computed(() => stockAlerts.value > 0 && stockAlerts.value !== stockAlertDismissed.value);
      function dismissStockAlerts() {
        stockAlertDismissed.value = stockAlerts.value;
        try { localStorage.setItem("psvStockAlertDismissed", String(stockAlerts.value)); } catch (_e) {}
      }
      async function loadStockAlerts() {
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/alerts/stock", {}, 5000));
          stockAlerts.value = Number((d && d.count) || 0);
          stockAlertOut.value = Number((d && d.out) || 0);
          stockAlertLow.value = Math.max(0, Number((d && d.count) || 0) - stockAlertOut.value);
        } catch (_e) { /* badge is optional */ }
      }
      function doLogout() { PSV.logout(); showToast("Logged out", "success"); }
      const loading = ref(true);
      const refreshing = ref(false);
      const summary = reactive({ todayRevenue: 0, walletNet: 0, activeConsoles: 0, todaySales: 0, totalMembers: 0, bookings: 0, pendingDeposits: 0, pendingBookings: 0, refundRequests: 0, reconcile: 0 });
      const nativeMode = NATIVE;
      const initials = computed(() => String(staffName.value || "?").trim().slice(0, 2).toUpperCase());
      const PAY_METHODS = ["Cash", "MMQR-Wave"];
      const topup = reactive({ picker: false, dlg: false, q: "", members: [], member_id: "", member_name: "", member_tier: "", amount: 0, splits: [], payPicker: false, payAmountPicker: false, pendingMethod: "", payAmountInput: null, payColumns: PAY_METHODS.map((p) => ({ text: p, value: p })), base_rate: 10000, bonus_table: [], master_threshold: 300000, immortal_threshold: 1000000, member_total_spend: 0, busy: false });
      const topupTier = computed(() => topup.member_tier || "Warrior");
      const topupPaid = computed(() => topup.splits.reduce((s, x) => s + (Number(x.amount) || 0), 0));
      const topupRemaining = computed(() => Math.max(0, (Number(topup.amount) || 0) - topupPaid.value));
      const topupPreview = computed(() => {
        const amt = Number(topup.amount) || 0;
        const base = topup.base_rate > 0 ? Math.round((amt * 60) / topup.base_rate) : amt;
        const bonus = calcTopupBonus(topupTier.value, amt, topup.bonus_table);
        return { base: Math.round(base), bonus: bonus, total: Math.round(base) + bonus };
      });

      function calcTopupBonus(rank, amt, table) {
        if (amt <= 0) return 0;
        if (!Array.isArray(table) || !table.length) return 0;
        let chosen = null;
        for (const row of table) {
          const thr = Number(row.threshold ?? row[0] ?? 0) || 0;
          if (thr <= amt && (chosen === null || thr > Number(chosen.threshold ?? chosen[0] ?? 0))) chosen = row;
        }
        if (chosen === null) return 0;
        if (rank === "Immortal") return Number(chosen.immortal_bonus ?? chosen[3] ?? 0) || 0;
        if (rank === "Master") return Number(chosen.master_bonus ?? chosen[2] ?? 0) || 0;
        return Number(chosen.warrior_bonus ?? chosen[1] ?? 0) || 0;
      }

      function go(path) { haptic("light"); router.push(path); }
      // In app mode the Top Up tile opens the premium Deposit screen; Telegram keeps the dialog.
      function openTopupEntry() { if (NATIVE) { haptic("light"); router.push("/deposit"); } else { openTopup(); } }

      const topupFiltered = computed(() => {
        const q = topup.q.trim().toLowerCase();
        if (!q) return topup.members;
        return topup.members.filter((m) => (m.name && String(m.name).toLowerCase().includes(q)) || (m.phone && String(m.phone).includes(q)) || (m.id && String(m.id).includes(q)));
      });

      async function openTopup() {
        haptic("light");
        topup.q = ""; topup.picker = true;
        if (!topup.members.length) {
          try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_members?limit=300")); topup.members = (d && d.members) || []; }
          catch (e) { showToast("Load failed: " + e.message, "fail"); topup.picker = false; }
        }
      }

      async function loadTopupConfigOnce() {
        if (topup._configLoaded) return;
        topup._configLoaded = true;
        const [base, bonus, thresh] = await Promise.allSettled([
          PSV.apiCached("/api/fetch_base_rate", {}, 600000),
          PSV.apiCached("/api/fetch_bonus_table", {}, 600000),
          PSV.apiCached("/api/fetch_rank_thresholds", {}, 600000),
        ]);
        if (base.status === "fulfilled") { const v = Number(PSV.unwrap(base.value)); if (!isNaN(v) && v > 0) topup.base_rate = v; }
        if (bonus.status === "fulfilled") { const b = PSV.unwrap(bonus.value); if (Array.isArray(b) && b.length) topup.bonus_table = b; }
        if (thresh.status === "fulfilled") { const t = PSV.unwrap(thresh.value) || {}; if (t.master_threshold != null) topup.master_threshold = Number(t.master_threshold) || 300000; if (t.immortal_threshold != null) topup.immortal_threshold = Number(t.immortal_threshold) || 1000000; }
      }

      function pickTopup(m) {
        topup.picker = false;
        topup.member_id = m.id; topup.member_name = m.name || m.id;
        topup.member_tier = m.tier || "";
        topup.member_total_spend = Number(m.total_spend ?? 0) || 0;
        topup.amount = 0; topup.splits = [];
        topup.dlg = true;
        loadTopupConfigOnce();
        (async () => {
          try {
            const d = PSV.unwrap(await PSV.apiCached("/api/fetch_member_data/" + encodeURIComponent(m.id)));
            if (d) {
              topup.member_total_spend = Number(d.net_spend ?? d.total_spend ?? 0) || 0;
              if (d.rank_raw) topup.member_tier = d.rank_raw;
            }
          } catch (_e) {
            // fallback: use fetch_members tier field
          }
        })();
      }

      async function confirmTopup() {
        const amt = Number(topup.amount) || 0;
        if (amt <= 0) { showToast("Enter amount", "fail"); return; }
        if (topup.busy) return;
        if (topup.splits.length && Number(topupPaid.value) < amt - 0.001) {
          showToast("Payments total " + Number(topupPaid.value) + " < Amount " + amt, "warning"); return;
        }
        const active = topup.splits.filter((s) => Number(s.amount) > 0);
        const pm = active.length ? active.map((s) => `${s.method}:${s.amount}`).join("|") : ("Cash:" + amt);
        topup.busy = true; haptic("medium");
        try {
          const res = PSV.unwrap(await PSV.apiCached("/api/topup/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ member_id: topup.member_id, amount: amt, payment_method: pm, staff_name: PSV.getStaff().name, client_ref: PSV.genClientRef() }) }));
          if (res && res.duplicate) showToast("Already applied — " + (res.balance_mins ?? "?") + " mins", "warning");
          else {
            const base = res && res.base_mins != null ? res.base_mins : topupPreview.value.base;
            const bonus = res && res.bonus_mins != null ? res.bonus_mins : topupPreview.value.bonus;
            const total = (res && res.mins_added) || (res.balance_mins != null ? res.balance_mins : topupPreview.value.total);
            showToast("Top-up done ✓ " + total + " mins (base " + base + " + bonus " + bonus + ") · balance " + (res.balance_mins ?? "?"), "success");
          }
          topup.dlg = false; topup.amount = 0; topup.splits = [];
          load();
        } catch (e) { showToast("Error: " + e.message, "fail"); }
        finally { topup.busy = false; }
      }

      function topupOpenPay() { if (!topup.splits.length) topup.splits = []; topup.payPicker = true; haptic("light"); }
      function topupPickPay({ selectedOptions }) { topup.pendingMethod = selectedOptions[0].value; topup.payPicker = false; topup.payAmountInput = topupRemaining.value; topup.payAmountPicker = true; }
      function topupConfirmSplit() {
        const a = Number(topup.payAmountInput) || 0;
        if (a <= 0) { showToast("Enter amount", "warning"); return; }
        if (a > topupRemaining.value + 0.001) { showToast("Amount exceeds remaining " + topupRemaining.value, "warning"); return; }
        if (!topup.splits) topup.splits = [];
        topup.splits.push({ method: topup.pendingMethod, amount: a });
        topup.payAmountPicker = false;
      }
      function topupRemoveSplit(i) { topup.splits.splice(i, 1); }

      // WAVE 4 — notification poll hygiene: at most once per 60s, paused while
      // the app is backgrounded (visibilitychange), and served through the
      // shared 60s cache so a foreground/background flip never bursts.
      const unread = ref(0);
      const UNREAD_MIN_MS = 60000;
      let _lastUnread = 0;
      let _unreadTimer = null;
      async function loadUnread(force) {
        if (document.hidden && !force) return;
        const now = Date.now();
        if (!force && (now - _lastUnread) < UNREAD_MIN_MS) return;
        _lastUnread = now;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/staff/notifications/unread-count", {}, 60000));
          unread.value = Number((d && (d.unread != null ? d.unread : d.count)) || 0) || 0;
        } catch (_e) { /* keep the last known value */ }
      }
      function _onVisibility() { if (!document.hidden) loadUnread(false); }
      function goNotifications() { haptic("light"); router.push("/notifications"); }

      async function load(force) {
        loadStockAlerts();
        // A user-initiated refresh (replay icon / pull-to-refresh) must show NEW numbers,
        // so drop the cached copies of the Home endpoints first — otherwise the 15s shared
        // cache (and the persisted localStorage one) hands back the same values and the
        // refresh looks like it did nothing.
        if (force === true) {
          try {
            ["/api/fetch_members", "/api/fetch_console_status", "/api/sales/list-today", "/api/bookings"]
              .forEach((k) => PSV.invalidate(k));
          } catch (_e) {}
        }
        // Pull-to-refresh draws its own spinner — don't swap the content out for the skeleton.
        if (!refreshing.value) loading.value = true;
        // Home ≤ 4 requests per load: members + consoles + sales (+ native bookings),
        // all served from the 15s shared cache so quick returns are free.
        const [members, consoles, sales, recon] = await Promise.allSettled([
          PSV.apiCached("/api/fetch_members?limit=1", {}, 15000),
          PSV.apiCached("/api/fetch_console_status", {}, 15000),
          PSV.apiCached("/api/sales/list-today", {}, 15000).catch(() => null),
          PSV.apiCached("/api/reconciliation/deposits", {}, 15000).catch(() => null),
        ]);
        if (members.status === "fulfilled") {
          const m = PSV.unwrap(members.value);
          summary.totalMembers = (m && (m.total ?? m.count ?? (Array.isArray(m.members) ? m.members.length : 0))) || 0;
        }
        if (consoles.status === "fulfilled") {
          const c = PSV.unwrap(consoles.value);
          const list = Array.isArray(c) ? c : (c && c.consoles) || [];
          summary.activeConsoles = list.filter((x) => String(x.status || "").toLowerCase() === "active").length;
        }
        if (sales.status === "fulfilled" && sales.value) {
          const s = PSV.unwrap(sales.value);
          if (Array.isArray(s)) {
            summary.todaySales = s.length;
            summary.todayRevenue = s.reduce((a, r) => a + (Number(r.net) || 0), 0);
          } else if (s) {
            summary.todaySales = s.total ?? s.count ?? 0;
            // 💳 Wallet-covered member plays have no cash row — add their value
            // (mins used × the member's own purchase rate) into Today's Sales.
            summary.walletNet = Number(s.wallet_net || 0) || 0;
            summary.todayRevenue = (Number(s.total_net ?? s.total_revenue ?? s.total ?? 0) || 0) + summary.walletNet;
          }
        }
        if (recon.status === "fulfilled" && recon.value) {
          const r = PSV.unwrap(recon.value);
          summary.reconcile = Number((r && (r.count ?? r.total_count)) || 0) || 0;
        }
        if (NATIVE) {
          try {
            const bd = PSV.unwrap(await PSV.apiCached("/api/bookings?status=", {}, 15000));
            const arr = Array.isArray(bd) ? bd : (bd && bd.bookings) || [];
            const today = PSV.todayMMT();
            const _liveSt = ["pending", "confirmed", "checked_in", "active", "pending_check_in"];
            summary.bookings = arr.filter((b) => _liveSt.includes(String(b.status || "").toLowerCase()) && (!(b.date || b.booking_date) || String(b.date || b.booking_date).slice(0, 10) === today)).length;
            const _openSt = ["pending", "confirmed", "checked_in", "active"];
            summary.pendingDeposits = arr.filter((b) => _openSt.includes(String(b.status || "").toLowerCase()) && ["paid", "pending"].includes(String(b.deposit_status || "").toLowerCase())).length;
            // Owner 2026-11-08: Home shows BOOKINGS waiting, and refund requests get
            // their own card instead of reusing the deposit numbers.
            summary.pendingBookings = arr.filter((b) => ["pending", "pending_check_in"].includes(String(b.status || "").toLowerCase())).length;
            summary.refundRequests = arr.filter((b) => String(b.deposit_status || "").toLowerCase() === "refund_requested").length;
          } catch (_e) {}
        }
        loading.value = false;
        refreshing.value = false;
      }
      onMounted(() => {
        load();
        loadUnread(true);
        _unreadTimer = setInterval(() => { loadUnread(false); }, UNREAD_MIN_MS);
        document.addEventListener("visibilitychange", _onVisibility);
        window.addEventListener("psv:retry", load);
      });
      onUnmounted(() => {
        if (_unreadTimer) clearInterval(_unreadTimer);
        document.removeEventListener("visibilitychange", _onVisibility);
        window.removeEventListener("psv:retry", load);
      });
      return { stockAlerts, stockAlertOut, stockAlertLow, showStockAlert, dismissStockAlerts, staffName, webLogin, staffRole, doLogout, loading, refreshing, summary, nativeMode, initials, fKs, go, load, unread, goNotifications, topup, topupFiltered, topupTier, topupPaid, topupRemaining, topupPreview, calcTopupBonus, openTopup, openTopupEntry, pickTopup, confirmTopup, topupOpenPay, topupPickPay, topupConfirmSplit, topupRemoveSplit };
    },
  };

  // ── VIEW: Sales ─────────────────────────────────────────
  const Sales = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Sales" />
        <van-tabs v-model:active="tab" sticky>
          <van-tab title="New"><SaleForm @saved="onSaved" /></van-tab>
          <van-tab title="Today">
            <van-pull-refresh v-model="refreshing" @refresh="loadToday">
              <van-empty v-if="!today.length && !loadingToday" description="No sales today yet" />
              <van-cell-group v-else inset style="margin-top:8px">
                <van-cell v-for="s in today" :key="s.id || s.voucher_no" :title="s.voucher_no || s.id"
                  :label="labelFor(s)" :is-link="!s.tx_kind" @click="s.tx_kind ? null : openDetail(s)">
                  <template #value>
                    <div class="pv-valcol">
                      <span class="pv-amount">{{ fKs(s.net) }} Ks</span>
                      <div v-if="s.tx_kind" class="pv-paychips">
                        <span class="pv-paychip" :class="'pv-paychip--' + s.tx_kind">{{ txKindLabel(s.tx_kind) }}<template v-if="s.payment_method"> · {{ s.payment_method }}</template></span>
                      </div>
                      <div v-else-if="payLegs(s).length" class="pv-paychips">
                        <span v-for="(l, i) in payLegs(s)" :key="i" class="pv-paychip" :class="payChipClass(l.label)">{{ l.label }}</span>
                      </div>
                    </div>
                  </template>
                </van-cell>
              </van-cell-group>
            </van-pull-refresh>
          </van-tab>
                  <van-tab :title="draftsTab.length ? ('Drafts (' + draftsTab.length + ')') : 'Drafts'">
            <van-empty v-if="!draftsTab.length" description="No draft vouchers" />
            <div v-else style="padding:8px 12px 24px">
              <div v-for="d in draftsTab" :key="d.id"
                   style="background:var(--pv-card);border-radius:12px;padding:12px;margin-top:10px">
                <div style="display:flex;justify-content:space-between;gap:8px">
                  <div style="flex:1">
                    <div style="font-weight:700">{{ d.label }}</div>
                    <div style="color:var(--pv-muted);font-size:12px;margin-top:2px">Saved {{ d.at }}</div>
                  </div>
                  <van-icon name="cross" style="color:var(--pv-danger);padding:4px" @click="removeDraftTab(d.id)" />
                </div>
                <div style="margin-top:10px">
                  <van-button size="small" type="primary" icon="play-circle-o" @click="restoreDraftTab(d)">Restore &amp; finish</van-button>
                </div>
              </div>
            </div>
          </van-tab>
        </van-tabs>

        <!-- Sale detail bottom sheet -->
        <van-popup v-model:show="detailOpen" position="bottom" round closeable
          close-on-click-overlay :style="{ maxHeight: '82vh' }">
          <div style="padding:16px 16px 24px">
            <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:14px">
              <div class="pv-title">Sale Detail</div>
              <div class="muted">{{ detailSale.voucher_no || detailSale.id }}</div>
            </div>
            <van-cell-group inset v-if="detailSale">
              <van-cell title="Date / Time" :value="(detailSale.sale_date||'-') + ' ' + (detailSale.sale_time||'')" />
              <van-cell title="Console" :value="detailSale.console_id || '-'" />
              <van-cell title="Member" :value="memberLabel" :label="memberNameLabel" />
              <van-cell title="Staff" :value="detailSale.staff_name || '-'" />
            </van-cell-group>
            <van-cell-group inset style="margin-top:6px" title="Amounts">
              <van-cell title="Game" :value="fKs(detailSale.amount) + ' Ks'" />
              <van-cell v-if="foodTotal > 0" title="Food" :value="fKs(foodTotal) + ' Ks'" :label="foodLabel" />
              <van-cell v-if="Number(detailSale.discount) > 0" title="Discount" :value="'-' + fKs(detailSale.discount) + ' Ks'" />
              <van-cell v-if="Number(detailSale.free_mins) > 0" title="🆓 Free (2+1 promo)" :value="detailSale.free_mins + ' mins (not billed)'" />
              <van-cell title="Net Total" style="font-weight:700">
                <template #value><span class="pv-amount">{{ fKs(detailSale.net) }} Ks</span></template>
              </van-cell>
            </van-cell-group>
            <van-cell-group inset v-if="detailSale.payment_method" style="margin-top:10px" title="Payment">
              <van-cell title="Method" :value="detailSale.payment_method" />
            </van-cell-group>
            <van-cell-group inset v-if="detailSale.notes" style="margin-top:10px" title="Notes">
              <van-cell :value="detailSale.notes" />
            </van-cell-group>
            <div style="margin-top:16px">
              <van-button block type="primary" :loading="printingDetail" @click="doPrintDetail">Print voucher</van-button>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      const tab = ref(0);
      const today = ref([]);
      const loadingToday = ref(true);
      const refreshing = ref(false);
      const detailSale = ref(null);
      const detailOpen = ref(false);

      function openDetail(s) {
        detailSale.value = s;
        detailOpen.value = true;
        haptic("light");
      }
      function closeDetail() { detailOpen.value = false; }

      const printingDetail = ref(false);
      async function doPrintDetail() {
        const s = detailSale.value; if (!s) return;
        const items = [];
        // ── Member-card play (owner 2026-09-20 15:57) ─────────────────────────────
        // A member play is billed to the member wallet: sales_daily.net = 0 (no cash due)
        // and the notes carry "Mins: 55 | BaseRate: 10000 | Wallet: -55 mins (bal 620 -> 565)".
        // Per the owner the voucher must then show ONLY the game minutes + "Game amount: 0 Ks"
        // and a clear wallet-balance breakdown instead of the game price.
        const _notes = s.notes || "";
        const _wm = /Wallet:\s*-([\d.]+)\s*mins\s*\(bal\s*([\d.]+)\s*->\s*([\d.]+)\)/.exec(_notes);
        const _wallet = _wm ? { ded: Number(_wm[1]), before: Number(_wm[2]), after: Number(_wm[3]) } : null;
        const _mm = /Mins:\s*([\d.]+)/.exec(_notes);
        const _gameMins = _mm ? Number(_mm[1]) : 0;
        const _mid = String(s.member_id == null ? "" : s.member_id).trim();
        const _isGuest = (_mid === "" || _mid === "0" || _mid === "-" || /guest/i.test(_mid));
        const isMemberPlay = !_isGuest && Number(s.amount) > 0 && (!!_wallet || Number(s.net) === 0);
        if (isMemberPlay) {
          items.push({ name: "🎮 Game (member card)", plain: true });
          items.push({ name: "   Game mins   : " + (_gameMins ? _gameMins + " min" : "-"), plain: true });
          items.push({ name: "   Game amount : 0 Ks  (card)", plain: true });
        } else if (Number(s.amount)) {
          items.push({ name: "🎮 Game time", qty: 1, price: Number(s.amount) });
        }
        // 🎮 Controller rentals on the REPRINT path (owner 2026-10-25: "Controller
        // မပါလာသေးဘူး"). Sales → Today → print rebuilds the voucher from the sale row;
        // the controller ledger lives in extra_ctrl_qty / extra_ctrl_mins /
        // extra_ctrl_amount, which this builder never rendered.
        const _cq = Number(s.extra_ctrl_qty) || 0;
        const _ca = Number(s.extra_ctrl_amount) || 0;
        const _cm = Number(s.extra_ctrl_mins) || 0;
        if (_cq > 0 || _ca > 0) {
          items.push({ name: "🎮 Controller (" + (_cq || 1) + " လုံး · " + _cm + "m)", qty: 1, price: _ca });
        }
        const ft = Number(s.gross) - Number(s.amount);
        if (ft > 0) {
          // 2026-09-20 (owner: "Voucher မှာ food detail မပါဘူး"): itemise the food instead of
          // one lump line. The sale notes carry "Food: item x1, item x2" (the API now writes
          // that from food_cart for session food), so split it into individual lines.
          let fi = s.notes || ""; const mm = /Food:\s*([^|]+)/.exec(fi); if (mm) fi = mm[1].trim();
          // Owner 2026-09-20 11:56: "cost per item တွေလည်း မပြထားဘူး". The notes carry
          // "name xQty @unit = subtotal" (the API writes it), so print each line WITH its cost.
          const parts = String(fi || "").split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean);
          const parsed = parts.map((pp) => {
            const m = /^(.*?)\s+x\s*(\d+)\s*(?:@\s*([\d,]+))?/.exec(pp);
            if (!m) return { name: pp, qty: 0, unit: 0 };
            return { name: String(m[1] || "").trim(), qty: Number(m[2]) || 0,
                     unit: Number(String(m[3] || "0").replace(/,/g, "")) || 0 };
          });
          const priced = parsed.some((x) => x.unit > 0);
          if (parsed.length > 1 || priced) {
            items.push({ name: "🍜 Food:", plain: true });
            for (const x of parsed) {
              if (x.unit > 0) items.push({ name: "   " + x.name, qty: x.qty || 1, price: x.unit });
              else items.push({ name: "   " + (x.name || "Food") + (x.qty ? " x" + x.qty : ""), plain: true });
            }
            items.push({ name: "   Food total", qty: 1, price: ft });
          } else {
            items.push({ name: "🍜 " + (parts[0] || "Food"), qty: 1, price: ft });
          }
        }
        // 🎁 Happy Hour 2+1 — reprint the same block as the checkout voucher. The tier
        // lives on the sale row/notes ("2+1 Promo: billable Xm / free Ym") — never recompute.
        const _d2pNote = /2\+1 Promo:\s*billable\s*([\d.]+)m\s*\/\s*free\s*([\d.]+)m/.exec(_notes);
        let _d2p = null;
        const _rowFree = Number(s.free_mins) || 0;   // 2026-10-09 owner: box missing on "today's sales" reprint -> row fallback (free_mins>0 = 2+1 signature)
        if (_d2pNote || _rowFree > 0) {
          const _bm = _d2pNote ? (Number(_d2pNote[1]) || 0) : (Number(s.billable_mins) || 0);
          const _fm = _d2pNote ? (Number(_d2pNote[2]) || 0) : _rowFree;
          const _br = (() => { const m = /BaseRate:\s*([\d.]+)/.exec(_notes); return m ? Number(m[1]) : 0; })();
          const _mx = (() => { const m = /Multiplier:\s*([\d.]+)/.exec(_notes); return m ? Number(m[1]) : 1; })();
          _d2p = {
            total_mins: _gameMins || (_bm + _fm),
            billable_mins: _bm,
            free_mins: _fm,
            base_rate: _br,
            multiplier: _mx,
            wallet_mins: (_wallet && _wallet.ded > 0) ? Math.round(_bm * _mx) : 0,
          };
        }
        printingDetail.value = true;
        try {
          await PSV.printVoucher({
            voucher_no: s.voucher_no || s.id,
            date: s.sale_date || "",
            time: s.sale_time || "",
            staff: s.staff_name || "",
            member: memberLabel.value,
            customer: (memberNameLabel.value || "").replace(/^Name:\s*/, ""),
            items: items,
            total: Number(s.net) || 0,
            balance: _wallet ? ("-" + _wallet.ded + " mins (bal " + _wallet.before + " -> " + _wallet.after + ")") : "",
            wallet: _wallet,
            gameMins: _gameMins,
            memberPlay: isMemberPlay,
            payment: isMemberPlay ? "Member card (mins)" : (s.payment_method || ""),
            notes: Number(s.discount) > 0 ? ("Discount " + fKs(s.discount) + " Ks") : "",
            d2p: _d2p,
          });
        } finally { printingDetail.value = false; }
      }

      const memberLabel = computed(() => {
        const s = detailSale.value; if (!s) return '-';
        const m = s.member_id || '-';
        if (m === '0 (Guest)' || m === '0' || m === '-' || m === 'Guest') return 'Guest';
        return m;
      });
      const memberNameLabel = computed(() => {
        const s = detailSale.value; if (!s) return '';
        const name = s.customer_name || '';
        if (!name) return '';
        const m = s.member_id || '-';
        const isGuest = (m === '0 (Guest)' || m === '0' || m === '-' || m === 'Guest');
        // Guest rows → show the guest name.
        if (isGuest) return 'Name: ' + name;
        // Member rows → only show name if it's a real member name (not a leaked staff name).
        if (name !== s.staff_name) return 'Name: ' + name;
        return '';
      });
      const foodTotal = computed(() => {
        const s = detailSale.value; if (!s) return 0;
        return Number(s.gross) - Number(s.amount);
      });
      const foodLabel = computed(() => {
        const s = detailSale.value; if (!s) return '';
        let items = s.notes || '';
        const m = /Food:\s*([^|]+)/.exec(items);
        if (m) items = m[1].trim();
        return items;
      });

      // Merge-safe ordering: sales + deposit/refund rows come from two tables,
      // so sort by date+time desc (API order alone would leave deposits at the end).
      function sortTx(arr) {
        return (arr || []).slice().sort(function (a, b) {
          const ka = String(a.sale_date || '') + ' ' + String(a.sale_time || '');
          const kb = String(b.sale_date || '') + ' ' + String(b.sale_time || '');
          return kb.localeCompare(ka);
        });
      }
      async function loadToday(endpoint) {
        const todayDate = PSV.todayMMT();
        const candidates = [
          endpoint || ("/api/sales/list-today?date=" + todayDate),
          "/api/dashboard/sales-daily?date=" + todayDate,
        ];
        for (const url of candidates) {
          try {
            const r = await PSV.api(url);
            const d = PSV.unwrap(r);
            if (Array.isArray(d)) { today.value = sortTx(d); break; }
            if (d && Array.isArray(d.records)) { today.value = sortTx(d.records); break; }
            if (d && Array.isArray(d.sales)) { today.value = sortTx(d.sales); break; }
          } catch (e) { /* try next */ }
        }
        loadingToday.value = false;
        refreshing.value = false;
      }
      onMounted(loadToday);
      function onSaved() { tab.value = 1; loadToday(); }
      // Owner 2026-09-20 16:35: drafts next to Today as their own tab.
      const draftsTab = ref([]);
      function loadDraftsTab() {
        DraftStore.list().then(function (arr) { draftsTab.value = arr; });
        return draftsTab.value;
      }
      function removeDraftTab(id) {
        DraftStore.remove(id).then(function () { loadDraftsTab(); });
        haptic("light"); showToast("Draft removed", "success");
      }
      function restoreDraftTab(d) {
        try { PSV.pendingSaleDraft = d; } catch (_e) {}
        tab.value = 0;
        haptic("medium");
        nextTick(function () { try { window.dispatchEvent(new Event("psv:draft")); } catch (_e) {} });
        showToast("Draft loaded into New Sale ✓", "success");
      }
      watch(tab, function (v) { if (v === 2) loadDraftsTab(); });
      function onDraftsChanged() { loadDraftsTab(); }
      onMounted(loadDraftsTab);
      onMounted(function () { window.addEventListener("psv:drafts-changed", onDraftsChanged); });
      onUnmounted(function () { window.removeEventListener("psv:drafts-changed", onDraftsChanged); });

      // Build the van-cell label: member · time, plus food / discount detail lines.
      function labelFor(s) {
        // 💰 Deposit / refund / forfeit rows (tx_kind from the API) have no
        // member — show the time + who handled it instead.
        if (s.tx_kind) return (s.sale_time || '') + ' · ' + (s.staff_name || '') + ' · ' + (s.payment_method || '');
        const lines = [(s.member_id || '-') + ' · ' + (s.sale_time || '')];
        const foodTotal = Number(s.gross) - Number(s.amount);
        if (foodTotal > 0) {
          let foodItems = s.notes || '';
          const m = /Food:\s*([^|]+)/.exec(foodItems);
          if (m) foodItems = m[1].trim();
          lines.push("🍜 Food: " + foodItems + " (" + fKs(foodTotal) + " Ks)");
        }
        const wm = /Wallet:\s*(-\d+\s*mins[^|]*)/.exec(s.notes || "");
        if (wm) lines.push("💳 " + wm[1].trim());
        if (Number(s.discount) > 0) lines.push("Discount: " + fKs(s.discount) + " Ks");
        return lines.join('\n');
      }
      return { tab, draftsTab, removeDraftTab, restoreDraftTab, today, loadingToday, refreshing, fKs, loadToday, onSaved, labelFor, payLabel, payLegs, payChipClass, txKindLabel,
               detailSale, detailOpen, openDetail, closeDetail, memberLabel, memberNameLabel, foodTotal, foodLabel, printingDetail, doPrintDetail };
    },
  };

  // SaleForm component
  const SaleForm = {
    emits: ["saved"],
    template: `
      <div style="padding:8px 14px 16px">
        <div v-if="sessionWarn" class="psv-sess-warn">⚠️ {{ sessionWarn }} — please double-check</div>
        <div v-if="depositLinkWarn" class="psv-sess-warn">{{ depositLinkWarn }}</div>
        <div v-if="depositRedeem" class="psv-redeem-banner" :class="{ 'is-applied': depositApplied }">
          <span class="psv-redeem-banner__txt"><template v-if="depositApplied">✅ Deposit {{ fKs(depositRedeem.amount) }} Ks (BK#{{ depositRedeem.booking_id }}) — deducted</template><template v-else>↩️ Verified deposit {{ fKs(depositRedeem.amount) }} Ks (BK#{{ depositRedeem.booking_id }}) available</template></span>
          <button v-if="!depositApplied" class="psv-abtn psv-abtn--gold" style="min-height:36px;padding:0 10px" @click="applyDeposit">💰 Deduct {{ fKs(depositRedeem.amount) }} deposit</button>
          <button class="psv-redeem-banner__x" @click="clearRedeem">✕</button>
        </div>
        <van-cell-group inset>
          <van-field v-model="form.voucher_no" label="Voucher" readonly />
          <van-field v-model="form.member_search" label="Member" placeholder="Search / Guest" is-link readonly @click="memberPicker=true" />
          <van-field v-model="form.console_id" label="Console" placeholder="Select console" is-link readonly @click="openConsole" />
          <van-field v-model="form.game_name" label="Game" placeholder="Select game" is-link readonly @click="gamePicker=true" />
          <van-field v-model.number="form.mins" type="number" label="Minutes" :readonly="sessionLocked" placeholder="0" />
          <div v-if="sessionLocked" style="margin:0 16px 4px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span style="color:var(--pv-muted);font-size:11px">Adjust (−10..+10):</span>
            <van-stepper :model-value="Number(form.adjust)||0" min="-10" max="10" integer @change="(v)=>form.adjust=Math.max(-10,Math.min(10,Number(v)||0))" />
            <span style="color:var(--pv-muted);font-size:11px">→ <b>{{ effectiveMins }}m</b></span>
          </div>
          <van-field :model-value="fKs(form.base_rate) + ' Ks/hr'" label="Base Rate" readonly />
          <van-field :model-value="(Number(form.multiplier)||1) + 'x'" label="Multiplier" readonly />
          <van-field v-model.number="form.game_amt" type="number" label="Game (Ks)" placeholder="0" />
          <div style="margin:0 16px 4px;color:var(--pv-muted);font-size:11px">Auto: {{ fKs(autoGameAmt) }} Ks (mins × rate × mult ÷ 60)</div>
        </van-cell-group>

        <!-- 🎁 Weekday Happy Hour 2+1 (auto-bound) — server-computed billable/free minutes -->
        <div v-if="d2p && d2p.billable_mins > 0" style="margin:10px 16px 0;padding:10px 12px;border-radius:10px;background:linear-gradient(135deg,#312e81,#0e7490);color:#fff;display:flex;align-items:center;gap:8px">
          <span style="font-size:18px">🎁</span>
          <div>
            <div style="font-weight:700;font-size:14px">2+1 PROMO — free {{ d2p.free_mins }} min</div>
            <div style="font-size:11px;opacity:.85">{{ d2p.total_mins }} min played · pay {{ d2p.billable_mins }} min only</div>
          </div>
        </div>

        <!-- 🏷️ Promotion + 🎟️ Coupon (WAVE 2 — discounting parity with the sale bot).
             MONEY RULE: the discounted total is ALWAYS computed by the server
             (POST /api/promotions/calc); the client only displays what it returns. -->
        <div v-if="promos.length || promo.id || coupon.applied || coupon.code" style="margin:10px 16px 0">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 10px">
            <span style="font-weight:600">🏷️ Promotion / 🎟️ Coupon</span>
            <span v-if="calcStatus === 'ok' && totalDiscountKs > 0" class="psv-verified">🛡 server verified</span>
            <span v-else-if="calcStatus === 'loading'" style="color:var(--pv-muted);font-size:11px">Calculating…</span>
          </div>
          <div class="psv-card psv-disc-card">
            <div v-if="promo.id" class="psv-pick-row">
              <div class="psv-pick-row__main">
                <div class="psv-pick-row__t">🎁 {{ promo.title }}</div>
                <div class="psv-pick-row__s">{{ promoText(promo) }}</div>
              </div>
              <button class="psv-chip" @click="clearPromo">Remove</button>
            </div>
            <button v-else-if="promos.length" class="psv-btn psv-btn--ghost psv-btn--block" style="min-height:44px" @click="openPromo">🎁 Choose Promotion</button>

            <div style="display:flex;gap:8px;margin-top:10px">
              <input v-model.trim="coupon.code" class="psv-input" style="flex:1" :disabled="coupon.applied" placeholder="Coupon code" @keyup.enter="applyCoupon" />
              <button class="psv-chip" :disabled="coupon.applied || coupon.checking || !coupon.code" @click="applyCoupon">{{ coupon.applied ? '✓ applied' : (coupon.checking ? '…' : 'Check') }}</button>
            </div>
            <div v-if="coupon.message" class="psv-coupon-msg" :class="coupon.applied ? 'is-ok' : 'is-fail'">{{ coupon.message }}</div>
            <div v-if="focItem" style="margin-top:8px;font-size:12px;color:var(--pv-muted)">🍜 FOC: <b>{{ focItem }}</b> <button class="psv-mini-x" @click="focItem=''; scheduleCalc()">✕</button></div>
          </div>
        </div>

        <!-- Food line items (session food orders / picked items) -->
        <div style="margin:10px 16px 0">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 10px">
            <span style="font-weight:600">🍽 Food Orders</span>
            <span style="color:var(--pv-muted);font-size:12px">Total: <span class="pv-amount">{{ fKs(form.food_total) }} Ks</span></span>
          </div>
          <div v-if="foodLines.length" style="margin-top:4px">
            <div v-for="(ln, i) in foodLines" :key="i" style="display:flex;align-items:center;justify-content:space-between;padding:6px 10px;background:var(--pv-card);border-radius:8px;margin-bottom:6px">
              <span style="flex:1">{{ ln.name }}</span>
              <span class="pv-amount" style="margin:0 8px">{{ fKs(ln.qty * ln.price) }} Ks</span>
              <van-stepper :model-value="ln.qty" min="0" integer @change="(v)=>setFoodQty(ln, v)" />
              <van-icon name="cross" style="color:var(--pv-danger);padding:4px;margin-left:4px" @click="removeFood(i)" />
            </div>
          </div>
          <div v-else style="display:flex;align-items:center;justify-content:center;gap:6px;padding:8px 10px;color:var(--pv-muted);font-size:12px;line-height:1.2"><van-icon name="orders-o" size="15" /><span>No food items yet — tap “+ Add Food”</span></div>
          <van-button size="small" plain type="primary" icon="cart-o" style="width:100%;margin-top:4px" @click="openFoodPicker">+ Add Food</van-button>
        </div>

        <!-- Sub-total breakdown (server-authoritative discount lines) -->
        <van-cell-group inset style="margin-top:10px" title="Amounts">
          <van-cell title="Game" :value="fKs(gameDisplayKs) + ' Ks'" />
          <van-cell title="Food" :value="fKs(form.food_total) + ' Ks'" />
          <!-- 🎮 controller rentals: one line per rental, each with its own used time -->
          <template v-if="ctrlRows.length">
            <van-cell v-for="(r, i) in ctrlRows" :key="'c' + i"
                      :title="'🎮 Controller ' + (i + 1) + ' · ' + r.qty + ' လုံး · ' + r.mins + 'm'"
                      :value="fKs(r.amount) + ' Ks'" />
            <van-cell title="⏱ Used time" :value="effectiveMins + ' min'" />
          </template>
          <van-cell title="Subtotal" :value="fKs(subtotalKs) + ' Ks'" />
          <van-cell v-for="(b, i) in discountLines" :key="'d' + i" :title="b.label">
            <template #value><span style="color:var(--pv-success)">{{ b.amount < 0 ? '-' + fKs(-b.amount) : fKs(b.amount) }}</span></template>
          </van-cell>
          <van-cell v-if="!discountLines.length && Number(form.discount) > 0" title="Discount" :value="'-' + fKs(form.discount) + ' Ks'" />
          <van-cell title="Total Discount" :value="'-' + fKs(totalDiscountKs) + ' Ks'" />
          <van-cell title="Total" style="font-weight:700">
            <template #value><span class="pv-amount" style="font-size:16px">{{ fKs(payableBeforeDeposit) }} Ks</span></template>
          </van-cell>
          <van-cell v-if="depositApplied" title="Less Deposit">
            <template #value><span style="color:var(--pv-success);font-weight:600">-{{ fKs(depositRedeem.amount) }} Ks</span></template>
          </van-cell>
          <van-cell title="Cash due" style="font-weight:800">
            <template #value><span class="pv-amount" style="font-size:17px">{{ fKs(cashNetTotal) }} Ks</span></template>
          </van-cell>
        </van-cell-group>

        <!-- 🪙 Member Wallet Settle -->
        <van-cell-group v-if="isMember" inset style="margin-top:10px">
          <van-cell title="Wallet Balance" :value="wallet.balance + ' mins'" />
          <van-cell title="Game Cost" :value="effectiveCostMins + ' wallet-mins'" />
          <van-cell v-if="walletSufficient" title="Settle" style="color:var(--pv-success)">
            <template #value><span style="color:var(--pv-success);font-weight:600">Wallet covers game · cash = food only</span></template>
          </van-cell>
          <van-cell v-else-if="wallet.shortfall_mins > 0" title="Shortfall (cash-down)">
            <template #value><span style="color:var(--pv-danger);font-weight:600">{{ wallet.shortfall_mins }} mins ≈ {{ fKs(wallet.shortfall_ks) }} Ks</span></template>
          </van-cell>
          <van-cell v-else title="Cash Payable">
            <template #value><span class="pv-amount">{{ fKs(cashNetTotal) }} Ks</span></template>
          </van-cell>
          <div style="padding:8px 16px 12px;color:var(--pv-muted);font-size:11px">
            {{ walletLoading ? 'Fetching balance…' : (walletSufficient ? 'Wallet −' + effectiveCostMins + ' mins on save · no cash for game time' : 'Wallet −' + wallet.balance + ' mins · pay ' + fKs(wallet.shortfall_ks || 0) + ' Ks cash') }}
          </div>
        </van-cell-group>

        <!-- 💰 Manual Discount — owner (Osmo, 2026-10-01): moved out of the Game
             group so it sits just above Payment (reads with the totals/payment). -->
        <van-cell-group inset style="margin-top:10px">
          <van-field v-model.number="form.discount" type="number" label="Discount" placeholder="0" />
        </van-cell-group>

        <!-- Split Payment -->
        <div style="margin:10px 16px 0">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px">
            <span style="font-weight:600">Payment</span>
            <span style="color:var(--pv-muted);font-size:13px">Paid: <span class="pv-amount">{{ fKs(paidTotal) }}</span> / Net: {{ fKs(cashNetTotal) }} Ks</span>
          </div>
          <div v-if="overpaid > 0.001" style="color:var(--pv-danger);font-size:12px;font-weight:600;margin:4px 0 8px">⚠ Over-payment: paid {{ fKs(paidTotal) }} Ks exceeds cash due {{ fKs(cashNetTotal) }} Ks by {{ fKs(overpaid) }} Ks</div>
          <div v-if="!form.payment_splits.length" style="padding:6px 10px;color:var(--pv-muted)">No split — full amount on Cash</div>
          <div v-for="(s, i) in form.payment_splits" :key="i" style="display:flex;align-items:center;justify-content:space-between;padding:6px 10px;background:var(--pv-card);border-radius:8px;margin-bottom:6px">
            <span style="flex:1">{{ s.method }}</span>
            <span class="pv-amount" style="margin:0 10px">{{ fKs(s.amount) }} Ks</span>
            <van-icon name="cross" style="color:var(--pv-danger);padding:4px" @click="removeSplit(i)" />
          </div>
          <van-button size="small" plain type="primary" style="width:100%;margin-top:4px" :disabled="walletLoading" @click="openPayMethod">+ Add payment</van-button>
        </div>
        <div style="padding:14px 16px">
        <div style="padding:14px 16px">
          <van-button type="primary" block :loading="submitting" :disabled="walletLoading" @click="submit">Save Sale</van-button>
          <van-button block plain type="warning" icon="records" style="margin-top:8px" @click="saveDraft">Save as draft</van-button>
          <div style="margin-top:8px;color:var(--pv-muted);font-size:11px;line-height:1.5">
            Draft = voucher မဖြတ်သေးဘဲ သိမ်းထားသည် · ပိုက်ဆံ ရှင်းချိန် Sales → Drafts tab → Restore → Save Sale
          </div>
        </div>

        <!-- Member Picker -->
        <van-popup v-model:show="memberPicker" position="bottom" round>
          <div style="padding:12px 16px 0"><van-search v-model="memberQuery" placeholder="Search name/phone" /></div>
          <div style="max-height:60vh;overflow:auto;padding-bottom:20px">
            <!-- Owner 2026-09-20 16:26: Guest pinned to the top of the member list. -->
            <van-cell title="🚶 Guest (no member card)" @click="pickGuest" style="font-weight:700" />
            <van-cell v-for="m in filteredMembers" :key="m.id" :title="m.name || m.id" :label="(m.phone||'-') + ' · ' + (m.wallet_balance ?? m.liability_mins ?? 0) + ' mins'" @click="pickMember(m)" />
          </div>
        </van-popup>

        <!-- Console Picker -->
        <van-popup v-model:show="consolePicker" position="bottom" round>
          <div style="max-height:60vh;overflow:auto;padding:12px 0 20px">
            <van-cell v-for="c in consoles" :key="c.console_id || c.id" :title="c.console_id || c.id" :label="'Status: ' + (c.status||'-')" @click="pickConsole(c)" />
          </div>
        </van-popup>

        <!-- Game Picker -->
        <PSVPicker v-model:show="gamePicker" title="Select game"
                   :items="gameColumns.map((c) => ({ value: c.value, label: c.text }))"
                   :model-value="form.game_name"
                   @confirm="(v) => pickGame({ selectedOptions: [{ value: v }] })" />

        <!-- Food Picker (grouped category -> items -> stepper) -->
        <van-popup v-model:show="foodPicker" position="bottom" round style="max-height:80vh">
          <div style="max-height:80vh;overflow:auto;padding:12px 0 20px">
            <van-cell-group v-for="(grp, gi) in foodGroups" :key="gi" inset :title="grp.cat" style="margin-top:8px">
              <van-cell v-for="it in grp.items" :key="it.name" center>
                <template #title>
                  <span>{{ it.name }}</span>
                  <span style="color:var(--pv-muted);margin-left:8px">{{ fKs(it.price) }} Ks</span>
                </template>
                <template #right-icon>
                  <van-stepper :model-value="qtyOf(it.name)" min="0" integer @change="(v)=>setFoodQty(it, v)" />
                </template>
              </van-cell>
            </van-cell-group>
            <van-empty v-if="!foodGroups.length" description="No food items" />
            <div style="padding:14px 16px">
              <van-button type="primary" block @click="foodPicker=false">Done</van-button>
            </div>
          </div>
        </van-popup>

        <!-- Payment Method Picker -->
        <PSVPicker v-model:show="payPicker" title="Payment method"
                   :items="payColumns.map((c) => ({ value: c.value, label: c.text }))"
                   :model-value="pendingMethod"
                   @confirm="(v) => pickPayMethod({ selectedOptions: [{ value: v }] })" />

        <!-- Split Amount Input -->
        <van-popup v-model:show="payAmountPicker" position="bottom" round>
          <div style="padding:14px 16px">
            <div style="font-weight:600;margin-bottom:10px">Amount for {{ pendingMethod }} <span style="color:var(--pv-muted);font-weight:400">(remaining {{ fKs(splitRemaining) }} Ks)</span></div>
            <van-field v-model.number="payAmountInput" type="number" label="Amount (Ks)" placeholder="0" />
            <div style="display:flex;gap:8px;margin-top:12px">
              <van-button block plain @click="payAmountPicker=false">Cancel</van-button>
              <van-button block type="primary" @click="confirmSplit">Add</van-button>
            </div>
          </div>
        </van-popup>

        <!-- 🧾 Sale complete — voucher preview + 80mm print -->
        <van-popup v-model:show="voucherOpen" position="bottom" round closeable :style="{ maxHeight: '86vh' }">
          <div v-if="lastVoucher" style="padding:18px 16px 24px">
            <div style="text-align:center;margin-bottom:8px">
              <div style="font-size:20px;font-weight:800">PS VIBE</div>
              <div style="font-size:11px;color:var(--pv-muted)">Sale Complete ✓</div>
            </div>
            <van-cell-group inset>
              <van-cell title="Voucher" :value="lastVoucher.voucher_no" />
              <van-cell title="Date / Time" :value="lastVoucher.date + ' ' + lastVoucher.time" />
              <van-cell title="Staff" :value="lastVoucher.staff" />
              <van-cell title="Member" :value="lastVoucher.member" />
            </van-cell-group>
            <van-cell-group inset style="margin-top:10px" title="Items">
              <van-cell v-for="(it, i) in lastVoucher.items" :key="i" :title="it.name">
                <template #value><span class="pv-amount">{{ it.qty }} × {{ fKs(it.price) }} = {{ fKs(it.qty * it.price) }}</span></template>
              </van-cell>
              <van-empty v-if="!lastVoucher.items.length" image-size="40" description="No items" style="padding:6px 0" />
            </van-cell-group>
            <van-cell-group v-if="lastVoucher.d2p" inset style="margin-top:10px" title="🎁 HAPPY HOUR 2+1">
              <van-cell title="Played" :value="lastVoucher.d2p.total_mins + ' min (' + d2pHours(lastVoucher.d2p.total_mins) + ')'" />
              <van-cell title="Payable" :value="lastVoucher.d2p.billable_mins + ' min (' + d2pHours(lastVoucher.d2p.billable_mins) + ')'" />
              <van-cell title="FREE">
                <template #value><span style="color:var(--pv-success)">{{ lastVoucher.d2p.free_mins }} min → {{ fKs(d2pFreeKs(lastVoucher.d2p)) }} Ks</span></template>
              </van-cell>
              <van-cell v-if="lastVoucher.d2p.wallet_mins > 0" title="Wallet" :value="lastVoucher.d2p.billable_mins + ' min x ' + lastVoucher.d2p.multiplier + ' = ' + lastVoucher.d2p.wallet_mins + ' min'" />
            </van-cell-group>
            <van-cell-group inset style="margin-top:10px">
              <van-cell v-if="lastVoucher.subtotal != null" title="Subtotal" :value="fKs(lastVoucher.subtotal) + ' Ks'" />
              <van-cell v-if="Number(lastVoucher.discount) > 0" title="Discount">
                <template #value><span style="color:var(--pv-success)">-{{ fKs(lastVoucher.discount) }} Ks</span></template>
              </van-cell>
              <van-cell title="Total" style="font-weight:700">
                <template #value><span class="pv-amount" style="font-size:16px">{{ fKs(lastVoucher.total) }} Ks</span></template>
              </van-cell>
              <van-cell v-if="Number(lastVoucher.deposit) > 0" title="Less Deposit">
                <template #value><span style="color:var(--pv-success)">-{{ fKs(lastVoucher.deposit) }} Ks</span></template>
              </van-cell>
              <van-cell v-if="Number(lastVoucher.cashDue) != null && Number(lastVoucher.cashDue) !== Number(lastVoucher.total)" title="Cash due" style="font-weight:800">
                <template #value><span class="pv-amount">{{ fKs(lastVoucher.cashDue) }} Ks</span></template>
              </van-cell>
              <van-cell v-if="lastVoucher.payment" title="Payment" :value="lastVoucher.payment" />
              <van-cell v-if="lastVoucher.balance" title="Wallet" :value="lastVoucher.balance" />
            </van-cell-group>
            <div style="display:flex;gap:10px;margin-top:16px">
              <van-button block plain @click="voucherOpen=false">Close</van-button>
              <van-button block type="primary" :loading="printing" @click="doPrintVoucher">Print voucher</van-button>
            </div>
            <div style="text-align:center;color:var(--pv-muted);font-size:11px;margin-top:10px">80mm thermal via Bluetooth — or share / download the PNG</div>
          </div>
        </van-popup>

        <!-- 🎁 Promotion picker (active promos) -->
        <van-popup v-model:show="promoOpen" position="bottom" round style="max-height:72vh">
          <div style="max-height:72vh;overflow:auto;padding:12px 0 20px">
            <div class="psv-sheet-title" style="padding:0 16px">🎁 Choose Promotion</div>
            <div class="psv-bk-hint" style="padding:4px 16px 8px">The server calculates the discount once you pick a promotion</div>
            <van-empty v-if="!promos.length" description="No active promotions" />
            <div v-for="p in promos" :key="p.id" class="psv-list-row" style="padding:12px 16px" @click="pickPromo(p)">
              <div class="psv-list-row__main">
                <div class="psv-list-row__title">{{ p.title }}</div>
                <div class="psv-list-row__sub">{{ promoText(p) }}</div>
              </div>
              <van-icon name="arrow" />
            </div>
          </div>
        </van-popup>

        <!-- 🍜 FOC item picker (bundle / free_item promo) -->
        <van-popup v-model:show="focOpen" position="bottom" round>
          <div style="padding:12px 0 20px">
            <div class="psv-sheet-title" style="padding:0 16px">🍜 Choose FOC (free) item</div>
            <van-empty v-if="!foodLines.length" description="No food items" />
            <div v-for="(ln, i) in foodLines" :key="'foc' + i" class="psv-list-row" style="padding:12px 16px" @click="pickFoc(ln)">
              <div class="psv-list-row__main"><div class="psv-list-row__title">{{ ln.name }}</div><div class="psv-list-row__sub">{{ fKs(ln.price) }} Ks × {{ ln.qty }}</div></div>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup(_, { emit }) {
      const PAY_METHODS = ["Cash", "MMQR-Wave"];
      const form = reactive({
        voucher_no: PSV.genVoucherNo(), member_search: "", member_id: "",
        console_id: "", game_name: "", mins: 0, base_rate: 0, multiplier: 1.0,
        game_amt: 0, food_items: "", food_total: 0, discount: 0, payment_method: "Cash",
        payment_splits: [],
        session_id: null,  // 🎮 console session this voucher settles (controller ledger key)
        adjust: 0,  // session voucher: bounded −10..+10 adjustment on actual mins
      });
      // ↩️ Deposit redeem (WAVE 1 → completed in WAVE 2): a booking flagged from the
      // Booking detail view. WAVE 2 adds the explicit "Deduct deposit"
      // confirm + a lookup for verified deposits on the picked member/console.
      // ── 💾 Sale drafts (owner 2026-09-20 16:20) ──────────────────────────────
      // "တခါတလေ voucher ထုတ်ထားပေမယ့် ပိုက်ဆံက ခဏနေ မှ ရှင်းတာ" — staff can park the whole
      // sale (member, console, game, mins, food cart, splits, discount) on the device and
      // come back to it when the money arrives. Drafts are server-backed (shared across staff).
      const saleDrafts = ref([]);
      const draftOpen = ref(false);
      function loadDrafts() {
        DraftStore.list().then(function (arr) { saleDrafts.value = arr; });
        return saleDrafts.value;
      }
      function notifyDraftsChanged() {
        try { window.dispatchEvent(new Event("psv:drafts-changed")); } catch (_e) {}
      }
      function openDrafts() { loadDrafts(); draftOpen.value = true; haptic("light"); }
      // Owner 2026-09-20 16:35: "Save as draft နှိပ်လိုက်လည်း voucher က reset မကျသွားဘူး" —
      // parking a draft now clears the form (fresh voucher no) so the next sale starts clean.
      function resetSale() {
        try {
          form.member_search = ""; form.member_id = ""; form.console_id = ""; form.game_name = "";
          form.mins = 0; form.game_amt = 0; form.base_rate = 0; form.multiplier = 1.0;
          form.food_items = ""; form.food_total = 0; form.discount = 0;
          form.payment_method = "Cash"; form.payment_splits = []; form.adjust = 0;
          form.session_id = null;
          form.voucher_no = PSV.genVoucherNo();
          foodLines.value = [];
          recomputeFood();
          clearWalletMember();
          depositRedeem.value = null; depositApplied.value = false;
          clearPromo();
          coupon.code = ""; coupon.applied = false; coupon.discount = 0; coupon.minutes = 0; coupon.message = "";
          serverCalc.value = null;
        } catch (_e) {}
      }
      function gotoDrafts() { haptic("light"); router.push("/drafts"); }
      let restoredDraftId = null;
      // Anti-duplicate: a manual save clears the form immediately and blocks the
      // leave-tab auto-save for a few seconds, otherwise both paths wrote a draft
      // (owner 2026-10-25: "draft vouchers ထဲ နှစ်စောင် ပြနေတယ်").
      let draftSaving = false;
      let lastDraftAt = 0;

      async function saveDraft() {
        const bits = [];
        if (form.member_id) bits.push(form.member_id);
        else if (form.member_search) bits.push(form.member_search);
        if (form.console_id) bits.push(form.console_id);
        if (Number(form.mins)) bits.push(Number(form.mins) + "m");
        const snap = {
          total: Number(cashNetTotal.value) || 0,
          label: (bits.join(" · ") || "Draft") + " · " + fKs(Number(cashNetTotal.value) || 0) + " Ks",
          form: JSON.parse(JSON.stringify(form)),
          food: JSON.parse(JSON.stringify(foodLines.value || [])),
          // ↩️ 2026-10-15: the deposit redemption link MUST ride with the draft —
          // otherwise restoring it silently drops a paid deposit and the sale
          // charges the customer the FULL amount (BK#4114 / V-WEB-20261015163319-965).
          deposit: depositRedeem.value ? { booking_id: depositRedeem.value.booking_id, amount: Number(depositRedeem.value.amount) || 0, method: depositRedeem.value.method || "", applied: !!depositApplied.value } : null,
        };
        if (draftSaving) return;
        draftSaving = true;
        lastDraftAt = Date.now();
        resetSale();                 // clear now → the leave-hook cannot save a 2nd copy
        draftOpen.value = false;
        haptic("medium");
        showToast("Draft saved ✓ — form cleared", "success");
        try {
          await DraftStore.save(snap);
          loadDrafts();
          notifyDraftsChanged();
        } finally {
          draftSaving = false;
        }
      }
      function restoreDraft(d) {
        if (!d) return;
        const f = d.form || {};
        Object.keys(form).forEach(function (k) { if (k in f) form[k] = f[k]; });
        form.payment_splits = JSON.parse(JSON.stringify(f.payment_splits || []));
        foodLines.value = JSON.parse(JSON.stringify(d.food || []));
        try { recomputeFood(); } catch (_e) {}
        // 💳 Re-attach the member wallet when a member draft is restored.
        // (owner 2026-10-25: "Wallet ထဲက ဘာလို့ မနှုတ်တာလဲ") — restoreDraft only copied
        // form fields, so wallet.is_member stayed false and the whole bill fell back to
        // cash instead of being deducted from the member's minute balance.
        try {
          const _mid = String(form.member_id || "").trim();
          if (_mid && !/^0?\s*\(guest\)$/i.test(_mid) && _mid.toLowerCase() !== "guest") {
            setWalletMember(_mid);
            try { scheduleCalc(); } catch (_e2) {}
          }
        } catch (_e) {}
        // ↩️ 2026-10-15: restore the deposit redemption link carried by the draft,
        // then re-probe (safety net) so an unredeemed verified deposit is re-flagged.
        if (d.deposit && Number(d.deposit.amount) > 0) {
          depositRedeem.value = { booking_id: d.deposit.booking_id, amount: Number(d.deposit.amount) || 0, method: d.deposit.method || "", ts: Date.now() };
          depositApplied.value = !!d.deposit.applied;
          try { PSV.pendingDepositRedeem = depositRedeem.value; } catch (_e2) {}
        }
        try { probeDeposits(); } catch (_e3) {}
        restoredDraftId = d.id;
        try { loadCtrlRows(); } catch (_e3) {}
        // Consumed into the form → remove from server + local list (same as old localStorage behavior).
        DraftStore.remove(d.id);
        saleDrafts.value = saleDrafts.value.filter(function (x) { return x.id !== d.id; });
        notifyDraftsChanged();
        draftOpen.value = false;
        haptic("medium");
        showToast("Draft restored ✓ — Save Sale when the money is settled", "success");
      }
      function deleteDraft(id) {
        DraftStore.remove(id);
        saleDrafts.value = saleDrafts.value.filter(function (x) { return x.id !== id; });
        notifyDraftsChanged();
        showToast("Draft removed", "success");
      }
      loadDrafts();

      const depositRedeem = ref(PSV.pendingDepositRedeem || null);
      const depositApplied = ref(false);
      function clearRedeem() { try { PSV.pendingDepositRedeem = null; } catch (_e) {} depositRedeem.value = null; depositApplied.value = false; }
      const depositAppliedAmt = computed(() => (depositApplied.value && depositRedeem.value) ? (Number(depositRedeem.value.amount) || 0) : 0);
      // 🔗 Known booking id for the picked console (session-end prefill / console board).
      // Sent on the sale payload independently of deposit application so the server
      // can always redeem an outstanding deposit (owner 2026-09-26 — never lose a
      // verified/paid deposit at session-end voucher time).
      const sessionBookingId = ref(null);
      const bookingIdOut = computed(() => {
        if (sessionBookingId.value) return String(sessionBookingId.value);
        if (depositApplied.value && depositRedeem.value) return String(depositRedeem.value.booking_id);
        return "";
      });
      const depositLinkWarn = computed(() => {
        if (!depositRedeem.value) return "";
        if (bookingIdOut.value) return "";
        return "⚠️ Booking #" + depositRedeem.value.booking_id + " deposit " + fKs(depositRedeem.value.amount) + " Ks မနှုတ်ရသေးပါ — စစ်ပါ";
      });
      async function applyDeposit() {
        if (!depositRedeem.value) return;
        const amt = Number(depositRedeem.value.amount) || 0;
        const okc = await confirmBox("Deduct deposit?", "Deduct the verified deposit of " + fKs(amt) + " Ks (BK#" + depositRedeem.value.booking_id + ") from this sale payable total.", "Deduct", "Cancel");
        if (!okc) return;
        depositApplied.value = true; haptic("medium");
        showToast("Deposit " + fKs(amt) + " Ks deducted", "success");
      }

      // ── 🏷️ WAVE 2: Promotion / Coupon / server-side discount calc ─────────────
      // MONEY RULE: never compute the discounted total on the client. We post the
      // cart to POST /api/promotions/calc and display the returned subtotal /
      // breakdown / net_total — the server is the single source of truth.
      const promos = ref([]);
      const promoOpen = ref(false);
      const focOpen = ref(false);
      const focItem = ref("");
      const promo = reactive({ id: "", title: "", type: "", target: "overall", pct: 0, notes: "" });
      const coupon = reactive({ code: "", applied: false, checking: false, minutes: 0, discount: 0, message: "" });
      const serverCalc = ref(null);
      const calcStatus = ref("idle");        // idle | loading | ok | error
      let _calcTimer = null;

      function promoText(p) {
        if (!p) return "";
        const t = String(p.type || "").toLowerCase();
        const pct = Number(p.discount_percent) || 0;
        const tgt = String(p.discount_target || "overall");
        const tgtEn = tgt === "game_only" ? "game time" : tgt === "food_only" ? "food" : "total";
        if (t === "bonus_mins") return "+" + (pct || "") + "% bonus playtime";
        if (t === "bundle" || t === "free_item") return "Bundle / FOC — one food item free" + (p.notes ? " · " + p.notes : "");
        if (pct) return tgtEn + " " + pct + "% off" + (p.notes ? " · " + p.notes : "");
        return p.notes || "Promotion";
      }
      function loadPromos() {
        PSV.apiCached("/api/promotions/active-list", {}, 120000).then((r) => {
          if (r && r.success === false) { promos.value = []; return; }
          const d = PSV.unwrap(r); promos.value = (d && d.promotions) || [];
        }).catch(() => {});
      }
      function openPromo() { haptic("light"); if (!promos.value.length) loadPromos(); promoOpen.value = true; }
      function pickPromo(p) {
        promoOpen.value = false; focItem.value = "";
        promo.id = p.id; promo.title = p.title || ("Promo #" + p.id);
        promo.type = String(p.type || "").toLowerCase(); promo.target = p.discount_target || "overall";
        promo.pct = Number(p.discount_percent) || 0; promo.notes = p.notes || "";
        if (promo.type === "bundle" || promo.type === "free_item") focOpen.value = true;
        scheduleCalc();
      }
      function clearPromo() { promo.id = ""; promo.title = ""; promo.type = ""; promo.notes = ""; focItem.value = ""; scheduleCalc(); }
      function pickFoc(ln) { focItem.value = ln.name; focOpen.value = false; scheduleCalc(); }

      async function applyCoupon() {
        const code = String(coupon.code || "").trim().toUpperCase();
        if (!code || coupon.applied) return;
        coupon.checking = true; coupon.message = "";
        try {
          const r = await PSV.apiCached("/api/coupons/validate", { method: "POST", headers: HJSON, body: JSON.stringify({ code: code }) });
          if (r && r.success === false) throw new Error(r.error || "Coupon is not valid");
          const d = PSV.unwrap(r); const c = (d && d.coupon) || {};
          if (!c.code) throw new Error("Coupon not found");
          coupon.code = c.code;
          coupon.minutes = Number(c.balance_minutes) || 0;
          coupon.discount = Math.round(coupon.minutes * (Number(form.base_rate) || 0) / 60);
          coupon.applied = true;
          coupon.message = "✓ Valid — " + coupon.minutes + " mins (~" + fKs(coupon.discount) + " Ks). Redeemed when you save.";
          haptic("light"); scheduleCalc();
        } catch (e) {
          coupon.applied = false; coupon.minutes = 0; coupon.discount = 0;
          coupon.message = "✗ " + (e && e.message ? e.message : "Coupon is not valid");
          haptic("medium");
        } finally { coupon.checking = false; }
      }
      function clearCoupon() { coupon.code = ""; coupon.applied = false; coupon.minutes = 0; coupon.discount = 0; coupon.message = ""; scheduleCalc(); }

      // Cart exactly as the server expects — mirrors the sale-bot promo engine.
      function cartForCalc() {
        const ecost = effectiveCostMins.value;
        const base = Number(form.base_rate) || 0;
        const foodTotal = Number(form.food_total) || 0;
        const gameAmt = Number(form.game_amt) || 0;
        const body = {
          food_total: foodTotal, base_rate: base, multiplier: Number(form.multiplier) || 1,
          manual_discount: Number(form.discount) || 0,
          promo_id: promo.id || "",
          coupon_code: coupon.applied ? coupon.code : "",
          foc_item: focItem.value || "",
          food_items: foodLines.value.map((l) => ({ name: l.name, qty: Number(l.qty) || 0, subtotal: (Number(l.qty) || 0) * (Number(l.price) || 0) })),
          is_member: false, game_amt: gameAmt, gross_total: gameAmt + foodTotal,
          // 🎁 2+1 auto-promo eval: send session context so the server can
          // report the server-computed billable/free minutes inline.
          booking_id: bookingIdOut.value || "",
          console_id: String(form.console_id || "").trim(),
          mins: effectiveMins.value,
          // 🪙 2026-10-16 (Osmo): the member id MUST reach the preview so the server
          // can price a 2+1 WITH the wallet (mirror of the commit path). Without it
          // the Sale screen showed the full billable amount (120m → 20,000 Ks) as the
          // cash due instead of the wallet shortfall (3m → 500 Ks).
          member_id: form.member_id || "",
        };
        const walletCovers = isMember.value && wallet.balance > 0 && ecost > 0 && wallet.balance >= ecost;
        const shortfall = isMember.value && wallet.balance > 0 && ecost > 0 && wallet.balance < ecost;
        if (walletCovers) {
          body.is_member = true; body.wallet_mins = wallet.balance; body.effective_cost_mins = ecost;
          body.game_amt = 0; body.gross_total = foodTotal;
        } else if (shortfall) {
          body.game_amt = Math.round((ecost - wallet.balance) * base / 60);
          body.gross_total = body.game_amt + foodTotal;
        }
        return body;
      }
      function scheduleCalc() { if (_calcTimer) clearTimeout(_calcTimer); _calcTimer = setTimeout(runCalc, 400); }
      async function runCalc() {
        calcStatus.value = "loading";
        try {
          const r = await PSV.apiCached("/api/promotions/calc", { method: "POST", headers: HJSON, body: JSON.stringify(cartForCalc()) });
          if (r && r.success === false) { serverCalc.value = null; calcStatus.value = "error"; return; }
          const d = PSV.unwrap(r);
          serverCalc.value = d || null;
          calcStatus.value = d ? "ok" : "error";
        } catch (e) { serverCalc.value = null; calcStatus.value = "error"; }
      }

      // ── In-session guard (staff mistake prevention) ─────────────────────
      const activeBookings = ref([]);
      async function loadActiveBookings() {
        try { const d = PSV.unwrap(await PSV.apiCached("/api/bookings?status=Active")); activeBookings.value = (d && d.bookings) || []; }
        catch (_e) { activeBookings.value = []; }
      }
      const sessionWarn = computed(() => {
        const cid = String(form.console_id || "").trim().toLowerCase();
        const mid = String(form.member_id || "").trim().toLowerCase();
        if ((!cid) && (!mid || mid === "0 (guest)")) return "";
        const hit = activeBookings.value.find((b) => (cid && String(b.console_id || "").trim().toLowerCase() === cid) || (mid && mid !== "0 (guest)" && String(b.member_id || "").trim().toLowerCase() === mid));
        if (!hit) return "";
        return "This " + (cid && String(hit.console_id || "").trim().toLowerCase() === cid ? "console" : "member") + " already has session BK#" + hit.id + " running (" + (hit.status || "Active") + ")";
      });
      async function ensureNoActiveSession() {
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/bookings?status=Active"));
          const list = (d && d.bookings) || [];
          const cid = String(form.console_id || "").trim().toLowerCase();
          const mid = String(form.member_id || "").trim().toLowerCase();
          const hitConsole = cid && list.find((b) => String(b.console_id || "").trim().toLowerCase() === cid);
          const hitMember = (mid && mid !== "0 (guest)") && list.find((b) => String(b.member_id || "").trim().toLowerCase() === mid);
          if (!hitConsole && !hitMember) return "ok";
          const bk = hitConsole || hitMember;
          const who = hitConsole ? ("Console " + form.console_id) : ("Member " + form.member_id);
          const okc = await confirmBox("⚠️ Session already active", who + " already has session BK#" + bk.id + " running — continue anyway? Charging again may double-charge the customer.", "Continue", "Cancel", false);
          return okc ? "ok" : "cancel";
        } catch (_e) { return "ok"; } // never hard-block
      }

      // 🪙 Member wallet settle (mirror sale bot: wallet covers game cost → no cash)
      const wallet = reactive({ balance: 0, effective_cost_mins: 0, shortfall_mins: 0, shortfall_ks: 0, is_member: false, settle: false });
      const walletLoading = ref(false);
      const sessionLocked = ref(false);  // true when voucher came from session end (mins locked)
      const effectiveMins = computed(() => {
        const base = Number(form.mins) || 0;
        return sessionLocked.value ? Math.max(0, base + (Number(form.adjust) || 0)) : base;
      });
      const netTotal = computed(() => Math.max(0, (Number(form.game_amt)||0) + (Number(form.food_total)||0) - (Number(form.discount)||0)));
      const autoGameAmt = computed(() => Math.round(( effectiveMins.value * (Number(form.base_rate)||0) * (Number(form.multiplier)||1) ) / 60));
      // ══ Wallet settle computeds ══
      // effective cost in wallet-mins = effectiveMins × multiplier (matches sale bot launch_session_sale)
      const effectiveCostMins = computed(() => Math.round(effectiveMins.value * (Number(form.multiplier)||1)));
      // cash value of the game time (for receipt; recorded even when wallet covers it)
      const gameValueKs = computed(() => Math.round(effectiveCostMins.value * (Number(form.base_rate)||0) / 60));
      // Is the current selection a real member (non-guest)?
      const isMember = computed(() => !!form.member_id && !/^0?\s*\(Guest\)$/i.test(String(form.member_id)) && !/^guest$/i.test(String(form.member_search)) );
      // wallet settles the whole game cost?
      const walletSufficient = computed(() => wallet.is_member && wallet.effective_cost_mins > 0 && wallet.balance >= wallet.effective_cost_mins);
      // shortfall (cash-down) in Ks when wallet insufficient
      const shortfallKs = computed(() => (wallet.is_member && wallet.shortfall_ks > 0) ? wallet.shortfall_ks : 0);
      // rawCash = pre-discount cash payable (client mirror of the server's cash_payable)
      const rawCash = computed(() => {
        const foodTotal = Number(form.food_total) || 0;
        const gameAmt = Number(form.game_amt) || 0;
        const ecost = effectiveCostMins.value;
        if (isMember.value && wallet.balance > 0 && ecost > 0 && wallet.balance >= ecost) return foodTotal;
        if (isMember.value && wallet.balance > 0 && ecost > 0 && wallet.balance < ecost) return Math.round((ecost - wallet.balance) * (Number(form.base_rate) || 0) / 60) + foodTotal;
        return gameAmt + foodTotal;
      });
      // ── Server-authoritative money lines (fall back to the local mirror until calc lands) ──
      const subtotalKs = computed(() => serverCalc.value ? (Number(serverCalc.value.cash_payable) || 0) : rawCash.value);
      // Server-priced game (re-priced by the 2+1 promo) for the Amounts "Game" cell;
      // fall back to the gross form.game_amt while the calc is still landing.
      const gameDisplayKs = computed(() => (serverCalc.value && serverCalc.value.game_amt != null) ? (Number(serverCalc.value.game_amt) || 0) : (Number(form.game_amt) || 0));
      const totalDiscountKs = computed(() => serverCalc.value ? (Number(serverCalc.value.total_discount) || 0) : (Number(form.discount) || 0));
      const discountLines = computed(() => (serverCalc.value && Array.isArray(serverCalc.value.breakdown)) ? serverCalc.value.breakdown : []);
      // 🎁 2+1 auto-promo (server-computed) — for the inline free-minutes banner.
      const d2p = computed(() => (serverCalc.value && serverCalc.value.duration_2plus1) || null);
      const payableBeforeDeposit = computed(() => (serverCalc.value ? (Number(serverCalc.value.net_total) || 0) : Math.max(0, rawCash.value - (Number(form.discount) || 0))) + ctrlTotal.value);
      // Cash due = server total − applied deposit (Boss: Net Total = the money to pay)
      const cashNetTotal = computed(() => Math.max(0, payableBeforeDeposit.value - depositAppliedAmt.value));
      // Auto-calc game amount instantly whenever mins/adjust/base_rate/multiplier change (no Auto button needed)
      watch(
        [() => form.mins, () => form.adjust, () => form.base_rate, () => form.multiplier],
        () => { form.game_amt = autoGameAmt.value; }
      );

      const members = ref([]);
      const consolesList = ref([]);
      const memberPicker = ref(false);
      const consolePicker = ref(false);
      const gamePicker = ref(false);
      const foodPicker = ref(false);
      const payPicker = ref(false);
      const payAmountPicker = ref(false);
      const pendingMethod = ref("");
      const payAmountInput = ref(null);
      const memberQuery = ref("");
      const submitting = ref(false);
      const payColumns = PAY_METHODS.map((p) => ({ text: p, value: p }));

      // 🧾 Sale-complete voucher preview (drives 80mm thermal print)
      const voucherOpen = ref(false);
      const lastVoucher = ref(null);
      const printing = ref(false);
      const pendingSaved = ref(false);   // defer the "saved" emit until the voucher popup closes
      // Keep the user on the form (with the discount breakdown visible) while the
      // voucher preview is open; refresh the Today list once it is dismissed.
      watch(voucherOpen, (v) => { if (!v && pendingSaved.value) { pendingSaved.value = false; emit("saved"); } });
      async function doPrintVoucher() {
        if (!lastVoucher.value) return;
        printing.value = true;
        try { await PSV.printVoucher(lastVoucher.value); }
        finally { printing.value = false; }
      }

      const paidTotal = computed(() => form.payment_splits.reduce((s, x) => s + (Number(x.amount)||0), 0));
      const splitRemaining = computed(() => Math.max(0, Number(cashNetTotal.value) - paidTotal.value));
      // Over-payment guard: positive when the split total exceeds the cash due.
      const overpaid = computed(() => {
        if (!form.payment_splits || !form.payment_splits.length) return 0;
        const net = Number(cashNetTotal.value) || 0;
        const paid = Number(paidTotal.value) || 0;
        return paid > net + 0.001 ? (paid - net) : 0;
      });
      const paymentMethodComputed = computed(() => {
        const active = form.payment_splits.filter((s) => Number(s.amount) > 0);
        return active.length ? active.map((s) => `${s.method}:${s.amount}`).join("|") : "Cash:" + Number(cashNetTotal.value);
      });

      const gamesList = ref([]);
      const gameColumns = computed(() => gamesList.value.map((g) => ({ text: g.game_title || g.title || g.name, value: g.game_title || g.title || g.name })));

      // Food menu grouped + selected line items
      const foodMenu = ref({});
      const foodLines = ref([]); // [{name, price, qty}]
      const foodGroups = computed(() => {
        const m = foodMenu.value || {};
        if (Array.isArray(m)) return [{ cat: "", items: m.map((x) => ({ name: x.item_name || x.name, price: x.price })) }];
        const groups = [];
        for (const cat in m) {
          const v = m[cat];
          const items = [];
          if (v && typeof v === "object" && !Array.isArray(v)) {
            for (const nm in v) items.push({ name: nm, price: v[nm] });
          } else if (Array.isArray(v)) {
            v.forEach((x) => items.push({ name: (x && (x.item_name || x.name)) || x, price: x && x.price }));
          }
          if (items.length) groups.push({ cat, items });
        }
        return groups;
      });

      const filteredMembers = computed(() => {
        const q = memberQuery.value.trim().toLowerCase();
        if (!q) return members.value.slice(0, 50);
        return members.value.filter((m) => (m.name && String(m.name).toLowerCase().includes(q)) || (m.phone && String(m.phone).includes(q)) || (m.id && String(m.id).includes(q))).slice(0, 50);
      });

      function qtyOf(name) { const l = foodLines.value.find((x) => x.name === name); return l ? l.qty : 0; }
      function setFoodQty(it, qty) {
        qty = Number(qty) || 0;
        const i = foodLines.value.findIndex((x) => x.name === it.name);
        if (qty <= 0) { if (i >= 0) foodLines.value.splice(i, 1); }
        else if (i >= 0) foodLines.value[i].qty = qty;
        else foodLines.value.push({ name: it.name, price: it.price, qty });
        recomputeFood();
      }
      function removeFood(i) { foodLines.value.splice(i, 1); recomputeFood(); }
      function recomputeFood() {
        form.food_total = foodLines.value.reduce((s, l) => s + (Number(l.qty)||0) * (Number(l.price)||0), 0);
        form.food_items = foodLines.value.map((l) => `${l.qty} ${l.name}`).join(", ");
      }

      async function loadRefs() {
        const [m, c, g, f] = await Promise.allSettled([
          PSV.apiCached("/api/fetch_members?limit=300"),
          PSV.apiCached("/api/fetch_console_status"),
          PSV.apiCached("/api/fetch_games", {}, 300000),
          PSV.apiCached("/api/fetch_food_menu", {}, 300000),
        ]);
        if (m.status === "fulfilled") { const d = PSV.unwrap(m.value); members.value = (d && d.members) || []; }
        if (c.status === "fulfilled") { const d = PSV.unwrap(c.value); consolesList.value = (d && d.consoles) || []; }
        if (g.status === "fulfilled") { const d = PSV.unwrap(g.value); gamesList.value = Array.isArray(d) ? d : (d && d.games) || []; }
        if (f.status === "fulfilled") { const d = PSV.unwrap(f.value); foodMenu.value = d || {}; }
        // 🧾 Session-end voucher prefill (set by Consoles doEndSession)
        const pending = PSV.pendingSessionSale;
        if (pending) {
          PSV.pendingSessionSale = null;
          // 🔒 Resolve a REAL member by ID ONLY (owner 2026-09-26): matching a walk-in
          // booker's NAME against member names could pick the wrong member card and
          // charge their wallet. No id match → Guest + keep the booker's name as the
          // guest customer name.
          const _pMid = String(pending.member_id || "").trim();
          const _pMname = String(pending.member_name || "").trim();
          const _pGuestIds = ["", "0", "0 (Guest)", "-", "Guest"];
          const _pMem = _pGuestIds.indexOf(_pMid) === -1 ? members.value.find((x) => String(x.id) === _pMid) : null;
          if (_pMem) {
            form.member_id = _pMem.id; form.member_search = _pMem.name || _pMem.id;
            setWalletMember(_pMem.id, _pMem.wallet_balance ?? _pMem.liability_mins);
          } else {
            pickGuest();
            if (_pMname && _pMname !== "Guest" && _pMname !== "0 (Guest)") form.customer_name = _pMname;
          }
          if (pending.session_id) { try { form.session_id = pending.session_id; } catch (_e5) {} }
          form.mins = Number(pending.mins) || 0;
          form.adjust = 0;
          sessionLocked.value = true;  // 🔒 session-end voucher: mins locked, only ±10 adjust allowed
          if (pending.console_id) {
            const cc = consolesList.value.find((x) => (x.console_id || x.id) === pending.console_id);
            if (cc) pickConsole(cc); else form.console_id = pending.console_id;
          }
          if (pending.booking_id) {
            sessionBookingId.value = pending.booking_id;
            PSV.apiCached("/api/food-cart/booking/" + encodeURIComponent(pending.booking_id)).then((res) => {
              const d2 = PSV.unwrap(res);
              const items = (d2 && d2.items) || [];
              items.forEach((it) => {
                const name = it.item_name;
                const qty = Number(it.quantity) || 1;
                const price = Number(it.unit_price) || 0;
                const i = foodLines.value.findIndex((x) => x.name === name);
                if (i >= 0) foodLines.value[i].qty += qty;
                else foodLines.value.push({ name, price, qty });
              });
              recomputeFood();
            }).catch(() => {});
            // 🧾 Session-end deposit settlement (owner 2026-09-24): a booking that just
            // ended may carry a verified deposit that must be deducted from the final
            // voucher. probeDeposits() only sees confirmed/checked_in rows, and the
            // booking is now 'done', so fetch it directly and auto-apply here.
            PSV.apiCached("/api/bookings/" + encodeURIComponent(pending.booking_id)).then((res) => {
              const bd = PSV.unwrap(res);
              const bk = (bd && bd.booking) || {};
              const dstatus = String(bk.deposit_status || bk.depositStatus || "").toLowerCase();
              const damt = Number(bk.deposit_amount || bk.depositAmount) || 0;
              // 2026-09-26 (owner): also deduct a SUBMITTED-but-unverified ('paid')
              // deposit — a booking-bound session end must pick it up.
              if ((dstatus === "verified" || dstatus === "paid") && damt > 0) {
                depositRedeem.value = { booking_id: pending.booking_id, amount: damt, method: bk.deposit_method || "", ts: Date.now() };
                depositApplied.value = true;
              }
            }).catch(() => {});
          }
        }
      }
      onMounted(() => { loadRefs().then(() => scheduleCalc()); loadPromos(); loadActiveBookings(); });
      // 🎮 Controller-rental breakdown for the voucher (owner 2026-10-25):
      // one row per rental event, each with its own used minutes (rent → return/now).
      const ctrlRows = ref([]);
      // sum of the controller rentals shown in the breakdown — displayed in the
      // voucher Total; the SERVER also settles the ledger at save time, so this is
      // display-only (never added to the payload's net_total, or it would double-count).
      const ctrlTotal = computed(() => ctrlRows.value.reduce((a, r) => a + (Number(r.amount) || 0), 0));
      function loadCtrlRows() {
        let sid = 0;
        try { sid = Number(form.session_id || sessionBookingId.value || 0); } catch (_e) { sid = 0; }
        if (!sid) { ctrlRows.value = []; return; }
        PSV.apiCached("/api/sessions/" + sid + "/controllers", {}, 5000).then(function (res) {
          const d = PSV.unwrap(res) || {};
          const items = d.items || [];
          ctrlRows.value = items.map(function (r) {
            const closed = !!r.ended_at;
            return {
              qty: Number(r.qty || 0),
              mins: closed ? Number(r.minutes || 0) : Number(r.live_minutes || 0),
              amount: closed ? Number(r.amount || 0) : Number(r.live_amount || 0),
            };
          });
        }).catch(function () { ctrlRows.value = []; });
      }

      // Draft opened from the Draft vouchers screen / the Sales Drafts tab.
      function applyPendingDraft() {
        try {
          const pd = PSV.pendingSaleDraft;
          if (pd) { PSV.pendingSaleDraft = null; restoreDraft(pd); }
        } catch (_e) {}
      }
      // ── 💾 Auto-draft on leaving the Sales tab (owner 2026-09-21 18:55) ──────
      // "Voucher ထဲ data entry ရှိနေတုန်း tab ပြောင်းရင် refresh ဖြစ်သွားတယ်" — park a
      // partially-filled voucher as a draft instead of silently losing it.
      const isDirty = computed(() => !!(
        form.member_id || form.member_search || form.console_id ||
        Number(form.mins) > 0 || Number(form.game_amt) > 0 ||
        foodLines.value.length > 0 || form.payment_splits.length > 0 ||
        coupon.applied || depositApplied.value
      ));
      function autoSaveDraft() {
        if (!isDirty.value) return;
        if (draftSaving || (Date.now() - lastDraftAt) < 4000) return;   // just saved manually
        const bits = [];
        if (form.member_id) bits.push(form.member_id);
        else if (form.member_search) bits.push(form.member_search);
        if (form.console_id) bits.push(form.console_id);
        if (Number(form.mins)) bits.push(Number(form.mins) + "m");
        const snap = {
          total: Number(cashNetTotal.value) || 0,
          label: (bits.join(" · ") || "Draft") + " · " + fKs(Number(cashNetTotal.value) || 0) + " Ks",
          form: JSON.parse(JSON.stringify(form)),
          food: JSON.parse(JSON.stringify(foodLines.value || [])),
          // ↩️ 2026-10-15: keep the deposit link in the draft (see saveDraft).
          deposit: depositRedeem.value ? { booking_id: depositRedeem.value.booking_id, amount: Number(depositRedeem.value.amount) || 0, method: depositRedeem.value.method || "", applied: !!depositApplied.value } : null,
        };
        DraftStore.save(snap).then(function () { loadDrafts(); notifyDraftsChanged(); });
        showToast("💾 Saved as draft — find it in Drafts", "success");
      }
      onMounted(() => { saleLeaveHook = autoSaveDraft; });
      onUnmounted(() => { if (saleLeaveHook === autoSaveDraft) saleLeaveHook = null; });

      onMounted(() => { applyPendingDraft(); loadCtrlRows(); window.addEventListener("psv:draft", applyPendingDraft); });
      onUnmounted(() => { window.removeEventListener("psv:draft", applyPendingDraft); });
      // 🚩 WAVE 2: proactive in-session detection + verified-deposit lookup on picks
      async function probeDeposits() {
        try {
          if (depositRedeem.value) return; // already flagged from the Booking screen
          const arrs = await Promise.all([
            PSV.apiCached("/api/bookings?status=confirmed"),
            PSV.apiCached("/api/bookings?status=checked_in"),
          ]);
          let list = [];
          arrs.forEach((r) => { const d = PSV.unwrap(r); list = list.concat((d && d.bookings) || []); });
          const cid = String(form.console_id || "").trim().toLowerCase();
          const mid = String(form.member_id || "").trim().toLowerCase();
          const cand = list.find((b) => String(b.deposit_status || "").toLowerCase() === "verified" &&
            ((cid && String(b.console_id || "").trim().toLowerCase() === cid) ||
             (mid && mid !== "0 (guest)" && String(b.member_id || "").trim().toLowerCase() === mid)));
          if (cand) {
            try { PSV.pendingDepositRedeem = { booking_id: cand.id, amount: Number(cand.deposit_amount) || 0, method: cand.deposit_method || "", ts: Date.now() }; } catch (_e) {}
            depositRedeem.value = PSV.pendingDepositRedeem;
            depositApplied.value = false;
          }
        } catch (_e) {}
      }

      function openConsole() { if (!consolesList.value.length) loadRefs(); consolePicker.value = true; haptic("light"); }
      function pickMember(m) { form.member_id = m.id; form.member_search = m.name || m.id; memberPicker.value = false; setWalletMember(m.id, m.wallet_balance ?? m.liability_mins); probeDeposits(); scheduleCalc(); }
      function pickGuest() { form.member_id = "0 (Guest)"; form.member_search = "Guest"; memberPicker.value = false; clearWalletMember(); depositRedeem.value = null; depositApplied.value = false; scheduleCalc(); }
      // 🪙 Set member wallet state (auto-settle) + fetch live balance
      function setWalletMember(member_id, fallback) {
        wallet.is_member = true;
        wallet.settle = true;
        wallet.balance = Number(fallback) || 0;
        walletLoading.value = true;
        PSV.apiCached("/api/fetch_wallet_mins/" + encodeURIComponent(member_id)).then((r) => {
          const v = Number(PSV.unwrap(r));
          if (!isNaN(v)) wallet.balance = v;
          computeWalletSettle();
        }).catch(() => {}).finally(() => { walletLoading.value = false; computeWalletSettle(); });
        computeWalletSettle();
      }
      function clearWalletMember() { wallet.is_member = false; wallet.settle = false; wallet.balance = 0; wallet.effective_cost_mins = 0; wallet.shortfall_mins = 0; wallet.shortfall_ks = 0; }
      function computeWalletSettle() {
        if (!wallet.is_member) { wallet.effective_cost_mins = 0; wallet.shortfall_mins = 0; wallet.shortfall_ks = 0; return; }
        // 🎁 2+1 Happy Hour: the wallet is charged in BILLABLE minutes (× console
        // multiplier) — never the raw played minutes. Mirror the server's
        // price_duration_2plus1 so the shortfall shown here equals the cash due
        // (2026-10-16: 140 played / 120 billable / 117 wallet → 3 mins ≈ 500 Ks,
        // NOT 23 mins ≈ 3,833 Ks).
        const _d2pBillable = (d2p.value && Number(d2p.value.billable_mins) > 0) ? Number(d2p.value.billable_mins) : 0;
        wallet.effective_cost_mins = _d2pBillable > 0 ? Math.round(_d2pBillable * (Number(form.multiplier) || 1)) : effectiveCostMins.value;
        if (wallet.balance >= wallet.effective_cost_mins) {
          wallet.shortfall_mins = 0; wallet.shortfall_ks = 0;
        } else {
          wallet.shortfall_mins = wallet.effective_cost_mins - wallet.balance;
          wallet.shortfall_ks = Math.round(wallet.shortfall_mins * (Number(form.base_rate)||0) / 60);
        }
      }
      // Recompute wallet settle whenever mins/multiplier/base_rate change
      watch([() => effectiveMins.value, () => form.multiplier, () => form.base_rate, () => d2p.value], () => { computeWalletSettle(); });
      // 🏷️ WAVE 2: re-run the server-side discount calc whenever the cart changes (debounced)
      watch(
        [() => form.game_amt, () => form.food_total, () => form.discount, () => effectiveMins.value,
         () => form.base_rate, () => form.multiplier, () => wallet.balance, () => isMember.value,
         () => promo.id, () => coupon.applied, () => focItem.value,
         () => foodLines.value.map((l) => l.name + ':' + l.qty).join(',')],
        () => scheduleCalc()
      );
      function pickConsole(c) {
        form.console_id = c.console_id || c.id; consolePicker.value = false;
        sessionBookingId.value = c.booking_id || null;
        // 🎮 keep the console's session id on the form (server settles the controller
        // ledger from it; without it a controller-only bill reads as cash due 0)
        try { form.session_id = c.session_id || form.session_id || null; } catch (_e6) {}
        try { loadCtrlRows(); } catch (_e4) {}
        probeDeposits(); loadActiveBookings();
        const cid = form.console_id;
        // 📥 Prefill existing session food cart when an active console is picked mid-session
        const cstatus = String(c.status || "").toLowerCase();
        const cbid = c.booking_id;
        if (cbid && (cstatus === "active" || cstatus === "checked_in")) {
          (async () => {
            try {
              const ex = await PSV.apiCached("/api/food-cart/booking/" + encodeURIComponent(cbid));
              const d2 = PSV.unwrap(ex);
              const items = (d2 && d2.items) || [];
              items.forEach((it) => {
                const name = it.item_name;
                const qty = Number(it.quantity) || 1;
                const price = Number(it.unit_price) || 0;
                const i = foodLines.value.findIndex((x) => x.name === name);
                if (i >= 0) foodLines.value[i].qty += qty;
                else foodLines.value.push({ name, price, qty });
              });
              recomputeFood();
            } catch (ee) { /* existing order optional */ }
          })();
        }
        (async () => {
          try {
            const [rateRes, multRes] = await Promise.allSettled([
              PSV.apiCached("/api/fetch_base_rate", {}, 600000),
              PSV.apiCached("/api/fetch_console_multiplier/" + encodeURIComponent(cid)),
            ]);
            if (rateRes.status === "fulfilled") { const v = Number(PSV.unwrap(rateRes.value)); if (!isNaN(v)) form.base_rate = v; }
            if (multRes.status === "fulfilled") { const v = Number(PSV.unwrap(multRes.value)); if (!isNaN(v)) form.multiplier = v; else form.multiplier = 1.0; }
            pickGameAmtAuto();
          } catch (e) { /* keep manual values */ }
        })();
      }
      function pickGameAmtAuto() { form.game_amt = autoGameAmt.value; }
      function openFoodPicker() { if (!foodMenu.value || !Object.keys(foodMenu.value).length) loadRefs(); foodPicker.value = true; haptic("light"); }
      function pickGame({ selectedOptions }) { form.game_name = selectedOptions[0].value; gamePicker.value = false; }
      function openPayMethod() { if (!form.payment_splits.length) form.payment_splits = []; payPicker.value = true; haptic("light"); }
      function pickPayMethod({ selectedOptions }) { pendingMethod.value = selectedOptions[0].value; payPicker.value = false; payAmountInput.value = splitRemaining.value; payAmountPicker.value = true; }
      function confirmSplit() {
        const amt = Number(payAmountInput.value) || 0;
        if (amt <= 0) { showToast("Enter amount", "warning"); return; }
        if (amt > splitRemaining.value + 0.001) { showToast("Amount exceeds remaining " + splitRemaining.value, "warning"); return; }
        if (!form.payment_splits) form.payment_splits = [];
        form.payment_splits.push({ method: pendingMethod.value, amount: amt });
        payAmountPicker.value = false;
      }
      function removeSplit(i) { form.payment_splits.splice(i, 1); }
      function pickPay({ selectedOptions }) { form.payment_method = selectedOptions[0].value; payPicker.value = false; }

      async function submit() {
        if (submitting.value) return;
        haptic("medium");
        // 🚨 In-session guard (WAVE 2): warn (amber) if the member/console is mid-session.
        // Never hard-blocks — staff can override with awareness.
        const guard = await ensureNoActiveSession();
        if (guard === "cancel") return;
        submitting.value = true;
        try {
          const member_id = form.member_id || form.member_search || "0 (Guest)";
          const isMemberSale = isMember.value;

          // ── 🏷️ MONEY RULE: ask the server for the discounted total (fresh calc) ──
          await runCalc();
          const sc = serverCalc.value;
          const netAfterDiscount = sc ? (Number(sc.net_total) || 0) : Math.max(0, rawCash.value - (Number(form.discount) || 0));
          const discTotal = sc ? (Number(sc.total_discount) || 0) : (Number(form.discount) || 0);
          const depAmt = depositAppliedAmt.value;
          // 🩹 2026-10-25 (owner: "Payments total 1,250 > Cash due 0"): the guard MUST use
          // the same cash due the screen shows — net_total + controller rentals − deposit.
          // ctrlTotal was missing, so a wallet-covered game + controller rental read as 0.
          const payableNow = Math.max(0, Number(cashNetTotal.value) || 0);

          // 🪙 Wallet settle (mirror sale bot launch_session_sale / confirm_summary):
          //    sufficient → wallet covers game (NO cash for game); insufficient → cash-down shortfall.
          let wallet_deduct = 0;
          let final_game_amt = Number(form.game_amt) || 0;
          let final_pm = paymentMethodComputed.value;
          if (isMemberSale && effectiveMins.value > 0) {
            computeWalletSettle();
            const ecost = wallet.effective_cost_mins || effectiveCostMins.value;
            const bal = Number(wallet.balance) || 0;
            if (bal >= ecost) {
              wallet_deduct = ecost;
            } else {
              wallet_deduct = bal;
              final_game_amt = Math.round(Math.max(0, ecost - bal) * (Number(form.base_rate) || 0) / 60);
            }
          }
          if (form.payment_splits.length) {
            // 🚨 Over-payment guard: the split total must never exceed the cash due.
            if (Number(paidTotal.value) > payableNow + 0.001) {
              showToast("Payments total " + fKs(paidTotal.value) + " > Cash due " + fKs(payableNow) + " — over-payment not allowed", "warning");
              submitting.value = false; return;
            }
            // Validate split only against the CASH portion actually payable
            if (Number(paidTotal.value) < payableNow - 0.001) {
              showToast("Payments total " + fKs(paidTotal.value) + " < Cash due " + fKs(payableNow), "warning");
              submitting.value = false; return;
            }
            final_pm = paymentMethodComputed.value;
          }

          // ── 🎟️ Coupon redemption is performed by the SERVER inside the /api/sales/record
          //    money path (idempotent on sale_ref), so the client never double-redeems.
          //    The UI shows the real deducted minutes from the response below.
          // Stable per-sale ref — the voucher is generated once per sale and
          // reused on every retry, so keying idempotency on it stops the
          // duplicate-row bug (2026-10-09: 11 rows for one voucher).
          const saleRef = "sale:" + (form.voucher_no || PSV.genClientRef());
          const cart = cartForCalc();
          const payload = {
            voucher_no: form.voucher_no, member_id: member_id,
            // ⏱️ 2026-11-05 (Osmo: "session-end voucher adjust mins အလုပ်မလုပ်"):
            // send the ADJUSTED minutes so the saved sale, the reprint ("Mins: X" note),
            // the controller proration and any server re-pricing all match the screen.
            console_id: form.console_id, mins: effectiveMins.value, mins_base: Number(form.mins) || 0, mins_adjust: Number(form.adjust) || 0, base_rate: form.base_rate,
            multiplier: form.multiplier, game_amt: final_game_amt,
            food_items: foodLines.value.map((l) => ({ name: l.name, qty: Number(l.qty) || 0, subtotal: (Number(l.qty) || 0) * (Number(l.price) || 0) })),
            food_total: form.food_total, discount: Number(form.discount) || 0, net_total: Math.max(0, rawCash.value - (Number(form.discount) || 0)),
            // NOTE: discount/net above are the MANUAL-only fallback. When promo_id or coupon_code
            // is present the server recomputes discount+net (compute_totals) and ignores these.
            payment_method: final_pm, staff: PSV.getStaff().name,
            // a walk-in/guest name must reach the server (never stored as member_id)
            customer_name: form.customer_name || "",
            wallet_deduct: wallet_deduct,
            // ── money-path parity: same cart the preview calc used ──
            promotion_name: promo.title || "",
            promo_id: promo.id || "",
            coupon_code: coupon.applied ? coupon.code : "",
            coupon_minutes: coupon.applied ? coupon.minutes : 0,
            manual_discount: Number(form.discount) || 0,
            foc_item: focItem.value || "",
            is_member: !!cart.is_member,
            wallet_mins: cart.wallet_mins || 0,
            effective_cost_mins: cart.effective_cost_mins || 0,
            gross_total: (Number(final_game_amt) || 0) + (Number(form.food_total) || 0),
            booking_id: bookingIdOut.value,
            // 🎮 controller ledger key — the server settles open rentals + adds the
            // amount to net_total; without it the server-side over-payment guard
            // would compare the tender against a game-only total.
            session_id: form.session_id || null,
            client_ref: saleRef,
          };
          const res = PSV.unwrap(await PSV.apiCached("/api/sales/record", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }));
          // 🎟️ Reflect the server's coupon redemption (authoritative).
          if (coupon.applied && res && res.coupon_redeem) {
            const cm = res.coupon_redeem;
            coupon.message = "✓ Redeemed — " + (cm.deducted_minutes != null ? cm.deducted_minutes : coupon.minutes) + " mins" + (cm.remaining_minutes != null ? (" (" + cm.remaining_minutes + " left)") : "");
            showToast("Coupon " + coupon.code + " · -" + (cm.deducted_minutes != null ? cm.deducted_minutes : coupon.minutes) + " mins", "success");
          }
          if (res && res.duplicate) showToast("Duplicate voucher " + (res.voucher_no || ""), "warning");
          else {
            // 🧾 Stock-out for food items (mirror sale bot _sale_bg → api_add_stock_out)
            // Ensures Mini App sales also decrement inventory / log stock_out rows.
            const vno = (res && res.voucher_no) || form.voucher_no;
            try {
              for (const fl of foodLines.value) {
                const name = (fl.name || "").trim();
                const qty = Number(fl.qty) || 0;
                const price = Number(fl.price) || 0;
                if (!name || qty <= 0) continue;
                await PSV.apiCached("/api/stock-out/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ item_name: name, qty, unit_cost: price, total_cost: qty * price, staff: PSV.getStaff().name, notes: "Voucher: " + vno }) });
              }
            } catch (soe) { console.warn("stock-out log warning:", soe); }
            // 🧾 Voucher snapshot for on-screen preview + 80mm thermal print
            const vItems = [];
            if (effectiveMins.value > 0 || (Number(form.game_amt) || 0) > 0) {
              vItems.push({ name: "🎮 " + (form.game_name || "Game time") + " (" + effectiveMins.value + "m)", qty: 1, price: Number(form.game_amt) || 0 });
            }
            // 🎮 controller rentals MUST print (owner 2026-10-25: "Print မှာ controller
            // အတွက်မပါဘူး") — one line per rental with its own used time + amount.
            (ctrlRows.value || []).forEach((r, i) => {
              const _ca = Number(r.amount) || 0;
              if (_ca > 0) vItems.push({
                name: "🎮 Controller " + (i + 1) + " · " + (Number(r.qty) || 1) + " လုံး · " + (Number(r.mins) || 0) + "m",
                qty: 1, price: _ca,
              });
            });
            for (const fl of foodLines.value) {
              const nm = (fl.name || "").trim(); const q = Number(fl.qty) || 0; const p = Number(fl.price) || 0;
              if (nm && q > 0) vItems.push({ name: "🍜 " + nm, qty: q, price: p });
            }
            const vSubtotal = sc ? (Number(sc.cash_payable) || 0) : rawCash.value;
            // Server response is authoritative for the recorded discount / payable / deposit (idempotent)
            const serverDiscount = (res && res.discount != null) ? Number(res.discount) : discTotal;
            const cashDueFinal = (res && res.payable_total != null) ? Number(res.payable_total) : payableNow;
            const depFinal = (res && res.deposit_deducted != null) ? Number(res.deposit_deducted) : depAmt;
            const vPay = final_pm + (depFinal > 0 ? (" + Deposit " + fKs(depFinal) + " Ks") : "");
            // 🎁 Happy Hour 2+1 display block data (server-computed tier; display-only derivation).
            const _d2pRaw = (res && res.duration_2plus1) || null;
            const _d2p = _d2pRaw && ((Number(_d2pRaw.billable_mins) || 0) > 0 || (Number(_d2pRaw.free_mins) || 0) > 0) ? {
              total_mins: Number(_d2pRaw.total_mins) || 0,
              billable_mins: Number(_d2pRaw.billable_mins) || 0,
              free_mins: Number(_d2pRaw.free_mins) || 0,
              base_rate: Number(form.base_rate) || 0,
              multiplier: Number(form.multiplier) || 1,
              wallet_mins: (res && Number(res.wallet_deduct) > 0) ? Math.round((Number(_d2pRaw.billable_mins) || 0) * (Number(form.multiplier) || 1)) : 0,
            } : null;
            lastVoucher.value = {
              voucher_no: vno,
              date: PSV.todayMMT(),
              time: new Date().toTimeString().slice(0, 5),
              staff: PSV.getStaff().name,
              member: isMemberSale ? (form.member_search || form.member_id) : "Guest",
              customer: (!isMemberSale && form.customer_name) ? form.customer_name : "",
              items: vItems,
              subtotal: vSubtotal,
              discount: serverDiscount,
              total: cashDueFinal + depFinal,
              deposit: depFinal,
              cashDue: cashDueFinal,
              payment: vPay,
              balance: wallet_deduct > 0 ? ("Wallet −" + wallet_deduct + " mins" + (res && res.wallet_balance_after != null ? (" (bal " + res.wallet_balance_after + ")") : "")) : "",
              notes: "Subtotal: " + fKs(vSubtotal) + " Ks" + (serverDiscount > 0 ? (" | Discount: -" + fKs(serverDiscount) + " Ks") : "") + (depFinal > 0 ? (" | Deposit: -" + fKs(depFinal) + " Ks") : "") + (promo.title ? (" | Promo: " + promo.title) : "") + (coupon.applied ? (" | Coupon: " + coupon.code) : ""),
              d2p: _d2p,
            };
            voucherOpen.value = true;
            try { window.PSVLastVoucher = { raw: lastVoucher.value }; } catch (_e) {}
            showToast("Saved ✓ " + vno + (serverDiscount > 0 ? (" · Discount −" + fKs(serverDiscount)) : "") + (wallet_deduct > 0 ? (" · Wallet −" + wallet_deduct + "m") : ""), "success");
            form.voucher_no = PSV.genVoucherNo(); form.member_id = ""; form.member_search = ""; form.console_id = "";
            form.game_name = ""; form.mins = 0; form.base_rate = 0; form.multiplier = 1; form.game_amt = 0;
            form.food_items = ""; form.food_total = 0; form.discount = 0;
            form.payment_splits = [];
            foodLines.value = [];
            clearWalletMember();
            // WAVE 2: reset discount + deposit state for the next sale
            promo.id = ""; promo.title = ""; promo.type = ""; promo.notes = ""; focItem.value = "";
            coupon.code = ""; coupon.applied = false; coupon.minutes = 0; coupon.discount = 0; coupon.message = "";
            depositRedeem.value = null; depositApplied.value = false;
            sessionBookingId.value = null;
            try { PSV.pendingDepositRedeem = null; } catch (_e2) {}
            serverCalc.value = null;
            loadActiveBookings();
            if (restoredDraftId) { try { deleteDraft(restoredDraftId); } catch (_e) {} restoredDraftId = null; }
            pendingSaved.value = true;   // emit("saved") fires when the voucher popup closes
          }
        } catch (e) {
          // Server refused the save (409 over-payment after a promo re-price). Adjust
          // the single payment leg to the server's payable so the next tap succeeds
          // instead of the cashier guessing the amount (2026-12-04 C-04).
          const _pd = (e && e.body && e.body.detail) ? e.body.detail : null;
          if (e && e.status === 409 && _pd && _pd.payable != null) {
            const _pay = Number(_pd.payable) || 0;
            try { await runCalc(); } catch (_e) {}
            if (Array.isArray(form.payment_splits) && form.payment_splits.length === 1) {
              form.payment_splits[0].amount = _pay;
            }
            showToast("ဈေးနှုန်း ကွာဟသွားတယ် — payment ကို " + fKs(_pay) + " သို့ ညှိပြီး ပြန် Save ပါ", "warning");
          } else {
            showToast("Error: " + e.message, "fail");
          }
        }
        finally { submitting.value = false; }
      }

      return { form, wallet, walletLoading, sessionLocked, effectiveMins, effectiveCostMins, gameValueKs, isMember, walletSufficient, shortfallKs, cashNetTotal, netTotal, autoGameAmt, paidTotal, splitRemaining, overpaid, members, consoles: consolesList, memberPicker, consolePicker, gamePicker, foodPicker, payPicker, payAmountPicker, pendingMethod, payAmountInput, memberQuery, submitting, filteredMembers, payColumns, gameColumns, foodGroups, foodLines, qtyOf, setFoodQty, removeFood, openConsole, pickMember, pickGuest, pickConsole, pickGame, pickPay, pickPayMethod, openPayMethod, confirmSplit, removeSplit, openFoodPicker, submit, voucherOpen, lastVoucher, printing, doPrintVoucher, fKs, d2pHours, d2pFreeKs, depositRedeem, clearRedeem,
        saleDrafts, draftOpen, saveDraft, restoreDraft, deleteDraft, openDrafts, gotoDrafts, resetSale,
               // ── WAVE 2: promo / coupon / discount / deposit / in-session guard ──
               sessionWarn, depositLinkWarn, depositApplied, depositAppliedAmt, applyDeposit, promos, promoOpen, promo, promoText, openPromo, pickPromo, clearPromo, focOpen, focItem, pickFoc, coupon, applyCoupon, clearCoupon, calcStatus, discountLines, d2p, subtotalKs, gameDisplayKs, totalDiscountKs, payableBeforeDeposit, rawCash, scheduleCalc, ctrlRows, ctrlTotal };
    },
  };

  // ── VIEW: Members ───────────────────────────────────────
  const Members = {
    template: `
      <div class="pv-page">
        <van-sticky><van-search v-model="query" placeholder="Search name / phone / ID" /></van-sticky>
        <div style="padding:12px 16px 4px">
          <van-button type="primary" block icon="plus" @click="router.push('/members/register')">New Member</van-button>
        </div>
        <van-skeleton title :row="4" v-if="loading" style="margin:12px" />
        <van-empty v-else-if="!filtered.length" description="No members found" />
        <van-cell-group v-else inset style="margin-top:8px">
          <van-cell v-for="m in filtered" :key="m.id" is-link @click="openDetail(m)">
            <template #title>
              <span>{{ m.name || m.id }}</span>
              <span :style="tierStyle(m.tier)">{{ m.tier || 'Warrior' }}</span>
            </template>
            <template #label>{{ 'ID ' + (m.id||'-') + ' · ' + (m.phone||'-') + ' · ' + (m.wallet_balance ?? m.liability_mins ?? 0) + ' mins' }}</template>
          </van-cell>
        </van-cell-group>

        <van-action-sheet v-model:show="detail.show" :title="detail.title">
          <div style="padding:8px 16px 24px">
            <van-cell-group inset>
              <van-cell title="Wallet (mins)" :value="fKs(detail.balance)" />
              <van-cell title="Net Spend" :value="fKs(detail.net_spend) + ' Ks'" />
              <van-cell title="Rank" :value="detail.rank" />
              <van-cell title="Referral" :value="detail.referral || '-'" />
            </van-cell-group>
            <div style="display:flex;gap:10px;padding:14px 0 0">
              <van-button type="primary" block @click="act('topup')">Top Up</van-button>
              <van-button type="warning" block @click="act('deduct')">Deduct</van-button>
              <van-button plain type="default" block @click="act('referral')">Referral</van-button>
            </div>
          </div>
        </van-action-sheet>

        <van-dialog v-model:show="dlg.show" :title="dlg.title" show-cancel-button @confirm="confirmAction">
          <div style="padding:16px">
            <van-field v-if="dlg.mode !== 'referral'" v-model.number="dlg.amount" type="number" :label="dlg.amountLabel" placeholder="0" />
            <van-field v-else v-model="dlg.code" label="Referral Code" placeholder="CODE" />
          </div>
        </van-dialog>
      </div>
    `,
    setup() {
      const query = ref("");
      const loading = ref(true);
      const members = ref([]);
      const detail = reactive({ show: false, title: "", member_id: "", balance: 0, net_spend: 0, rank: "-", referral: "" });
      const dlg = reactive({ show: false, title: "", mode: "", amount: 0, amountLabel: "", code: "" });

      const filtered = computed(() => {
        const q = query.value.trim().toLowerCase();
        if (!q) return members.value;
        return members.value.filter((m) => (m.name && String(m.name).toLowerCase().includes(q)) || (m.phone && String(m.phone).includes(q)) || (m.id && String(m.id).includes(q)));
      });

      // 🏅 Current-tier badge beside each member name (owner Osmo, 2026-10-14).
      function tierStyle(t) {
        const base = { display: "inline-block", marginLeft: "8px", padding: "1px 7px", borderRadius: "10px", fontSize: "11px", fontWeight: "700", verticalAlign: "middle", lineHeight: "1.5" };
        const map = {
          "Immortal": { background: "#3a2a06", color: "#f5c451", border: "1px solid #b8860b" },
          "Master":   { background: "#10233b", color: "#6db3ff", border: "1px solid #2f6fbf" },
          "VIP":      { background: "#2a1030", color: "#e08cff", border: "1px solid #9b30d0" },
          "Warrior":  { background: "#1b2430", color: "#9fb0c0", border: "1px solid #3a4a5a" },
        };
        return Object.assign(base, map[String(t || "").trim()] || map["Warrior"]);
      }

      async function load() {
        loading.value = true;
        try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_members?limit=300")); members.value = (d && d.members) || []; }
        catch (e) { showToast("Load failed: " + e.message, "fail"); members.value = []; }
        finally { loading.value = false; }
      }
      onMounted(load);

      async function openDetail(m) {
        haptic("light");
        detail.member_id = m.id; detail.title = (m.name || m.id) + " · " + (m.phone || "");
        detail.balance = m.wallet_balance ?? m.liability_mins ?? 0; detail.show = true;
        try {
          const [data, wallet] = await Promise.allSettled([
            PSV.apiCached("/api/fetch_member_data/" + encodeURIComponent(m.id)),
            PSV.apiCached("/api/fetch_wallet_mins/" + encodeURIComponent(m.id)),
          ]);
          if (data.status === "fulfilled") { const d = PSV.unwrap(data.value); if (d) { detail.net_spend = d.net_spend ?? 0; detail.rank = d.rank_raw ?? "-"; detail.referral = d.referral_code ?? ""; if (d.wallet_mins != null) detail.balance = d.wallet_mins; } }
          if (wallet.status === "fulfilled") { detail.balance = PSV.unwrap(wallet.value) ?? detail.balance; }
        } catch (_e) {}
      }

      function act(mode) {
        detail.show = false; dlg.mode = mode;
        if (mode === "topup") { dlg.title = "Top Up — " + detail.member_id; dlg.amountLabel = "Amount (Ks)"; }
        else if (mode === "deduct") { dlg.title = "Wallet Deduct — " + detail.member_id; dlg.amountLabel = "Deduct (mins)"; }
        else { dlg.title = "Referral — " + detail.member_id; dlg.code = detail.referral || ""; }
        dlg.amount = 0; dlg.show = true;
      }

      async function confirmAction() {
        const mid = detail.member_id;
        try {
          if (dlg.mode === "topup") {
            const amt = Number(dlg.amount) || 0;
            const res = PSV.unwrap(await PSV.apiCached("/api/topup/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ member_id: mid, amount: amt, mins_added: amt, payment_method: "Cash", staff_name: PSV.getStaff().name, client_ref: PSV.genClientRef() }) }));
            if (res && res.duplicate) showToast("Already applied — " + (res.balance_mins ?? "?") + " mins", "warning");
            else showToast("Top-up done ✓ " + (res.balance_mins ?? "?") + " mins", "success");
          } else if (dlg.mode === "deduct") {
            const mins = Number(dlg.amount) || 0;
            const res = PSV.unwrap(await PSV.apiCached("/api/wallet/deduct", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ member_id: mid, deduct_mins: mins, total_mins: mins }) }));
            showToast("Deducted ✓ " + (res.balance_after ?? "?"), "success");
          } else {
            const res = PSV.unwrap(await PSV.apiCached("/api/save_referral_code", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ member_id: mid, referral_code: dlg.code }) }));
            showToast("Referral saved ✓", "success");
          }
          load();
        } catch (e) { showToast("Error: " + e.message, "fail"); }
      }

      return { query, loading, members, filtered, detail, dlg, fKs, router, openDetail, act, confirmAction, tierStyle };
    },
  };

  // ── VIEW: Member register ───────────────────────────────
  const MemberRegister = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="New Member" back="/members" />
        <van-cell-group inset style="margin-top:8px">
          <van-field v-model="form.member_id" label="Member ID" placeholder="auto" />
          <van-field v-model="form.name" label="Name" placeholder="Name" />
          <van-field v-model="form.phone" label="Phone" type="tel" placeholder="09..." />
          <van-field v-model.number="form.initial_mins" type="number" label="Initial Mins" placeholder="0" />
          <van-field v-if="!form.is_gift" v-model.number="form.amount" type="number" label="Amount (Ks)" placeholder="0" />
          <van-field v-model="form.referral_code" label="Referral Code" placeholder="(optional)" />
        </van-cell-group>

        <!-- 💰 Split Payment — same "+ Add payment" flow as the Sale voucher
             (owner Osmo, 2026-10-14): pick any method (Cash / MMQR - CB …),
             not the old fixed KPay/Cash pair. -->
        <div v-if="!form.is_gift" style="margin:10px 16px 0">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px">
            <span style="font-weight:600">Payment</span>
            <span style="color:var(--pv-muted);font-size:13px">Paid: <span class="pv-amount">{{ fKs(paidTotal) }}</span> / {{ fKs(amountKs) }} Ks</span>
          </div>
          <div v-if="overpaid > 0.001" style="color:var(--pv-danger);font-size:12px;font-weight:600;margin:4px 0 8px">⚠ Over-payment: paid {{ fKs(paidTotal) }} Ks exceeds Amount {{ fKs(amountKs) }} Ks by {{ fKs(overpaid) }} Ks</div>
          <div v-if="!form.payment_splits.length" style="padding:6px 10px;color:var(--pv-muted)">No split — full amount on Cash</div>
          <div v-for="(s, i) in form.payment_splits" :key="i" style="display:flex;align-items:center;justify-content:space-between;padding:6px 10px;background:var(--pv-card);border-radius:8px;margin-bottom:6px">
            <span style="flex:1">{{ s.method }}</span>
            <span class="pv-amount" style="margin:0 10px">{{ fKs(s.amount) }} Ks</span>
            <van-icon name="cross" style="color:var(--pv-danger);padding:4px" @click="removeSplit(i)" />
          </div>
          <van-button size="small" plain type="primary" style="width:100%;margin-top:4px" @click="openPayMethod">+ Add payment</van-button>
          <div style="margin-top:6px;color:var(--pv-muted);font-size:11px;line-height:1.5">Split ထည့်ရင် total က Amount နဲ့ ညီရမယ်။ မထည့်ရင် Cash အပြည့် သတ်မှတ်မယ်။</div>
        </div>

        <van-cell-group inset style="margin-top:10px">
          <van-cell title="Gift / Free card" label="Issue free minutes — requires the owner PIN">
            <template #right-icon><van-switch v-model="form.is_gift" size="22" @change="onGiftToggle" /></template>
          </van-cell>
          <van-field v-if="form.is_gift" v-model="form.pin" type="password" label="Owner PIN" placeholder="Enter owner PIN" autocomplete="off" />
        </van-cell-group>
        <div v-if="form.is_gift" style="margin:0 16px 4px;color:var(--pv-muted);font-size:12px">Gift card grants free minutes with no payment. A wrong PIN shows an error.</div>
        <div style="padding:14px 16px">
          <van-button type="primary" block :loading="submitting" @click="submit">Register</van-button>
        </div>

        <!-- Payment Method Picker (Cash / MMQR - CB …) -->
        <PSVPicker v-model:show="payPicker" title="Payment method"
                   :items="payColumns.map((c) => ({ value: c.value, label: c.text }))"
                   :model-value="pendingMethod"
                   @confirm="(v) => pickPayMethod({ selectedOptions: [{ value: v }] })" />

        <!-- Split Amount Input -->
        <van-popup v-model:show="payAmountPicker" position="bottom" round>
          <div style="padding:14px 16px">
            <div style="font-weight:600;margin-bottom:10px">Amount for {{ pendingMethod }} <span style="color:var(--pv-muted);font-weight:400">(remaining {{ fKs(splitRemaining) }} Ks)</span></div>
            <van-field v-model.number="payAmountInput" type="number" label="Amount (Ks)" placeholder="0" />
            <div style="display:flex;gap:8px;margin-top:12px">
              <van-button block plain @click="payAmountPicker=false">Cancel</van-button>
              <van-button block type="primary" @click="confirmSplit">Add</van-button>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      // Same method set as the Sale voucher payment picker (active = Cash + MMQR - CB).
      const PAY_METHODS = ["Cash", "MMQR-Wave"];
      // Member-card default = 90,000 Ks / 600 mins (owner Osmo, 2026-10-14) — auto-filled.
      const DEFAULT_MINS = 600;
      const DEFAULT_AMOUNT = 90000;
      const form = reactive({ member_id: "", name: "", phone: "", initial_mins: DEFAULT_MINS, amount: DEFAULT_AMOUNT, payment_splits: [], referral_code: "", is_gift: false, pin: "" });
      const submitting = ref(false);
      const payPicker = ref(false);
      const payAmountPicker = ref(false);
      const pendingMethod = ref("");
      const payAmountInput = ref(null);
      const payColumns = PAY_METHODS.map((p) => ({ text: p, value: p }));
      const amountKs = computed(() => Number(form.amount) || 0);
      const paidTotal = computed(() => (form.payment_splits || []).reduce((s, x) => s + (Number(x.amount) || 0), 0));
      const splitRemaining = computed(() => Math.max(0, amountKs.value - paidTotal.value));
      const overpaid = computed(() => {
        if (!form.payment_splits || !form.payment_splits.length) return 0;
        const paid = Number(paidTotal.value) || 0;
        return paid > amountKs.value + 0.001 ? (paid - amountKs.value) : 0;
      });
      // "KPay:0|MMQR - CB:90000"; no split → the whole Amount on Cash.
      const paymentMethodComputed = computed(() => {
        const active = (form.payment_splits || []).filter((s) => Number(s.amount) > 0);
        return active.length ? active.map((s) => `${s.method}:${s.amount}`).join("|") : "Cash:" + amountKs.value;
      });
      function openPayMethod() { if (!form.payment_splits.length) form.payment_splits = []; haptic("light"); payPicker.value = true; }
      function pickPayMethod({ selectedOptions }) { pendingMethod.value = selectedOptions[0].value; payPicker.value = false; payAmountInput.value = splitRemaining.value; payAmountPicker.value = true; }
      function confirmSplit() {
        const amt = Number(payAmountInput.value) || 0;
        if (amt <= 0) { showToast("Enter amount", "warning"); return; }
        if (amt > splitRemaining.value + 0.001) { showToast("Amount exceeds remaining " + splitRemaining.value, "warning"); return; }
        if (!form.payment_splits) form.payment_splits = [];
        form.payment_splits.push({ method: pendingMethod.value, amount: amt });
        payAmountPicker.value = false;
      }
      function removeSplit(i) { form.payment_splits.splice(i, 1); }
      function onGiftToggle(v) { haptic("light"); if (v) { form.amount = 0; form.payment_splits = []; } else { form.amount = DEFAULT_AMOUNT; form.initial_mins = form.initial_mins || DEFAULT_MINS; } }
      async function nextId() { try { const id = PSV.unwrap(await PSV.apiCached("/api/next_member_id")); if (id) form.member_id = String(id); } catch (_e) {} }
      onMounted(nextId);
      async function submit() {
        if (submitting.value) return;
        // Split total must match the Amount when the staff used "Add payment".
        if (!form.is_gift && amountKs.value > 0 && form.payment_splits.length) {
          if (Number(paidTotal.value) > amountKs.value + 0.001) { showToast("Payments total " + fKs(paidTotal.value) + " > Amount " + fKs(amountKs.value) + " — over-payment not allowed", "warning"); return; }
          if (Number(paidTotal.value) < amountKs.value - 0.001) { showToast("Payments total " + fKs(paidTotal.value) + " < Amount " + fKs(amountKs.value), "warning"); return; }
        }
        submitting.value = true; haptic("medium");
        try {
          const payload = { member_id: form.member_id, name: form.name, phone: form.phone, staff: PSV.getStaff().name, initial_mins: form.initial_mins, amount: form.amount, payment_method: paymentMethodComputed.value, mins_added: form.initial_mins, referral_code: form.referral_code };
          if (form.is_gift) { payload.is_gift = true; payload.pin = form.pin; }  // PIN is never logged
          const raw = await PSV.apiCached("/api/members/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
          if (raw && raw.success === false) throw new Error(raw.error || "Register failed");
          const res = PSV.unwrap(raw);
          showToast("Saved ✓ " + (res && res.member_id ? res.member_id : ""), "success");
          form.name = ""; form.phone = ""; form.initial_mins = DEFAULT_MINS; form.amount = DEFAULT_AMOUNT; form.payment_splits = []; form.referral_code = ""; form.is_gift = false; form.pin = "";
          nextId();
        } catch (e) {
          const m = String(e && e.message ? e.message : "");
          if (/owner pin|invalid pin|403/i.test(m)) showToast("Owner PIN required — the PIN is incorrect.", "fail");
          else showToast("Error: " + m, "fail");
        }
        finally { submitting.value = false; }
      }
      return { form, submitting, submit, onGiftToggle, payPicker, payAmountPicker, pendingMethod, payAmountInput, payColumns, amountKs, paidTotal, splitRemaining, overpaid, openPayMethod, pickPayMethod, confirmSplit, removeSplit, fKs };
    },
  };

  // ── WAVE 1: booking ops + deposit helpers ───────────────
  const BK_REJECT_REASONS = [
    { text: "Slot unavailable", note: "No free time slot", value: "slot_unavailable" },
    { text: "Deposit not received", note: "Payment not received", value: "payment_not_received" },
    { text: "Other", note: "Add a note", value: "other" },
  ];
  const BK_CANCEL_REASONS = [
    { text: "Customer cancelled", note: "Customer requested", value: "customer_cancelled" },
    { text: "Console unavailable", note: "Console busy or switched", value: "console_unavailable" },
    { text: "No-show", note: "Customer did not arrive", value: "no_show" },
    { text: "Other", note: "Add a note", value: "other" },
  ];
  const BK_STATUS = {
    pending:          { en: "Pending",    tone: "warn" },
    pending_check_in: { en: "Confirmed",  tone: "warn" },
    confirmed:        { en: "Confirmed",  tone: "ok" },
    checked_in:       { en: "Checked-in", tone: "ok" },
    active:           { en: "Active",     tone: "gold" },
    done:             { en: "Completed",  tone: "dim" },
    completed:        { en: "Completed",  tone: "dim" },
    cancelled:        { en: "Cancelled",  tone: "danger" },
    rejected:         { en: "Rejected",   tone: "danger" },
  };
  function bkKey(s) { return String(s == null ? "" : s).toLowerCase().trim(); }
  function bkStatus(s) { return BK_STATUS[bkKey(s)] || { en: (s || "-"), tone: "dim" }; }
  const HJSON = { "Content-Type": "application/json" };
  function psvStaffName() { try { return (PSV.getStaff() || {}).name || "staff"; } catch (_e) { return "staff"; } }
  function confirmBox(title, message, okText, cancelText, danger) {
    return new Promise(function (resolve) {
      try {
        if (window.vant && vant.showConfirmDialog) {
          vant.showConfirmDialog({
            title: title,
            message: message,
            confirmButtonText: okText || "OK",
            cancelButtonText: cancelText || "Cancel",
            confirmButtonColor: danger ? "#f87171" : "#f0b429",
            messageAlign: "left",
          }).then(function () { resolve(true); }).catch(function () { resolve(false); });
          return;
        }
      } catch (_e) {}
      try { resolve(window.confirm(title + " — " + message)); } catch (_e2) { resolve(false); }
    });
  }

  // ══════════════════════════════════════════════════════════
  //  WAVE 4 — BOOKING TIMELINE (consoles × hours, mobile-first)
  //  Modelled on the web dashboard's TimelineView.vue: console rows × time
  //  axis, coloured status blocks, date navigation, a "now" indicator and a
  //  stale-response guard. Layout is CSS grid (sticky console column + sticky
  //  hour header); hour lines are static — there is NO per-minute DOM.
  //  Tapping a block reuses the existing booking detail sheet (embedded mode
  //  emits `pick`; standalone mode deep-links into /bookings).
  // ══════════════════════════════════════════════════════════
  const TL_OPEN_HOUR = 9, TL_CLOSE_HOUR = 23, TL_HOUR_W = 64;
  const TL_GRID_HOURS = (function () { const a = []; for (let h = TL_OPEN_HOUR; h < TL_CLOSE_HOUR; h++) a.push(h); return a; })();
  const TL_DEAD = ["cancelled", "canceled", "rejected", "no_show", "noshow", "no-show", "expired"];
  function tlMin(t) {
    const m = String(t == null ? "" : t).match(/(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }
  function tlFmt(mins) {
    const h = Math.floor(mins / 60), m = mins % 60;
    const mer = h < 12 ? "AM" : "PM";
    return (h % 12 || 12) + ":" + String(m).padStart(2, "0") + " " + mer;
  }
  function tlHourLabel(h) {
    const mer = h < 12 ? "AM" : "PM";
    return (h % 12 || 12) + ":00 " + mer;
  }
  function tlStatusTone(s) {
    const k = bkKey(s);
    if (k === "pending") return "pending";
    if (k === "pending_check_in" || k === "confirmed") return "confirmed";
    if (k === "checked_in") return "checkedin";
    if (k === "active") return "active";
    return "done"; // done / completed / cancelled / rejected / no_show …
  }
  function tlMMT(offsetDays) {
    const d = new Date(Date.now() + 6.5 * 3600000 + (offsetDays || 0) * 86400000);
    return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
  }

  const TimelineGrid = {
    components: { PageHeader },
    props: { embedded: { type: Boolean, default: false } },
    emits: ["pick"],
    template: `
      <div class="pv-page psv-tl">
        <PageHeader v-if="!embedded" title="Booking Timeline" back="/more" />
        <van-pull-refresh v-model="refreshing" @refresh="load">
          <div class="psv-tl-datenav">
            <button class="psv-chip" :class="{ 'psv-chip--on': isToday }" @click="goToday">📅 Today</button>
            <button class="psv-chip" :class="{ 'psv-chip--on': isTomorrow }" @click="goTomorrow">➡ Tomorrow</button>
            <div class="psv-tl-datebar">
              <button class="psv-tl-arrow" aria-label="Previous day" @click="step(-1)">‹</button>
              <span class="psv-tl-datelbl">{{ dayLabel }}</span>
              <button class="psv-tl-arrow" aria-label="Next day" @click="step(1)">›</button>
            </div>
          </div>

          <div class="psv-tl-legend">
            <span class="psv-tl-lg"><i class="psv-tl-sw is-pending"></i>Pending</span>
            <span class="psv-tl-lg"><i class="psv-tl-sw is-confirmed"></i>Confirmed</span>
            <span class="psv-tl-lg"><i class="psv-tl-sw is-checkedin"></i>Checked-in</span>
            <span class="psv-tl-lg"><i class="psv-tl-sw is-active"></i>Active</span>
            <span class="psv-tl-lg"><i class="psv-tl-sw is-done"></i>Done / cancelled</span>
          </div>

          <div v-if="loading" class="psv-tl-pad">
            <div class="psv-skeleton" style="height:150px"></div>
            <div class="psv-skeleton" style="height:150px;margin-top:12px"></div>
          </div>
          <div v-else-if="err" class="psv-empty">
            <div style="font-size:30px">📡</div>
            <div style="margin-top:8px">{{ err }}</div>
            <button class="psv-btn psv-btn--ghost" style="margin-top:14px" @click="load">Retry</button>
          </div>
          <div v-else-if="!bookings.length" class="psv-empty">
            <div style="font-size:34px">🗓</div>
            <div style="margin-top:8px">No bookings on {{ dayLabel }}</div>
            <div class="psv-tl-empty__sub">{{ consoles.length }} consoles · {{ openHourLabel }}–{{ closeHourLabel }}</div>
          </div>
          <div v-else class="psv-tl-wrap">
            <div class="psv-tl-scroll" ref="scroller">
              <div class="psv-tl-inner">
                <div v-if="showNow" class="psv-tl-elapsed" :style="elapsedStyle"></div>
                <div v-if="showNow" class="psv-tl-line" :style="{ transform: 'translateX(' + nowLinePx + 'px)' }"></div>
                <div class="psv-tl-corner">Console</div>
                <div class="psv-tl-head-hours">
                  <div class="psv-tl-hour" v-for="h in gridHours" :key="h">{{ hourLabel(h) }}</div>
                  <div class="psv-tl-hour psv-tl-hour--end">{{ closeHourLabel }}</div>
                  <div v-if="showNow" class="psv-tl-now" :style="{ left: nowPx + 'px' }"><span class="psv-tl-now__tag">NOW</span></div>
                </div>
                <template v-for="r in tlRows" :key="r.id">
                  <div class="psv-tl-label">
                    <span class="psv-tl-label__id">{{ r.id }}</span>
                    <span v-if="r.utilPct > 0" class="psv-tl-label__util" :class="r.utilTone">{{ r.utilPct }}%</span>
                  </div>
                  <div class="psv-tl-track">
                    <button v-for="b in r.blocks" :key="b.id" class="psv-tl-block" :class="['is-' + tone(b.status), { 'is-narrow': isNarrow(b) }]" :style="blockStyle(b)" @click="pick(b)">
                      <span class="psv-tl-block__name">{{ b.customerName || b.memberId || 'Guest' }}</span>
                      <span class="psv-tl-block__time">{{ blockTime(b) }}</span>
                    </button>
                  </div>
                </template>
              </div>
            </div>
          </div>
        </van-pull-refresh>
      </div>
    `,
    setup(props, ctx) {
      const emit = ctx.emit;
      const day = ref(PSV.todayMMT());
      const bookings = ref([]);
      const consoles = ref([]);
      const loading = ref(true);
      const refreshing = ref(false);
      const err = ref("");
      const scroller = ref(null);
      // ── Timeline visibility (owner spec 2026-09-20) ────────────────────────
      // Show ONLY:  • live sessions (active / checked_in)
      //             • confirmed bookings that are still UPCOMING (start >= now MMT)
      //             • pending bookings (awaiting approve/reject, incl. deposit-paid) — Osmo 2026-09-25
      //             • forfeited-deposit bookings, drawn as a MAX 1 HOUR block
      // Hide: done / cancelled / rejected / no-show / past-confirmed.
      const TL_LIVE = ["active", "checked_in"];
      const TL_UPCOMING = ["confirmed", "pending_check_in", "pending"];
      const clock = ref(Date.now());
      const gridHours = TL_GRID_HOURS;
      const trackW = (TL_CLOSE_HOUR - TL_OPEN_HOUR + 1) * TL_HOUR_W;
      const TL_LABEL_W = 120; // sticky console-column width (matches grid-template-columns)
      const openHourLabel = tlHourLabel(TL_OPEN_HOUR);
      const closeHourLabel = tlHourLabel(TL_CLOSE_HOUR);
      let fetchId = 0;
      let jumped = false;
      let tick = null;
      const _get = (p, ttl) => (PSV.apiCached ? PSV.apiCached(p, {}, ttl == null ? 15000 : ttl) : PSV.api(p));

      const isToday = computed(() => day.value === PSV.todayMMT());
      const isTomorrow = computed(() => day.value === tlMMT(1));
      const dayLabel = computed(() => {
        const p = day.value.split('-');
        const d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
        const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
        return wd + ", " + p[2] + "/" + p[1] + "/" + p[0];
      });
      const nowPx = computed(() => {
        const d = new Date(clock.value + 6.5 * 3600000);
        const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
        return ((mins - TL_OPEN_HOUR * 60) / 60) * TL_HOUR_W;
      });
      const showNow = computed(() => isToday.value && nowPx.value >= 0 && nowPx.value <= trackW);
      // x of the single overlay now-line inside .psv-tl-inner (label column + hour offset)
      const nowLinePx = computed(() => TL_LABEL_W + nowPx.value);
      // Earliest real activity of the day (min start across non-cancelled bookings).
      const dayStartMin = computed(() => {
        let min = null;
        for (const b of bookings.value) {
          if (TL_DEAD.indexOf(bkKey(b.status)) >= 0) continue;
          const r = minutesOf(b);
          if (!r) continue;
          if (min == null || r.st < min) min = r.st;
        }
        return min;
      });
      // Elapsed shade (Osmo 2026-09-23): fill the track from the first booking's START
      // TIME up to NOW — not the fixed 9AM open hour — so it reflects actual activity.
      const elapsedStyle = computed(() => {
        const s = dayStartMin.value;
        if (s == null) return { left: TL_LABEL_W + "px", width: "0px" };
        const startPx = Math.max(0, ((s - TL_OPEN_HOUR * 60) / 60) * TL_HOUR_W);
        const left = TL_LABEL_W + startPx;
        const width = Math.max(0, nowPx.value - startPx);
        return { left: left + "px", width: width + "px" };
      });
      // WAVE 6 smoothness — per-console row metadata computed ONCE per data change
      // (Map keyed by console id). No O(rows x bookings) filtering during the 15s clock tick.
      const tlMeta = computed(() => {
        const m = new Map();
        for (const c of consoles.value) {
          const blocks = blocksOf(c.id);
          const utilPct = utilOf(c.id);
          m.set(c.id, { blocks: blocks, utilPct: utilPct, utilTone: utilPct > 70 ? "is-hi" : (utilPct > 40 ? "is-mid" : "is-lo") });
        }
        return m;
      });
      const tlRows = computed(() => consoles.value.map((c) => Object.assign({ id: c.id }, tlMeta.value.get(c.id))));

      function hourPx(h) { return (h - TL_OPEN_HOUR) * TL_HOUR_W; }
      function hourLabel(h) { return tlHourLabel(h); }
      function tone(s) { return tlStatusTone(s); }
      function cidOf(b) { return String(b.consoleId || b.console_id || b.consoleType || "").trim(); }
      function blocksOf(cid) {
        const key = String(cid).trim();
        return bookings.value.filter((b) => cidOf(b) === key && tlVisible(b));
      }
      function tlIsForfeit(b) {
        return String((b && (b.deposit_status || b.depositStatus)) || "").toLowerCase().trim() === "forfeited";
      }
      function tlNowMin() {
        const d = new Date(clock.value + 6.5 * 3600000);
        return d.getUTCHours() * 60 + d.getUTCMinutes();
      }
      function tlVisible(b) {
        const k = bkKey(b.status);
        if (TL_LIVE.indexOf(k) >= 0) return true;                 // live session
        if (tlIsForfeit(b)) return true;                          // forfeit (capped to 1 h in minutesOf)
        if (TL_UPCOMING.indexOf(k) >= 0) {
          // Osmo 2026-09-28: a pending booking must NOT render until its deposit is paid.
          // Members skip the deposit (visible immediately); paid/verified deposits are visible.
          // A guest pending booking with no paid deposit is hidden (server also filters it).
          if (k === "pending") {
            const ds = String(b.deposit_status || b.depositStatus || "").toLowerCase().trim();
            const mid = String(b.member_id || b.memberId || "").trim();
            const paid = ds === "paid" || ds === "verified";
            if (!paid && !mid) return false;
          }
          // Owner 2026-09-20 17:07: the Timeline can display Tomorrow (or any picked date), but the
          // window-end test below compares against the CURRENT wall clock — so a confirmed booking
          // on a future day (e.g. tomorrow 13:00-14:00 at 17:07 today) looked "already over" and was
          // hidden. Only TODAY is time-filtered; every other day shows its bookings as they are.
          if (!isToday.value) return true;
          // Confirmed / pending_check_in (owner 2026-09-20 11:43: "confirmed upcoming bookings မပြဘူး"):
          // keep the booking visible until its WINDOW ENDS, not merely until its start time — a
          // confirmed 18:00-19:00 booking must still show at 18:12 (staff may not have checked in yet).
          const r = minutesOf(b);
          if (!r) { const st = tlMin(b.timeSlot || b.startTime || b.start_time); return st != null && st >= tlNowMin(); }
          return r.end >= tlNowMin();
        }
        return false;
      }
      function minutesOf(b) {
        const st = tlMin(b.timeSlot || b.startTime || b.start_time || b.time_slot || b.planned_start);
        if (st == null) return null;
        const dur = Number(b.durationMins || b.duration_mins || b.planned_duration_mins) || 0;
        const et = tlMin(b.endTime || b.end_time || b.planned_end);
        const isLive = TL_LIVE.indexOf(bkKey(b.status)) >= 0;
        // Live no-timer session (dur=0) → bar runs from started time up to NOW, not a
        // fixed 1h block (Osmo 2026-09-24). NOTE: the backend computes endTime as
        // start+0 for no-timer rows, so et === st and must NOT be treated as a real end.
        let end;
        if (dur > 0) end = st + dur;
        else if (isLive) end = Math.max(tlNowMin(), st);
        else end = (et != null && et > st) ? et : st + 60;
        if (end <= st) end = st + 60;
        // Owner spec: a forfeited booking shows as a 1-hour block only (it never played).
        if (tlIsForfeit(b) && end > st + 60) end = st + 60;
        return { st: st, end: end };
      }
      function blockStyle(b) {
        const r = minutesOf(b);
        if (!r) return { left: "0px", width: "34px" };
        const left = ((r.st - TL_OPEN_HOUR * 60) / 60) * TL_HOUR_W;
        const w = Math.max(((r.end - r.st) / 60) * TL_HOUR_W, 34);
        return { left: Math.max(left, 0) + "px", width: w + "px" };
      }
      function isNarrow(b) {
        const r = minutesOf(b);
        if (!r) return true;
        return ((r.end - r.st) / 60) * TL_HOUR_W < 120;
      }
      function blockTime(b) {
        const r = minutesOf(b);
        if (!r) return "—";
        if (isNarrow(b)) return tlFmt(r.st);
        // 2026-11-30: the backend used to send end = start for no-timer rows.
        const _pe = tlMin(b.endTime || b.end_time || b.planned_end);
        const _live = ["active","checked_in","in_progress","running","live"].indexOf(String(b.status || "").toLowerCase()) >= 0;
        const openEnd = !(Number(b.planned_duration_mins || b.durationMins || b.duration_mins) > 0) && (_live || _pe == null || _pe <= r.st);
        return tlFmt(r.st) + "–" + (openEnd ? "∞" : tlFmt(r.end));
      }
      function range(b) {
        const r = minutesOf(b);
        if (!r) return "—";
        const _pe2 = tlMin(b.endTime || b.end_time || b.planned_end);
        const _live2 = ["active","checked_in","in_progress","running","live"].indexOf(String(b.status || "").toLowerCase()) >= 0;
        const openEnd = !(Number(b.planned_duration_mins || b.durationMins || b.duration_mins) > 0) && (_live2 || _pe2 == null || _pe2 <= r.st);
        return tlFmt(r.st) + "–" + (openEnd ? "∞" : tlFmt(r.end));
      }
      function utilOf(cid) {
        const list = blocksOf(cid).filter((b) => TL_DEAD.indexOf(bkKey(b.status)) < 0);
        const total = (TL_CLOSE_HOUR - TL_OPEN_HOUR) * 60;
        let used = 0;
        for (const b of list) {
          const r = minutesOf(b);
          if (!r) continue;
          used += Math.max(Math.min(r.end, TL_CLOSE_HOUR * 60) - Math.max(r.st, TL_OPEN_HOUR * 60), 0);
        }
        return Math.round((used / total) * 100);
      }
      function utilTone(cid) { const u = utilOf(cid); return u > 70 ? "is-hi" : (u > 40 ? "is-mid" : "is-lo"); }
      function pick(b) { haptic("light"); if (props.embedded) emit("pick", b); else openBooking(b.id); }
      function goToday() { haptic("light"); day.value = PSV.todayMMT(); jumped = false; load(); }
      function goTomorrow() { haptic("light"); day.value = tlMMT(1); jumped = false; load(); }
      function step(d) {
        haptic("light");
        const p = day.value.split("-").map(Number);
        const dt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + d));
        day.value = dt.toISOString().slice(0, 10);
        jumped = false;
        load();
      }
      function scrollToNow() {
        if (jumped) return;                 // user already scrolled / already handled this day
        const el = scroller.value;
        if (!el) return;
        jumped = true;
        const view = el.clientWidth;
        const lineX = showNow.value ? nowLinePx.value : 0;
        const target = showNow.value ? Math.max(0, lineX - view * 0.6) : 0;
        // Only move when the now-line is NOT already comfortably in view.
        const cur = Math.max(0, el.scrollLeft);
        const comfortable = showNow.value && lineX >= cur + view * 0.15 && lineX <= cur + view * 0.85;
        if (comfortable) return;
        // Fire after paint (double rAF) so the smooth scroll starts on a settled frame.
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            const e2 = scroller.value;
            if (!e2) return;
            let ok = false;
            try {
              ok = typeof e2.scrollTo === "function" && ("scrollBehavior" in document.documentElement.style);
              if (ok) e2.scrollTo({ left: target, behavior: "smooth" });
            } catch (_e) { ok = false; }
            if (!ok) { try { e2.scrollLeft = target; } catch (_e2) {} }
          });
        });
      }
      // Keep the grid the ONLY vertical scroller: bound its height to the space left
      // between its own top and the fixed tabbar (+ the footer line under it), so the
      // page itself never scrolls and the last console row is never cut off.
      // Fit-to-height (Osmo: "C01 to C10 ကို 1 page ထဲ ပြနိုင်မှ အဆင်ပြေမယ်"): measure the
      // space left between the grid's own top and the fixed tab bar and shrink the
      // ROWS so every console is visible at once — no inner vertical scrolling.
      // Only when even the minimum readable row can't fit do we fall back to scrolling.
      function sizeScroller() {
        const el = scroller.value;
        if (!el) return;
        psvSyncChrome();                 // refresh --psv-tabbar-h before measuring
        const r = el.getBoundingClientRect();
        const top = r.top + (window.scrollY || 0);   // document-space (scroll-safe)
        const vpH = document.documentElement.clientHeight || window.innerHeight;
        const tb = document.querySelector(".van-tabbar");
        const tabH = tb ? tb.getBoundingClientRect().height : 0;
        const foot = el.parentElement ? el.parentElement.querySelector(".psv-tl-foot") : null;
        const footH = foot ? foot.getBoundingClientRect().height : 0;
        // The app shell already RESERVES `--psv-tabbar-h` (+ Android system-nav) as #app
        // bottom padding. If we only cleared the bar itself, that reserved padding would
        // push the document past the viewport → a stray page scroll. Reserve the LARGER
        // of (bar height, shell padding) so the page fits AND no row hides behind the bar.
        const appEl = document.getElementById("app");
        const appPad = appEl ? (parseFloat(getComputedStyle(appEl).paddingBottom) || 0) : 0;
        const reserve = Math.max(tabH, appPad);
        let avail = Math.floor(vpH - top - reserve - footH - 16);
        const rows = Math.max(1, (tlRows.value || []).length);
        const head = el.querySelector(".psv-tl-head-hours");
        const headH = head ? Math.round(head.getBoundingClientRect().height) || 34 : 34;
        const MINH = 24, MAXH = 56;
        let ideal = Math.floor((avail - headH) / rows);
        // Short screens + the native update banner: hide the legend and re-measure once so the
        // 10 console rows still fit one page (owner 2026-09-20 11:53).
        const wrap = el.closest(".psv-tl-wrap") || el.parentElement;
        if (wrap) {
          const tight = ideal < MINH;
          if (wrap.classList.contains("is-tight") !== tight) {
            wrap.classList.toggle("is-tight", tight);
            const r2 = el.getBoundingClientRect();
            const top2 = r2.top + (window.scrollY || 0);
            avail = Math.floor(vpH - top2 - reserve - footH - 16);
            ideal = Math.floor((avail - headH) / rows);
          }
        }
        const fits = ideal >= MINH;
        const rowH = Math.max(MINH, Math.min(MAXH, ideal || MAXH));
        el.style.setProperty("--psv-tl-rowh", rowH + "px");
        el.classList.toggle("is-compact", rowH < 40);
        el.classList.toggle("is-fit", fits);
        if (avail > 0) {
          // Fits → size the grid exactly to its content so there is no inner scroll.
          // +14 = the scroller's own padding/border (8px native padding + 2px borders + slack).
          el.style.maxHeight = (fits ? headH + rows * rowH + 14 : Math.max(220, avail)) + "px";
        } else {
          el.style.maxHeight = "";
        }
      }
      async function load() {
        const _id = ++fetchId;
        loading.value = true; err.value = "";
        try {
          // Two cached calls only (bookings for the day + console roster).
          const [bk, cs] = await Promise.all([
            _get("/api/bookings?date=" + encodeURIComponent(day.value), 15000),
            _get("/api/fetch_console_status", 15000),
          ]);
          if (_id !== fetchId) return;   // stale-response guard
          const bd = PSV.unwrap(bk);
          const bArr = Array.isArray(bd) ? bd : (bd && bd.bookings) || [];
          bookings.value = bArr.filter((b) => String(b.date || b.booking_date || "").slice(0, 10) === day.value);
          const cd = PSV.unwrap(cs);
          const cArr = Array.isArray(cd) ? cd : (cd && cd.consoles) || [];
          const rows = cArr
            .map((c) => ({ id: String(c.console_id || c.id || c.consoleId || "").trim() }))
            .filter((x) => x.id);
          rows.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
          if (rows.length) consoles.value = rows;
          else if (!consoles.value.length) {
            const def = [];
            for (let i = 1; i <= 10; i++) def.push({ id: "C-" + String(i).padStart(2, "0") });
            consoles.value = def;
          }
        } catch (e) {
          if (_id !== fetchId) return;
          err.value = (e && e.message) ? e.message : "Failed to load timeline";
          bookings.value = [];
        } finally {
          if (_id === fetchId) {
            loading.value = false;
            refreshing.value = false;
            nextTick(() => { sizeScroller(); scrollToNow(); requestAnimationFrame(() => { sizeScroller(); psvSyncChrome(); }); });
          }
        }
      }
      const onResize = () => { psvSyncChrome(); sizeScroller(); };
      onMounted(() => {
        load();
        // 15s tick → the single now-line glides (transition: transform 15s linear)
        // instead of jumping once a minute.
        tick = setInterval(() => { clock.value = Date.now(); }, 15000);
        window.addEventListener("psv:retry", load);
        // Native update banner appears/disappears at any time (fixed bottom bar injected by the
        // bridge) -> re-measure + re-fit so the last row never hides under it (2026-09-20 11:53).
        window.addEventListener("psv:chrome", onResize);
        window.addEventListener("resize", onResize);
        window.addEventListener("orientationchange", onResize);
      });
      onUnmounted(() => {
        if (tick) clearInterval(tick);
        window.removeEventListener("psv:retry", load);
        window.removeEventListener("psv:chrome", onResize);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("orientationchange", onResize);
      });
      return { embedded: props.embedded, refreshing, day, bookings, consoles, loading, err, scroller, gridHours, tlRows, nowLinePx, elapsedStyle,
        isToday, isTomorrow, dayLabel, nowPx, showNow, openHourLabel, closeHourLabel,
        hourPx, hourLabel, tone, blockStyle, isNarrow, blockTime, range, pick, goToday, goTomorrow, step, load };
    },
  };

  // ── VIEW: Bookings (WAVE 1 — full staff ops + deposits) ─
  const Bookings = {
    components: { PageHeader, TimelineGrid },
    template: `
      <div class="pv-page psv-bk">
        <PageHeader title="Bookings" />
        <div class="psv-seg" role="tablist">
          <button class="psv-seg__b" :class="{ 'is-on': view === 'list' }" role="tab" @click="setView('list')">☰ List</button>
          <button class="psv-seg__b" :class="{ 'is-on': view === 'timeline' }" role="tab" @click="setView('timeline')">🕒 Timeline</button>
        </div>
        <template v-if="view === 'list'">
        <div class="psv-bk-chips">
          <button v-for="c in chips" :key="c.id" class="psv-chip" :class="{ 'psv-chip--on': chip === c.id }" @click="setChip(c.id)">{{ c.icon }} {{ chipLabel(c) }}</button>
        </div>
        <div class="psv-bk-hint">{{ chipHint }}</div>

        <van-pull-refresh v-model="refreshing" @refresh="load">
          <div v-if="loading" class="psv-pad">
            <div class="psv-skeleton psv-sk-card" v-for="n in 3" :key="n"></div>
          </div>
          <div v-else-if="!rows.length" class="psv-empty">
            <div style="font-size:34px">📭</div>
            <div style="margin-top:8px">{{ emptyText }}</div>
            <button class="psv-btn psv-btn--ghost" style="margin-top:14px" @click="goNew">➕ New Booking</button>
          </div>
          <div v-else class="psv-bk-list">
            <div v-for="b in rows" :key="b.id" class="psv-bk-card" :class="'is-' + bkStatus(b.status).tone">
              <div class="psv-bk-card__top" @click="openDetail(b)">
                <div class="psv-bk-card__who">
                  <div class="psv-bk-card__name">{{ b.customerName || b.member_id || 'Guest' }}</div>
                  <div class="psv-bk-card__sub">{{ (b.source === 'walkin' ? '🎮 Session' : '📅 Booking') }} #{{ b.id }} · {{ b.console_id || b.consoleType || '-' }}</div>
                </div>
                <span class="psv-pill" :class="'psv-pill--' + bkStatus(b.status).tone">{{ bkStatus(b.status).en }}</span>
              </div>
              <div class="psv-bk-card__meta">
                <span>📅 {{ b.date }}</span>
                <span>⏰ {{ fmt12h(b.timeSlot || b.startTime) }}<template v-if="b.durationMins"> · {{ b.durationMins }}m</template></span>
                <span v-if="b.gameName && b.gameName !== 'Any'">🎮 {{ b.gameName }}</span>
              </div>
              <div v-if="b.deposit_status && b.deposit_status !== 'none'" class="psv-bk-card__dep">
                <span class="psv-pill psv-pill--gold">💰 {{ depositText(b) }}</span>
                <span v-if="depRef(b)" class="psv-bk-card__ref">Ref: {{ depRef(b) }}</span>
              </div>
              <div class="psv-bk-actions">
                <button v-for="a in cardActions(b)" :key="a.id" class="psv-abtn" :class="'psv-abtn--' + a.tone" :disabled="busy === b.id" @click.stop="runAction(a, b)">
                  <span class="psv-abtn__ico">{{ a.icon }}</span>{{ a.en }}
                </button>
                <button class="psv-abtn psv-abtn--ghost" :disabled="busy === b.id" @click.stop="openDetail(b)">⋯ Details</button>
              </div>
            </div>
          </div>
        </van-pull-refresh>
        </template>
        <TimelineGrid v-else embedded @pick="onPickTimeline" />

        <!-- Booking detail + full action sheet -->
        <van-popup v-model:show="detailOpen" position="bottom" round class="psv-sheet" :style="{ maxHeight: '90vh' }">
          <div class="psv-sheet__handle"></div>
          <div class="psv-sheet__body" v-if="detail">
            <div class="psv-bk-detail__head">
              <div>
                <div class="psv-bk-detail__name">{{ detail.customerName || detail.member_id || 'Guest' }}</div>
                <div class="psv-bk-detail__id">{{ (detail.source === 'walkin' ? '🎮 Session' : '📅 Booking') }} #{{ detail.id }}</div>
              </div>
              <span class="psv-pill" :class="'psv-pill--' + bkStatus(detail.status).tone">{{ bkStatus(detail.status).en }}</span>
            </div>
            <div class="psv-card psv-rows">
              <div class="psv-row"><span>Console</span><b>{{ detail.console_id || detail.consoleType || '-' }}</b></div>
              <div class="psv-row"><span>Date / Time</span><b>{{ detail.date }} · {{ fmt12h(detail.timeSlot || detail.startTime) }}</b></div>
              <div class="psv-row"><span>Duration</span><b>{{ detail.durationMins || '-' }} min</b></div>
              <div class="psv-row" v-if="endLabel(detail)"><span>End time</span><b>{{ endLabel(detail) }}</b></div>
              <div class="psv-row" v-if="detail.gameName"><span>Game</span><b>{{ detail.gameName }}</b></div>
              <div class="psv-row" v-if="detail.phone"><span>Phone</span><b>{{ detail.phone }}</b></div>
              <div class="psv-row" v-if="detail.member_id"><span>Member</span><b>{{ detail.member_id }}</b></div>
              <div class="psv-row" v-if="detail.deposit_status && detail.deposit_status !== 'none'"><span>Deposit</span><b>{{ depositText(detail) }}</b></div>
            </div>
            <div v-if="detail.notes" class="psv-card">
              <div class="psv-field-label">Notes</div>
              <div style="font-size:13px;line-height:1.6">{{ detail.notes }}</div>
            </div>
            <div class="psv-section-title">Actions</div>
            <div class="psv-bk-detail__grid">
              <button v-for="a in detailActions(detail)" :key="a.id" class="psv-abtn psv-abtn--block" :class="'psv-abtn--' + a.tone" :disabled="busy === detail.id" @click="runAction(a, detail)">
                <span class="psv-abtn__ico">{{ a.icon }}</span>{{ a.en }}
              </button>
              <div v-if="!detailActions(detail).length" class="psv-empty" style="padding:16px">No actions available</div>
            </div>
          </div>
        </van-popup>

        <!-- Reject / cancel reason picker -->
        <van-popup v-model:show="reasonOpen" position="bottom" round class="psv-sheet">
          <div class="psv-sheet__handle"></div>
          <div class="psv-sheet__body">
            <div class="psv-sheet-title">{{ reasonMode === 'reject' ? '❌ Reason for rejecting' : '⛔ Reason for cancelling' }}</div>
            <div class="psv-reason" v-for="r in reasonList" :key="r.value" :class="{ 'is-on': reasonPick === r.value }" @click="reasonPick = r.value">
              <div class="psv-reason__radio"></div>
              <div class="psv-reason__main"><div class="psv-reason__t">{{ r.text }}</div><div class="psv-reason__s">{{ r.note }}</div></div>
            </div>
            <van-field v-if="reasonPick === 'other'" v-model="reasonNote" rows="2" autosize type="textarea" placeholder="Type a reason…" />
            <template v-if="reasonMode === 'cancel' && cancelCanRefund">
              <van-cell-group inset style="margin-top:10px">
                <van-cell center title="Deposit ပြန်ပေး" :label="cancelRefundLabel">
                  <template #right-icon><van-switch v-model="cancelRefund" size="20px" /></template>
                </van-cell>
              </van-cell-group>
              <div v-if="cancelRefund" style="margin-top:6px">
                <div class="psv-reason" v-for="m in refundMethods" :key="m.value" :class="{ 'is-on': cancelRefundMethod === m.value }" @click="cancelRefundMethod = m.value">
                  <div class="psv-reason__radio"></div>
                  <div class="psv-reason__main"><div class="psv-reason__t">{{ m.label }}</div></div>
                </div>
                <div style="font-size:11px;color:var(--pv-muted);padding:6px 4px">ရွေးထားတဲ့ account ကနေ ထွက်ပြီး balance မှာ ချိတ်မယ်</div>
              </div>
            </template>
            <div class="psv-btn-row" style="margin-top:12px">
              <button class="psv-btn psv-btn--ghost psv-btn--block" @click="reasonOpen = false">Cancel</button>
              <button class="psv-btn psv-btn--danger psv-btn--block" :disabled="!reasonPick" @click="confirmReason">Confirm</button>
            </div>
          </div>
        </van-popup>

        <!-- Refund payment method picker -->
        <van-popup v-model:show="refundOpen" position="bottom" round class="psv-sheet">
          <div class="psv-sheet__handle"></div>
          <div class="psv-sheet__body">
            <div class="psv-sheet-title">💸 Refund deposit — payment method</div>
            <div class="psv-reason" v-for="m in refundMethods" :key="m.value" :class="{ 'is-on': refundPick === m.value }" @click="refundPick = m.value">
              <div class="psv-reason__radio"></div>
              <div class="psv-reason__main"><div class="psv-reason__t">{{ m.label }}</div></div>
            </div>
            <div class="psv-btn-row" style="margin-top:12px">
              <button class="psv-btn psv-btn--ghost psv-btn--block" @click="refundOpen = false">Cancel</button>
              <button class="psv-btn psv-btn--danger psv-btn--block" :disabled="!refundPick" @click="confirmRefund">Refund</button>
            </div>
          </div>
        </van-popup>

        <!-- Deposit proof -->
        <van-popup v-model:show="proofOpen" position="bottom" round class="psv-sheet">
          <div class="psv-sheet__handle"></div>
          <div class="psv-sheet__body">
            <div class="psv-sheet-title">👁 Deposit Proof — BK#{{ proof.booking_id }}</div>
            <div v-if="proof.restricted" class="psv-card"><div class="psv-field-label">Restricted</div><div style="font-size:13px;line-height:1.6">Proof is not available for your role. Ask an owner / admin to view it.</div></div>
            <template v-else-if="proof.isImg">
              <div v-if="proof.imgLoading" class="psv-proof-spin"><span class="psv-proof-spin__c"></span><span class="psv-proof-spin__t">SS ဖွင့်နေသည်…</span></div>
              <img v-else-if="proof.imgUrl" :src="proof.imgUrl" class="psv-proof-img" @click="maybeProofFull" />
              <div v-if="proof.imgUrl" class="psv-proof-hint">Tap လုပ်ရင် အပြည့်မြင်ရမယ် · အပြင် နှစ်ချက်နှိပ်ရင် ချိန်ညှိနိုင်</div>
              <div v-else class="psv-card">
                <div class="psv-field-label">SS ဖွင့်လို့ မရပါ — ပြန်စမ်းပါ</div>
                <div v-if="proof.imgError" style="font-size:12px;color:var(--pv-muted);margin-top:4px;word-break:break-all">{{ proof.imgError }}</div>
                <button class="psv-btn psv-btn--ghost psv-btn--block" style="margin-top:8px" @click="loadProof">ပြန်စမ်းပါ</button>
                <div style="font-size:12px;color:var(--pv-muted);margin-top:10px;word-break:break-all">Ref: {{ proof.ref }}</div>
              </div>
            </template>
            <div v-else class="psv-card"><div class="psv-field-label">Ref / details</div><div style="font-size:14px;word-break:break-all">{{ proof.ref }}</div></div>
            <button class="psv-btn psv-btn--primary psv-btn--block" style="margin-top:12px" @click="proofOpen = false">Close</button>
          </div>
        </van-popup>

        <!-- Deposit proof — full-screen viewer (all platforms, owner 2026-10-25) -->
        <div v-if="proofFull" class="psv-proof-full" @click.self="proofFull = false">
          <button class="psv-proof-full__close" @click.stop="proofFull = false" aria-label="Close">✕</button>
          <img :src="proof.imgUrl" class="psv-proof-full__img" @click.stop />
        </div>

        <!-- New booking (kept from previous pass) -->
        <van-popup v-model:show="newOpen" position="bottom" round class="psv-sheet" :style="{ height: '92vh' }">
          <div class="psv-sheet__handle"></div>
          <div style="overflow:auto;height:calc(92vh - 20px)"><BookingForm @saved="onSaved" /></div>
        </van-popup>

        <!-- Edit time / console (reschedule a confirmed booking) -->
        <van-popup v-model:show="editOpen" position="bottom" round class="psv-sheet" :style="{ maxHeight: '90vh' }">
          <div class="psv-sheet__handle"></div>
          <div class="psv-sheet__body" v-if="editTarget">
            <div class="psv-sheet-title">{{ editApprove ? "✅ Approve & edit" : "✏️ Edit time / console" }} — BK#{{ editTarget.id }}</div>
            <van-cell-group inset>
              <van-field :model-value="editForm.console_id || 'Select console'" label="Console" placeholder="Select console" is-link readonly @click="openEditConsole" />
              <van-field v-model="editForm.date" label="Date (YYYY-MM-DD)" placeholder="2026-09-26" @update:model-value="scheduleConflictCheck" />
              <van-field :model-value="editForm.time_slot ? fmt12h(editForm.time_slot) : 'Select time'" label="Time" placeholder="Select time" is-link readonly @click="editTimePicker = true" />
              <van-field v-model.number="editForm.duration_mins" type="number" label="Duration (mins)" placeholder="60" @update:model-value="scheduleConflictCheck" />
            </van-cell-group>
            <div v-if="editConflict" class="psv-card" style="margin:8px 16px">
              <div style="font-size:13px;color:#ef4444">⏰ {{ editConflict }}</div>
            </div>
            <div v-else-if="editChecking" style="padding:0 16px;font-size:12px;color:var(--pv-muted)">Checking conflicts…</div>
            <div class="psv-btn-row" style="margin-top:12px">
              <button class="psv-btn psv-btn--ghost psv-btn--block" @click="editOpen = false">Cancel</button>
              <button class="psv-btn psv-btn--primary psv-btn--block" :disabled="editConflict || editSaving" @click="saveReschedule">{{ editApprove ? "Approve" : "Save changes" }}</button>
            </div>
          </div>
        </van-popup>

        <van-popup v-model:show="editConsolePicker" position="bottom" round>
          <div style="max-height:60vh;overflow:auto;padding:12px 0 20px">
            <van-cell v-for="c in editConsoles" :key="c.console_id || c.id" :title="c.console_id || c.id" :label="'Status: ' + (c.status||'-')" @click="pickEditConsole(c)" />
          </div>
        </van-popup>
        <van-popup v-model:show="editTimePicker" position="bottom" round>
          <van-picker :columns="editTimeColumns" title="Select Time" @confirm="pickEditTime" @cancel="editTimePicker=false" />
        </van-popup>
      </div>
    `,
    setup() {
      const CHIPS = [
        { id: "today", icon: "📅", label: "Today", hint: "Bookings for today (walk-in sessions excluded — see Consoles)" },
        { id: "pending", icon: "⏳", label: "Pending", hint: "Waiting for approve / reject" },
        { id: "confirmed", icon: "✅", label: "Confirmed", hint: "Confirmed — check in when the customer arrives" },
        { id: "refund", icon: "💸", label: "Refund Request", hint: "Deposits awaiting refund approval" },
        { id: "checked_in", icon: "🎟", label: "Checked-in", hint: "Arrived — start the console session" },
        { id: "active", icon: "▶️", label: "Active", hint: "Session in progress" },
        { id: "deposit", icon: "💰", label: "Deposit", hint: "Verify / redeem a deposit · refund requests" },
        { id: "cancelled", icon: "⛔", label: "Cancelled", hint: "Cancelled, rejected & no-show bookings" },
      ];
      const chip = ref("today");
      const refundCount = ref(0);
      const view = ref("list");
      const rows = ref([]);
      const loading = ref(true);
      const refreshing = ref(false);
      const busy = ref(null);
      const detail = ref(null);
      const detailOpen = ref(false);
      const newOpen = ref(false);
      const reasonOpen = ref(false);
      const reasonMode = ref("reject");
      const reasonPick = ref("");
      const reasonNote = ref("");
      const reasonTarget = ref(null);
      // 2026-11-21 (Osmo): cancel can refund the deposit with a chosen account
      const cancelRefund = ref(false);
      const cancelRefundMethod = ref("cash");
      const cancelCanRefund = computed(() => {
        const b = reasonTarget.value;
        if (!b) return false;
        const amt = Number(b.deposit_amount || 0);
        const st = String(b.deposit_status || "").toLowerCase();
        return amt > 0 && ["verified", "paid", "forfeited", "refund_requested"].includes(st);
      });
      const cancelRefundLabel = computed(() => {
        const amt = Number((reasonTarget.value || {}).deposit_amount || 0);
        return amt > 0 ? amt.toLocaleString() + " Ks" : "";
      });
      const refundOpen = ref(false);
      const refundPick = ref("");
      const refundTarget = ref(null);
      const refundMethods = [
        { value: "cash", label: "💵 Cash" },
        { value: "mmqr_wave", label: "🏦 MMQR-Wave" },
      ];
      const proofOpen = ref(false);
      const proofFull = ref(false);
      const proof = reactive({ ref: "", isImg: false, booking_id: "", restricted: false, imgUrl: "", imgKey: "", imgLoading: false, imgError: "" });

      // ── Reschedule (edit time / console) state ──
      const editOpen = ref(false);
      const editApprove = ref(false);  // 2026-11-21 (Osmo): approve + edit console/date/time
      const editTarget = ref(null);
      const editConsoles = ref([]);
      const editConsolePicker = ref(false);
      const editTimePicker = ref(false);
      const editChecking = ref(false);
      const editConflict = ref("");
      const editSaving = ref(false);
      const editForm = reactive({ console_id: "", date: "", time_slot: "", duration_mins: 60 });
      const EDIT_TIME_HOURS = ["1","2","3","4","5","6","7","8","9","10","11","12"];
      const EDIT_TIME_MINS = ["00","05","10","15","20","25","30","35","40","45","50","55"];
      const editTimeColumns = [
        EDIT_TIME_HOURS.map((h) => ({ text: h, value: h })),
        EDIT_TIME_MINS.map((m) => ({ text: m, value: m })),
        ["AM", "PM"].map((x) => ({ text: x, value: x })),
      ];
      let _editConflictTimer = null;

      const chipMeta = computed(() => CHIPS.find((c) => c.id === chip.value) || CHIPS[1]);
      const chipHint = computed(() => chipMeta.value.hint);
      const emptyText = computed(() => (chip.value === "deposit" ? "No deposits to verify" : chip.value === "refund" ? "No refund requests" : "No bookings"));
      function chipLabel(c) {
        if (c.id === "refund" && refundCount.value > 0) return c.label + " (" + refundCount.value + ")";
        return c.label;
      }
      const reasonList = computed(() => (reasonMode.value === "reject" ? BK_REJECT_REASONS : BK_CANCEL_REASONS));

      function hasDepositPending(b) { return ["paid", "pending"].includes(bkKey(b.deposit_status)); }
      function isVerified(b) { return bkKey(b.deposit_status) === "verified"; }
      function canRefund(b) { return ["forfeited", "paid", "verified", "refund_requested"].includes(bkKey(b.deposit_status)); }
      function depRef(b) { return b.deposit_ref || b.depositRef || b.deposit_slip || ""; }
      function endLabel(b) {
        const end = b.endTime || b.end_time || b.planned_end;
        if (end) {
          const m = String(end).match(/(\d{1,2}):(\d{2})/);
          return m ? fmt12h(m[1] + ":" + m[2]) : "";
        }
        const startVal = b.timeSlot || b.startTime || b.start_time || b.time_slot || b.planned_start;
        const dur = Number(b.durationMins || b.duration_mins || b.planned_duration_mins) || 0;
        const startMin = tlMin(startVal);
        if (dur > 0) {
          if (startMin == null) return "";
          const endMin = (startMin + dur) % 1440;
          const hh = String(Math.floor(endMin / 60)).padStart(2, "0");
          const mm = String(endMin % 60).padStart(2, "0");
          return fmt12h(hh + ":" + mm);
        }
        return startMin == null ? "" : "-";
      }
      function depositText(b) {
        const s = bkKey(b.deposit_status);
        const amount = b.deposit_amount ? Number(b.deposit_amount).toLocaleString() : "";
        const method = (b.deposit_method || "").toUpperCase();
        const lbl = amount ? amount + (method ? " " + method : "") : "-";
        const map = { paid: "Received (verify) " + lbl, pending: "Pending " + lbl, verified: "Verified " + lbl, redeemed: "Redeemed " + lbl, forfeited: "Forfeited " + lbl, refunded: "Refunded " + lbl, refund_requested: "Refund requested " + lbl };
        return map[s] || ("Deposit " + lbl);
      }
      function cardActions(b) {
        const k = bkKey(b.status);
        const out = [];
        if (k === "pending") {
          out.push({ id: "approve", en: "Approve", icon: "✅", tone: "ok", kind: "approve" });
          out.push({ id: "reject", en: "Reject", icon: "❌", tone: "danger", kind: "reject" });
          if (hasDepositPending(b)) out.push({ id: "verify", en: "Verify deposit", icon: "💰", tone: "gold", kind: "verify" });
          out.push({ id: "cancel", en: "Cancel", icon: "⛔", tone: "danger", kind: "cancel" });
        } else if (k === "confirmed") {
          out.push({ id: "checkin", my: "Check-in", en: "Arrived", icon: "🎟", tone: "ok", kind: "checkin" });
          out.push({ id: "reschedule", en: "Edit time / console", icon: "✏️", tone: "ghost", kind: "reschedule" });
          if (hasDepositPending(b)) out.push({ id: "verify", en: "Verify deposit", icon: "💰", tone: "gold", kind: "verify" });
          out.push({ id: "cancel", en: "Cancel", icon: "⛔", tone: "danger", kind: "cancel" });
        } else if (k === "pending_check_in") {
          out.push({ id: "checkin", my: "Check-in", en: "Arrived", icon: "🎟", tone: "ok", kind: "checkin" });
          if (hasDepositPending(b)) out.push({ id: "verify", en: "Verify deposit", icon: "💰", tone: "gold", kind: "verify" });
          out.push({ id: "cancel", en: "Cancel", icon: "⛔", tone: "danger", kind: "cancel" });
        } else if (k === "checked_in") {
          out.push({ id: "consoles", en: "Start session", icon: "▶️", tone: "gold", kind: "consoles" });
          out.push({ id: "cancel", en: "Cancel", icon: "⛔", tone: "danger", kind: "cancel" });
        }
        return out;
      }
      function detailActions(b) {
        const out = cardActions(b);
        if (isVerified(b)) out.push({ id: "redeem", en: "Redeem at sale", icon: "↩️", tone: "gold", kind: "redeem" });
        if (bkKey(b.deposit_status) === "refund_requested") out.push({ id: "refund", en: "Approve refund", icon: "💸", tone: "danger", kind: "refund" });
        else if (canRefund(b)) out.push({ id: "refund", en: "Refund deposit", icon: "💸", tone: "danger", kind: "refund" });
        if (depRef(b)) out.push({ id: "proof", en: "View proof", icon: "👁", tone: "ghost", kind: "proof" });
        if (bkKey(b.status) === "active") out.push({ id: "consoles", en: "View session", icon: "🖥", tone: "ghost", kind: "consoles" });
        return out;
      }

      // WAVE 4 — request de-bursting.
      // The "Open" chip used to fire FOUR parallel /api/bookings?status= calls —
      // that burst is what tripped Cloudflare's rate-limit ban. We now prefer the
      // single ?status=open endpoint; if it is missing or empty we fall back to
      // ONE ?status= call filtered client-side. Never 4 parallel status requests.
      const DEAD_ST = ["cancelled", "canceled", "rejected", "no_show", "noshow", "no-show", "expired"];
      const OPEN_ST = ["pending", "pending_check_in", "confirmed", "checked_in", "active"];
      const isDead = (b) => DEAD_ST.indexOf(bkKey(b.status)) >= 0;
      const _get = (p, ttl) => (PSV.apiCached ? PSV.apiCached(p, {}, ttl == null ? 15000 : ttl) : PSV.api(p));
      async function fetchStatus(s) { const d = PSV.unwrap(await _get("/api/bookings?status=" + encodeURIComponent(s))); return (d && d.bookings) || []; }
      async function fetchAll() { const d = PSV.unwrap(await _get("/api/bookings?status=")); return (d && d.bookings) || []; }
      async function refreshRefundCount() {
        try {
          const all = await fetchAll();
          refundCount.value = all.filter((b) => bkKey(b.deposit_status) === "refund_requested").length;
        } catch (_e) {}
      }
      async function loadOpen() {
        try {
          const arr = await fetchStatus("open");
          if (arr.length) return arr.filter((b) => !isDead(b));
          const all = await fetchAll();                 // ONE call, client-side filter
          return all.filter((b) => OPEN_ST.indexOf(bkKey(b.status)) >= 0);
        } catch (_e) {                                   // endpoint missing → fallback
          const all = await fetchAll();
          return all.filter((b) => OPEN_ST.indexOf(bkKey(b.status)) >= 0);
        }
      }
      async function load() {
        loading.value = true;
        try {
          refreshRefundCount();
          let list = [];
          const c = chip.value;
          if (c === "today") {
            const all = await fetchAll();
            const today = PSV.todayMMT();
            list = all.filter((b) => String(b.date || b.booking_date || "").slice(0, 10) === today && !isDead(b) && bkKey(b.source) !== "walkin");
          } else if (c === "deposit") {
            const all = await fetchAll();
            // Refund requests live on CANCELLED bookings, so they must survive the
            // isDead(cancelled) filter. Pending-deposit rows still hide when dead.
            list = all.filter((b) => {
              if (bkKey(b.deposit_status) === "refund_requested") return true;
              return hasDepositPending(b) && !isDead(b);
            });
          } else if (c === "refund") {
            const all = await fetchAll();
            list = all.filter((b) => bkKey(b.deposit_status) === "refund_requested");
          } else if (c === "cancelled") {
            const all = await fetchAll();
            list = all.filter(isDead);
          } else {
            list = (await fetchStatus(c)).filter((b) => !isDead(b));
          }
          const seen = {};
          list = list.filter((b) => { if (seen[b.id]) return false; seen[b.id] = 1; return true; });
          list.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || String(b.timeSlot || "").localeCompare(String(a.timeSlot || "")));
          rows.value = list;
        } catch (e) {
          rows.value = [];
          showToast("Load failed: " + e.message, "fail");
        } finally { loading.value = false; refreshing.value = false; }
      }
      function setChip(id) { haptic("light"); chip.value = id; load(); nextTick(scrollChipIntoView); }
      // Keep the active chip visible when the row is wider than the screen
      // (e.g. the new "Cancelled" chip sits at the far right).
      function scrollChipIntoView() {
        try {
          const el = document.querySelector(".psv-bk-chips .psv-chip--on");
          if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest", inline: "center" });
        } catch (_e) {}
      }
      function setView(id) { haptic("light"); view.value = id; }
      function onPickTimeline(b) { haptic("light"); detail.value = b; detailOpen.value = true; }
      function goNew() { haptic("light"); newOpen.value = true; }
      function onSaved() { newOpen.value = false; chip.value = "today"; load(); }

      async function fetchOne(id) {
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/bookings/" + encodeURIComponent(id)));
          return (d && d.booking) || null;
        } catch (_e) { return null; }
      }
      async function openById(id) {
        const found = rows.value.find((b) => String(b.id) === String(id));
        if (found) { detail.value = found; detailOpen.value = true; return; }
        const one = await fetchOne(id);
        if (one) { detail.value = one; detailOpen.value = true; }
        else showToast("BK#" + id + " not found", "fail");
      }
      function openDetail(b) { haptic("light"); detail.value = b; detailOpen.value = true; }

      async function refreshDetail() {
        if (!detailOpen.value || !detail.value) return;
        const fresh = await fetchOne(detail.value.id);
        if (fresh) detail.value = fresh;
      }
      async function afterMutation(id, patch) {
        rows.value = rows.value.map((b) => (String(b.id) === String(id) ? Object.assign({}, b, patch || {}) : b));
        if (detail.value && String(detail.value.id) === String(id)) detail.value = Object.assign({}, detail.value, patch || {});
        await load();
        await refreshDetail();
      }

      async function doApprove(b) {
        // 2026-11-21 (Osmo): open the prefilled console/date/time form before approving.
        openApproveEdit(b);
        return;
        busy.value = b.id;
        try {
          await PSV.apiCached("/api/bookings/" + b.id + "/status", { method: "PATCH", headers: HJSON, body: JSON.stringify({ status: "confirmed", staffName: psvStaffName() }) });
          haptic("medium"); showToast("Approved ✓", "success");
          await afterMutation(b.id, { status: "confirmed" });
        } catch (e) { showToast("Failed: " + e.message, "fail"); }
        finally { busy.value = null; }
      }
      async function doCheckin(b) {
        const okc = await confirmBox("Check in?", "Mark BK#" + b.id + " as arrived (play time has not started yet).", "Check-in", "Cancel");
        if (!okc) return;
        busy.value = b.id;
        try {
          await PSV.apiCached("/api/bookings/checkin", { method: "POST", headers: HJSON, body: JSON.stringify({ id: b.id, staff_name: psvStaffName() }) });
          haptic("medium"); showToast("Checked in 🎟", "success");
          await afterMutation(b.id, { status: "checked_in" });
        } catch (e) { showToast("Failed: " + e.message, "fail"); }
        finally { busy.value = null; }
      }
      async function doVerify(b) {
        const amt = Number(b.deposit_amount) || 0;
        const okc = await confirmBox("Verify deposit?", "BK#" + b.id + " · " + amt.toLocaleString() + " Ks (" + (b.deposit_method || "").toUpperCase() + "). This marks it Verified, confirms the booking and records a cash injection.", "Verified", "Cancel");
        if (!okc) return;
        busy.value = b.id;
        try {
          await PSV.apiCached("/api/bookings/" + b.id + "/deposit/verify", { method: "PATCH", headers: HJSON, body: JSON.stringify({ verified_by: psvStaffName() }) });
          haptic("medium"); showToast("Deposit verified 💰", "success");
          await afterMutation(b.id, { deposit_status: "verified", status: "confirmed" });
        } catch (e) { showToast("Failed: " + e.message, "fail"); }
        finally { busy.value = null; }
      }
      async function doRedeem(b) {
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/bookings/" + b.id + "/deposit/pre-redeem", { method: "POST" }));
          const amt = Number((d && d.deposit_amount) || 0);
          if (!amt) { showToast("No verified deposit", "warning"); return; }
          try { PSV.pendingDepositRedeem = { booking_id: b.id, amount: amt, method: (d && d.deposit_method) || "", ts: Date.now() }; } catch (_e) {}
          haptic("light");
          showToast("Deposit " + amt.toLocaleString() + " Ks — linked to the sale", "success");
          detailOpen.value = false;
          router.push("/sales");
        } catch (e) { showToast("Failed: " + e.message, "fail"); }
      }
      function openRefund(b) {
        refundTarget.value = b;
        const m = bkKey(b.deposit_method || b.depositMethod);
        refundPick.value = (m === "mmqr_wave" || m === "mmqr_cb") ? "mmqr_wave" : "cash";
        refundOpen.value = true;
        haptic("light");
      }
      async function confirmRefund() {
        const b = refundTarget.value;
        if (!b || !refundPick.value) return;
        const amt = Number(b.deposit_amount) || 0;
        const label = (refundMethods.find((m) => m.value === refundPick.value) || {}).label || refundPick.value;
        refundOpen.value = false;
        const isApprove = bkKey(b.deposit_status) === "refund_requested";
        const okc = await confirmBox(isApprove ? "Approve refund?" : "Refund deposit?", (isApprove ? "Approve refund of " : "Refund ") + amt.toLocaleString() + " Ks from " + label + " for BK#" + b.id + (isApprove ? ". Customer already requested this refund — records the money going out and notifies the customer." : ". This records the money going out and notifies the customer."), isApprove ? "Approve" : "Refund", "Cancel", true);
        if (!okc) return;
        busy.value = b.id;
        try {
          await PSV.apiCached("/api/bookings/" + b.id + "/refund", { method: "POST", headers: HJSON, body: JSON.stringify({ refund_method: refundPick.value }) });
          haptic("medium"); showToast("Deposit refunded 💸", "success");
          await afterMutation(b.id, { deposit_status: "refunded", status: "cancelled" });
        } catch (e) { showToast("Failed: " + e.message, "fail"); }
        finally { busy.value = null; }
      }
      function resetProofImg() {
        if (proof.imgKey) { try { PSV.revokeBlob(proof.imgKey); } catch (_e) {} }
        proof.imgUrl = ""; proof.imgKey = ""; proof.imgLoading = false; proof.imgError = "";
        proofFull.value = false;
      }
      async function loadProof() {
        const id = proof.booking_id;
        if (!id) return;
        proof.imgLoading = true; proof.imgError = "";
        try {
          const p = "/api/bookings/" + id + "/deposit/proof";
          const url = await PSV.blobUrl(p);
          if (!proofOpen.value) { try { PSV.revokeBlob(p); } catch (_e) {} return; }
          proof.imgKey = p; proof.imgUrl = url; proof.imgError = "";
        } catch (e) {
          proof.imgUrl = ""; proof.imgError = (e && e.message) || "failed";
        } finally { proof.imgLoading = false; }
      }
      function maybeProofFull() {
        // Owner 2026-10-25: "view proof က ကြည့်ရတာ အဆင်မပြုဘူး" → the proof must be
        // readable everywhere, so the full-screen viewer is no longer native-only.
        if (proof.imgUrl) { proofFull.value = true; haptic("light"); }
      }
      function showProof(b) {
        const ref = depRef(b);
        // New booking objects carry can_view_proof; when false the ref is redacted.
        const canView = (b.can_view_proof == null) ? !!ref : !!b.can_view_proof;
        resetProofImg();
        proof.booking_id = b.id;
        if (!canView || !ref) { proof.ref = ""; proof.isImg = false; proof.restricted = true; proofOpen.value = true; haptic("light"); return; }
        proof.ref = ref;
        const rtype = String(b.deposit_ref_type || "").toLowerCase();
        proof.isImg = rtype === "image" || rtype === "both" || (!rtype && (/^https?:\/\//i.test(ref) || /\.(png|jpe?g|webp|gif)$/i.test(ref)));
        proof.restricted = false;
        proofOpen.value = true;
        haptic("light");
        if (proof.isImg) loadProof();
      }

      function openReason(mode, b) {
        reasonMode.value = mode; reasonPick.value = ""; reasonNote.value = ""; reasonTarget.value = b;
        cancelRefund.value = false;
        cancelRefundMethod.value = String((b && (b.deposit_method || "cash")) || "cash").toLowerCase();
        reasonOpen.value = true; haptic("light");
      }
      async function confirmReason() {
        const b = reasonTarget.value;
        if (!b || !reasonPick.value) return;
        const r = reasonList.value.find((x) => x.value === reasonPick.value) || { note: reasonPick.value };
        const label = reasonPick.value === "other" && reasonNote.value.trim() ? reasonNote.value.trim() : r.note;
        reasonOpen.value = false;
        const isReject = reasonMode.value === "reject";
        const conseq = isReject
          ? "This will reject BK#" + b.id + " and notify the customer. Any paid deposit may need a refund."
          : "This will cancel BK#" + b.id + " and notify the customer. A verified deposit is forfeited (no voucher).";
        const okc = await confirmBox(isReject ? "Reject booking?" : "Cancel booking?", conseq + " Reason: " + label, isReject ? "Reject" : "Cancel", "Back", true);
        if (!okc) return;
        busy.value = b.id;
        try {
          if (isReject) {
            await PSV.apiCached("/api/bookings/" + b.id + "/status", { method: "PATCH", headers: HJSON, body: JSON.stringify({ status: "rejected", staffNote: label, staffName: psvStaffName() }) });
            showToast("Rejected ❌", "success");
            await afterMutation(b.id, { status: "rejected" });
          } else {
            let refunded = false;
            // 2026-11-21 (Osmo): refund BEFORE the cancel (cancel flips paid -> none).
            if (cancelRefund.value && cancelCanRefund.value) {
              try {
                await PSV.api("/api/bookings/" + b.id + "/refund", { method: "POST", headers: HJSON, body: JSON.stringify({ refund_method: cancelRefundMethod.value }) });
                refunded = true;
              } catch (_re) { refunded = false; }
            }
            await PSV.apiCached("/api/bookings/cancel", { method: "POST", headers: HJSON, body: JSON.stringify({ id: b.id, booking_id: b.id, reason: label, staff_name: psvStaffName() }) });
            showToast(refunded ? "Cancelled ⛔ · Deposit refunded" : "Cancelled ⛔", "success");
            await afterMutation(b.id, { status: "cancelled", deposit_status: refunded ? "refunded" : undefined });
          }
        } catch (e) { showToast("Failed: " + e.message, "fail"); }
        finally { busy.value = null; }
      }

      // ── Reschedule (edit time / console) ──
      function openEdit(b) {
        editApprove.value = false;
        editTarget.value = b;
        editForm.console_id = b.console_id || b.consoleType || "";
        editForm.date = String(b.date || b.booking_date || PSV.todayMMT()).slice(0, 10);
        const ts = b.timeSlot || b.startTime || "";
        editForm.time_slot = String(ts).slice(0, 5);
        editForm.duration_mins = Number(b.durationMins || b.duration_mins || 60);
        editConflict.value = "";
        editChecking.value = false;
        editOpen.value = true;
        if (!editConsoles.value.length) loadEditConsoles();
        haptic("light");
        scheduleConflictCheck();
      }
      // 2026-11-21 (Osmo): approving a PENDING booking opens the same form,
      // prefilled with the original console/date/time/duration.
      function openApproveEdit(b) {
        openEdit(b);
        editApprove.value = true;
      }

      async function loadEditConsoles() {
        try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_console_status")); editConsoles.value = (d && d.consoles) || []; } catch (_e) { editConsoles.value = []; }
      }
      function openEditConsole() { if (!editConsoles.value.length) loadEditConsoles(); editConsolePicker.value = true; haptic("light"); }
      function pickEditConsole(c) { editForm.console_id = c.console_id || c.id; editConsolePicker.value = false; scheduleConflictCheck(); }
      function pickEditTime({ selectedOptions }) {
        const h12 = parseInt(selectedOptions[0].value, 10);
        const mm = selectedOptions[1].value;
        const mer = selectedOptions[2].value;
        let hh = h12 % 12;
        if (mer === "PM") hh += 12;
        editForm.time_slot = String(hh).padStart(2, "0") + ":" + mm;
        editTimePicker.value = false;
        scheduleConflictCheck();
      }
      function scheduleConflictCheck() {
        if (_editConflictTimer) clearTimeout(_editConflictTimer);
        _editConflictTimer = setTimeout(runConflictCheck, 400);
      }
      async function runConflictCheck() {
        if (!editTarget.value) return;
        const cid = (editForm.console_id || "").trim();
        const date = (editForm.date || "").trim();
        const ts = (editForm.time_slot || "").trim();
        const dur = Number(editForm.duration_mins);
        if (!cid || !date || !ts || !dur) { editConflict.value = ""; return; }
        editChecking.value = true;
        try {
          const res = PSV.unwrap(await PSV.apiCached("/api/booking-conflicts", { method: "POST", headers: HJSON, body: JSON.stringify({ console_id: cid, date: date, time_slot: ts, duration_mins: dur, exclude_booking_id: editTarget.value.id }) }));
          if (res && res.has_conflict) {
            const c = (res.conflicts && res.conflicts[0]) || {};
            editConflict.value = "Console " + cid + " already has a booking (BK#" + c.id + ") at this time slot";
          } else {
            editConflict.value = "";
          }
        } catch (e) {
          editConflict.value = ""; // endpoint unavailable → don't block, server re-checks on save
        } finally { editChecking.value = false; }
      }
      async function saveReschedule() {
        const b = editTarget.value;
        if (!b) return;
        const cid = (editForm.console_id || "").trim();
        const date = (editForm.date || "").trim();
        const ts = (editForm.time_slot || "").trim();
        const dur = Number(editForm.duration_mins);
        if (!cid || !date || !ts || !dur) { showToast("Please fill console, date, time and duration", "warning"); return; }
        if (editConflict.value) { showToast(editConflict.value, "fail"); return; }
        editSaving.value = true;
        try {
          if (editApprove.value) {
            // Approve + apply the edits in one call (server validates conflicts/blocks).
            await PSV.api("/api/bookings/" + b.id + "/status", { method: "PATCH", headers: HJSON,
              body: JSON.stringify({ status: "confirmed", staffName: psvStaffName(),
                consoleId: cid, date: date, time_slot: ts, duration_mins: dur }) });
            haptic("medium"); showToast("Approved ✓ BK#" + b.id, "success");
            editApprove.value = false;
            editOpen.value = false;
            await afterMutation(b.id, { status: "confirmed", console_id: cid, date: date, timeSlot: ts, durationMins: dur });
            return;
          }
          await PSV.apiCached("/api/bookings/" + b.id + "/reschedule", { method: "POST", headers: HJSON, body: JSON.stringify({ console_id: cid, date: date, time_slot: ts, duration_mins: dur, staff_name: psvStaffName() }) });
          haptic("medium"); showToast("Booking updated ✓", "success");
          editOpen.value = false;
          await afterMutation(b.id, { console_id: cid, date: date, timeSlot: ts, durationMins: dur });
        } catch (e) { showToast("Failed: " + e.message, "fail"); }
        finally { editSaving.value = false; }
      }

      async function runAction(a, b) {
        if (a.kind === "approve") return doApprove(b);
        if (a.kind === "checkin") return doCheckin(b);
        if (a.kind === "verify") return doVerify(b);
        if (a.kind === "redeem") return doRedeem(b);
        if (a.kind === "refund") return openRefund(b);
        if (a.kind === "proof") return showProof(b);
        if (a.kind === "reject") return openReason("reject", b);
        if (a.kind === "cancel") return openReason("cancel", b);
        if (a.kind === "reschedule") return openEdit(b);
        if (a.kind === "consoles") { haptic("light"); detailOpen.value = false; router.push("/consoles?bind=" + encodeURIComponent(b.id)); return; }
      }

      onMounted(async () => {
        window.addEventListener("psv:retry", load);
        await load();
        nextTick(scrollChipIntoView);
        const pid = pendingBooking.value;
        if (pid) { pendingBooking.value = null; await openById(pid); }
      });
      onUnmounted(() => { window.removeEventListener("psv:retry", load); resetProofImg(); });
      watch(pendingBooking, async (pid) => { if (pid) { pendingBooking.value = null; await openById(pid); } });
      watch(proofOpen, (open) => { if (!open) resetProofImg(); });

      return { chips: CHIPS, chip, chipHint, emptyText, chipLabel, refundCount, rows, loading, refreshing, busy, detail, detailOpen, newOpen,
        view, setView, onPickTimeline,
        reasonOpen, reasonMode, reasonPick, reasonNote, reasonList, proofOpen, proof, proofFull, loadProof, maybeProofFull,
        cancelRefund, cancelRefundMethod, cancelCanRefund, cancelRefundLabel,
        refundOpen, refundPick, refundMethods, confirmRefund, openRefund,
        editOpen, editTarget, editForm, editConsoles, editConsolePicker, editTimePicker, editTimeColumns, editChecking, editConflict, editSaving,
        openEdit, openApproveEdit, editApprove, openEditConsole, pickEditConsole, pickEditTime, scheduleConflictCheck, saveReschedule,
        bkStatus, depositText, depRef, endLabel, cardActions, detailActions, setChip, goNew, onSaved, load, openDetail, runAction, confirmReason, fmt12h };
    },
  };

  const BookingForm = {
    emits: ["saved"],
    components: { PageHeader },
    template: `
      <div style="padding:8px 14px 16px">
        <van-cell-group inset>
          <van-field v-model="form.customer_name" label="Guest" placeholder="Name" />
          <van-field :model-value="form.member_id || ''" label="Member" placeholder="Select member (optional)" is-link readonly @click="openMember" @clear="clearMember" clearable />
          <van-field v-model="form.console_id" label="Console" placeholder="Select console" is-link readonly @click="openConsole" />
          <van-field v-model="form.game_name" label="Game" placeholder="Select game" is-link readonly @click="openGame" />
          <van-field v-model="form.booking_date" label="Date (YYYY-MM-DD)" placeholder="2026-08-25" />
          <van-field :model-value="fmt12h(form.start_time)" label="Time" placeholder="Select time" is-link readonly @click="timePicker=true" />
          <van-field v-model.number="form.duration_mins" type="number" label="Duration (mins)" placeholder="60" />
        </van-cell-group>
        <van-cell-group inset style="margin-top:8px" title="Deposit">
          <van-cell center title="Deposit"><template #right-icon><van-switch v-model="form.add_deposit" size="22" /></template></van-cell>
          <template v-if="form.add_deposit">
            <van-field v-model.number="form.deposit_amount" type="number" label="Deposit Amount (Ks)" placeholder="0" />
            <van-field :model-value="fmtDepositMethod(form.deposit_method)" label="Payment Method" is-link readonly @click="depPicker=true" />
          </template>
        </van-cell-group>
        <van-cell-group inset style="margin-top:8px">
          <van-field v-model="form.notes" label="Notes" placeholder="(optional)" />
        </van-cell-group>
        <div style="padding:14px 16px">
          <van-button type="primary" block :loading="submitting" @click="submit">Book</van-button>
        </div>

        <van-popup v-model:show="consolePicker" position="bottom" round>
          <div style="max-height:60vh;overflow:auto;padding:12px 0 20px">
            <van-cell v-for="c in consoles" :key="c.console_id || c.id" :title="c.console_id || c.id" :label="'Status: ' + (c.status||'-')" @click="pickConsole(c)" />
          </div>
        </van-popup>
        <PSVPicker v-if="nativeMode" v-model:show="memberPicker" title="Select Member"
                   :items="memberPickItems" :model-value="form.member_id || ''" @confirm="pickMemberVal" />
        <van-popup v-else v-model:show="memberPicker" position="bottom" round>
          <div style="max-height:70vh;display:flex;flex-direction:column">
            <van-search v-model="memberQuery" placeholder="Search name / phone / ID" />
            <div style="overflow:auto;padding:4px 0 16px">
              <van-cell v-for="m in filteredMembers" :key="m.id" :title="m.name || m.id" :label="'ID ' + (m.id||'-') + ' · ' + (m.phone||'-')" @click="pickMember(m)" />
              <van-empty v-if="!filteredMembers.length" description="No members found" />
            </div>
          </div>
        </van-popup>
        <van-popup v-model:show="depPicker" position="bottom" round>
          <van-picker :columns="depColumns" @confirm="pickDep" @cancel="depPicker=false" />
        </van-popup>
        <PSVPicker v-if="nativeMode" v-model:show="gamePicker" title="Select Game"
                   :items="gamePickItems" :model-value="form.game_name || ''" @confirm="pickGameVal" />
        <van-popup v-else v-model:show="gamePicker" position="bottom" round>
          <van-picker :columns="gameColumns" title="Select Game" @confirm="pickGame" @cancel="gamePicker=false" />
        </van-popup>
        <van-popup v-model:show="timePicker" position="bottom" round>
          <van-picker :columns="timeColumns" title="Select Time" @confirm="pickTime" @cancel="timePicker=false" />
        </van-popup>
      </div>
    `,
    setup(_, { emit }) {
      const DEP_METHODS = ["mmqr_wave", "cash"];
      const form = reactive({ customer_name: "", member_id: "", console_id: "", game_name: "", booking_date: PSV.todayMMT(), start_time: "", duration_mins: 60, add_deposit: false, deposit_amount: 0, deposit_method: "mmqr_wave", notes: "" });
      const consoles = ref([]);
      const consolePicker = ref(false);
      const depPicker = ref(false);
      const gamePicker = ref(false);
      const timePicker = ref(false);
      const memberPicker = ref(false);
      const members = ref([]);
      const memberQuery = ref("");
      const submitting = ref(false);
      const gamesList = ref([]);
      const depColumns = DEP_METHODS.map((p) => ({ text: fmtDepositMethod(p), value: p }));
      function fmtDepositMethod(m) { if (!m) return ""; const s = String(m); return s === "aya_pay" ? "AYA PAY" : s === "mmqr_cb" ? "MMQR - CB" : s === "mmqr_wave" ? "MMQR-Wave" : s === "cash" ? "Cash" : s.toUpperCase(); }
      const gameColumns = computed(() => gamesList.value.map((g) => ({ text: g.game_title || g.title || g.name, value: g.game_title || g.title || g.name })));
      // WAVE 5b — premium picker item lists (same members/games arrays; markup only).
      const memberPickItems = computed(() => members.value.map((m) => ({
        value: m.id || m.member_id,
        label: m.name || m.id,
        sub: "ID " + (m.id || "-") + (m.phone ? " · " + m.phone : ""),
        meta: (m.wallet_balance != null || m.liability_mins != null) ? ("⏱ " + fKs(m.wallet_balance != null ? m.wallet_balance : (m.liability_mins != null ? m.liability_mins : 0)) + " min") : "",
        avatar: String(m.name || m.id || "?").trim().slice(0, 2).toUpperCase(),
      })));
      const gamePickItems = computed(() => gamesList.value.map((g) => ({
        value: g.game_title || g.title || g.name,
        label: g.game_title || g.title || g.name,
        sub: [g.genre, g.solo_multi].filter(Boolean).join(" · "),
        meta: g.final_status || "",
        icon: "🎮",
      })));
      const TIME_HOURS = ["1","2","3","4","5","6","7","8","9","10","11","12"];
      const TIME_MINS = ["00","05","10","15","20","25","30","35","40","45","50","55"];
      const timeColumns = [
        TIME_HOURS.map((h) => ({ text: h, value: h })),
        TIME_MINS.map((m) => ({ text: m, value: m })),
        ["AM", "PM"].map((x) => ({ text: x, value: x })),
      ];
      const filteredMembers = computed(() => {
        const q = (memberQuery.value || "").trim().toLowerCase();
        if (!q) return members.value;
        return members.value.filter((m) => ((m.name || "") + " " + (m.id || "") + " " + (m.phone || "")).toLowerCase().includes(q));
      });
      async function loadMembers() {
        if (members.value.length) return;
        try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_members?limit=300")); members.value = (d && d.members) || []; } catch (_e) { members.value = []; }
      }
      function openMember() { if (!members.value.length) loadMembers(); memberPicker.value = true; haptic("light"); }
      function pickMember(m) { form.member_id = m.id || m.member_id; if (!form.customer_name && m.name) form.customer_name = m.name; memberPicker.value = false; }
      function pickMemberVal(val) {
        const it = memberPickItems.value.find((x) => String(x.value) === String(val));
        form.member_id = String(val == null ? "" : val);
        if (!form.customer_name && it) form.customer_name = it.label;
        memberPicker.value = false;
      }
      function pickGameVal(val) { form.game_name = String(val == null ? "" : val); gamePicker.value = false; }
      function clearMember() { form.member_id = ""; }
      async function loadConsoles() {
        try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_console_status")); consoles.value = (d && d.consoles) || []; } catch (_e) {}
      }
      onMounted(loadConsoles);
      function openConsole() { if (!consoles.value.length) loadConsoles(); consolePicker.value = true; haptic("light"); }
      function pickConsole(c) { form.console_id = c.console_id || c.id; consolePicker.value = false; }
      function pickDep({ selectedOptions }) { form.deposit_method = selectedOptions[0].value; depPicker.value = false; }
      async function loadGames() {
        if (gamesList.value.length) return;
        try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_games", {}, 300000)); gamesList.value = Array.isArray(d) ? d : (d && d.games) || []; } catch (_e) { gamesList.value = []; }
      }
      function openGame() { if (!gamesList.value.length) loadGames(); gamePicker.value = true; haptic("light"); }
      function pickGame({ selectedOptions }) { form.game_name = selectedOptions[0].value; gamePicker.value = false; }
      function pickTime({ selectedOptions }) {
        const h12 = parseInt(selectedOptions[0].value, 10);
        const mm = selectedOptions[1].value;
        const mer = selectedOptions[2].value;
        let hh = h12 % 12;
        if (mer === "PM") hh += 12;
        form.start_time = String(hh).padStart(2, "0") + ":" + mm;
        timePicker.value = false;
      }
      async function submit() {
        submitting.value = true; haptic("medium");
        try {
          if (form.add_deposit && !form.deposit_method) { showToast("Please select a payment method", "warning"); return; }
          if (form.add_deposit && (!form.deposit_amount || Number(form.deposit_amount) <= 0)) { showToast("Please enter a valid deposit amount", "warning"); return; }
          const body = { customer_name: form.customer_name, member_id: form.member_id, console_id: form.console_id, game_name: form.game_name, booking_date: form.booking_date, start_time: form.start_time, duration_mins: form.duration_mins, notes: form.notes };
          if (form.add_deposit) { body.add_deposit = true; body.deposit_amount = form.deposit_amount; body.deposit_method = form.deposit_method; }
          const res = PSV.unwrap(await PSV.apiCached("/api/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
          // 2026-11-30 (Osmo): staff take the deposit in person, so verify it
          // immediately — otherwise every such booking needed a manual verify.
          if (form.add_deposit && res && res.booking_id) {
            try {
              await PSV.api("/api/bookings/" + encodeURIComponent(res.booking_id) + "/deposit/verify", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ verified_by: psvStaffName(), deposit_amount: Number(form.deposit_amount) })
              });
            } catch (_e) { /* booking is saved; verify can be retried in the dashboard */ }
          }
          showToast("Booking saved ✓" + (res && res.booking_id ? " BK#" + res.booking_id : ""), "success");
          form.customer_name = ""; form.member_id = ""; form.console_id = ""; form.game_name = ""; form.start_time = ""; form.duration_mins = 60; form.add_deposit = false; form.deposit_amount = 0; form.notes = "";
          emit("saved");
        } catch (e) { showToast("Error: " + e.message, "fail"); }
        finally { submitting.value = false; }
      }
      return { form, consoles, consolePicker, depPicker, gamePicker, timePicker, memberPicker, members, memberQuery, filteredMembers, memberPickItems, gamePickItems, pickMemberVal, pickGameVal, nativeMode: NATIVE, submitting, depColumns, gameColumns, timeColumns, fmt12h, fmtDepositMethod, openConsole, pickConsole, openMember, pickMember, clearMember, pickDep, openGame, pickGame, pickTime, submit };
    },
  };

  // ── VIEW: More — category-organized staff menu (WAVE 1) ──
  // App mode: English-only, category sections, roadmap items greyed "Soon".
  // Telegram mode: unchanged legacy grid (MORE_ITEMS) — no visual regression.
  const MORE_ITEMS = [
    { path: "/recipes", icon: "🍳", label: "Recipe & Cost", adminOnly: true },
    { path: "/consoles", icon: "🕹️", label: "Consoles" },
    { path: "/food-orders", icon: "🍔", label: "Session Food Order" },
    { path: "/inventory", icon: "📦", label: "Inventory" },
    { path: "/reports", icon: "📊", label: "Reports" },
    { path: "/attendance", icon: "🕐", label: "Attendance" },
    { path: "/opex", icon: "💸", label: "OPEX" },
    { path: "/staff", icon: "👥", label: "Staff" },
    { path: "/games", icon: "🎮", label: "Games" },
    { path: "/food", icon: "🍜", label: "Food" },
    { path: "/promotions", icon: "🎁", label: "Promo" },
    { path: "/salary", icon: "💰", label: "Salary" },
    { path: "/transfer-history", icon: "🧾", label: "Transfer history" },
    { path: "/reconciliation", icon: "🔁", label: "Reconciliation" },
    { path: "/notifications", icon: "🔔", label: "Alerts" },
  ];
  const MENU_GROUPS = [
    { id: "kitchen", emoji: "🍳", en: "Kitchen", tone: "gold", items: [
      { en: "Recipe & cost", sub: "Add dishes, ingredients & costing", icon: "🍳", path: "/recipes", adminOnly: true },
    ] },
    { id: "sales", emoji: "🎮", en: "Sales", tone: "gold", items: [
      { en: "New walk-in sale", sub: "Open the sale form", icon: "🛒", path: "/sales" },
      { en: "End-of-session sale", sub: "Check out a console session", icon: "🎫", path: "/sales" },
      { en: "Session food order", sub: "Food & drinks for an active session", icon: "🍔", path: "/food-orders" },
      { en: "Food menu list", sub: "Browse the food menu", icon: "🍜", path: "/food" },
      { en: "Discount / Promo", sub: "View active promotions", icon: "🏷️", path: "/promotions" },
      { en: "Coupon", sub: "Validate & redeem a coupon", icon: "🎟️", path: "/sales" },
      { en: "Draft vouchers", sub: "Saved sales waiting for settlement", icon: "💾", path: "/drafts" },
    ] },
    { id: "booking", emoji: "📅", en: "Bookings", tone: "warn", items: [
      { en: "Today's bookings", sub: "All bookings for today", icon: "📋", path: "/bookings" },
      { en: "Approve or reject", sub: "Process pending bookings", icon: "✅", path: "/bookings" },
      { en: "Check-in", sub: "Mark customer as arrived", icon: "🎟️", path: "/bookings" },
      { en: "Cancel a booking", sub: "Cancel with a reason", icon: "⛔", path: "/bookings" },
      { en: "Verify deposit", sub: "Confirm a deposit payment", icon: "💰", path: "/bookings" },
      { en: "Reminders", sub: "Booking reminders", icon: "🔔", path: "/notifications" },
    ] },
    { id: "sessions", emoji: "🖥", en: "Sessions & consoles", tone: "indigo", items: [
      { en: "Booking timeline", sub: "Consoles × time, day view", icon: "🕒", path: "/timeline" },
      { en: "Live sessions", sub: "Consoles in use", icon: "🖥", path: "/consoles" },
      { en: "Extend session", sub: "Add more minutes", icon: "⏱", path: "/consoles" },
      { en: "End session", sub: "Close a session", icon: "⏹", path: "/consoles" },
      { en: "Game library", sub: "Installed games", icon: "🎮", path: "/games" },
      { en: "Move session", sub: "Move a session to another console", icon: "🔀", path: "/sessions" },
      { en: "Swap sessions", sub: "Swap two sessions", icon: "🔁", path: "/sessions" },
    ] },
    { id: "member", emoji: "👥", en: "Members", tone: "teal", items: [
      { en: "Find a member", sub: "Search members", icon: "🔍", path: "/members" },
      { en: "Register new member", sub: "Create a member", icon: "➕", path: "/members/register" },
      { en: "Wallet top-up", sub: "Add credit / minutes", icon: "💳", path: "/deposit" },
      { en: "Gift / Free card", sub: "Issue free minutes (owner PIN)", icon: "🎁", path: "/gift-card" },
      { en: "Rank / Bonus", sub: "Rank & bonus table", icon: "🏅", path: "/rank-bonus" },
      { en: "Call member", sub: "Call a member", icon: "📞", tag: "Soon" },
    ] },
    { id: "inventory", emoji: "📦", en: "Inventory", tone: "gold", items: [
      { en: "Stock-in", sub: "Receive stock", icon: "📥", path: "/inventory" },
      { en: "Stock-out", sub: "Manual stock-out", icon: "📤", path: "/stock-out" },
      { en: "Low-stock alerts", sub: "Items running low", icon: "⚠️", path: "/stock-alerts" },
      { en: "Stock check", sub: "Reconcile stock", icon: "🧮", path: "/stock-check" },
      { en: "Recipe & cost", sub: "Dish costing & margin", icon: "🍳", path: "/recipes", adminOnly: true },
    ] },
    { id: "print", emoji: "🖨", en: "Printing", tone: "indigo", items: [
      { en: "Print voucher", sub: "Print a sale voucher", icon: "🧾", path: "/print" },
      { en: "Test print", sub: "Send a test page", icon: "🖨", path: "/print" },
      { en: "Top-up receipt", sub: "Print a top-up receipt", icon: "📃", path: "/deposit" },
    ] },
    { id: "report", emoji: "📊", en: "Reports", tone: "teal", items: [
      { en: "Today's summary", sub: "Daily totals", icon: "📊", path: "/reports" },
      { en: "Deposit reconciliation", sub: "Unredeemed deposits after session", icon: "🔁", path: "/reconciliation" },
      { en: "Operating expenses (OPEX)", sub: "Owner / admin managed", icon: "💸", path: "/opex", tag: "Owner only", ownerOnly: true },
      { en: "Account balance", sub: "Cash position (read-only)", icon: "🏦", path: "/balances" },
    ] },
    { id: "accounts", emoji: "🏦", en: "Accounts", tone: "gold", items: [
      { en: "Transfer", sub: "Move money between accounts", icon: "🔄", path: "/transfer" },
      { en: "Transfer history", sub: "Recent account transfers", icon: "🧾", path: "/transfer-history" },
      { en: "Daily Balance", sub: "Open / close daily balances", icon: "🌗", path: "/daily-balance" },
    ] },
    { id: "me", emoji: "🕒", en: "Me & staff", tone: "dim", items: [
      { en: "Attendance in / out", sub: "Shift check-in", icon: "🕐", path: "/attendance" },
      { en: "Salary advance", sub: "Owner / admin managed", icon: "💰", path: "/salary", tag: "Owner only", ownerOnly: true },
      { en: "Staff list", sub: "View staff", icon: "👥", path: "/staff" },
      { en: "Notifications", sub: "Alerts & reminders", icon: "🔔", path: "/notifications" },
      { en: "Settings & profile", sub: "Account settings", icon: "⚙️", path: "/me" },
      { en: "Sign out", sub: "Log out of the app", icon: "🚪", action: "logout" },
    ] },
  ];

  const MoreMenu = {
    template: `
      <div class="psv-pad psv-menu-body">
        <div style="text-align:center;color:var(--pv-muted);font-size:11px;padding:6px 0 2px">{{ buildInfo }}</div>
        <div class="psv-card psv-profile">
          <div class="psv-avatar psv-avatar--lg">{{ initials }}</div>
          <div class="psv-list-row__main">
            <div class="psv-profile__name">{{ staff.name || 'Staff' }}</div>
            <span class="psv-account-role">{{ staff.role || 'staff' }}</span>
          </div>
        </div>
        <div v-for="g in groups" :key="g.id" class="psv-menu-group" :class="'psv-tone-' + g.tone"
             v-show="g.items && g.items.length">
          <div class="psv-menu-head">
            <span class="psv-menu-head__ico">{{ g.emoji }}</span>
            <span class="psv-menu-head__my">{{ g.en }}</span>
          </div>
          <div class="psv-menu-grid">
            <div v-for="it in g.items" :key="it.en" class="psv-menu-tile"
                 v-show="!(it.adminOnly && !isAdmin)"
                 :class="{ 'is-soon': effTag(it) }" @click="tap(it)">
              <span class="psv-menu-tile__ico">{{ it.icon }}</span>
              <span class="psv-menu-tile__t">{{ it.en }}</span>
              <span v-if="badge(it)" class="psv-menu-tile__badge">{{ badge(it) > 99 ? '99+' : badge(it) }}</span>
              <span v-else-if="effTag(it) === 'Owner only'" class="psv-menu-tile__lock">🔒</span>
            </div>
          </div>
        </div>
        <div style="height:18px"></div>
        <button class="psv-btn psv-btn--danger psv-btn--block" style="margin-top:6px" @click="logout">🚪 Log out</button>
        <div class="psv-foot">PS VIBE Staff</div>
      </div>
    `,
    setup() {
      const staff = PSV.getStaff() || {};
      const initials = String(staff.name || "?").trim().slice(0, 2).toUpperCase();
      // Admin/owner (role==='admin') sees owner-only rows without the lock badge.
      const isAdmin = computed(() => String(staff.role || "").toLowerCase() === "admin");
      function ownerBadge(it) { return !!(it && it.ownerOnly && !isAdmin.value); }
      // WAVE 3: live low-stock count drives the badge on the "Low-stock alerts" row.
      const lowStock = ref(0);
      async function loadBadges() {
        try {
          const arr = PSV.unwrap(await PSV.apiCached("/api/dashboard/inventory/alerts"));
          lowStock.value = Array.isArray(arr) ? arr.length : Number((arr && arr.total) || 0);
        } catch (_e) { lowStock.value = 0; }
      }
      onMounted(loadBadges);
      function badge(it) { return (it.path === "/stock-alerts" && lowStock.value > 0) ? lowStock.value : 0; }
      // Fail-open role check: only a role that is explicitly a shop-staff role blocks the row.
      // (api.js falls back to role "staff" when the login payload has no role, which must NOT
      // hide owner features from the real admin — the API 403 remains the real gate.)
      // Owner 2026-09-20 17:03: an admin IS an owner, so the "Owner only" chip/lock must not be
      // shown to admin accounts — only to an explicitly staff-ish role.
      const effTag = (it) => {
        if (!it || !it.tag) return "";
        if (it.tag === "Owner only" && !isStaffRole.value) return "";
        return it.tag;
      };
      const isStaffRole = computed(() => {
        const r = String((staff && staff.role) || "").trim().toLowerCase();
        return ["staff", "cashier", "manager", "viewer", "operator"].indexOf(r) >= 0;
      });
      function tap(it) {
        haptic("light");
        if (it.action === "logout") { logout(); return; }
        if (it.adminOnly && !isAdmin.value) {
          showToast("🔒 " + (it.en || "Admin only") + " — admin only", "text");
          return;
        }
        // Owner 2026-09-20 16:50 ("Staff role မှာ salary advance ကို ပိတ်ထားပါ", admin = owner):
        // owner-only rows must be blocked BEFORE the path branch, otherwise the guard never
        // runs (staff used to land on the Salary screen).
        if (it.tag === "Owner only" && isStaffRole.value) {
          showToast("🔒 " + (it.en || "Owner only") + " — owner only, ask an admin", "text");
          return;
        }
        if (it.path) { router.push(it.path); return; }
        if (it.tag) { showToast("⏳ " + it.en + " — coming soon", "text"); return; }
      }
      function logout() { haptic("medium"); PSV.logout(); showToast("Signed out", "success"); }
      const buildInfo = computed(() => {
        const r = String((staff && staff.role) || "-") || "-";
        return "PS VIBE · build " + (PSV.appBuild || "?") + " · role: " + r;
      });
      // Pre-filter groups by role (owner 2026-09-28): drop admin-only tiles for
      // non-admins AND drop any group that ends up empty, so a staff/非-admin never
      // sees an empty "Kitchen" group heading with nothing under it.
      const groups = computed(() => MENU_GROUPS
        .map((g) => ({ ...g, items: g.items.filter((it) => !(it.adminOnly && !isAdmin.value)) }))
        .filter((g) => g.items && g.items.length));
      return { groups, staff, initials, tap, logout, badge, lowStock, isAdmin, ownerBadge, effTag, buildInfo };
    },
  };

  const More = {
    components: { PageHeader, MoreMenu },
    template: `
      <div class="pv-page psv-menu">
        <PageHeader :title="nativeMode ? 'Menu' : 'More'" />
        <MoreMenu v-if="nativeMode" />
        <div v-else class="pv-more">
          <div class="pv-action" v-for="it in items" :key="it.path" @click="go(it.path)">
            <div class="pv-action__icon">{{ it.icon }}</div>
            <div class="pv-action__label">{{ it.label }}</div>
          </div>
        </div>
      </div>
    `,
    setup() {
      function go(p) { haptic("light"); router.push(p); }
      // Role gate for admin-only entries. Read reactively AND fall back to /auth/me:
      // a device that logged in before roles were stored can carry a stale/blank role,
      // which used to hide admin-only entries even for real admins (owner 2026-09-28).
      const roleRef = ref(String((PSV.getStaff() || {}).role || ""));
      const isAdmin = computed(() => String(roleRef.value || "").toLowerCase() === "admin");
      (async () => {
        try {
          const me = PSV.unwrap(await PSV.api("/auth/me")) || {};
          if (me && me.role) roleRef.value = me.role;
        } catch (_e) { /* keep the stored role */ }
      })();
      const items = computed(() => MORE_ITEMS.filter((it) => !it.adminOnly || isAdmin.value));
      return { items, go, nativeMode: NATIVE };
    },
  };

  // ── VIEW: Reconciliation — daily deposit/session reconcile (owner 2026-09-26) ──
  const Reconciliation = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Reconciliation" back="/more" />
        <van-pull-refresh v-model="refreshing" @refresh="load">
          <van-skeleton title :row="3" v-if="loading" style="margin:12px" />
          <template v-else>
            <van-empty v-if="!items.length" description="✅ Nothing outstanding" />
            <template v-else>
              <div class="pv-section-title" style="padding:12px 16px 2px">{{ items.length }} items · {{ fKs(total) }} Ks</div>
              <van-cell-group inset style="margin-top:8px">
                <van-cell v-for="it in items" :key="it.booking_id" :title="'BK#' + it.booking_id + ' · ' + (it.console_id || '-')">
                  <template #label>
                    <div>{{ it.customer_name || '—' }} · <span class="pv-amount">{{ fKs(it.deposit_amount) }} Ks</span> <span style="color:var(--pv-muted)">({{ methodLabel(it.deposit_method) }})</span></div>
                    <div style="color:var(--pv-muted);font-size:12px">{{ it.deposit_status }} · end {{ fmtEnd(it.session_end) }} · {{ ageLabel(it.age_hours) }}</div>
                  </template>
                  <template #value>
                    <van-button size="small" type="primary" plain :loading="busy === it.booking_id" @click.stop="onDeduct(it)">Deduct</van-button>
                  </template>
                </van-cell>
              </van-cell-group>
              <div class="psv-note" style="margin:8px 16px">Unredeemed deposits for ended sessions. Deduct applies the deposit to the matching voucher once.</div>
            </template>
          </template>
        </van-pull-refresh>
      </div>
    `,
    setup() {
      const items = ref([]);
      const total = ref(0);
      const loading = ref(true);
      const refreshing = ref(false);
      const busy = ref(null);
      const DEP_LABELS = { kpay: "KPay", wavepay: "WavePay", aya_pay: "AYA Pay", mmqr_cb: "MMQR - CB", cash: "Cash" };
      function methodLabel(m) { return DEP_LABELS[String(m || "").toLowerCase()] || (m || "-"); }
      function fmtEnd(ts) {
        if (!ts) return "-";
        const s = String(ts);
        const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
        if (!m) return s.slice(0, 16);
        return m[2] + "/" + m[3] + " " + m[4] + ":" + m[5];
      }
      function ageLabel(h) {
        if (h == null || isNaN(h)) return "—";
        if (h < 1) return "<1h";
        if (h < 24) return Math.round(h) + "h";
        return Math.floor(h / 24) + "d " + Math.round(h % 24) + "h";
      }
      async function load() {
        loading.value = true;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/reconciliation/deposits", {}, 10000));
          items.value = (d && d.items) || [];
          total.value = Number((d && d.total) || 0) || 0;
        } catch (e) { showToast("Load failed: " + e.message, "fail"); items.value = []; total.value = 0; }
        finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(load);
      async function onDeduct(it) {
        const amt = fKs(it.deposit_amount);
        const okc = await confirmBox("Deduct deposit?", "Deposit " + amt + " Ks ကို BK#" + it.booking_id + " ရဲ့ voucher မှာ နှုတ်မလား?", "Deduct", "Cancel");
        if (!okc) return;
        busy.value = it.booking_id; haptic("medium");
        try {
          asOk(await PSV.api("/api/reconciliation/deposits/" + encodeURIComponent(it.booking_id) + "/deduct", { method: "POST", headers: HJSON, body: JSON.stringify({}) }));
          showToast("Deducted " + amt + " Ks ✓", "success");
          load();
        } catch (e) {
          showToast(String(e.message || "Deduct failed"), "fail");
        } finally { busy.value = null; }
      }
      return { items, total, loading, refreshing, busy, fKs, methodLabel, fmtEnd, ageLabel, onDeduct, load };
    },
  };

  // ── VIEW: Consoles ──────────────────────────────────────
  const Consoles = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Consoles" back="/more" />
        <van-pull-refresh v-model="refreshing" @refresh="load">
          <van-skeleton title :row="3" v-if="loading" style="margin:12px" />
          <van-empty v-else-if="!list.length" description="No consoles" />
          <van-cell-group v-else inset style="margin-top:8px">
            <van-cell v-for="c in list" :key="c.console_id || c.id" :title="c.console_id || c.id" is-link @click="openActions(c)">
              <template #label>
                <span class="pv-dot" :class="'pv-dot--' + dotClass(c.status)"></span>{{ c.status || '-' }}
                <span v-if="c.current_game" style="margin-left:8px;color:var(--pv-muted)">{{ c.current_game }}</span>
                <div v-if="!isActive(c) && c.elapsed_mins != null" style="margin-top:2px;color:var(--pv-muted);font-size:12px">Played {{ fmtHM(c.elapsed_mins) }}</div>
                <div v-if="isActive(c)" style="margin-top:2px;color:var(--pv-muted);font-size:12px">
                  {{ c.current_member || c.customer_name || '-' }} · {{ c.start_time ? fmt12h(c.start_time) : fmtTime(c.start_time_dt) }}<template v-if="isActive(c)"> → {{ (Number(c.planned_duration_mins || c.duration_mins) > 0 && c.plan_end) ? fmt12h(c.plan_end) : '∞' }}</template><template v-if="c.elapsed_mins != null"> · Played {{ fmtHM(c.elapsed_mins) }}</template><template v-if="Number(c.ctrl_qty) > 0"> · 🎮 +{{ c.ctrl_qty }} ctrl<template v-if="Number(c.ctrl_amount) > 0"> · {{ fKs(c.ctrl_amount) }} Ks</template></template>
                </div>
              </template>
              <template #value>
                <van-tag v-if="c.current_member || c.customer_name" :type="isActive(c) ? 'primary' : 'default'">{{ c.current_member || c.customer_name }}</van-tag>
              </template>
            </van-cell>
          </van-cell-group>
        </van-pull-refresh>

        <van-action-sheet v-model:show="sheetShow" :actions="sheetActions" cancel-text="Cancel" @select="onAction" />

        <van-dialog v-model:show="startShow" title="Start Session" show-cancel-button @confirm="submitStart" :before-close="noop" :confirm-button-text="startConfirmLabel">
          <div style="padding:14px 16px 6px">
            <div v-if="startBind.bookings.length" class="psv-bind">
              <div class="psv-bind__head">🧩 {{ startBind.bookings.length > 1 ? startBind.bookings.length + ' bookings for this console — pick one' : 'Booking found for this console' }}</div>
              <div v-for="b in startBind.bookings" :key="b.id" class="psv-bind__row" :class="{ 'psv-bind__row--sel': startBind.selId === b.id }" @click="selectBind(b)">
                <span class="psv-bind__radio">{{ startBind.selId === b.id ? '◉' : '○' }}</span>
                <div class="psv-bind__main">
                  <div class="psv-bind__title">BK#{{ b.id }} · {{ b.member_id || b.customer_name || 'Guest' }}</div>
                  <div class="psv-bind__meta"><template v-if="b.game_name">{{ b.game_name }}</template><template v-if="b.start_time"> · {{ fmtTime(b.start_time) }}</template><template v-if="b.duration_mins"> · {{ b.duration_mins }}m</template></div>
                </div>
                <span class="psv-bind__badge" :class="isCheckedIn(b) ? 'psv-bind__badge--ok' : 'psv-bind__badge--warn'">{{ bindStatusLabel(b) }}</span>
              </div>
            </div>
            <van-field :model-value="startForm.member_name || 'Select member…'" label="Member Name" readonly is-link @click="startMemberPicker = true" />
            <van-field v-model.number="startForm.duration_mins" type="number" label="Minutes" placeholder="60" />
            <div style="padding:2px 16px 8px;display:flex;gap:6px;flex-wrap:wrap">
              <span v-for="d in startDurPresets" :key="d.v" class="psv-dchip" :class="{ 'psv-dchip--on': Number(startForm.duration_mins) === d.v }" @click="startForm.duration_mins = d.v">{{ d.l }}</span>
            </div>
            <div v-if="Number(startForm.duration_mins) === 0" style="padding:0 16px 8px;font-size:12px;color:#8a93a6">📌 စမှတ် = no timer — စတင်ချိန် ပဲ မှတ်၊ အချိန်စက် မလုပ် (ဆော့ပြီး end လုပ်ချိန်မှ တွက်)</div>
            <van-field :model-value="startForm.game_name || 'Select game…'" label="Game" readonly is-link @click="startGamePicker = true" />
          </div>
        </van-dialog>

        <PSVPicker v-if="nativeMode" v-model:show="startMemberPicker" title="Select Member"
                   :items="startMemberPickItems" :model-value="startMemberSel" @confirm="pickStartMemberVal" />
        <van-popup v-else v-model:show="startMemberPicker" position="bottom" round>
          <van-picker :columns="startMemberCols" title="Select Member" @confirm="pickStartMember" @cancel="startMemberPicker=false" />
        </van-popup>
        <PSVPicker v-if="nativeMode" v-model:show="startGamePicker" title="Select Game"
                   :items="startGamePickItems" :model-value="startForm.game_name || ''" @confirm="pickStartGameVal" />
        <van-popup v-else v-model:show="startGamePicker" position="bottom" round>
          <van-picker :columns="startGameCols" title="Select Game" @confirm="pickStartGame" @cancel="startGamePicker=false" />
        </van-popup>

        <van-dialog v-model:show="endDlg.show" :title="endDlg.title" show-cancel-button @confirm="doEndSession">
          <div style="padding:16px">This will end the session and free the console.</div>
        </van-dialog>

        <van-dialog v-model:show="extendDlg.show" title="Extend Session" show-cancel-button @confirm="doExtend">
          <div style="padding:14px 16px 6px">
            <van-field v-model.number="extendDlg.extra" type="number" label="Extra Minutes" placeholder="60" />
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 4px">
              <van-button v-for="n in [15, 30, 60, 120]" :key="n" size="small" :type="extendDlg.extra === n ? 'primary' : 'default'" @click="extendDlg.extra = n">{{ n }}m</van-button>
            </div>
          </div>
        </van-dialog>

        <!-- 🍔 Session Food Order popup (charged at session end voucher) -->
        <van-popup v-model:show="foodShow" position="bottom" round style="max-height:80vh">
          <div style="max-height:80vh;overflow:auto;padding:12px 0 20px">
            <div style="padding:0 16px 8px;font-weight:600">🍔 Food Order — {{ foodConsole ? (foodConsole.console_id || foodConsole.id) : '' }} <span style="color:var(--pv-muted);font-weight:400;font-size:12px">(charged at session end)</span></div>
            <div v-if="foodNote" style="padding:0 16px 8px;color:var(--pv-muted);font-size:12px">{{ foodNote }}</div>
            <van-cell-group v-for="(grp, gi) in sessionFoodGroups" :key="gi" inset :title="grp.cat" style="margin-top:8px">
              <van-cell v-for="it in grp.items" :key="it.name" center>
                <template #title>
                  <span>{{ it.name }}</span>
                  <span style="color:var(--pv-muted);margin-left:8px">{{ fKs(it.price) }} Ks</span>
                </template>
                <template #right-icon>
                  <van-stepper :model-value="sQty(it.name)" min="0" integer @change="(v)=>sSetQty(it, v)" />
                </template>
              </van-cell>
            </van-cell-group>
            <van-empty v-if="!sessionFoodGroups.length" description="No food items" />
            <div v-if="foodSel.length" style="padding:10px 16px 0;display:flex;align-items:center;gap:8px">
              <span style="font-weight:600">🛒 Adding ({{ foodSel.length }})</span>
              <span style="color:var(--pv-muted);font-size:12px;flex:1">Pick quantities then tap Save — existing items are kept and these are added</span>
              <span style="font-weight:700;color:var(--pv-primary)">{{ fKs(foodSel.reduce((s,x)=>s+(Number(x.qty)||0)*(Number(x.price)||0),0)) }} Ks</span>
            </div>
            <div style="padding:14px 16px;display:flex;gap:8px">
              <van-button block plain @click="foodShow=false">Cancel</van-button>
              <van-button block type="primary" :loading="foodSaving" :disabled="!foodSel.length" @click="saveSessionFood">{{ foodSel.length ? ('Add ' + foodSel.length + ' item(s)') : 'Select items to add' }}</van-button>
            </div>
          </div>
        </van-popup>

        <!-- 🔀 Move / 🔁 Swap session -->
        <van-popup v-model:show="xsess.show" position="bottom" round style="max-height:70vh">
          <div style="max-height:70vh;overflow:auto;padding:12px 0 20px">
            <div class="psv-sheet-title" style="padding:0 16px">{{ xsess.mode === 'move' ? '🔀 Move session to console' : '🔁 Swap with session' }}</div>
            <van-empty v-if="!xsess.options.length" :description="xsess.mode === 'move' ? 'No other consoles' : 'No other active sessions'" />
            <div v-for="o in xsess.options" :key="o.console_id || o.id" class="psv-list-row" style="padding:12px 16px" @click="xsess.mode === 'move' ? doMove(o) : doSwap(o)">
              <div class="psv-list-row__main">
                <div class="psv-list-row__title">{{ o.console_id || o.id }}</div>
                <div class="psv-list-row__sub">{{ o.status || '-' }}<template v-if="o.current_member || o.customer_name"> · {{ o.current_member || o.customer_name }}</template></div>
              </div>
              <van-icon name="arrow" />
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      const list = ref([]);
      const loading = ref(true);
      const refreshing = ref(false);
      const sheetShow = ref(false);
      const sheetActions = ref([]);
      const activeConsole = ref(null);
      const startShow = ref(false);
      const startForm = reactive({ member_id: "", member_name: "", duration_mins: 60, game_name: "", linked_booking_id: null });
      // "စမှတ်" = start marker only / no timer (duration 0 = API No Timer mode) — owner ask 2026-09-20
      const startDurPresets = [{ v: 30, l: "30m" }, { v: 60, l: "60m" }, { v: 90, l: "90m" }, { v: 120, l: "120m" }, { v: 150, l: "150m" }, { v: 180, l: "180m" }, { v: 0, l: "📌 စမှတ် (no timer)" }];
      const startMemberPicker = ref(false);
      const startGamePicker = ref(false);
      const startMemberCols = ref([]);
      const startGameCols = ref([]);
      // WAVE 5b: raw lists feeding the premium picker sheets (same fetch, markup only).
      const startMembers = ref([]);
      const startGames = ref([]);
      const startMemberPickItems = computed(() => {
        const guest = { value: "Guest", label: "Guest (Walk-in)", sub: "No membership", icon: "🚶" };
        const arr = startMembers.value.map((m) => ({
          value: m.id || m.name,
          label: m.name || m.id,
          sub: "ID " + (m.id || "-") + (m.phone ? " · " + m.phone : ""),
          meta: (m.wallet_balance != null || m.liability_mins != null) ? ("⏱ " + fKs(m.wallet_balance != null ? m.wallet_balance : (m.liability_mins != null ? m.liability_mins : 0)) + " min") : "",
          avatar: String(m.name || m.id || "?").trim().slice(0, 2).toUpperCase(),
        }));
        return [guest].concat(arr);
      });
      const startGamePickItems = computed(() => startGames.value.filter((g) => g.game_title).map((g) => ({
        value: g.game_title,
        label: g.game_title,
        sub: [g.genre, g.solo_multi].filter(Boolean).join(" · "),
        meta: g.final_status || "",
        icon: "🎮",
      })));
      const startMemberSel = computed(() => (startForm.member_name === "Guest" ? "Guest" : (startForm.member_id || "")));
      // Bind candidates for the active console (today). `bookings` = every candidate
      // with its REAL status; `selId` = the staff-selected one.
      const startBind = reactive({ bookings: [], selId: null });
      // Deep-link stash: /consoles?bind=<id> → preselect that booking once loaded.
      const pendingBindId = ref(null);
      const endDlg = reactive({ show: false, title: "", booking_id: null, console_id: "", member_name: "", member_id: "", mins: 0 });
      const extendDlg = reactive({ show: false, console_id: "", extra: 60 });
      const noop = () => true;

      function dotClass(s) { return ({ Active: "active", Free: "free", Reserved: "reserved", Busy: "busy", Maintenance: "maintenance" })[s] || "idle"; }
      // A candidate is REALLY checked-in only when the API says so (session row or
      // booking status), never guessed client-side.
      function isCheckedIn(b) {
        if (!b) return false;
        return String(b.session_status || "").toLowerCase() === "checked_in" || String(b.status || "").toLowerCase() === "checked_in";
      }
      function bindStatusLabel(b) {
        if (isCheckedIn(b)) return "Checked-in";
        const s = String(b.status || "").toLowerCase();
        if (s === "pending_check_in" || s === "pending") return "Pending check-in";
        return "Confirmed — not checked in yet";
      }
      const startConfirmLabel = computed(() => {
        const noTimer = Number(startForm.duration_mins) === 0;
        const b = startBind.bookings.find((x) => x.id === startBind.selId);
        const base = !b ? "Start" : (isCheckedIn(b) ? "Start with this booking" : "Check in & start");
        return noTimer ? ("📌 စမှတ် · " + base) : base;
      });
      function isActive(c) { const s = String(c.status || "").toLowerCase(); return s === "active" || s === "checked_in"; }
      function fmtTime(v) {
        if (!v) return "--:--";
        const d = new Date(v);
        if (!isNaN(d.getTime())) { const hh = String(d.getHours()).padStart(2, "0"); const mm = String(d.getMinutes()).padStart(2, "0"); return fmt12h(hh + ":" + mm); }
        const m = String(v).match(/(\d{2}:\d{2})/);
        return m ? fmt12h(m[1]) : fmt12h(String(v).slice(0, 5));
      }

      async function load() {
        loading.value = true;
        try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_console_status")); list.value = (d && d.consoles) || []; }
        catch (e) { showToast("Load failed: " + e.message, "fail"); list.value = []; }
        finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(async () => {
        await load();
        const bindId = (router.query.value || {}).bind;
        if (bindId) await openBindFromQuery(bindId);
      });

      // Deep-link from Booking detail "Start session" → /consoles?bind=<id>:
      // resolve the booking's console, open its Start Session sheet and preselect it.
      async function openBindFromQuery(bindId) {
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/bookings/" + encodeURIComponent(bindId)));
          const bk = (d && d.booking) || null;
          if (!bk) { showToast("Booking #" + bindId + " not found", "fail"); return; }
          const cid = bk.console_id || "";
          const c = list.value.find((x) => (x.console_id || x.id) === cid);
          if (!c) { showToast("Console " + (cid || "?") + " not found", "warning"); return; }
          activeConsole.value = c;
          pendingBindId.value = bk.id;
          if (String(c.status || "").toLowerCase() === "free") {
            startForm.member_id = ""; startForm.member_name = ""; startForm.duration_mins = 60; startForm.game_name = ""; startForm.linked_booking_id = null;
            startBind.bookings = []; startBind.selId = null;
            startShow.value = true;
            loadStartOptions();
          } else {
            openActions(c);
          }
        } catch (e) { showToast("Bind failed: " + e.message, "fail"); }
      }

      function openActions(c) {
        activeConsole.value = c;
        const actions = [];
        const st = String(c.status || "").toLowerCase();
        const hasBooking = !!(c.booking_id);
        if (st === "free") {
          actions.push({ name: "▶ Start Session", value: "start", color: "#07c160" });
          actions.push({ name: "📅 Book", value: "book", color: "#1989fa" });
        } else if (st === "active" && hasBooking) {
          actions.push({ name: "🍔 Food Order", value: "food", color: "#ff976a" });
          actions.push({ name: "⏱ Extend Session", value: "extend", color: "#1989fa" });
          const _oc = Number(c.ctrl_qty || c.extra_ctrls) || 0;
          actions.push({ name: "🎮 Controller ငှား (+1)" + (_oc > 0 ? " · ငှားထား " + _oc : ""), value: "ctrl_rent", color: "#07c160" });
          actions.push({ name: "🎮 Controller ပြန်အပ် (−1)", value: "ctrl_return", color: "#ff976a", disabled: _oc <= 0 });
          actions.push({ name: "🔀 Move to console", value: "move", color: "#1989fa" });
          actions.push({ name: "🔁 Swap with session", value: "swap", color: "#1989fa" });
          actions.push({ name: "⏹ End Session", value: "end", color: "#ee0a24" });
        } else if (st === "active") {
          const _oc2 = Number(c.ctrl_qty || c.extra_ctrls) || 0;
          actions.push({ name: "🎮 Controller ငှား (+1)" + (_oc2 > 0 ? " · ငှားထား " + _oc2 : ""), value: "ctrl_rent", color: "#07c160" });
          actions.push({ name: "🎮 Controller ပြန်အပ် (−1)", value: "ctrl_return", color: "#ff976a", disabled: _oc2 <= 0 });
          actions.push({ name: "⏹ End Session", value: "end", color: "#ee0a24" });
        }
        if (!actions.length) {
          showToast("No actions available for this console", "info");
          return;
        }
        sheetActions.value = actions;
        sheetShow.value = true;
        haptic("light");
      }

      function onAction(action) {
        sheetShow.value = false;
        if (!action || !action.value) return;
        const c = activeConsole.value;
        if (action.value === "start") {
          startForm.member_id = ""; startForm.member_name = ""; startForm.duration_mins = 60; startForm.game_name = ""; startForm.linked_booking_id = null;
          startBind.value = { booking: null };
          startShow.value = true;
          loadStartOptions();
        } else if (action.value === "book") {
          router.push("/bookings");
        } else if (action.value === "extend") {
          extendDlg.console_id = c.console_id || c.id;
          extendDlg.extra = 60;
          extendDlg.show = true;
        } else if (action.value === "ctrl_rent" || action.value === "ctrl_return") {
          ctrlLedger(c, action.value === "ctrl_rent" ? "rent" : "return");
        } else if (action.value === "food") {
          openSessionFood(c);
        } else if (action.value === "move") {
          openMove(c);
        } else if (action.value === "swap") {
          openSwap(c);
        } else if (action.value === "end") {
          confirmEnd(c);
        }
      }

      // 🎮 Controller rental — rent/return straight from the session sheet.
      function ctrlLedger(c, mode) {
        const cid = c && (c.console_id || c.id);
        if (!cid) { showToast("Console မရပါ — refresh လုပ်ပါ", "fail"); return; }
        PSV.api("/api/consoles/" + encodeURIComponent(cid) + "/controllers/" + mode, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ qty: 1, staff_name: PSV.getStaff().name }),
        }).then(function (res) {
          const d = PSV.unwrap(res) || {};
          haptic("medium");
          if (mode === "return") showToast("ပြန်အပ် ✓ " + fKs(d.charged || 0) + " Ks", "success");
          else showToast("ငှားပြီး ✓ ငှားထား " + (d.open_qty || 0) + " လုံး", "success");
          try { load(); } catch (e) {}
        }).catch(function (e) { showToast((e && (e.message || e)) + "", "fail"); });
      }

      // 🔀 Move / 🔁 Swap (Wave 2 contract). The server enforces overlap guards and
      // returns a conflict message which we surface verbatim.
      const xsess = reactive({ show: false, mode: "move", src: null, options: [] });
      function openMove(c) {
        xsess.mode = "move"; xsess.src = c;
        const cid = c.console_id || c.id;
        xsess.options = list.value.filter((x) => (x.console_id || x.id) !== cid);
        xsess.show = true; haptic("light");
      }
      function openSwap(c) {
        xsess.mode = "swap"; xsess.src = c;
        xsess.options = list.value.filter((x) => x.booking_id && x.booking_id !== c.booking_id && String(x.status || "").toLowerCase() === "active");
        xsess.show = true; haptic("light");
      }
      async function doMove(target) {
        const c = xsess.src; if (!c || !target) return;
        const to = target.console_id || target.id;
        xsess.show = false; haptic("medium");
        try {
          await PSV.api("/api/sessions/move", { method: "POST", headers: HJSON, body: JSON.stringify({ booking_id: c.booking_id, to_console_id: to }) });
          showToast("Moved to " + to, "success"); load();
        } catch (e) { showToast(e.message || "Move failed", "fail"); }
      }
      async function doSwap(target) {
        const c = xsess.src; if (!c || !target) return;
        xsess.show = false; haptic("medium");
        try {
          await PSV.api("/api/sessions/swap", { method: "POST", headers: HJSON, body: JSON.stringify({ booking_id_1: c.booking_id, booking_id_2: target.booking_id }) });
          showToast("Sessions swapped", "success"); load();
        } catch (e) { showToast(e.message || "Swap failed", "fail"); }
      }

      // 🍔 Session Food Order (mirror sale bot cmd_session_food_order → food_cart by booking)
      const foodShow = ref(false);
      const foodMenu = ref({});
      const foodSel = ref([]);  // [{name, price, qty}]
      const foodSaving = ref(false);
      const foodConsole = ref(null);

      const foodNote = ref(""); // subtle note when existing items are already recorded
      async function openSessionFood(c) {
        foodConsole.value = c;
        foodSel.value = [];
        foodNote.value = "";
        foodShow.value = true;
        haptic("light");
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/fetch_food_menu", {}, 300000));
          foodMenu.value = d || {};
        } catch (e) { /* menu loads lazily; picker shows what it has */ }
        // 🍔 ADD-only flow: do NOT prefill existing items (staff might accidentally
        // zero/delete them). Just show a subtle count note so staff know items exist.
        const bid = c && c.booking_id;
        if (bid) {
          try {
            const ex = PSV.unwrap(await PSV.apiCached("/api/food-cart/booking/" + encodeURIComponent(bid)));
            const items = (ex && ex.items) || [];
            if (items && items.length) {
              foodNote.value = items.length + " items already ordered — pick more and tap Save to add";
            }
          } catch (ee) { /* existing count optional */ }
        }
      }
      const sessionFoodGroups = computed(() => {
        const m = foodMenu.value || {};
        if (Array.isArray(m)) return [{ cat: "", items: m.map((x) => ({ name: x.item_name || x.name, price: x.price })) }];
        const groups = [];
        for (const cat in m) {
          const v = m[cat];
          const items = [];
          if (v && typeof v === "object" && !Array.isArray(v)) {
            for (const nm in v) items.push({ name: nm, price: v[nm] });
          } else if (Array.isArray(v)) {
            v.forEach((x) => items.push({ name: (x && (x.item_name || x.name)) || x, price: x && x.price }));
          }
          if (items.length) groups.push({ cat, items });
        }
        return groups;
      });
      function sQty(name) { const l = foodSel.value.find((x) => x.name === name); return l ? l.qty : 0; }
      function sSetQty(it, qty) {
        qty = Number(qty) || 0;
        const i = foodSel.value.findIndex((x) => x.name === it.name);
        if (qty <= 0) { if (i >= 0) foodSel.value.splice(i, 1); }
        else if (i >= 0) foodSel.value[i].qty = qty;
        else foodSel.value.push({ name: it.name, price: it.price, qty });
      }
      async function saveSessionFood() {
        const c = foodConsole.value;
        const bid = c && c.booking_id;
        if (!bid) { foodShow.value = false; return; }
        foodSaving.value = true;
        try {
          if (!foodSel.value.length) {
            // nothing selected → just close (DO NOT clear existing cart)
            foodShow.value = false;
            return;
          }
          // 🔄 ADD mode — merge onto existing cart (existing rows preserved, new items added)
          const res = PSV.unwrap(await PSV.apiCached("/api/food-cart/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ booking_id: String(bid), mode: "add", items: foodSel.value.map((x) => ({ item_name: x.name, quantity: x.qty, unit_price: x.price })) }) }));
          const total = (res && res.total) || foodSel.value.reduce((s, x) => s + (Number(x.qty)||0) * (Number(x.price)||0), 0);
          showToast("Added " + foodSel.value.length + " item(s) = " + PSV.fmtKs(total) + " Ks — charged at session end", "success");
          foodShow.value = false;
          load();
        } catch (e) {
          showToast("Food save failed: " + e.message, "fail");
        } finally { foodSaving.value = false; }
      }

      function confirmEnd(c) {
        const name = c.console_id || c.id;
        endDlg.title = "End Session — " + name + "?";
        endDlg.booking_id = c.booking_id;
        endDlg.console_id = c.console_id || c.id;
        endDlg.member_name = c.current_member || c.customer_name || "Guest";
        // 🔒 carry the booking's REAL member id so the voucher prefill can match by ID
        // (never by name — a walk-in name collision would charge the wrong member card).
        endDlg.member_id = c.booking_member_id || c.member_id || "";
        // actual elapsed mins (live) preferred; fallback planned duration
        // 🎮 the controller ledger is keyed by the SESSION, so carry it through
        endDlg.session_id = c.session_id || null;
        // ⏱️ ACTUAL played minutes (owner 2026-10-25: "bal နှုတ်တာက actual min မဟုတ်ဘဲ
        // planned min ဖြစ်နေတယ်" — a 26-minute session was billed as the 60-minute
        // block). Compute from the console's real start time when elapsed is absent.
        let _m = Number(c.elapsed_mins);
        if (!(_m > 0) && c.start_time_dt) {
          const _st = new Date(String(c.start_time_dt).replace(" ", "T") + "+06:30");
          if (!isNaN(_st.getTime())) _m = Math.max(0, Math.round((Date.now() - _st.getTime()) / 60000));
        }
        if (!(_m > 0)) _m = Number(c.duration_mins) || 0;
        endDlg.mins = Math.round(_m);
        endDlg.show = true;
      }

      async function doEndSession() {
        const bid = endDlg.booking_id;
        if (!bid) { showToast("No booking for this console", "fail"); return; }
        haptic("heavy");
        try {
          await PSV.apiCached("/api/end_booking/" + encodeURIComponent(bid), { method: "PUT" });
          // 🧾 Open Sales voucher prefilled with session data (mirror bot launch_session_sale)
          PSV.pendingSessionSale = {
            console_id: endDlg.console_id,
            session_id: endDlg.session_id || null,
            member_name: endDlg.member_name,
            member_id: endDlg.member_id,
            mins: Number(endDlg.mins) || 0,
            booking_id: bid,
          };
          showToast("Session ended — voucher ready", "success");
          endDlg.show = false;
          load();
          router.push("/sales");
        } catch (e) { showToast("End failed: " + e.message, "fail"); }
      }

      async function loadStartOptions() {
        // member dropdown options
        if (!startMemberCols.value.length) {
          try {
            const d = PSV.unwrap(await PSV.apiCached("/api/fetch_members?limit=300"));
            const ms = (d && d.members) || [];
            startMembers.value = ms;
            startMemberCols.value = [{ text: "Guest (Walk-in)", value: "Guest" }].concat(ms.map((m) => ({ text: (m.name || m.id) + (m.id && m.name && m.id !== m.name ? "  (" + m.id + ")" : ""), value: m.id || m.name })));
          } catch (e) { showToast("Member load failed", "fail"); }
        }
        // game dropdown options
        if (!startGameCols.value.length) {
          try {
            const d = PSV.unwrap(await PSV.apiCached("/api/fetch_games", {}, 300000));
            const gs = (d && d.games) || [];
            startGames.value = gs;
            startGameCols.value = gs.filter((g) => g.game_title).map((g) => ({ text: g.game_title, value: g.game_title }));
          } catch (e) { /* optional */ }
        }
        // bind candidates for this console (today) — REAL status per row, no guessing
        const c = activeConsole.value;
        if (!c) return;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/get-confirmed-booking?console_id=" + encodeURIComponent(c.console_id || c.id)));
          const cands = (d && (d.bookings || (d.booking ? [d.booking] : []))) || [];
          startBind.bookings = cands;
          startBind.selId = null;
          startForm.linked_booking_id = null;
          const want = pendingBindId.value;
          // Only auto-bind on an EXPLICIT deep-link (?bind=<id> from booking detail).
          // Never auto-bind a single candidate on a plain walk-in start — otherwise a
          // future booking (e.g. 5pm) silently hijacks a guest session and auto
          // check-ins it. (owner Osmo 2026-09-25)
          const target = want != null ? cands.find((x) => String(x.id) === String(want)) : null;
          if (target) selectBind(target);
          pendingBindId.value = null;
        } catch (e) { startBind.bookings = []; startBind.selId = null; }
      }

      function pickStartMember({ selectedOptions }) {
        const opt = selectedOptions && selectedOptions[0];
        if (!opt) return;
        const val = String(opt.value || "");
        if (val === "Guest") {
          startForm.member_id = "";
          startForm.member_name = "Guest";
          startForm.linked_booking_id = null;
          startBind.selId = null;
        } else {
          startForm.member_id = val;
          startForm.member_name = String(opt.text || val).replace(/\s*\(.*\)$/, "");
          startForm.linked_booking_id = null;
          startBind.selId = null;
        }
        startMemberPicker.value = false;
      }

      function pickStartGame({ selectedOptions }) {
        const opt = selectedOptions && selectedOptions[0];
        if (!opt) return;
        startForm.game_name = String(opt.value || opt.text || "");
        startGamePicker.value = false;
      }

      // WAVE 5b: premium picker handlers (same resulting form state; value in, no columns parsing).
      function pickStartMemberVal(val) {
        const v = String(val == null ? "" : val);
        if (v === "Guest") { startForm.member_id = ""; startForm.member_name = "Guest"; }
        else {
          const it = startMemberPickItems.value.find((x) => String(x.value) === v);
          startForm.member_id = v;
          startForm.member_name = it ? it.label : v;
        }
        // Picking a member manually (walk-in) clears any prior booking bind.
        startForm.linked_booking_id = null;
        startBind.selId = null;
        startMemberPicker.value = false;
      }
      function pickStartGameVal(val) {
        startForm.game_name = String(val == null ? "" : val);
        startGamePicker.value = false;
      }

      // Staff taps a candidate row → select it (radio) AND bind it to this session.
      function selectBind(b) {
        if (!b) return;
        startBind.selId = b.id;
        startForm.member_id = b.member_id || b.customer_name || "";
        startForm.member_name = b.member_id || b.customer_name || ("BK#" + b.id);
        if (b.game_name) startForm.game_name = b.game_name;
        if (b.duration_mins && Number(b.duration_mins) > 0) startForm.duration_mins = Number(b.duration_mins);
        startForm.linked_booking_id = b.id;
        haptic("medium");
        showToast("Bound to BK#" + b.id + (isCheckedIn(b) ? " ✓" : " — not checked in yet"), isCheckedIn(b) ? "success" : "warning");
      }

      async function doExtend() {
        const cid = extendDlg.console_id;
        const extra = Number(extendDlg.extra);
        if (!cid || !extra || extra <= 0) { showToast("Enter extra minutes", "warning"); return; }
        haptic("medium");
        try {
          const res = PSV.unwrap(await PSV.apiCached("/api/bookings/extend-duration", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ console_id: cid, extra_mins: extra }),
          }));
          showToast("Extended +" + extra + "m ✓ (total " + (res && res.new_duration_mins != null ? res.new_duration_mins : "?") + ")", "success");
          extendDlg.show = false;
          load();
        } catch (e) { showToast("Extend failed: " + e.message, "fail"); }
      }

      async function submitStart() {
        const c = activeConsole.value;
        if (!c) return;
        const name = startForm.member_name.trim();
        const dur = Number(startForm.duration_mins);
        if (!name) { showToast("Member name required", "warning"); return; }
        haptic("medium");
        const bid = startForm.linked_booking_id;
        const cand = bid ? startBind.bookings.find((x) => x.id === bid) : null;
        try {
          // Bind flow: sessions/start REQUIRES a checked_in session row for the linked
          // booking, so if the chosen candidate is still 'confirmed' we check it in
          // first (POST /api/bookings/checkin creates the checked_in row) then start.
          if (bid && cand && !isCheckedIn(cand)) {
            await PSV.apiCached("/api/bookings/checkin", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id: bid, staff_name: PSV.getStaff().name }),
            });
          }
          await PSV.api("/api/sessions/start", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              console_id: c.console_id || c.id,
              member_id: startForm.member_id || undefined,
              member_name: name,
              duration_mins: isNaN(dur) ? 0 : dur,
              game_name: (startForm.game_name || "").trim(),
              linked_booking_id: bid || undefined,
              staff_name: PSV.getStaff().name,
            }),
          });
          showToast("Session started ✓", "success");
          startShow.value = false;
          load();
        } catch (e) { showToast("Start failed: " + e.message, "fail"); }
      }

      return { list, loading, refreshing, dotClass, isActive, fmtTime, fmt12h, fmtHM, load, sheetShow, sheetActions, openActions, onAction, xsess, doMove, doSwap, startShow, startForm, startMemberPicker, startGamePicker, startMemberCols, startGameCols, startMemberPickItems, startGamePickItems, startMemberSel, pickStartMemberVal, pickStartGameVal, nativeMode: NATIVE, startBind, endDlg, extendDlg, noop, submitStart, doEndSession, doExtend, loadStartOptions, pickStartMember, pickStartGame, selectBind, isCheckedIn, bindStatusLabel, startConfirmLabel, startDurPresets, foodShow, foodConsole, foodNote, sessionFoodGroups, foodSel, sQty, sSetQty, foodSaving, saveSessionFood, openSessionFood, fKs };
    },
  };

  // ── VIEW: Food Orders (active sessions food carts) ─────────────
  const FoodOrders = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="🍔 Active Food Orders" back="/more" />
        <van-pull-refresh v-model="refreshing" @refresh="load">
          <van-empty v-if="!loading && !list.length" description="No active food orders" />
          <van-cell-group v-else inset style="margin-top:8px">
            <van-cell v-for="s in list" :key="s.session_id" :title="s.console_id + ' · ' + (s.customer_name || 'Guest')" is-link @click="openEdit(s)">
              <template #label>
                <div v-for="(it, i) in s.items" :key="i" style="color:var(--pv-muted);font-size:12px">
                  {{ it.item_name }} ×{{ it.quantity }} = {{ fKs(it.quantity * it.unit_price) }} Ks
                </div>
              </template>
              <template #value>
                <van-tag type="warning" style="margin-left:8px">{{ fKs(s.total) }} Ks</van-tag>
              </template>
            </van-cell>
          </van-cell-group>
        </van-pull-refresh>

        <!-- Edit popup: shows ONLY ordered items (item + qty), not the whole menu -->
        <van-popup v-model:show="editShow" position="bottom" round style="max-height:85vh">
          <div style="max-height:85vh;overflow:auto;padding:12px 0 20px">
            <div style="padding:0 16px 8px;font-weight:600">🍔 Food Order — {{ editTarget ? (editTarget.console_id + ' · ' + (editTarget.customer_name || 'Guest')) : '' }} <span style="color:var(--pv-muted);font-weight:400;font-size:12px">(charged at session end)</span></div>
            <div style="padding:0 16px 8px;color:var(--pv-muted);font-size:12px">Set qty to 0 to remove an item — then tap Save</div>
            <van-cell-group inset style="margin-top:8px">
              <van-cell v-for="it in editSel" :key="it.name" center>
                <template #title>
                  <span>{{ it.name }}</span>
                  <span style="color:var(--pv-muted);margin-left:8px">{{ fKs(it.price) }} Ks</span>
                </template>
                <template #right-icon>
                  <van-stepper :model-value="it.qty" min="0" integer @change="(v)=>setQty(it, v)" />
                </template>
              </van-cell>
            </van-cell-group>
            <van-empty v-if="!editSel.length" description="No items — add more from Consoles" />
            <div v-if="editSel.length" style="padding:10px 16px 0;display:flex;align-items:center;gap:8px">
              <span style="font-weight:600">🛒 Total ({{ editSel.length }})</span>
              <span style="font-weight:700;color:var(--pv-primary);flex:1;text-align:right">{{ fKs(editSel.reduce((s,x)=>s+(Number(x.qty)||0)*(Number(x.price)||0),0)) }} Ks</span>
            </div>
            <div style="padding:14px 16px;display:flex;gap:8px">
              <van-button block plain @click="editShow=false">Cancel</van-button>
              <van-button block type="primary" :loading="saving" @click="saveEdit">{{ editSel.length ? ('Save ' + editSel.length + ' items') : 'Clear order' }}</van-button>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      const list = ref([]);
      const loading = ref(true);
      const refreshing = ref(false);
      const editShow = ref(false);
      const editTarget = ref(null);
      const editSel = ref([]); // [{name, price, qty}] — only ordered items (item + qty)
      const saving = ref(false);

      async function load() {
        loading.value = true;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/food-orders/active"));
          const data = (d && d.data) || (Array.isArray(d) ? d : []);
          list.value = data || [];
        } catch (e) { showToast("Load failed: " + e.message, "fail"); list.value = []; }
        finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(load);

      function setQty(it, qty) {
        qty = Number(qty) || 0;
        const i = editSel.value.findIndex((x) => x.name === it.name);
        if (qty <= 0) { if (i >= 0) editSel.value.splice(i, 1); }
        else if (i >= 0) editSel.value[i].qty = qty;
        else editSel.value.push({ name: it.name, price: it.price, qty });
      }

      async function openEdit(s) {
        editTarget.value = s;
        editSel.value = (s.items || []).map((x) => ({ name: x.item_name || x.name, price: Number(x.unit_price || x.price || 0), qty: Number(x.quantity || 0) })).filter((x) => x.name && x.qty > 0);
        editShow.value = true;
        haptic("light");
      }

      async function saveEdit() {
        const s = editTarget.value;
        if (!s || s.booking_id == null) { editShow.value = false; return; }
        saving.value = true;
        try {
          if (!editSel.value.length) {
            await PSV.apiCached("/api/food-cart/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ booking_id: String(s.booking_id), items: [] }) });
            showToast("Food order cleared", "success");
            editShow.value = false;
            load();
            return;
          }
          const res = PSV.unwrap(await PSV.apiCached("/api/food-cart/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ booking_id: String(s.booking_id), items: editSel.value.map((x) => ({ item_name: x.name, quantity: x.qty, unit_price: x.price })) }) }));
          const total = (res && res.total) || editSel.value.reduce((s2, x) => s2 + (Number(x.qty) || 0) * (Number(x.price) || 0), 0);
          showToast(editSel.value.length + " items = " + PSV.fmtKs(total) + " Ks — charged at session end", "success");
          editShow.value = false;
          load();
        } catch (e) {
          showToast("Food save failed: " + e.message, "fail");
        } finally { saving.value = false; }
      }

      return { list, loading, refreshing, load, editShow, editTarget, editSel, setQty, openEdit, saveEdit, saving, fKs };
    },
  };

  // ── VIEW: Inventory (stock list + stock-in) ─────────────
  const Inventory = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Inventory" back="/more" />
        <van-tabs v-model:active="tab" sticky>
          <van-tab title="List">
            <van-pull-refresh v-model="refreshing" @refresh="loadStock">
              <van-empty v-if="!stock.length && !loading" description="No stock" />
              <van-cell-group v-else inset style="margin-top:8px">
                <van-cell v-for="s in stock" :key="s.id || s.item_name" :title="s.item_name" :label="'Qty: ' + (s.quantity ?? '-')">
                  <template #value><span class="pv-amount">{{ fKs(s.unit_price) }} Ks</span></template>
                </van-cell>
              </van-cell-group>
            </van-pull-refresh>
          </van-tab>
          <van-tab title="Stock In">
            <van-cell-group inset style="margin-top:8px">
              <template v-for="(row, ri) in rows" :key="ri">
                <div style="display:flex;align-items:flex-start;gap:0">
                  <van-cell-group inset style="margin-top:8px;flex:1">
                    <van-field :model-value="row.item_name" label="Item" placeholder="Select item" is-link readonly @click="rowItemPicker = ri" />
                    <van-field v-model.number="row.quantity" type="number" step="0.01" inputmode="decimal" label="Quantity" placeholder="0.9" />
                    <div class="psv-dim" style="padding:0 16px 4px;font-size:11px">ဒသမ ရေးလို့ရတယ် — ဥပမာ ဆီ 0.9 L, 1.5 kg</div>
                    <van-field v-model.number="row.unit_cost" type="number" label="Unit Cost" placeholder="0" />
                  </van-cell-group>
                  <van-button v-if="rows.length > 1" icon="cross" size="small" plain type="danger" style="margin:14px 0 0 8px" @click="rows.splice(ri, 1)" />
                </div>
              </template>
              <div style="padding:10px 16px">
                <van-button block plain type="primary" icon="plus" @click="addRow">Add Item</van-button>
              </div>
              <div class="psv-dim" style="padding:0 16px 6px;font-size:12px" @click="goRecipes">
                ➕ <u>ပစ္စည်းအသစ် / New item</u> — Recipe &amp; Cost မှာ ထည့်ပါ ➜
              </div>
              <van-field :model-value="form.payment_method" label="Payment" is-link readonly @click="payPicker=true" />
            </van-cell-group>
            <div class="psv-stockin-total" v-if="validCount">
              <span>Total cost · {{ validCount }} item{{ validCount === 1 ? '' : 's' }}</span>
              <b class="psv-tabnum">{{ fKs(totalCost) }} Ks</b>
            </div>
            <div style="padding:14px 16px">
              <van-button type="primary" block :loading="submitting" :disabled="!validCount" @click="submit">Stock In ({{ validCount }} item{{ validCount === 1 ? '' : 's' }})</van-button>
            </div>
          </van-tab>
          <van-tab title="🧾 Voucher လိုက်">
            <van-pull-refresh v-model="lotsRefreshing" @refresh="loadLots">
              <div v-if="lotsLoading" class="psv-dim" style="padding:16px">Loading…</div>
              <van-empty v-else-if="!voucherGroups.length" description="Stock-in မှတ်တမ်း မရှိသေးဘူး" />
              <template v-else>
                <van-search v-model="lotSearch" placeholder="ပစ္စည်း / voucher / receipt / staff ရှာမယ်" style="margin-top:6px" />
                <van-cell-group v-for="v in voucherGroups" :key="v.voucher" inset :title="vcTitle(v)" style="margin-top:8px">
                  <div class="psv-dim" style="padding:0 16px 6px;font-size:12px">
                    ပစ္စည်း {{ v.item_count }} မျိုး · ဝယ်စုစုပေါင်း {{ fKs(v.total_cost) }} Ks · လက်ကျန်တန်ဖိုး {{ fKs(v.value_remaining) }} Ks
                  </div>
                  <div class="psv-dim" style="padding:0 16px 6px;font-size:12px">
                    💳 ပေးချေမှု {{ vcPay(v) }}{{ v.staff_name ? ' · ' + v.staff_name : '' }}
                  </div>
                  <van-cell v-for="it in v.items" :key="it.batch_id" :title="it.item_name" :label="vcItemLabel(it)">
                    <template #value>
                      <div class="pv-amount">{{ fKs(it.unit_cost) }} Ks</div>
                      <div class="psv-dim" style="font-size:11px">{{ fKs(it.line_total) }} Ks</div>
                      <span class="psv-del" role="button" @click.stop="undoLot(it)">🗑</span>
                    </template>
                  </van-cell>
                  <div class="psv-stockin-total" style="margin:0 16px 6px">
                    <span>စုစုပေါင်း · {{ v.item_count }} မျိုး</span>
                    <b class="psv-tabnum">{{ fKs(vcTotal(v)) }} Ks</b>
                  </div>
                  <div style="padding:4px 16px 10px">
                    <van-button size="small" plain type="danger" icon="delete-o" block @click="undoVoucher(v)">🧾 ဒီ voucher လုံး ဖျက် (undo)</van-button>
                  </div>
                </van-cell-group>
              </template>
            </van-pull-refresh>
          </van-tab>
        </van-tabs>
        <PSVPicker v-model:show="payPicker" title="Payment method"
                   :items="payColumns.map((c) => ({ value: c.value, label: c.text }))"
                   :model-value="form.payment_method"
                   @confirm="(v) => pickPay({ selectedOptions: [{ value: v }] })" />
        <PSVPicker :show="rowItemPickerShow" title="Select item"
                   :items="itemColumns"
                   :model-value="(rows[rowItemPicker] || {}).item_name || ''"
                   @update:show="(v) => { if (!v) rowItemPicker = null; }"
                   @confirm="(v) => pickRowItem({ selectedOptions: [{ value: v }] })" />
      </div>
    `,
    setup() {
      const tab = ref(0);
      const stock = ref([]);
      const loading = ref(true);
      const refreshing = ref(false);
      const payPicker = ref(false);
      const rowItemPicker = ref(null);
      const submitting = ref(false);
      const PAY_METHODS = ["Cash", "MMQR-Wave"];
      // Owner 2026-09-28 17:51: Main (ACM) is offered to EVERY role here — the owner wants
      // staff to be able to record stock bought with the owner's money.
      const _stkMethods = PAY_METHODS.concat(["Main (ACM)"]);
      const payColumns = _stkMethods.map((p) => ({ text: p, value: p }));
      const form = reactive({ payment_method: "Cash" });
      const rows = ref([{ item_name: "", quantity: 0, unit_cost: 0 }]);
      // Owner 2026-09-20 16:26: "stock in မှာ food list က အကုန် မမြင်ရဘူး / category အလိုက် ခွဲပေးပါ".
      // The picker used to list only items already in stock. Now the whole food menu is listed
      // first, grouped by its category, then any remaining stock-only items, then New Item.
      const foodMenu = ref(null);
      const pickItems = ref([]);
      const pickDetails = ref([]);
      function loadFoodMenu() {
        if (foodMenu.value) return;
        // all=1: EVERY inventory item (not only the in-stock menu) so out-of-stock items like
        // လျှာမီးတောက် can be picked when stocking in (owner 2026-09-20 16:30).
        PSV.apiCached("/api/fetch_food_menu?all=1&v=20261029d", {}, 30000).then((d) => {
          const m = PSV.unwrap(d) || {};
          foodMenu.value = m;
        }).catch(() => { foodMenu.value = {}; });
      }
      // Existing stock/ingredient items selectable in Stock-In (owner 2026-09-28:
      // Stock-In no longer creates items, so this is the full set of EXISTING items).
      function loadPickItems() {
        PSV.apiCached("/api/stock/pick-items?v=20261029d", {}, 30000).then((d) => {
          const m = PSV.unwrap(d) || {};
          const arr = Array.isArray(m) ? m : (m.items || []);
          pickItems.value = arr;
          pickDetails.value = (m && Array.isArray(m.details)) ? m.details : [];
        }).catch(() => { pickItems.value = []; });
      }
      const itemColumns = computed(() => {
        const out = []; const seen = Object.create(null);
        // 2026-10-30 (Osmo: "ingredient ရွေးလိုက်ရင် buy unit မပြဘူး"): attach
        // qty + buy unit to EVERY group, not just the pick-items one.
        const _dmap = Object.create(null);
        for (const d of (pickDetails.value || [])) {
          const nm = String((d && d.name) || "").trim();
          if (nm) _dmap[nm] = d;
        }
        const _lbl = (n) => {
          const d = _dmap[n];
          const q = d ? Number(d.qty) : 0;
          if (d && q > 0) return n + " · " + q.toLocaleString("en-US") + " " + String(d.unit || "");
          return n;
        };
        const m = foodMenu.value || {};
        const groups = [];
        if (Array.isArray(m)) {
          groups.push({ cat: "Food", items: m.map((x) => (x && (x.item_name || x.name)) || x) });
        } else {
          for (const cat in m) {
            const v = m[cat]; const names = [];
            if (v && typeof v === "object" && !Array.isArray(v)) { for (const nm in v) names.push(nm); }
            else if (Array.isArray(v)) { v.forEach((x) => names.push((x && (x.item_name || x.name)) || x)); }
            if (names.length) groups.push({ cat: cat, items: names });
          }
        }
        for (const g of groups) {
          for (const nm of g.items) {
            const n = String(nm || "").trim();
            if (!n || seen[n]) continue;
            seen[n] = 1;
            out.push({ value: n, label: _lbl(n), group: "🍜 " + g.cat });
          }
        }
        for (const st of stock.value) {
          const n = String(st.item_name || "").trim();
          if (!n || seen[n]) continue;
          seen[n] = 1;
          out.push({ value: n, label: _lbl(n), group: "📦 Stock (existing)" });
        }
        for (const nm of pickItems.value) {
          const n = String(nm || "").trim();
          if (!n || seen[n]) continue;
          seen[n] = 1;
          const _d = _dmap[n];
          let _lbl = n;
          if (_d && (Number(_d.qty) || 0) > 0) {
            _lbl = n + " · " + Number(_d.qty).toLocaleString("en-US") + " " + String(_d.unit || "");
          }
          out.push({ value: n, label: _lbl, group: "🍚 Ingredients / stock" });
        }
        return out;
      });
      const rowItemPickerShow = computed(() => rowItemPicker.value !== null);
      watch(rowItemPickerShow, (v) => { if (v) loadFoodMenu(); });
      // WAVE 5 UI fixes: valid-line count (was rows.length, which counted empty rows),
      // and a live total-cost line so staff can see the batch value before submitting.
      function rowValid(r) { return !!((r.item_name || "").trim() && Number(r.quantity) > 0); }
      const validCount = computed(() => rows.value.filter(rowValid).length);
      const totalCost = computed(() => rows.value.reduce((s, r) => s + (rowValid(r) ? (Number(r.quantity) || 0) * (Number(r.unit_cost) || 0) : 0), 0));
      function addRow() { rows.value.push({ item_name: "", quantity: 0, unit_cost: 0 }); haptic("light"); }
      async function loadStock() {
        loading.value = true;
        try { const d = PSV.unwrap(await PSV.apiCached("/api/dashboard/inventory?limit=500")); stock.value = Array.isArray(d) ? d : (d && d.items) || []; }
        catch (e) { stock.value = []; }
        finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(() => { loadStock(); loadFoodMenu(); loadPickItems(); });
      function pickPay({ selectedOptions }) { form.payment_method = selectedOptions[0].value; payPicker.value = false; }
      function goRecipes() { haptic("light"); router.push("/recipes"); }
      function pickRowItem({ selectedOptions }) {
        const ri = rowItemPicker.value; rowItemPicker.value = null;
        if (ri === null || !selectedOptions || !selectedOptions[0]) return;
        const val = selectedOptions[0].value;
        const row = rows.value[ri]; if (!row) return;
        row.item_name = val;
        // WAVE 5 UI fix: prefill unit cost from the item's last known price (only when blank).
        if (!Number(row.unit_cost)) {
          const hit = stock.value.find((s) => (s.item_name || "") === val);
          const price = hit ? Number(hit.unit_price) : 0;
          if (price > 0) row.unit_cost = price;
        }
      }
      async function submit() {
        const items = [];
        for (const row of rows.value) {
          const name = (row.item_name || "").trim();
          if (!name || !row.quantity || row.quantity <= 0) continue;
          items.push({ item_name: name, quantity: row.quantity, unit_cost: row.unit_cost || 0 });
        }
        if (!items.length) { showToast("Select at least one item with qty", "fail"); return; }
        submitting.value = true; haptic("medium");
        try {
          const res = PSV.unwrap(await PSV.apiCached("/api/stock/in/batch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items, payment_method: form.payment_method, staff_name: PSV.getStaff().name }) }));
          showToast("Stock-in done ✓ " + (res && res.batch_id ? res.batch_id : "") + " · " + items.length + " item(s)", "success");
          rows.value = [{ item_name: "", quantity: 0, unit_cost: 0 }];
          loadStock();
        } catch (e) { showToast("Error: " + e.message, "fail"); }
        finally { submitting.value = false; }
      }
      // ── Stock-in history BY LOT (owner 2026-09-29 Osmo: "Stock in history ကို Lot အလိုက်ပြပေးပါ") ──
      // Lazy: loaded the first time the "📦 Lot လိုက်" tab is opened, then on pull-to-refresh.
      const lots = ref([]);
      const lotGroupsRaw = ref([]);
      // 2026-11-24 (Osmo): show the voucher TOTAL — sum of every item's line_total,
      // falling back to the server's total_cost when items carry no value.
      function vcTotal(v) {
        const items = (v && v.items) || [];
        const sum = items.reduce((a, it) => a + (Number(it.line_total != null ? it.line_total
          : (Number(it.quantity != null ? it.quantity : it.qty_in) || 0) * (Number(it.unit_cost) || 0))) || 0, 0);
        if (sum > 0) return sum;
        return Number(v && v.total_cost) || 0;
      }
      const voucherGroupsRaw = ref([]);
      const lotsLoading = ref(false);
      const lotsRefreshing = ref(false);
      const lotsLoaded = ref(false);
      const lotSearch = ref("");
      const fmtQty = (x) => {
        const n = Number(x) || 0;
        return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
      };
      const lotDate = (v) => {
        try { return String(v || "").slice(0, 16).replace("T", " "); } catch (_e) { return ""; }
      };
      const lotTitle = (l) => (lotDate(l.received_at) || "-") + " · " + (l.batch_id || "no batch");
      const lotLabel = (l) => {
        const bits = ["ဝယ် " + fmtQty(l.qty_in), "လက်ကျန် " + fmtQty(l.qty_remaining)];
        if (l.source) bits.push(l.source);
        if (l.receipt_no) bits.push("rcpt " + l.receipt_no);
        if (l.payment_method) bits.push(l.payment_method);
        if (l.staff_name) bits.push(l.staff_name);
        return bits.join(" · ");
      };
      // 2026-11-24 (Osmo): show how the voucher was paid (Cash / MMQR-Wave / Main (ACM) …)
      const vcPay = (v) => {
        const pm = String((v && (v.payment_method || v.paymentMethod)) || '').trim();
        return pm || '—';
      };
      const vcTitle = (v) => (lotDate(v.received_at) || "-") + " · 🧾 " + (v.voucher || "-");
      const vcItemLabel = (it) => {
        const bits = ["ဝယ် " + fmtQty(it.qty_in), "လက်ကျန် " + fmtQty(it.qty_remaining)];
        if (it.batch_id) bits.push(String(it.batch_id).slice(-3));
        return bits.join(" · ");
      };
      // Grouped BY VOUCHER (one stock-in = one voucher; its items are listed inside).
      const voucherGroups = computed(() => {
        const q = (lotSearch.value || "").trim().toLowerCase();
        const list = voucherGroupsRaw.value || [];
        if (!q) return list;
        return list
          .map((v) => {
            const vHit = [v.voucher, v.receipt_no, v.source, v.staff_name, v.payment_method]
              .some((x) => String(x || "").toLowerCase().includes(q));
            const hits = v.items.filter((it) => vHit || [it.item_name, it.batch_id]
              .some((x) => String(x || "").toLowerCase().includes(q)));
            return hits.length ? Object.assign({}, v, { items: hits, item_count: hits.length }) : null;
          })
          .filter(Boolean);
      });
      async function loadLots() {
        lotsLoading.value = !lotsLoaded.value;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/stock/lots", {}, 20000));
          const arr = Array.isArray(d) ? d : ((d && d.by_item) || []);
          lotGroupsRaw.value = arr;
          voucherGroupsRaw.value = (d && d.by_voucher) || [];
          lots.value = (d && d.lots) || [];
          lotsLoaded.value = true;
        } catch (_e) {
          lotsLoading.value = false;
        } finally {
          lotsLoading.value = false;
          lotsRefreshing.value = false;
        }
      }
      watch(tab, (v) => { if (v === 2 && !lotsLoaded.value) loadLots(); });

      // ── Undo a wrong stock-in (owner 2026-09-29 Osmo: "Stock in မှာ မှားထည့်မိရင်
      //    ဘယ်လိုပြင်ရမလဲ") ── Reverses the FIFO layer + inventory qty + the payment record.
      async function undoLot(it) {
        const nm = it && it.item_name;
        if (!it || !it.stock_in_id) return;
        if (!(await psvAskConfirm("မှားထည့်တာ ပြင်မလား? / Undo stock-in",
            '"' + nm + '" · ဝယ် ' + fmtQty(it.qty_in) + ' · လက်ကျန် ' + fmtQty(it.qty_remaining) +
            "\n\nဒီဝယ်မှတ်တမ်း (lot) ကို ဖျက်ပြီး stock စာရင်း + ငွေစာရင်းကို ပြန်ပြင်မယ် (undo)။"))) return;
        haptic("medium");
        const call = (force) => PSV.api("/api/stock/lot/" + it.stock_in_id + (force ? "?force=1" : ""), { method: "DELETE" });
        try {
          const d = PSV.unwrap(await call(false));
          showToast("ပြင်ပြီး ✓ " + nm + " (stock " + fmtQty(d.inventory_after) + " ဖြစ်သွားတယ်)", "success");
        } catch (e) {
          const det = errDetail ? null : null;
          const body = (e && e.body) || {};
          const dd = body.detail || body.error || {};
          if (dd && dd.reason === "partly_used") {
            if (!(await psvAskConfirm("ရောင်း/သုံးပြီးသား / Partly used", (dd.error || "") +
                "\n\nဒါပေမယ့် ဖျက်ရင် အတိတ် food-cost / ရောင်းမှတ်တမ်း လွဲမှားနိုင်တယ် — သေချာလား?"))) return;
            try {
              const d2 = PSV.unwrap(await call(true));
              showToast("ပြင်ပြီး ✓ " + nm, "success");
            } catch (e2) { showToast(String((e2 && e2.message) || e2), "fail"); return; }
          } else { showToast(String((e && e.message) || e), "fail"); return; }
        }
        try { PSV.invalidate("/api/dashboard/inventory"); await Promise.all([loadStock(), loadLots()]).catch(() => {}); } catch (_e) {}
      }
      async function undoVoucher(v) {
        if (!v || !v.voucher) return;
        if (!(await psvAskConfirm("Voucher တစ်ခုလုံး ဖျက်မလား? / Undo voucher",
            "🧾 " + v.voucher + " · ပစ္စည်း " + v.item_count + " မျိုး · " + fKs(v.total_cost) + " Ks" +
            "\n\nဒီဝယ်တာ တစ်ခါလုံးကို ဖျက်ပြီး stock + ငွေ စာရင်း ပြန်ပြင်မယ်။"))) return;
        haptic("medium");
        const call = (force) => PSV.api("/api/stock/voucher/" + encodeURIComponent(v.voucher) + (force ? "?force=1" : ""), { method: "DELETE" });
        try {
          const d = PSV.unwrap(await call(false));
          showToast("ပြင်ပြီး ✓ voucher " + v.voucher + " (" + (d.lines || 0) + " လိုင်း) " + "ဖျက်ပြီး", "success");
        } catch (e) {
          const body = (e && e.body) || {}; const dd = body.detail || body.error || {};
          if (dd && dd.reason === "partly_used") {
            if (!(await psvAskConfirm("ရောင်း/သုံးပြီးသား / Partly used", (dd.error || "") +
                "\n\nဆက်ဖျက်ရင် အတိတ် ရောင်း/food-cost မှတ်တမ်း လွဲမှားနိုင်တယ် — သေချာလား?"))) return;
            try { PSV.unwrap(await call(true)); showToast("ပြင်ပြီး ✓ voucher " + v.voucher, "success"); }
            catch (e2) { showToast(String((e2 && e2.message) || e2), "fail"); return; }
          } else { showToast(String((e && e.message) || e), "fail"); return; }
        }
        try { PSV.invalidate("/api/dashboard/inventory"); await Promise.all([loadStock(), loadLots()]).catch(() => {}); } catch (_e) {}
      }
      return { tab, stock, loading, refreshing, payPicker, rowItemPicker, rowItemPickerShow, submitting, payColumns, itemColumns, rows, form, addRow, loadStock, pickPay, pickRowItem, submit, validCount, totalCost, undoLot, undoVoucher, fKs, goRecipes, vcTotal, voucherGroups, vcTitle, vcItemLabel, vcPay, lotsLoading, lotsRefreshing, lotSearch, loadLots, lotTitle, lotLabel, fmtQty };
    },
  };

  // ── VIEW: Recipe & Cost — made-dish food costing (owner 2026-09-28) ──
  // Lists every inventory item with selling price, cost/plate, food-cost % and
  // margin; tapping an item opens a recipe editor (ingredient rows + conversions).
  // ── VIEW: Recipe & Cost — made-dish food costing (owner 2026-09-28) ──
  // Lists every inventory item with selling price, cost/plate, food-cost % and
  // margin; tapping an item opens a recipe editor (ingredient rows + conversions).
  // (owner 2026-09-28 Osmo "ခုက ရောနေသလို ဖြစ်နေတယ်"): ingredient-vs-product
  // split, real purchase-unit display, prominent cost block, and a 🧺 Ingredients
  // review tab where items can be reclassified.
  const RecipeCost = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Recipe & Cost" back="/more" />

        <!-- Admin-only guard (owner 2026-09-28): non-admin sees nothing about food cost. -->
        <div v-if="!isAdmin" class="psv-owner-card" style="margin:16px">
          <div class="psv-owner-card__ico">🔒</div>
          <div class="psv-owner-card__t">Admin only</div>
          <div class="psv-owner-card__s">Recipe &amp; cost is restricted to admins. Ask an owner / admin to view food costing.</div>
        </div>

        <template v-else>
        <!-- New item (owner 2026-09-28): create a dish or ready-made item -->
        <div style="padding:8px 12px 0">
          <van-button type="primary" block icon="plus" @click="openNewDish">➕ အသစ် / New item</van-button>
        </div>
        <!-- header summary: overall food-cost % for the month -->
        <div class="psv-card psv-recipe-sum" style="margin:8px">
          <div class="psv-recipe-sum__row">
            <div>
              <div class="psv-recipe-sum__lbl">Food cost · {{ month }}</div>
              <div class="psv-recipe-sum__pct" :style="{ color: sumColor }">{{ sumPct }}</div>
            </div>
            <div class="psv-recipe-sum__meta">
              <div>Revenue <b>{{ fKsR(summary.revenue) }}</b> Ks</div>
              <div>Cost (FIFO) <b>{{ fKsR(summary.theoretical_cost) }}</b> Ks</div>
            </div>
          </div>
          <div class="psv-recipe-sum__split" style="margin-top:8px;font-size:12px;color:var(--psv-text-dim,#64748b)">
            <div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0;border-top:1px solid rgba(127,127,127,.18)">
              <span>🍳 ဟင်းပွဲ <span style="opacity:.7">({{ splitDish.items || 0 }})</span></span>
              <span style="text-align:right">rev {{ fKsR(splitDish.revenue) }} · cost {{ fKsR(splitDish.theoretical_cost) }} · <b>{{ splitMarginTxt(splitDish) }}</b></span>
            </div>
            <div style="display:flex;justify-content:space-between;gap:8px;padding:3px 0;border-top:1px solid rgba(127,127,127,.18)">
              <span>🛒 Ready-made <span style="opacity:.7">({{ splitResale.items || 0 }})</span></span>
              <span style="text-align:right">rev {{ fKsR(splitResale.revenue) }} · cost {{ fKsR(splitResale.theoretical_cost) }} · <b>{{ splitMarginTxt(splitResale) }}</b></span>
            </div>
          </div>
          <div v-if="sumWarn" class="psv-recipe-sum__warn">⚠️ Food cost above 35% — review recipes & pricing</div>
          <div v-else-if="!dishes.length && !resale.length" class="psv-recipe-sum__hint">Add items above to see costing.</div>
        </div>

        <div class="psv-catrow" style="flex-wrap:nowrap;overflow-x:auto;white-space:nowrap;-webkit-overflow-scrolling:touch;padding-bottom:2px">
          <span class="psv-dchip" :class="{ 'psv-dchip--on': !catActive }" @click="catActive = ''">အားလုံး ({{ list.length }})</span>
          <span v-for="c in cats" :key="c.name" class="psv-dchip"
                :class="{ 'psv-dchip--on': catActive === c.name }"
                @click="catActive = (catActive === c.name ? '' : c.name)">{{ c.name }} ({{ c.n }})</span>
        </div>

        <van-tabs v-model:active="tab" sticky>
          <van-tab title="🍳 ဟင်းပွဲ">
            <van-pull-refresh v-model="refreshing" @refresh="loadAll">
              <van-empty v-if="!dishes.length && !loading" description="No made dishes yet" />
              <van-cell-group v-else inset style="margin-top:8px">
                <van-cell v-for="it in dishes" :key="it.item_name" :title="it.item_name" is-link @click="openEditor(it)">
                  <template #label><span>{{ dishLabel(it) }}</span></template>
                  <template #value>
                    <span v-if="it.has_recipe" class="psv-pill" :class="pillClass(it)">{{ pct(it) }}</span>
                    <span v-else class="pv-amount">{{ fKs(it.selling_price) }} Ks</span>
                    <span class="psv-del" role="button" @click.stop="confirmDeleteItem(it)" title="Delete">🗑</span>
                  </template>
                </van-cell>
              </van-cell-group>
            </van-pull-refresh>
          </van-tab>
          <van-tab title="🛒 အဆင်သင့်">
            <van-pull-refresh v-model="refreshing" @refresh="loadAll">
              <van-empty v-if="!resale.length && !loading" description="No ready-made items yet" />
              <van-cell-group v-else inset style="margin-top:8px">
                <van-cell v-for="it in resale" :key="it.item_name" :title="it.item_name" is-link @click="openEditor(it)">
                  <template #label><span>{{ resaleLabel(it) }}</span></template>
                  <template #value>
                    <span v-if="it.no_purchase_yet" class="pv-amount">{{ fKs(it.selling_price) }} Ks</span>
                    <span v-else class="psv-pill" :class="pillClass(it)">{{ pct(it) }}</span>
                    <span class="psv-del" role="button" @click.stop="confirmDeleteItem(it)" title="Delete">🗑</span>
                  </template>
                </van-cell>
              </van-cell-group>
            </van-pull-refresh>
          </van-tab>
          <van-tab title="အားလုံး">
            <van-pull-refresh v-model="refreshing" @refresh="loadAll">
              <van-empty v-if="!all.length && !loading" description="ဒီ category မှာ item မရှိဘူး" />
              <van-cell-group v-for="grp in allGroups" :key="grp.cat" inset :title="grp.cat" style="margin-top:8px">
                <van-cell v-for="it in grp.items" :key="it.item_name" :title="it.item_name" is-link @click="openEditor(it)">
                  <template #label>
                    <span class="psv-pill" :class="it.item_type === 'dish' ? 'psv-pill--ok' : 'psv-pill--dim'" style="margin-right:6px">{{ typeBadge(it) }}</span>
                    <span>{{ costLabel(it) }}</span>
                  </template>
                  <template #value>
                    <span v-if="hasCostPill(it)" class="psv-pill" :class="pillClass(it)">{{ pct(it) }}</span>
                    <span v-else class="pv-amount">{{ fKs(it.selling_price) }} Ks</span>
                    <span class="psv-del" role="button" @click.stop="confirmDeleteItem(it)" title="Delete">🗑</span>
                  </template>
                </van-cell>
              </van-cell-group>
            </van-pull-refresh>
          </van-tab>
          <van-tab title="🧺 Ingredients">
            <van-pull-refresh v-model="refreshing" @refresh="loadIngredients">
              <div class="psv-note" style="margin:10px 16px 4px;font-size:12px">
                🍚 ကုန်ကြမ်း (ဆန်၊ ဆီ၊ ကြက်ဥ) · 🛒 ရောင်းစရာ အထုပ် — မှားရင် 🍚/🛒 နှိပ်ပြီး ပြောင်းပါ
              </div>
              <div style="padding:8px 16px 0">
                <van-button type="primary" block icon="plus" @click="openAddIngredient">➕ ဟင်းခံ အသစ် / Add ingredient</van-button>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:2px 16px 0">
                <span class="psv-dim" style="font-size:12px">ကုန်ကျစရိတ် တွက်နည်း (cost basis)</span>
                <span class="psv-dchip" :class="{ 'psv-dchip--on': costBasis === 'fifo' }" @click="setGlobalBasis('fifo')">FIFO (default)</span>
                <span class="psv-dchip" :class="{ 'psv-dchip--on': costBasis === 'last' }" @click="setGlobalBasis('last')">နောက်ဆုံးဝယ်ဈေး (last)</span>
                <span class="psv-dchip" :class="{ 'psv-dchip--on': costBasis === 'average' }" @click="setGlobalBasis('average')">ပျမ်းမျှ (avg)</span>
              </div>
              <van-cell-group inset title="🍚 ဟင်းခံပစ္စည်းများ (Ingredients)" style="margin-top:8px">
                <van-cell v-for="it in reviewIngredients" :key="it.name" :title="it.name" is-link @click="openUnitEditor(it)">
                  <template #label><span>{{ unitCostShort(it) }}</span></template>
                  <template #value>
                    <span class="psv-kind" :class="{ 'psv-kind--on': it.kind === 'ingredient' }" @click.stop="setKind(it, 'ingredient')">🍚</span>
                    <span class="psv-kind" :class="{ 'psv-kind--on': it.kind === 'product' }" @click.stop="setKind(it, 'product')">🛒</span>
                    <span class="psv-del" role="button" @click.stop="confirmDeleteIngredient(it)" title="Delete">🗑</span>
                  </template>
                </van-cell>
                <van-cell v-if="!reviewIngredients.length" title="No ingredients yet — stock in raw items to see them here" label="Use Stock-In (📥) to add rice, oil, eggs…" />
              </van-cell-group>
              <van-cell-group inset title="🛒 ရောင်းစရာ ပစ္စည်းများ (Products)" style="margin-top:14px">
                <van-cell v-for="it in reviewProducts" :key="it.name" :title="it.name" is-link @click="openUnitEditor(it)">
                  <template #label><span>{{ unitCostShort(it) }}</span></template>
                  <template #value>
                    <span class="psv-kind" :class="{ 'psv-kind--on': it.kind === 'ingredient' }" @click.stop="setKind(it, 'ingredient')">🍚</span>
                    <span class="psv-kind" :class="{ 'psv-kind--on': it.kind === 'product' }" @click.stop="setKind(it, 'product')">🛒</span>
                    <span class="psv-del" role="button" @click.stop="confirmDeleteIngredient(it)" title="Delete">🗑</span>
                  </template>
                </van-cell>
              </van-cell-group>
              <div v-if="variantGroups.length || mergedCount" class="psv-dim" style="padding:14px 16px 0;font-size:12px;border-top:1px solid var(--pv-border,#26304d);margin-top:14px">🔗 Merged / duplicate names</div>
              <van-cell-group v-if="variantGroups.length" inset title="⚠️ နာမည်ကွဲနေတဲ့ ပစ္စည်းများ (duplicate names)" style="margin-top:14px">
                <van-cell v-for="(g, gi) in variantGroups" :key="'g' + gi">
                  <template #title><span style="font-size:13px">{{ g.suggested_canonical }}</span></template>
                  <template #label><span class="psv-dim" style="font-size:12px">{{ g.members.join(' + ') }} — နာမည်တူ အရေးအသားကွဲ</span></template>
                  <template #value><van-button size="mini" type="primary" plain @click="mergeGroup(g)">ပေါင်း Merge</van-button></template>
                </van-cell>
                <van-cell v-if="!variantGroups.length" title="No duplicate names found" />
              </van-cell-group>
              <van-cell-group v-if="mergedCount" inset title="🔗 ပေါင်းပြီးသား နာမည်များ (merged)" style="margin-top:14px">
                <van-cell v-for="(vs, cname) in variantMappings" :key="'m' + cname" :title="cname">
                  <template #label><span class="psv-dim" style="font-size:12px">{{ variantNames(vs) }}</span></template>
                  <template #value>
                    <span v-for="v in vs" :key="'u' + (v.variant_name || v)" class="psv-unmerge" @click="unmergeVariant(cname, v.variant_name || v)">✕ {{ v.variant_name || v }}</span>
                  </template>
                </van-cell>
              </van-cell-group>
              <div style="padding:8px 16px 0">
                <van-button size="small" plain icon="swap" @click="openMerge">➕ နာမည်လက်နဲ့ ပေါင်း (manual merge)</van-button>
              </div>
            </van-pull-refresh>
          </van-tab>
        </van-tabs>

        <!-- Recipe editor (full-screen sheet) -->
        <van-popup v-model:show="editor.show" position="bottom" :style="{ height: '100%' }" class="psv-editor">
          <div class="pv-page" v-if="editor.item">
            <van-nav-bar :title="editor.item.item_name" :border="false" @click-left="closeEditor">
              <template #left>
                <span style="display:inline-flex;align-items:center;gap:4px;font-weight:600;font-size:14px">
                  <van-icon name="arrow-left" size="18" />Back
                </span>
              </template>
            </van-nav-bar>
            <div class="psv-card" style="margin:8px">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px">
                <span class="psv-pill" :class="editor.item.item_type === 'dish' ? 'psv-pill--ok' : 'psv-pill--dim'">{{ typeBadge(editor.item) }}</span>
                <van-button size="small" plain @click="switchType">{{ switchLabel }}</van-button>
              </div>
              <div class="psv-dim" style="margin:0 0 8px;line-height:1.4">{{ switchHint }}</div>

              <!-- Prominent cost block (owner 2026-09-28: was too faint) -->
              <div class="psv-cost-grid">
                <div class="psv-cost-cell">
                  <div class="psv-cost-cell__lbl">Selling price · ရောင်းဈေး</div>
                  <div class="psv-cost-cell__val" @click="startEditPrice">
                    <template v-if="!editingPrice">
                      {{ fKs(editor.item.selling_price) }} Ks
                      <span class="psv-cost-cell__edit" role="button">✎ ပြင်မယ်</span>
                    </template>
                    <span v-else id="psv-price-edit" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;justify-content:flex-end">
                      <input v-model.number="priceDraft" type="number" inputmode="decimal" enterkeyhint="done"
                             autocomplete="off" class="psv-mini-in" style="width:120px" @keyup.enter="savePrice" />
                      <van-button size="small" type="primary" :loading="priceSaving" @click.stop="savePrice">Save</van-button>
                      <van-button size="small" plain @click.stop="editingPrice = false">✕</van-button>
                    </span>
                  </div>
                </div>
                <div class="psv-cost-cell psv-cost-cell--accent">
                  <div class="psv-cost-cell__lbl">Cost · ကုန်ကျစရိတ်</div>
                  <div class="psv-cost-cell__val">{{ editorCostText() }}</div>
                </div>
                <div class="psv-cost-cell">
                  <div class="psv-cost-cell__lbl">Food cost · %</div>
                  <div class="psv-cost-cell__val" :style="{ color: editorPctColor }">{{ editorPctText() }}</div>
                </div>
                <div class="psv-cost-cell">
                  <div class="psv-cost-cell__lbl">Margin · အမြတ်</div>
                  <div class="psv-cost-cell__val">{{ editorMarginText() }}</div>
                </div>
              </div>
              <div v-if="editor.item.item_type === 'dish' && editorTotals.missing && editorTotals.missing.length" class="psv-recipe-sum__warn">
                ⚠️ Missing cost: {{ editorTotals.missing.join(', ') }}
              </div>
              <div v-if="editor.item.item_type === 'resale'" class="psv-note" style="margin:8px 0 0">🛒 Ready-made — cost from purchase price (no recipe needed).</div>
            </div>

            <template v-if="editor.item.item_type === 'dish'">
            <van-cell-group inset style="margin-top:8px">
              <van-cell v-for="(r, ri) in editor.rows" :key="ri" :title="r.ingredient">
                <template #label>
                  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                    <span style="min-width:110px">Qty ({{ r.base_unit || 'g' }})</span>
                    <input class="psv-mini-in" type="number" inputmode="decimal" v-model.number="r.qty_per_portion" />
                    <span>Waste %</span>
                    <input class="psv-mini-in" type="number" inputmode="decimal" v-model.number="r.waste_pct" />
                  </div>
                </template>
                <template #value>
                  <span style="display:flex;align-items:center;gap:6px">
                    <span class="psv-dim">{{ lineCost(r) }}</span>
                    <van-icon name="cross" @click="removeRow(ri)" style="color:#f87171" />
                  </span>
                </template>
              </van-cell>
            </van-cell-group>

            <div style="padding:10px 16px 0">
              <van-button block plain type="primary" icon="plus" @click="ingPickerShow = true">Add ingredient</van-button>
            </div>
            <div style="padding:6px 16px 0" class="psv-dim" @click="goStockIn">
              ➕ <u>Ingredient အသစ်</u> — Stock-In မှာ ဝယ်ယူပြီး ထည့်ပါ ➜
            </div>

            <div style="padding:10px 16px 20px">
              <van-button type="primary" block :loading="editor.saving" @click="saveRecipe">Save recipe</van-button>
            </div>
            </template>
          </div>
        </van-popup>

        <PSVPicker v-model:show="ingPickerShow" title="Add ingredient" searchable
                   :items="ingPickerItems"
                   @confirm="(v) => pickIngredient(v)" />

        <!-- New ingredient form (base unit + conversion) — owner self-serve presets -->
        <van-popup v-model:show="newIng.show" position="bottom" round class="psv-pick">
          <div style="padding:16px">
            <div class="psv-pick__title" style="margin-bottom:12px">New ingredient</div>
            <van-field v-model="newIng.name" label="Name" placeholder="e.g. ဆန် (rice) — or pick below" />
            <div style="padding:0 12px 4px">
              <van-button size="small" plain icon="search" @click="ingNamePickShow = true">Pick from stock-in</van-button>
            </div>
            <div style="padding:0 12px 6px">
              <div class="psv-dim" style="font-size:11px;margin-bottom:4px">Base unit</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <span v-for="u in ['g','ml','pcs']" :key="u" class="psv-dchip" :class="{ 'psv-dchip--on': newIng.base_unit === u }" @click="newIng.base_unit = u">{{ u }}</span>
              </div>
            </div>
            <div style="padding:0 12px 6px">
              <div class="psv-dim" style="font-size:11px;margin-bottom:4px">Purchase unit</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <span v-for="p in purchasePresets" :key="p.u" class="psv-dchip" :class="{ 'psv-dchip--on': newIng.purchase_unit === p.u }" @click="setPurchase(p)">{{ p.label }}</span>
              </div>
            </div>
            <van-field v-model.number="newIng.base_per_purchase" type="number" label="Units / purchase" placeholder="auto from preset" />
            <div style="padding:0 12px 6px">
              <div class="psv-dim" style="font-size:11px;margin-bottom:4px">Cost basis (override)</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <span class="psv-dchip" :class="{ 'psv-dchip--on': !newIng.cost_basis }" @click="newIng.cost_basis = null">Global (default)</span>
                <span class="psv-dchip" :class="{ 'psv-dchip--on': newIng.cost_basis === 'fifo' }" @click="newIng.cost_basis = 'fifo'">FIFO</span>
                <span class="psv-dchip" :class="{ 'psv-dchip--on': newIng.cost_basis === 'last' }" @click="newIng.cost_basis = 'last'">နောက်ဆုံးဝယ်ဈေး (last)</span>
                <span class="psv-dchip" :class="{ 'psv-dchip--on': newIng.cost_basis === 'average' }" @click="newIng.cost_basis = 'average'">ပျမ်းမျှ (avg)</span>
              </div>
            </div>
            <div v-if="newIng.details" class="psv-note" style="margin:4px 12px;font-size:12px">📊 {{ newIng.details }}</div>
            <div v-if="liveUnitCost" class="psv-note" style="margin:4px 12px">💡 ≈ <b>{{ liveUnitCost }}</b> Ks per {{ newIng.base_unit || 'g' }}</div>
            <div style="display:flex;gap:8px;margin-top:12px">
              <van-button block plain @click="newIng.show = false">Cancel</van-button>
              <van-button block type="primary" :loading="newIng.saving" @click="saveIngredient">Add</van-button>
            </div>
          </div>
        </van-popup>

        <!-- Manual merge popup (owner 2026-09-28): merge variant names into one canonical -->
        <van-popup v-model:show="merge.show" position="bottom" round class="psv-pick">
          <div style="padding:16px">
            <div class="psv-pick__title" style="margin-bottom:12px">➕ နာမည်ပေါင်း (Merge names)</div>
            <div class="psv-dim" style="font-size:12px;margin-bottom:8px">မူရင်းနာမည် (canonical) ရွေးပါ — ကျန်တဲ့ နာမည်ကွဲတွေက အဲဒီထဲ ပေါင်းပါမယ်။ stock_in ကို မဖျက်ပါ။</div>
            <van-field v-model="merge.canonical" label="Canonical" placeholder="e.g. ကြက်ဥ" />
            <van-field v-model="merge.variants" label="Variants (comma)" placeholder="ကြက်ဉ, Egg" />
            <div style="display:flex;gap:8px;margin-top:12px">
              <van-button block plain @click="merge.show = false">Cancel</van-button>
              <van-button block type="primary" :loading="merge.saving" @click="doMerge">Merge</van-button>
            </div>
          </div>
        </van-popup>

        <!-- Ingredient name picker (stock-in items + existing ingredients) -->
        <PSVPicker v-model:show="ingNamePickShow" title="Pick ingredient" searchable
                   :items="ingNamePickItems" @confirm="(v) => { newIng.name = v; }" />

        <!-- New item form (owner 2026-09-28): type picker dish / ready-made -->
        <van-popup v-model:show="newDish.show" position="bottom" round class="psv-pick">
          <div style="padding:16px">
            <div class="psv-pick__title" style="margin-bottom:12px">➕ အသစ် / New item</div>
            <van-field v-model="newDish.name" label="Name" placeholder="e.g. ကြေးအိုးထမင်း" />
            <van-field v-model="newDish.category" label="Category" placeholder="Food" />
            <van-field v-model.number="newDish.selling_price" type="number" label="Selling price (Ks)" placeholder="3000" />
            <div style="padding:0 12px 6px">
              <div class="psv-dim" style="font-size:11px;margin-bottom:4px">Type</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <span class="psv-dchip" :class="{ 'psv-dchip--on': newDish.item_type === 'dish' }" @click="newDish.item_type = 'dish'">🍳 Made dish</span>
                <span class="psv-dchip" :class="{ 'psv-dchip--on': newDish.item_type === 'resale' }" @click="newDish.item_type = 'resale'">🛒 Ready-made</span>
              </div>
            </div>
            <div class="psv-dim" style="font-size:11px;padding:4px 12px">New item starts at 0 stock — it shows in the menu as soon as you stock it in.</div>
            <div style="display:flex;gap:8px;margin-top:12px">
              <van-button block plain @click="newDish.show = false">Cancel</van-button>
              <van-button block type="primary" :loading="newDish.saving" @click="saveNewDish">Create</van-button>
            </div>
          </div>
        </van-popup>

        <!-- Add ingredient (name-only) — owner 2026-09-28 Osmo: Menu Register folded into Recipe & Cost -->
        <van-popup v-model:show="addIng.show" position="bottom" round class="psv-pick">
          <div style="padding:16px">
            <div class="psv-pick__title" style="margin-bottom:12px">➕ ဟင်းခံ အသစ် / Add ingredient</div>
            <van-field id="addIngName" v-model="addIng.name" label="Name" placeholder="e.g. ဆန်, ဆီ, ကြက်ဥ" @keyup.enter="saveAddIngredient" />
            <div class="psv-dim" style="font-size:12px;margin:4px 12px 8px">🍚 ဟင်းခံ (ingredient) — ရောင်းစရာ မဟုတ်ဘူး။ Stock-In မှာ ဝယ်ပြီး ယူနစ်/အချိုးအစား သတ်မှတ်နိုင်ပါတယ်။</div>
            <div style="display:flex;gap:8px;margin-top:12px;position:sticky;bottom:0;background:var(--pv-card,#111a2e);padding:10px 0 4px;z-index:5">
              <van-button block plain @click="addIng.show = false">Cancel</van-button>
              <van-button block type="primary" :loading="addIng.saving" @click="saveAddIngredient">Add</van-button>
            </div>
          </div>
        </van-popup>
        </template>
      </div>
    `,
    setup() {
      const tab = ref(0);
      const loading = ref(true);
      const refreshing = ref(false);
      const list = ref([]);
      const summary = ref({ revenue: 0, theoretical_cost: 0, food_cost_pct: null });
      const month = ref(PSV.monthMMT());
      const ingData = reactive({ items: [], suggested: [] });
      const ingPickerShow = ref(false);
      const editor = reactive({ show: false, item: null, rows: [], saving: false });
      const newIng = reactive({ show: false, name: "", base_unit: "g", purchase_unit: "", base_per_purchase: null, kind: null, cost_basis: null, saving: false, details: "" });
      const newDish = reactive({ show: false, name: "", category: "Food", selling_price: null, saving: false, item_type: "dish" });
      const addIng = reactive({ show: false, name: "", saving: false });
      const editingPrice = ref(false);
      const priceDraft = ref(null);
      const priceSaving = ref(false);
      const ingNamePickShow = ref(false);
      const costBasis = ref("fifo");
      const variantGroups = ref([]);
      const variantMappings = ref({});
      const mergedCount = computed(() => Object.keys(variantMappings.value).length);
      const merge = reactive({ show: false, canonical: "", variants: "", saving: false });
      const staff = PSV.getStaff() || {};
      const isAdmin = computed(() => String((staff && staff.role) || "").toLowerCase() === "admin");

      // ── Category grouping + filter (owner 2026-09-29 Osmo: "Category အလိုက်ပြပေးပါ") ──
      // Items carry `category` from /api/menu/costs; unknown/empty falls back to "အခြား (Other)".
      // The chip row filters every item tab and the "All items" tab is rendered grouped by category.
      const catActive = ref("");
      const catLabel = (c) => {
        const v = (c == null ? "" : String(c)).trim();
        return v || "အခြား (Other)";
      };
      const cats = computed(() => {
        const m = new Map();
        for (const it of list.value) {
          const k = catLabel(it && it.category);
          m.set(k, (m.get(k) || 0) + 1);
        }
        return Array.from(m.entries())
          .map(([name, n]) => ({ name: name, n: n }))
          .sort((a, b) => a.name.localeCompare(b.name));
      });
      const inCat = (it) => !catActive.value || catLabel(it && it.category) === catActive.value;
      const all = computed(() => list.value.filter(inCat));
      const costed = computed(() => list.value.filter((i) => i.has_recipe && inCat(i)));
      const dishes = computed(() => list.value.filter((i) => i.item_type === "dish" && inCat(i)));
      const resale = computed(() => list.value.filter((i) => i.item_type !== "dish" && inCat(i)));
      const allGroups = computed(() => {
        const m = new Map();
        for (const it of all.value) {
          const k = catLabel(it && it.category);
          if (!m.has(k)) m.set(k, []);
          m.get(k).push(it);
        }
        return Array.from(m.entries())
          .map(([cat, items]) => ({ cat: cat, items: items }))
          .sort((a, b) => a.cat.localeCompare(b.cat));
      });
      const splitDish = computed(() => (summary.value.split && summary.value.split.dish) || {});
      const splitResale = computed(() => (summary.value.split && summary.value.split.resale) || {});
      // 🍳 ဟင်းပွဲ vs 🛒 Ready-made — different margins, shown separately.
      function splitMarginTxt(g) {
        if (g == null || Number(g.revenue || 0) <= 0) return "—";
        const m = (g.gross_margin != null) ? Number(g.gross_margin) : (Number(g.revenue || 0) - Number(g.theoretical_cost || 0));
        const p = (g.margin_pct != null) ? Number(g.margin_pct) : null;
        return "margin " + fKsR(m) + (p == null ? "" : (" (" + p + "%)"));
      }
      const sumPct = computed(() => (summary.value.food_cost_pct == null ? "—" : (Number(summary.value.food_cost_pct) || 0) + "%"));
      const sumWarn = computed(() => summary.value.food_cost_pct != null && Number(summary.value.food_cost_pct) > 35);
      const sumColor = computed(() => {
        const p = Number(summary.value.food_cost_pct);
        if (summary.value.food_cost_pct == null) return "var(--psv-text-dim, #64748b)";
        if (p <= 35) return "#34d399";
        if (p <= 40) return "#fbbf24";
        return "#f87171";
      });

      const reviewIngredients = computed(() => ingData.items.filter((i) => i.kind === "ingredient"));
      const reviewProducts = computed(() => ingData.items.filter((i) => i.kind === "product"));

      function pct(it) {
        if (!it || it.food_cost_pct == null) return "—";
        return (Number(it.food_cost_pct) || 0) + "%";
      }
      function pillClass(it) {
        const s = (it && it.status) || "unknown";
        if (s === "ok") return "psv-pill--ok";
        if (s === "warn") return "psv-pill--warn";
        if (s === "high") return "psv-pill--danger";
        return "psv-pill--dim";
      }
      function typeBadge(it) {
        return (it && it.item_type === "dish") ? "🍳 ဟင်းပွဲ" : "🛒 အဆင်သင့်";
      }
      function dishLabel(it) {
        if (!it) return "";
        return it.has_recipe ? ("Cost " + fKsR(it.portion_cost) + " · +" + fKsR(it.margin)) : "No recipe — tap to add";
      }
      function resaleLabel(it) {
        if (!it) return "";
        return it.no_purchase_yet ? "No purchase yet" : ("Cost " + fKsR(it.unit_cost) + " · +" + fKsR(it.margin));
      }
      function costLabel(it) {
        if (!it) return "";
        return it.item_type === "dish" ? dishLabel(it) : resaleLabel(it);
      }
      function hasCostPill(it) {
        if (!it) return false;
        if (it.item_type === "dish") return !!it.has_recipe;
        return !it.no_purchase_yet;
      }
      // Unit-cost text for a stock item — shows the chosen-basis cost PLUS the
      // last purchase price + date and the weighted average (owner 2026-09-28).
      function shortDate(s) {
        if (!s) return "";
        const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (!m) return String(s).slice(0, 10);
        const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
        return MON[parseInt(m[2], 10) - 1] + " " + parseInt(m[3], 10);
      }
      function unitCostText(it) {
        if (!it) return "";
        const u = it.unit_label || "pcs";
        if (it.display_cost == null) return "No purchase yet · " + u;
        const basis = it.effective_cost_basis || "fifo";
        let s = fKsR(it.display_cost) + " Ks / " + u;
        if (basis === "fifo" && it.fifo_layer_cost != null) {
          s += " · FIFO" + (it.fifo_est ? " (est.)" : "") + " " + fKsR(it.fifo_layer_cost);
          if (it.fifo_layer_date) s += " (" + shortDate(it.fifo_layer_date) + ")";
          if (it.fifo_remaining != null) s += " · left " + fKsR(it.fifo_remaining);
          if (it.on_hand_est != null) s += " · on-hand " + fKsR(it.on_hand_est);
        }
        if (basis === "last" && it.last_purchase_price != null) {
          s += " · last " + fKsR(it.last_purchase_price) + (it.last_purchase_date ? " (" + shortDate(it.last_purchase_date) + ")" : "");
        }
        if (it.weighted_avg_cost != null) s += " · avg " + fKsR(it.weighted_avg_cost);
        return s;
      }
      // Compact one-line cost for the list rows (owner Osmo 2026-09-29 "ရှုပ်နေတယ်"):
      // FIFO / last / avg / left / on-hand detail moved into the unit editor sheet.
      // Stock qty (remaining/on-hand) appended so ingredient stock is visible (owner Osmo 2026-10-04).
      function fmtQty(n) {
        if (n == null || n === "" || isNaN(Number(n))) return null;
        const v = Math.round(Number(n) * 100) / 100;
        let s = String(v);
        if (s.indexOf(".") >= 0) s = s.replace(/\.?0+$/, "");
        return s;
      }
      function stockShort(it) {
        if (!it) return "";
        const u = it.unit_label || it.base_unit || "pcs";
        let q = it.on_hand_est;
        if (q == null) q = it.fifo_remaining;
        if (q == null) q = it.total_qty;
        const f = fmtQty(q);
        if (f == null) return "";
        return " · left " + f + " " + u;
      }
      function unitCostShort(it) {
        if (!it) return "";
        const u = it.unit_label || "pcs";
        if (it.display_cost == null) return "No purchase yet · " + u + stockShort(it);
        const basis = it.effective_cost_basis || "fifo";
        return fKsR(it.display_cost) + " Ks / " + u + (basis === "fifo" ? "" : (" · " + (basis === "last" ? "last" : "avg"))) + stockShort(it);
      }
      const ingPickerItems = computed(() => {
        const out = [];
        for (const i of ingData.items) {
          if (i.kind !== "ingredient") continue;
          out.push({ value: i.name, label: i.name, sub: unitCostText(i), group: "ဟင်းခံပစ္စည်းများ (Ingredients)" });
        }
        out.push({ value: "__new__", label: "➕ New ingredient…", sub: "Set base unit & conversion", group: "➕ Add", icon: "🧂" });
        out.push({ value: "__stockin__", label: "➕ Ingredient အသစ် — Stock-In မှာ ထည့်ပါ ➜", sub: "ဝယ်ယူပြီးတဲ့ ကုန်ကြမ်း မရှိသေးရင် Stock-In သွားပါ", group: "➕ Add", icon: "📥" });
        return out;
      });

      const ingNamePickItems = computed(() => {
        const out = [];
        for (const i of ingData.items) {
          if (i.kind !== "ingredient") continue;
          out.push({ value: i.name, label: i.name, sub: unitCostText(i), group: "ဟင်းခံပစ္စည်းများ (Ingredients)" });
        }
        return out;
      });

      // One-tap purchase-unit presets (owner 2026-09-28): ပိဿာ=1632g, ကျပ်သား=16.3293g (1 ပိဿာ = 100 ကျပ်သား),
      // kg=1000g, litre=1000ml, ထုပ်/ဗူး (no fixed size), pcs=1.
      const purchasePresets = [
        { u: "ပိဿာ", label: "ပိဿာ (1632 g)" },
        { u: "ကျပ်သား", label: "ကျပ်သား (16.3293 g)" },
        { u: "kg", label: "kg (1000 g)" },
        { u: "litre", label: "လီတာ litre (1000 ml)" },
        { u: "ထုပ်", label: "ထုပ် pack" },
        { u: "ဗူး", label: "ဗူး bottle/tin" },
        { u: "pcs", label: "pcs" },
      ];
      const PRESET_BPP = { "ပိဿာ": 1632, "ကျပ်သား": 16.3293, "kg": 1000, "litre": 1000, "pcs": 1 };
      function setPurchase(p) {
        newIng.purchase_unit = p.u;
        newIng.base_per_purchase = (PRESET_BPP[p.u] == null) ? null : PRESET_BPP[p.u];
      }
      function ingWavg(name) {
        const hit = ingData.items.find((i) => i.name === name);
        if (!hit) return null;
        const w = Number(hit.weighted_avg_cost);
        return (w == null || isNaN(w)) ? null : w;
      }
      const liveUnitCost = computed(() => {
        const wavg = ingWavg(newIng.name);
        const bpp = Number(newIng.base_per_purchase);
        if (wavg == null || !bpp || bpp <= 0) return null;
        const per = wavg / bpp;
        return per >= 100 ? String(Math.round(per)) : String(Math.round(per * 100) / 100);
      });

      const switchLabel = computed(() => (editor.item && editor.item.item_type === "dish")
        ? "🛒 အဆင်သင့်ပစ္စည်းအဖြစ် ပြောင်း (Ready-made)"
        : "🍳 ဟင်းပွဲအဖြစ် ပြောင်း (Made dish)");
      const switchHint = computed(() => (editor.item && editor.item.item_type === "dish")
        ? "အခု ဟင်းပွဲ (recipe နဲ့ တွက်) — ပြောင်းရင် ဝယ်ဈေးနဲ့ တွက်ပါမယ်။"
        : "အခု အဆင်သင့်ပစ္စည်း (ဝယ်ဈေးနဲ့ တွက်) — ပြောင်းရင် recipe နဲ့ တွက်ပါမယ်။");

      // Prominent cost block values (dish = live recipe totals; resale = purchase cost).
      const editorStats = computed(() => {
        const it = editor.item;
        if (!it) return { cost: null, food_cost_pct: null, margin: null };
        if (it.item_type === "dish") {
          const t = editorTotals.value;
          if (t.missing.length) return { cost: null, food_cost_pct: null, margin: null };
          const selling = Number(it.selling_price || 0);
          const margin = selling > 0 ? Math.round((selling - t.portion_cost) * 100) / 100 : null;
          return { cost: t.portion_cost, food_cost_pct: t.food_cost_pct, margin };
        }
        if (it.no_purchase_yet) return { cost: null, food_cost_pct: null, margin: null };
        const c = Number(it.unit_cost || 0);
        const selling = Number(it.selling_price || 0);
        const pctv = selling > 0 ? Math.round((c / selling) * 1000) / 10 : null;
        return { cost: c, food_cost_pct: pctv, margin: Math.round((selling - c) * 100) / 100 };
      });
      function editorCostText() {
        if (editor.item && editor.item.item_type === "resale" && editor.item.no_purchase_yet) return "No purchase yet";
        const c = editorStats.value.cost;
        return c == null ? "—" : (fKs(c) + " Ks");
      }
      function editorPctText() {
        const p = editorStats.value.food_cost_pct;
        return p == null ? "—" : (p + "%");
      }
      function editorMarginText() {
        if (editor.item && editor.item.item_type === "resale" && editor.item.no_purchase_yet) return "—";
        const m = editorStats.value.margin;
        return m == null ? "—" : (fKs(m) + " Ks");
      }
      const editorPctColor = computed(() => {
        const p = editorStats.value.food_cost_pct;
        if (p == null) return "var(--psv-text-dim, #64748b)";
        if (p <= 35) return "#047857";
        if (p <= 40) return "#b45309";
        return "#b91c1c";
      });

      async function loadAll() {
        loading.value = true;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/menu/costs", {}, 20000));
          list.value = Array.isArray(d) ? d : [];
        } catch (e) { list.value = []; }
        try {
          const r = PSV.unwrap(await PSV.apiCached("/api/menu/food-cost-report?month=" + month.value, {}, 20000));
          summary.value = r || summary.value;
        } catch (e) {}
        loading.value = false;
        refreshing.value = false;
      }
      async function loadIngredients(force) {
        try {
          const d = PSV.unwrap(await (force
            ? PSV.api("/api/menu/ingredients?kind=all")
            : PSV.apiCached("/api/menu/ingredients?kind=all", {}, 20000)));
          if (d) { ingData.items = d.items || []; ingData.suggested = d.suggested || []; }
        } catch (e) {}
        refreshing.value = false;
      }
      function variantNames(vs) {
        return (vs || []).map((v) => (v && v.variant_name) ? v.variant_name : v).join(", ");
      }
      async function loadCostBasis() {
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/menu/cost-basis", {}, 20000));
          if (d) costBasis.value = d.global || "fifo";
        } catch (e) {}
      }
      async function loadVariants() {
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/menu/ingredient-variants/candidates", {}, 20000));
          if (d) variantGroups.value = d.groups || [];
        } catch (e) {}
        try {
          const m = PSV.unwrap(await PSV.apiCached("/api/menu/ingredient-variants", {}, 20000));
          if (m) variantMappings.value = m.mappings || {};
        } catch (e) {}
      }
      async function setGlobalBasis(b) {
        if (b !== "fifo" && b !== "last" && b !== "average") return;
        haptic("light");
        try {
          await PSV.api("/api/menu/cost-basis", { method: "POST", headers: HJSON, body: JSON.stringify({ basis: b }) });
          PSV.invalidate("/api/menu");
          costBasis.value = b;
          await loadIngredients(true);
          showToast(b === "fifo" ? "FIFO နဲ့ တွက်မယ် ✓" : (b === "last" ? "နောက်ဆုံးဝယ်ဈေးနဲ့ တွက်မယ် ✓" : "ပျမ်းမျှဈေးနဲ့ တွက်မယ် ✓"), "success");
        } catch (e) { showToast("Error: " + e.message, "fail"); }
      }
      async function mergeGroup(g) {
        if (!g || !g.suggested_canonical) return;
        const vars = (g.members || []).filter((m) => m !== g.suggested_canonical);
        await doMergeNames(g.suggested_canonical, vars);
      }
      function openMerge() {
        merge.canonical = ""; merge.variants = ""; merge.saving = false; merge.show = true;
      }
      async function doMerge() {
        const canonical = (merge.canonical || "").trim();
        const vars = (merge.variants || "").split(",").map((s) => s.trim()).filter(Boolean);
        if (!canonical) { showToast("Canonical name is required", "fail"); return; }
        if (!vars.length) { showToast("Add at least one variant name", "fail"); return; }
        await doMergeNames(canonical, vars);
      }
      async function doMergeNames(canonical, vars) {
        merge.saving = true; haptic("medium");
        try {
          await PSV.api("/api/menu/ingredient-variants/merge", { method: "POST", headers: HJSON, body: JSON.stringify({ canonical_name: canonical, variant_names: vars }) });
          PSV.invalidate("/api/menu");
          merge.show = false;
          await Promise.all([loadIngredients(), loadVariants()]);
          showToast("ပေါင်းပြီး ✓ (" + canonical + " ← " + vars.join(", ") + ")", "success");
        } catch (e) { showToast("Error: " + e.message, "fail"); }
        finally { merge.saving = false; }
      }
      async function unmergeVariant(cname, variant) {
        if (!variant) return;
        const ok = await confirmBox("ပြန်ခွဲမလား? (unmerge)", cname + " ← " + variant + " ကို ပြန်ခွဲပါမယ်။ stock_in မထိပါ။", "ခွဲမယ်", "မလုပ်တော့ဘူး");
        if (!ok) return;
        try {
          await PSV.api("/api/menu/ingredient-variants/unmerge", { method: "POST", headers: HJSON, body: JSON.stringify({ variant_name: variant }) });
          PSV.invalidate("/api/menu");
          await Promise.all([loadIngredients(), loadVariants()]);
          showToast("ခွဲပြီး ✓", "success");
        } catch (e) { showToast("Error: " + e.message, "fail"); }
      }

      async function openEditor(it) {
        haptic("light");
        editor.item = it;
        editor.rows = [];
        editor.show = true;
        await loadIngredients();
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/menu/recipe?item=" + encodeURIComponent(it.item_name), {}, 20000));
          editor.rows = (d && d.rows) ? d.rows.map((r) => ({ ...r, qty_per_portion: Number(r.qty_per_portion), waste_pct: Number(r.waste_pct) })) : [];
        } catch (e) { editor.rows = []; }
      }
      function closeEditor() { editor.show = false; editor.item = null; editor.rows = []; loadAll(); }

      function lineCost(r) {
        let val;
        if (r && r.unit_cost_per_base != null) {
          const lc = Number(r.qty_per_portion || 0) * Number(r.unit_cost_per_base) * (1 + Number(r.waste_pct || 0) / 100);
          val = fKs(lc) + " Ks";
        } else {
          val = r && r.line_cost != null ? fKs(r.line_cost) + " Ks" : "—";
        }
        if (r && r.cost_basis) {
          val += " · " + (r.cost_basis === "fifo" ? ("FIFO" + (r.fifo_est ? " (est.)" : "")) : r.cost_basis);
        }
        return val;
      }
      const editorTotals = computed(() => {
        let total = 0; let missing = [];
        for (const r of editor.rows) {
          if (r.unit_cost_per_base == null) { missing.push(r.ingredient); continue; }
          total += Number(r.qty_per_portion || 0) * Number(r.unit_cost_per_base) * (1 + Number(r.waste_pct || 0) / 100);
        }
        const selling = Number((editor.item && editor.item.selling_price) || 0);
        const pctv = selling > 0 && !missing.length ? Math.round((total / selling) * 1000) / 10 : null;
        return { portion_cost: Math.round(total * 100) / 100, food_cost_pct: pctv, missing };
      });

      function goStockIn() { haptic("light"); router.push("/inventory"); }

      function pickIngredient(v) {
        if (v === "__new__") {
          newIng.name = ""; newIng.base_unit = "g"; newIng.purchase_unit = ""; newIng.base_per_purchase = null; newIng.kind = null; newIng.cost_basis = null;
          newIng.show = true;
          return;
        }
        if (v === "__stockin__") { goStockIn(); return; }
        if (!editor.rows.some((r) => r.ingredient === v)) {
          const hit = ingData.items.find((i) => i.name === v);
          editor.rows.push({
            id: null, ingredient: v, qty_per_portion: 1, waste_pct: 0,
            base_unit: (hit && hit.base_unit) || "g",
            line_cost: null,
            unit_cost_per_base: (hit && hit.cost_per_base_unit != null) ? Number(hit.cost_per_base_unit) : null,
          });
        }
        haptic("light");
      }
      function removeRow(ri) {
        const r = editor.rows[ri];
        editor.rows.splice(ri, 1);
        if (r && r.id) {
          PSV.api("/api/menu/recipe?id=" + r.id, { method: "DELETE" }).then(() => PSV.invalidate("/api/menu")).catch(() => {});
        }
      }
      function openNewDish() {
        newDish.name = ""; newDish.category = "Food"; newDish.selling_price = null; newDish.saving = false;
        newDish.item_type = "dish";
        newDish.show = true;
      }
      // Owner 2026-09-29 (Osmo): Vant puts the `id` on the <input> itself, not on a
      // wrapper — the old "#addIngName input" selector matched nothing, so the field was
      // never focused and typing went nowhere. Handle both shapes + re-focus once the
      // bottom-sheet slide-in finished (Android keyboards attach more reliably then).
      function focusAddIngInput() {
        try {
          const host = document.querySelector("#addIngName");
          const el = (!host) ? null
            : ((host.tagName === "INPUT" || host.tagName === "TEXTAREA") ? host : host.querySelector("input,textarea"));
          if (!el) return;
          el.focus();
          try { const n = el.value.length; el.setSelectionRange(n, n); } catch (_e) {}
        } catch (_e) {}
      }
      function openAddIngredient() {
        addIng.name = ""; addIng.saving = false; addIng.show = true;
        nextTick(focusAddIngInput);
        setTimeout(focusAddIngInput, 350);
      }
      // Owner 2026-09-29 (Osmo): read the text straight out of the box, not just the model —
      // while an IME composition is open the model can lag one syllable behind. Blurring first
      // makes the keyboard commit whatever it is still composing.
      function commitAndReadAddIng() {
        try {
          const host = document.querySelector("#addIngName");
          const el = (!host) ? null
            : ((host.tagName === "INPUT" || host.tagName === "TEXTAREA") ? host : host.querySelector("input,textarea"));
          if (el) {
            try { el.blur(); } catch (_e) {}
            return el.value;
          }
        } catch (_e) {}
        return addIng.name || "";
      }
      async function saveAddIngredient() {
        const name = String(commitAndReadAddIng() || addIng.name || "").trim();
        if (!name) { showToast("Name is required", "fail"); return; }
        addIng.saving = true; haptic("medium");
        try {
          await PSV.api("/api/menu/register", { method: "POST", headers: HJSON, body: JSON.stringify({ item_name: name, type: "ingredient" }) });
          PSV.invalidate("/api/menu");
          PSV.invalidate("/api/stock/pick-items");
          addIng.show = false;
          await Promise.all([loadIngredients(true), loadAll()]);
          showToast("ဟင်းခံ ထည့်ပြီး ✓", "success");
        } catch (e) { showToast("Error: " + e.message, "fail"); }
        finally { addIng.saving = false; }
      }
      async function saveNewDish() {
        const name = (newDish.name || "").trim();
        if (!name) { showToast("Name is required", "fail"); return; }
        const price = Number(newDish.selling_price);
        if (isNaN(price) || price < 0) { showToast("Enter a valid selling price (≥ 0)", "fail"); return; }
        const category = (newDish.category || "Food").trim() || "Food";
        newDish.saving = true; haptic("medium");
        try {
          const d = PSV.unwrap(await PSV.api("/api/menu/item", { method: "POST", headers: HJSON, body: JSON.stringify({ item_name: name, category: category, unit_price: price, item_type: newDish.item_type || "dish" }) }));
          PSV.invalidate("/api/menu");
          newDish.show = false;
          await loadAll();
          showToast("Item created ✓", "success");
          if ((newDish.item_type || "dish") === "dish") {
            await openEditor({ item_name: (d && d.item_name) || name, selling_price: price, category: category, has_recipe: false, item_type: "dish" });
          }
        } catch (e) { showToast("Error: " + e.message, "fail"); }
        finally { newDish.saving = false; }
      }
      function startEditPrice() {
        editingPrice.value = true;
        priceDraft.value = Number((editor.item && editor.item.selling_price) || 0);
        // Owner 2026-09-29: bring the inline editor into view + focus it, so the keyboard can never
        // hide the Save button ("Price update ကော လုပ်လို့မရဘူး").
        nextTick(() => {
          setTimeout(() => {
            try {
              const box = document.querySelector("#psv-price-edit");
              if (!box) return;
              box.scrollIntoView({ block: "center" });
              const i = box.querySelector("input");
              if (i) i.focus();
            } catch (_e) {}
          }, 300);
        });
      }
      async function savePrice() {
        if (!editor.item) return;
        const p = Number(priceDraft.value);
        if (isNaN(p) || p < 0) { showToast("Enter a valid price (≥ 0)", "fail"); return; }
        priceSaving.value = true; haptic("light");
        try {
          await PSV.api("/api/menu/item", { method: "PATCH", headers: HJSON, body: JSON.stringify({ item_name: editor.item.item_name, unit_price: p }) });
          PSV.invalidate("/api/menu");
          editor.item.selling_price = p;
          editingPrice.value = false;
          showToast("Price updated ✓", "success");
        } catch (e) { showToast("Error: " + e.message, "fail"); }
        finally { priceSaving.value = false; }
      }
      async function switchType() {
        if (!editor.item) return;
        const isDish = editor.item.item_type === "dish";
        const target = isDish ? "resale" : "dish";
        let ok;
        if (isDish) {
          ok = await confirmBox(
            "အဆင်သင့်ပစ္စည်းအဖြစ် ပြောင်းမလား? (Ready-made)",
            "ဒီပစ္စည်းကို ဝယ်ဈေးနဲ့ ကုန်ကျစရိတ်တွက်ပါမယ် (recipe မလို)။ သိမ်းထားတဲ့ recipe တန်းတွေ ဖျက်ပါမယ်။",
            "ပြောင်းမယ်", "မလုပ်တော့ဘူး", true);
        } else {
          ok = await confirmBox(
            "ဟင်းပွဲအဖြစ် ပြောင်းမလား? (Made dish)",
            "ဒီပစ္စည်းကို recipe နဲ့ ကုန်ကျစရိတ်တွက်ပါမယ်။ Ingredient တွေ ထည့်ရပါမယ်။",
            "ပြောင်းမယ်", "မလုပ်တော့ဘူး");
        }
        if (!ok) return;
        try {
          if (isDish && editor.item.has_recipe) {
            for (const r of editor.rows) {
              if (r && r.id) await PSV.api("/api/menu/recipe?id=" + r.id, { method: "DELETE" }).catch(() => {});
            }
          }
          await PSV.api("/api/menu/item", { method: "PATCH", headers: HJSON, body: JSON.stringify({ item_name: editor.item.item_name, item_type: target }) });
          PSV.invalidate("/api/menu");
          editor.show = false;
          await loadAll();
          showToast(isDish ? "အဆင်သင့်ပစ္စည်းအဖြစ် ပြောင်းပြီး ✓" : "ဟင်းပွဲအဖြစ် ပြောင်းပြီး ✓", "success");
        } catch (e) { showToast("Error: " + e.message, "fail"); }
      }
      async function setKind(it, kind) {
        if (!it || it.kind === kind) return;
        haptic("light");
        const prevKind = it.kind, prevExplicit = it.explicit_kind;
        it.kind = kind;               // optimistic update FIRST — instant reflow
        it.explicit_kind = kind;
        try {
          await PSV.api("/api/menu/ingredients/kind", { method: "POST", headers: HJSON, body: JSON.stringify({ name: it.name || it.item_name, kind }) });
          PSV.invalidate("/api/menu");
          await loadIngredients(true);   // force a fresh (non-cached) reload
          showToast(kind === "ingredient" ? "🍚 ဟင်းခံအဖြစ် သတ်မှတ်ပြီး ✓" : "🛒 ပစ္စည်းအဖြစ် သတ်မှတ်ပြီး ✓", "success");
        } catch (e) {
          it.kind = prevKind; it.explicit_kind = prevExplicit;   // rollback on failure
          showToast("Error: " + e.message, "fail");
        }
      }
      function openUnitEditor(it) {
        if (!it) return;
        newIng.details = unitCostText(it);  // full FIFO/last/avg/stock detail (list stays short)
        newIng.name = it.name;
        newIng.base_unit = it.base_unit || "g";
        newIng.purchase_unit = it.purchase_unit || "";
        newIng.base_per_purchase = (it.base_per_purchase != null && Number(it.base_per_purchase) > 1) ? Number(it.base_per_purchase) : null;
        newIng.kind = it.kind || null;
        newIng.cost_basis = it.explicit_cost_basis || null;
        newIng.show = true;
      }
      async function saveIngredient() {
        const name = (newIng.name || "").trim();
        if (!name) { showToast("Name is required", "fail"); return; }
        newIng.saving = true;
        try {
          const body = { name: name, base_unit: newIng.base_unit || "g", purchase_unit: newIng.purchase_unit || null };
          if (newIng.kind) body.kind = newIng.kind;
          if (newIng.base_per_purchase != null && Number(newIng.base_per_purchase) > 0) body.base_per_purchase = Number(newIng.base_per_purchase);
          body.cost_basis = newIng.cost_basis || null;
          await PSV.api("/api/menu/ingredients", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
          PSV.invalidate("/api/menu");
          newIng.show = false;
          await loadIngredients();
          if (!editor.rows.some((r) => r.ingredient === name)) {
            editor.rows.push({ id: null, ingredient: name, qty_per_portion: 1, waste_pct: 0, base_unit: newIng.base_unit || "g", line_cost: null, unit_cost_per_base: null });
          }
          showToast("Ingredient added", "success");
        } catch (e) { showToast("Error: " + e.message, "fail"); }
        finally { newIng.saving = false; }
      }
      async function saveRecipe() {
        if (!editor.item) return;
        editor.saving = true; haptic("medium");
        try {
          for (const r of editor.rows) {
            if (!r.ingredient) continue;
            await PSV.api("/api/menu/recipe", {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ menu_item: editor.item.item_name, ingredient: r.ingredient, qty_per_portion: Number(r.qty_per_portion) || 0, waste_pct: Number(r.waste_pct) || 0 }),
            });
          }
          PSV.invalidate("/api/menu");
          showToast("Recipe saved ✓", "success");
          closeEditor();
        } catch (e) { showToast("Error: " + e.message, "fail"); }
        finally { editor.saving = false; }
      }

      function onIngredientsData(e) {
        const p = (e && e.detail && e.detail.path) || "";
        if (p.indexOf("/api/menu/ingredients") >= 0) loadIngredients();
      }
      // ── Delete (owner 2026-09-29 Osmo: "Delete btn ကော ထည့်ပေးပါ မှားသွားလို့",
      //    then: "Ingredients က နေ ပြန်ဖျက်မရဘူး ဖြစ်နေတယ် ကြက်ဥကို") ──
      // When the server refuses, it sends a machine-readable `reason`, so the app offers the
      // right next step instead of a dead end: move a sold product to 🛒 Products, wipe the
      // purchase history, or drop the recipe lines — each behind its own explicit confirm.
      // Confirm prompt built from plain DOM + inline styles: no framework, no stylesheet and no
      // teleport target involved, so it cannot fail silently in a WebView (owner 2026-09-29:
      // "နှိပ်ရင် ဘာမှ မပေါ်ဘူး" — the Vant dialog simply did not render on his phone).
      function askConfirm(title, message) {
        return new Promise((resolve) => {
          let settled = false;
          let wrap = null;
          const finish = (v) => {
            if (settled) return;
            settled = true;
            try { if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap); } catch (_e) {}
            resolve(v);
          };
          try {
            const existing = document.querySelector('[data-psv-confirm]');
            if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
            wrap = document.createElement("div");
            wrap.setAttribute("data-psv-confirm", "1");
            wrap.style.cssText = "position:fixed;left:0;right:0;top:0;bottom:0;z-index:2147483000;" +
              "background:rgba(3,7,18,.74);display:flex;align-items:center;justify-content:center;padding:18px;";
            const box = document.createElement("div");
            box.style.cssText = "width:100%;max-width:360px;max-height:78vh;overflow:auto;background:#111a2e;" +
              "border:1px solid #26304d;border-radius:16px;padding:18px 16px;color:#e5e9f2;font-family:inherit;" +
              "box-shadow:0 24px 60px rgba(0,0,0,.55);";
            const h = document.createElement("div");
            h.textContent = title || "";
            h.style.cssText = "font-weight:800;font-size:15px;margin:0 0 8px;color:#e5e9f2;";
            const m = document.createElement("div");
            m.textContent = message || "";
            m.style.cssText = "font-size:13px;line-height:1.65;color:#c3cbdd;white-space:pre-wrap;word-break:break-word;";
            const row = document.createElement("div");
            row.style.cssText = "display:flex;gap:8px;margin-top:16px;";
            const mk = (label, primary) => {
              const b = document.createElement("button");
              b.type = "button";
              b.textContent = label;
              b.style.cssText = "flex:1;min-height:46px;padding:10px 12px;border-radius:12px;font-size:14px;" +
                "font-weight:700;font-family:inherit;border:1px solid " + (primary ? "#ef4444" : "#2c3752") + ";" +
                "background:" + (primary ? "#ef4444" : "#1b2740") + ";color:" + (primary ? "#ffffff" : "#e5e9f2") + ";";
              return b;
            };
            const cancel = mk("မလုပ်တော့ဘူး", false);
            const ok = mk("ဟုတ်ကဲ့ / OK", true);
            const onCancel = (e) => { try { e.stopPropagation(); } catch (_e) {} finish(false); };
            const onOk = (e) => { try { e.stopPropagation(); } catch (_e) {} finish(true); };
            cancel.addEventListener("click", onCancel);
            cancel.addEventListener("touchend", onCancel);
            ok.addEventListener("click", onOk);
            ok.addEventListener("touchend", onOk);
            wrap.addEventListener("click", (e) => { if (e.target === wrap) finish(false); });
            row.appendChild(cancel);
            row.appendChild(ok);
            box.appendChild(h);
            box.appendChild(m);
            box.appendChild(row);
            wrap.appendChild(box);
            document.body.appendChild(wrap);
            try { haptic("light"); } catch (_e) {}
            return;
          } catch (_e) {
            try { if (wrap && wrap.parentNode) wrap.parentNode.removeChild(wrap); } catch (_e2) {}
            try { resolve(!!window.confirm(String(message || title || ""))); } catch (_e3) { resolve(false); }
          }
        });
      }

      function errDetail(e) {
        // The API wraps the structured refusal under `detail` or `error` depending on the
        // exception handler in play — accept both so the prompts always see `reason`.
        const b = (e && e.body) || null; if (!b) return null;
        const d = b.detail || b.error || null;
        return (d && typeof d === 'object') ? d : null;
      }
      async function deleteMenuItem(nm, opts) {
        const o = opts || {};
        return PSV.unwrap(await PSV.api("/api/menu/item?item_name=" + encodeURIComponent(nm) + (o.purge ? "&purge=1" : ""), { method: "DELETE" }));
      }
      async function deleteIngredientRow(nm, opts) {
        const o = opts || {};
        return PSV.unwrap(await PSV.api("/api/menu/ingredients?name=" + encodeURIComponent(nm)
          + (o.force ? "&force=1" : "") + (o.purge ? "&purge=1" : ""), { method: "DELETE" }));
      }
      async function afterDelete(nm, res) {
        const d = res || {};
        let extra = "";
        if (d.moved_to_product) extra = " (🛒 Products ထဲ ရွှေ့သွားတယ်)";
        if (d.purged && d.purged.stock_in) extra += " · ဝယ်မှတ်တမ်း " + d.purged.stock_in + " ဖျက်ပြီး";
        if (d.recipe_rows_removed) extra += " · recipe လိုင်း " + d.recipe_rows_removed + " ဖျက်ပြီး";
        showToast("ဖျက်ပြီး ✓ " + nm + extra, "success");
        PSV.invalidate("/api/menu");
        await Promise.all([loadIngredients(true), loadAll()]).catch(() => {});
      }
      async function moveToProducts(it) {
        await setKind(it, "product");
        showToast("🛒 ရောင်းစရာ ပစ္စည်း (Products) ထဲ ရွှေ့ပြီး ✓ — မှတ်တမ်းတွေ မပျက်ဘူး", "success");
        PSV.invalidate("/api/menu");
        await Promise.all([loadIngredients(true), loadAll()]).catch(() => {});
      }

      async function confirmDeleteItem(it) {
        const nm = it && it.item_name; if (!nm) return;
        if (!(await askConfirm("ဖျက် မှာ သေချာလား? / Delete item",
            '"' + nm + '" ကို menu ထဲကနေ ဖျက်မယ်။\n\nဝယ်/ရောင်း မှတ်တမ်း ရှိပြီးသားဆိုရင် system က ကာကွယ်ထားတယ် — ဘာလုပ်လို့ရလဲ ရှင်းပြမယ်။'))) return;
        haptic("medium");
        const opts = {};
        for (let guard = 0; guard < 4; guard++) {
          try {
            const res = await deleteMenuItem(nm, opts);
            await afterDelete(nm, res);
            return;
          } catch (e) {
            const d = errDetail(e);
            if (d && d.reason === "has_history" && !opts.purge) {
              const list = Object.keys(d.blockers || {}).map((k) => k + ":" + d.blockers[k]).join(", ");
              if (await askConfirm("ဝယ် / stock မှတ်တမ်း ရှိတယ်",
                  (d.error || "") + "\n\nမှတ်တမ်း (" + list + ") တွေပါ ဖျက်ပြီး ဆက်မလား?")) { opts.purge = 1; continue; }
              return;
            }
            showToast(String((e && e.message) || e), "fail");
            return;
          }
        }
      }

      async function confirmDeleteIngredient(it) {
        const nm = it && it.name; if (!nm) return;
        if (!(await askConfirm("ဖျက် မှာ သေချာလား? / Delete ingredient",
            '"' + nm + '" ကို ingredient စာရင်းထဲကနေ ဖျက်မယ်။\n\nဝယ်/ရောင်း မှတ်တမ်း ရှိရင် ဖျက်လို့ မရဘူး — အဲ့ဒါက report ကာကွယ်ချက်ပါ။'))) return;
        haptic("medium");
        const opts = {};
        for (let guard = 0; guard < 4; guard++) {
          try {
            const res = await deleteIngredientRow(nm, opts);
            await afterDelete(nm, res);
            return;
          } catch (e) {
            const d = errDetail(e);
            const reason = d && d.reason;
            if (reason === "used_in_recipes" && !opts.force) {
              if (await askConfirm("Recipe ထဲ အသုံးပြုနေတယ် / Used in recipes",
                  (d.error || "") + "\n\nrecipe လိုင်းတွေပါ ဖျက်ပြီး ဆက်မလား?")) { opts.force = 1; continue; }
              return;
            }
            if (reason === "has_purchases" && !opts.purge) {
              if (await askConfirm("ဝယ်မှတ်တမ်း ရှိတယ် / Purchase history",
                  (d.error || "") + "\n\nဝယ်မှတ်တမ်း (" + (d.purchase_rows || 0) + ") + FIFO layer (" + (d.layer_rows || 0)
                  + ") တွေပါ ဖျက်မယ် — food-cost report က ဒီဝယ်စရိတ် ပါတော့မယ် မဟုတ်ဘူး။ ဆက်မလား?")) { opts.purge = 1; continue; }
              return;
            }
            if (reason === "sellable_item" || reason === "has_sales") {
              if (d.suggest === "move_to_product") {
                if (await askConfirm("ရောင်းရတဲ့ ပစ္စည်း / Sold product",
                    (d.error || "") + "\n\n🛒 Products စာရင်းထဲ ရွှေ့ပေးမလား? (ဝယ်/ရောင်း မှတ်တမ်း အကုန် ကျန်မယ်)")) {
                  try { await moveToProducts(it); } catch (e2) { showToast(String((e2 && e2.message) || e2), "fail"); }
                }
              } else {
                showToast(String((e && e.message) || e), "fail");
              }
              return;
            }
            showToast(String((e && e.message) || e), "fail");
            return;
          }
        }
      }

      onMounted(() => {
        if (isAdmin.value) { loadAll(); loadIngredients(); loadCostBasis(); loadVariants(); }
        window.addEventListener("psv:data", onIngredientsData);
      });
      onUnmounted(() => { window.removeEventListener("psv:data", onIngredientsData); });
      return {
        tab, loading, refreshing, list, all, costed, dishes, resale, splitDish, splitResale, splitMarginTxt,
        summary, month, sumPct, sumWarn, sumColor,
        pct, pillClass, fKs, fKsR, openEditor, closeEditor, lineCost, editorTotals,
        typeBadge, dishLabel, resaleLabel, costLabel, hasCostPill,
        catActive, cats, allGroups, catLabel,
        unitCostText, unitCostShort, shortDate, reviewIngredients, reviewProducts, setKind, openUnitEditor,
        ingPickerShow, ingPickerItems, pickIngredient, removeRow,
        newIng, saveIngredient, saveRecipe, editor, isAdmin, goStockIn,
        newDish, openNewDish, saveNewDish,
        addIng, openAddIngredient, saveAddIngredient,
        confirmDeleteItem, confirmDeleteIngredient,
        editingPrice, priceDraft, priceSaving, startEditPrice, savePrice, switchType,
        ingNamePickShow, ingNamePickItems, purchasePresets, setPurchase, liveUnitCost,
        switchLabel, switchHint, editorStats, editorCostText, editorPctText, editorMarginText, editorPctColor,
        costBasis, variantGroups, variantMappings, mergedCount, merge,
        setGlobalBasis, mergeGroup, openMerge, doMerge, unmergeVariant, variantNames,
      };
    },
  };

  // ── VIEW: Reports (today) ───────────────────────────────
  const Reports = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Today's Summary" back="/more" />
        <van-skeleton title :row="4" v-if="loading" style="margin:12px" />
        <template v-else>
          <div v-if="!stats" class="psv-empty">Summary unavailable — pull to refresh</div>
          <template v-else>
            <van-cell-group inset title="Totals" style="margin-top:8px">
              <van-cell title="Sales total" :value="fKs(stats.today_revenue) + ' Ks'" />
              <van-cell title="Food & drink" :value="fKs(foodTotal) + ' Ks'" />
              <van-cell title="Transactions" :value="String(stats.sales_count ?? '-') + ' · ' + String(stats.today_bookings ?? '-') + ' bookings'" />
              <van-cell title="Active players" :value="String(stats.active_players ?? '-') + ' · ' + String(stats.total_members ?? '-') + ' members'" />
            </van-cell-group>
            <van-cell-group inset title="Per staff" style="margin-top:14px">
              <van-cell v-for="s in byStaff" :key="s.staff_name" :title="s.staff_name || '—'" :label="s.count + ' sale(s) · food ' + fKs(s.food) + ' Ks'" :value="fKs(s.net) + ' Ks'" />
              <van-cell v-if="!byStaff.length" title="No sales yet today" />
            </van-cell-group>
            <van-cell-group inset title="Low stock" style="margin-top:14px">
              <van-cell v-for="a in lowStock" :key="a.id" :title="a.item_name" :label="'Qty ' + a.quantity + ' / reorder ' + a.reorder_level">
                <template #value><van-tag :type="a.status === 'critical' ? 'danger' : 'warning'">{{ a.status }}</van-tag></template>
              </van-cell>
              <van-cell v-if="!lowStock.length" title="All good" label="No items below reorder level" />
            </van-cell-group>
            <div style="padding:14px 16px">
              <van-button block plain type="primary" @click="openBalances">🏦 Account balances (read-only)</van-button>
            </div>
          </template>
        </template>
      </div>
    `,
    setup() {
      const stats = ref(null);
      const lowStock = ref([]);
      const loading = ref(true);
      const byStaff = computed(() => ((stats.value && stats.value.sales_by_staff) || []).slice());
      const foodTotal = computed(() => byStaff.value.reduce((sum, s) => sum + (Number(s.food) || 0), 0));
      function openBalances() { haptic("light"); router.push("/balances"); }
      async function load() {
        loading.value = true;
        const [st, al] = await Promise.allSettled([
          PSV.apiCached("/api/dashboard/stats"),
          PSV.apiCached("/api/dashboard/inventory/alerts"),
        ]);
        stats.value = st.status === "fulfilled" ? (PSV.unwrap(st.value) || null) : null;
        lowStock.value = al.status === "fulfilled" ? (PSV.unwrap(al.value) || []) : [];
        loading.value = false;
      }
      onMounted(load);
      return { stats, lowStock, loading, byStaff, foodTotal, openBalances, fKs };
    },
  };

  // ── VIEW: Attendance + Salary advances ──────────────────
  const Attendance = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Attendance" back="/more" />
        <van-cell-group inset style="margin-top:8px">
          <van-field v-model="month" label="Month (YYYY-MM)" placeholder="2026-08" />
          <van-field v-model="staffName" label="Staff" readonly />
        </van-cell-group>
        <div style="display:flex;gap:10px;padding:14px 16px 0">
          <van-button type="primary" block @click="checkin('Present')">Check-In</van-button>
          <van-button type="success" block @click="checkin('Late')">Late</van-button>
        </div>
        <div style="display:flex;gap:10px;padding:10px 16px 0">
          <van-button type="warning" block @click="checkout">Check-Out</van-button>
          <van-button plain block @click="loadToday">Refresh</van-button>
        </div>
        <div class="psv-card psv-rows" style="margin-top:12px">
          <div class="psv-row"><span>Today's status</span><b>{{ today.status || 'Not checked in' }}</b></div>
          <div class="psv-row" v-if="today.check_in || today.check_out"><span>In / Out</span><b>{{ today.check_in || '-' }} / {{ today.check_out || '-' }}</b></div>
        </div>
        <div style="padding:14px 16px">
          <van-button plain block @click="loadAdvances">View Salary Advances</van-button>
        </div>
        <van-cell-group v-if="advances.length" inset>
          <van-cell v-for="a in advances" :key="a.advance_date + a.staff_name" :title="a.staff_name" :label="a.advance_date" :value="fKs(a.amount) + ' Ks'" />
        </van-cell-group>
        <van-empty v-else-if="advancesLoaded" description="No advances" />
      </div>
    `,
    setup() {
      const month = ref(PSV.monthMMT());
      const staffName = ref(PSV.getStaff().name || "");
      const advances = ref([]);
      const advancesLoaded = ref(false);
      const today = reactive({ status: "", check_in: "", check_out: "" });
      function _applyRow(row) {
        if (!row) { today.status = ""; today.check_in = ""; today.check_out = ""; return; }
        today.status = row.status || "";
        today.check_in = row.check_in ? String(row.check_in).slice(11, 16) : "";
        today.check_out = row.check_out ? String(row.check_out).slice(11, 16) : "";
      }
      async function loadToday() {
        try { const d = PSV.unwrap(await PSV.apiCached("/api/attendance/today?staff_name=" + encodeURIComponent(staffName.value))); _applyRow(d && d.today); }
        catch (_e) {}
      }
      async function checkin(status) {
        haptic("medium");
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/save_attendance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ staff_name: staffName.value, status }) }));
          _applyRow(d && d.today);
          showToast("Checked in ✓", "success");
        } catch (e) { showToast("Error: " + e.message, "fail"); }
      }
      async function checkout() {
        haptic("medium");
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/save_attendance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ staff_name: staffName.value, status: "check-out" }) }));
          _applyRow(d && d.today);
          showToast("Checked out ✓", "success");
        } catch (e) { showToast("Error: " + e.message, "fail"); }
      }
      onMounted(loadToday);
      async function loadAdvances() {
        try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_salary_advances/" + month.value)); advances.value = (d && d.advances) || []; }
        catch (e) { advances.value = []; }
        advancesLoaded.value = true;
      }
      return { month, staffName, advances, advancesLoaded, today, checkin, checkout, loadToday, loadAdvances, fKs };
    },
  };

  // ── VIEW: OPEX (owner / admin — owner 2026-09-20 17:00: "admin ကို owner permission") ──
  const Opex = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="OPEX" back="/more" />
        <van-skeleton title :row="3" v-if="loading" style="margin:12px" />
        <template v-else>
          <div v-if="locked" class="psv-owner-card">
            <div class="psv-owner-card__ico">🔒</div>
            <div class="psv-owner-card__t">Owner / admin only</div>
            <div class="psv-owner-card__s">Operating expenses are managed by the owner (admin) account.</div>
            <div v-if="err" class="psv-owner-card__m">{{ err }}</div>
          </div>
          <template v-else>
            <div class="pv-header" style="padding-top:0">
              <div>
                <div class="pv-hello">💸 {{ list.length }} entries · {{ fKs(total) }} Ks</div>
                <div class="pv-staff-name">This month</div>
              </div>
              <van-button size="small" type="primary" icon="plus" @click="openAdd">Add</van-button>
            </div>
            <van-empty v-if="!list.length" description="No expenses this month" />
            <van-cell-group v-else inset>
              <van-cell v-for="o in list" :key="o.id"
                        :title="o.category + (o.description ? ' · ' + o.description : '')"
                        :label="(o.expense_date || '') + ' · ' + (o.payment_method || '') + (o.recorded_by ? ' · ' + o.recorded_by : '')">
                <template #value><span class="pv-amount">{{ fKs(o.amount) }} Ks</span></template>
              </van-cell>
            </van-cell-group>
            <van-popup v-model:show="addOpen" position="bottom" round>
              <div style="padding:14px 16px">
                <div style="font-weight:700;margin-bottom:8px">Add expense</div>
                <van-field :model-value="form.category" label="Category" is-link readonly placeholder="Select category" @click="catPicker=true" />
                <van-field v-model="form.description" label="Note" placeholder="optional" />
                <van-field v-model.number="form.amount" type="number" label="Amount (Ks)" placeholder="0" />
                <van-field :model-value="form.payment_method" label="Payment" is-link readonly @click="payPicker=true" />
                <div style="display:flex;gap:8px;margin-top:12px">
                  <van-button block plain @click="addOpen=false">Cancel</van-button>
                  <van-button block type="primary" :loading="saving" :disabled="!canSave" @click="save">Save</van-button>
                </div>
              </div>
            </van-popup>
            <PSVPicker :show="payPicker" title="Payment method"
                       :items="payColumns.map((c) => ({ value: c.value, label: c.text }))"
                       :model-value="form.payment_method"
                       @update:show="(v) => { payPicker = v; }"
                       @confirm="(v) => { form.payment_method = v; payPicker = false; }" />
            <PSVPicker :show="catPicker" title="Category"
                       :items="CATEGORIES.map((c) => ({ value: c, label: c }))"
                       :model-value="form.category"
                       @update:show="(v) => { catPicker = v; }"
                       @confirm="(v) => { form.category = v; catPicker = false; }" />
          </template>
        </template>
      </div>
    `,
    setup() {
      // Owner 2026-09-28 17:51: expenses paid from the owner's own account
      const PAY = ["Cash", "MMQR-Wave", "Main (ACM)"];
      const payColumns = PAY.map((p) => ({ text: p, value: p }));
      const CATEGORIES = ["Rent", "Staff Salary", "Electricity", "Water", "Internet", "Maintenance", "Marketing", "Software/License", "Snacks/Drinks", "Transaction Charges", "Others"];
      const _role = String((PSV.getStaff() || {}).role || "").trim().toLowerCase();
      const knownStaff = ["staff", "cashier", "manager", "viewer", "operator"].indexOf(_role) >= 0;
      const locked = ref(false);
      const loading = ref(true);
      const err = ref("");
      const list = ref([]);
      const addOpen = ref(false);
      const payPicker = ref(false);
      const catPicker = ref(false);
      const saving = ref(false);
      const form = reactive({ category: "", description: "", amount: 0, payment_method: "Cash" });
      const total = computed(() => list.value.reduce((a, o) => a + (Number(o.amount) || 0), 0));
      const canSave = computed(() => !!String(form.category || "").trim() && Number(form.amount) > 0);
      async function load() {
        loading.value = true;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/dashboard/opex"));
          list.value = (d && (d.data || d)) || [];
          locked.value = false;
        } catch (e) {
          locked.value = true;
          err.value = String((e && e.message) || e);
        } finally { loading.value = false; }
      }
      function openAdd() {
        form.category = ""; form.description = ""; form.amount = 0; form.payment_method = "Cash";
        addOpen.value = true; haptic("light");
      }
      async function save() {
        if (!canSave.value) return;
        saving.value = true;
        try {
          await PSV.api("/api/dashboard/opex", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ category: form.category, description: form.description,
                                   amount: Number(form.amount), payment_method: form.payment_method,
                                   expense_date: PSV.todayMMT() }),
          });
          addOpen.value = false;
          showToast("Expense added ✓", "success");
          try { PSV.invalidate("/api/dashboard/opex"); } catch (_e) {}
          await load();
        } catch (e) { showToast(String((e && e.message) || "Failed"), "fail"); }
        finally { saving.value = false; }
      }
      onMounted(load);
      return { loading, locked, err, list, total, addOpen, payPicker, payColumns, catPicker, CATEGORIES, saving, form, canSave, openAdd, save, fKs };
    },
  };

  // ── VIEW: Staff ─────────────────────────────────────────
  const Staff = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Staff" back="/more" />
        <van-skeleton title :row="3" v-if="loading" style="margin:12px" />
        <van-empty v-else-if="!list.length" description="No staff" />
        <van-cell-group v-else inset style="margin-top:8px">
          <van-cell v-for="s in list" :key="s.id ?? s.name ?? s.staff_id" :title="s.name || s.staff_name || s.staff_id" :label="s.role || s.position || '-'" />
        </van-cell-group>
      </div>
    `,
    setup() {
      const list = ref([]);
      const loading = ref(true);
      async function load() {
        loading.value = true;
        try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_staff", {}, 300000)); list.value = Array.isArray(d) ? d : []; }
        catch (e) { list.value = []; }
        finally { loading.value = false; }
      }
      onMounted(load);
      return { list, loading };
    },
  };

  // ── VIEW: Games ─────────────────────────────────────────
  // External SSD drives are stored as console_games rows whose console_id starts
  // with "SSD-" (mirrors the sale-bot's SSD_NAMES in bot/constants.py).
  const SSD_LABELS = { "SSD-T1": "Samsung T1 Shield", "SSD-Blue": "SanDisk - Light Green", "SSD-Grey": "SanDisk - Orange" };
  const SSD_IDS = Object.keys(SSD_LABELS);
  const isSSD = (cid) => /^SSD-/i.test(String(cid || "").trim());
  const locLabel = (cid) => { const c = String(cid || "").trim(); return isSSD(c) ? (SSD_LABELS[c] || c) : c; };
  const gmSort = (a, b) => a.localeCompare(b, undefined, { numeric: true });

  const Games = {
    components: { PageHeader, PSVPicker },
    template: `
      <div class="pv-page">
        <PageHeader title="Games" back="/more" />
        <div style="padding:12px 16px 0">
          <van-button block type="primary" icon="plus" @click="openNew">New game</van-button>
        </div>
        <van-skeleton title :row="4" v-if="loading" style="margin:12px" />
        <van-empty v-else-if="!list.length" description="No games" />
        <van-cell-group v-else inset style="margin-top:8px">
          <van-cell v-for="g in list" :key="g.game_title ?? g.title ?? g.name ?? g.id" :title="g.game_title || g.title || g.name || g.id" :label="g.genre || g.category || '-'" is-link @click="open(g)">
            <template #value>
              <div style="text-align:right">
                <div>
                  <van-tag v-if="g.final_status" :type="g.final_status === 'Installed' ? 'success' : 'default'" plain>{{ g.final_status }}</van-tag>
                  <span v-if="g.disc_count != null" style="margin-left:6px;color:var(--pv-muted);font-size:12px">{{ g.disc_count }} disc</span>
                </div>
                <div v-if="covText(g.game_title || g.title || g.name || g.id)" style="margin-top:2px;color:var(--pv-muted);font-size:11px">{{ covText(g.game_title || g.title || g.name || g.id) }}</div>
              </div>
            </template>
          </van-cell>
        </van-cell-group>

        <van-dialog v-model:show="newShow" title="New game" show-cancel-button @confirm="saveNew">
          <div style="padding:14px 16px">
            <van-field v-model="nForm.title" label="Title" placeholder="Game title" />
            <van-field :model-value="nForm.genre || 'Select…'" label="Genre" readonly is-link @click="nGenrePicker = true" />
            <van-field :model-value="nForm.solo_multi || 'Select…'" label="Mode" readonly is-link @click="nModePicker = true" />
            <van-field v-model.number="nForm.copies" type="digit" label="Discs" placeholder="1" />
            <div style="color:var(--pv-muted);font-size:12px;margin-top:8px">ဖန်တီးပြီးရင် detail ထဲက ➕ Install on နဲ့ console/SSD ပေါ် တင်ပါ။</div>
          </div>
        </van-dialog>
        <PSVPicker v-model:show="nModePicker" title="Mode" :items="modeItems" @confirm="(v) => (nForm.solo_multi = v)" />
        <PSVPicker v-model:show="nGenrePicker" title="Genre" :items="genreItems" :searchable="true" @confirm="(v) => (nForm.genre = v)" />
      </div>
    `,
    setup() {
      const list = ref([]);
      const loading = ref(true);
      const covMap = ref({});
      function buildCoverage(rows) {
        const m = {};
        for (const r of rows) {
          const it = String(r.install_type || "").trim().toLowerCase();
          if (it === "session") continue;                    // session disc/cart markers are NOT installs
          const t = String(r.game_title || "").trim();
          const cid = String(r.console_id || "").trim();
          if (!t || !cid) continue;
          const key = t.toLowerCase();
          if (!m[key]) m[key] = { consoles: new Set(), ssds: new Set() };
          if (isSSD(cid)) m[key].ssds.add(cid); else m[key].consoles.add(cid);
        }
        return m;
      }
      function cov(title) { return covMap.value[String(title || "").toLowerCase()]; }
      function covText(title) {
        const c = cov(title);
        if (!c) return "";
        const parts = [];
        if (c.consoles.size) parts.push(c.consoles.size + " console" + (c.consoles.size > 1 ? "s" : ""));
        if (c.ssds.size) parts.push(c.ssds.size + " SSD");
        return parts.length ? "📀 " + parts.join(" · ") : "";
      }
      function open(g) {
        const title = g.game_title || g.title || g.name || g.id;
        haptic("light");
        router.push("/games/detail?game=" + encodeURIComponent(String(title || "")));
      }
      async function load() {
        loading.value = true;
        try {
          let d = PSV.unwrap(await PSV.apiCached("/api/fetch_game_library"));
          list.value = Array.isArray(d) ? d : (d && d.games) || [];
          if (!list.value.length) {
            d = PSV.unwrap(await PSV.apiCached("/api/fetch_games", {}, 300000));
            list.value = Array.isArray(d) ? d : (d && d.games) || [];
          }
          const c = PSV.unwrap(await PSV.apiCached("/api/fetch_console_games", {}, 300000));
          covMap.value = buildCoverage(Array.isArray(c) ? c : (c && c.console_games) || []);
        } catch (e) { list.value = []; }
        finally { loading.value = false; }
      }
      // 🆕 New game (owner 2026-09-26) — POST /api/add_game (games_library, ON DUPLICATE KEY UPDATE)
      const newShow = ref(false);
      const nModePicker = ref(false);
      const nGenrePicker = ref(false);
      // Genre dropdown (owner 2026-09-26): genres already used in the library + a sensible
      // default set, de-duped + sorted. Searchable so a long list stays usable.
      const DEFAULT_GENRES = ["Action", "Adventure", "Co-op", "Fighting", "Horror", "Music", "Party", "Platformer", "Puzzle", "Racing", "RPG", "Shooter", "Simulation", "Sports", "Strategy"];
      const genreItems = computed(() => {
        const set = new Set();
        for (const g of list.value) {
          const v = String((g && (g.genre || g.category)) || "").trim();
          if (v) set.add(v);
        }
        for (const d of DEFAULT_GENRES) set.add(d);
        return Array.from(set).sort((a, b) => a.localeCompare(b)).map((v) => ({ value: v, label: v }));
      });
      const nForm = reactive({ title: "", genre: "", solo_multi: "", copies: 1 });
      const modeItems = [
        { value: "Solo", label: "Solo" },
        { value: "Multi", label: "Multi" },
        { value: "Co-op", label: "Co-op" },
      ];
      function openNew() { nForm.title = ""; nForm.genre = ""; nForm.solo_multi = ""; nForm.copies = 1; newShow.value = true; haptic("light"); }
      async function saveNew() {
        const title = String(nForm.title || "").trim();
        if (!title) { showToast("Enter a game title", "warning"); return; }
        try {
          await PSV.api("/api/add_game", {
            method: "POST", headers: HJSON,
            body: JSON.stringify({ title: title, genre: String(nForm.genre || "").trim(), solo_multi: String(nForm.solo_multi || "").trim(), copies: Number(nForm.copies) || 1 }),
          });
          // 2026-11-20 (Osmo): the library reads /api/fetch_games with a 5 min cache;
          // invalidating fetch_game_library alone left a new game invisible.
          ["/api/fetch_games", "/api/fetch_game_library", "/api/fetch_console_games"]
            .forEach((k) => PSV.invalidate && PSV.invalidate(k));
          showToast("Added ✓ " + title, "success");
          await load();
        } catch (e) { showToast(String((e && e.message) || e), "fail"); }
      }
      onMounted(load);
      return { list, loading, covText, open, newShow, nForm, nModePicker, modeItems, nGenrePicker, genreItems, openNew, saveNew };
    },
  };

  // ── VIEW: Game detail (installs + move) ─────────────────
  const GameDetail = {
    components: { PageHeader, PSVPicker },
    template: `
      <div class="pv-page">
        <PageHeader :title="game || 'Game'" back="/games" />
        <van-skeleton title :row="5" v-if="loading" style="margin:12px" />
        <template v-else>
          <van-cell-group inset style="margin-top:8px" title="Library">
            <van-cell title="Genre" :value="meta.genre || '-'" />
            <van-cell title="Mode" :value="meta.solo_multi || '-'" />
            <van-cell title="Status">
              <template #value>
                <van-tag :type="meta.final_status === 'Installed' ? 'success' : 'default'" plain>{{ meta.final_status || 'Not Installed' }}</van-tag>
              </template>
            </van-cell>
            <van-cell v-if="meta.disc_count != null" title="Discs" :value="String(meta.disc_count)" />
          </van-cell-group>

          <div style="padding:12px 16px 0">
            <van-button block type="primary" :disabled="locCount < 2" :loading="moving" @click="openMove">🔀 Move game</van-button>
            <div v-if="locCount < 2" style="color:var(--pv-muted);font-size:12px;margin-top:6px;text-align:center">Only one location — nothing to move</div>
            <van-button block plain type="primary" style="margin-top:10px" :loading="installing" :disabled="!instItems.length" @click="openInstall">➕ Install on a console / SSD</van-button>
            <div v-if="!instItems.length" style="color:var(--pv-muted);font-size:12px;margin-top:6px;text-align:center">Already on every console + SSD</div>
          </div>

          <van-cell-group inset style="margin-top:10px" title="📀 Consoles">
            <van-cell v-for="c in consoles" :key="c.console_id" :title="c.console_id" :label="installLabel(c)">
              <template #value>
                <van-tag plain type="success">{{ c.install_type || 'Installed' }}</van-tag>
                <van-icon name="delete-o" style="color:var(--pv-danger);margin-left:10px" @click.stop="askRemove(c)" />
              </template>
            </van-cell>
            <van-cell v-if="!consoles.length" title="Not on any console" />
          </van-cell-group>

          <van-cell-group inset style="margin-top:10px" title="💾 SSD">
            <van-cell v-for="s in ssds" :key="s.console_id" :title="s.label" :label="installLabel(s)">
              <template #value>
                <van-tag plain type="warning">{{ s.install_type || 'Installed' }}</van-tag>
                <van-icon name="delete-o" style="color:var(--pv-danger);margin-left:10px" @click.stop="askRemove(s)" />
              </template>
            </van-cell>
            <van-cell v-if="!ssds.length" title="Not on any SSD" />
          </van-cell-group>
        </template>

        <PSVPicker v-model:show="fromPicker" title="Move from" :items="fromItems" @confirm="onFrom" />
        <PSVPicker v-model:show="toPicker" title="Move to" :items="toItems" @confirm="onTo" />
        <PSVPicker v-model:show="instPicker" title="Install on" :items="instItems" @confirm="onInstallLoc" />
        <PSVPicker v-model:show="instTypePicker" title="Install type" :items="instTypeItems" @confirm="onInstallType" />
      </div>
    `,
    setup() {
      const game = ref("");
      const meta = ref({});
      const consoles = ref([]);
      const ssds = ref([]);
      const loading = ref(true);
      const moving = ref(false);
      const fromPicker = ref(false);
      const toPicker = ref(false);
      const moveFrom = ref("");
      const allRows = ref([]);
      // ➕ Install on / ✕ Remove (owner 2026-09-26) — mirrors the sale bot's ginst flow:
      //   POST add_console_game (+ PUT update_game_library_install true) / DELETE remove_console_game.
      const installing = ref(false);
      const instPicker = ref(false);
      const instTypePicker = ref(false);
      const instLoc = ref("");
      const instTypeItems = computed(() => (isSSD(instLoc.value)
        ? [{ value: "SSD Copy", label: "SSD Copy" }, { value: "Portable SSD", label: "Portable SSD" }]
        : [{ value: "Internal SSD", label: "Internal SSD" }, { value: "Disc", label: "Disc" }, { value: "HDD", label: "HDD" }]));
      const locCount = computed(() => consoles.value.length + ssds.value.length);

      const fromItems = computed(() => [
        ...consoles.value.map((c) => ({ value: c.console_id, label: c.console_id, sub: c.install_type || "" })),
        ...ssds.value.map((s) => ({ value: s.console_id, label: s.label, sub: s.install_type || "" })),
      ]);
      const toItems = computed(() => {
        const exclude = moveFrom.value;
        const items = [];
        const ids = new Set();
        for (const r of allRows.value) {
          const cid = String(r.console_id || "").trim();
          if (cid && !isSSD(cid)) ids.add(cid);
        }
        Array.from(ids).sort(gmSort).forEach((cid) => { if (cid !== exclude) items.push({ value: cid, label: cid }); });
        SSD_IDS.forEach((sid) => { if (sid !== exclude) items.push({ value: sid, label: SSD_LABELS[sid] }); });
        return items;
      });

      const instItems = computed(() => {
        const have = new Set();
        for (const c of consoles.value) have.add(String(c.console_id));
        for (const s of ssds.value) have.add(String(s.console_id));
        const ids = new Set();
        for (const r of allRows.value) {
          const cid = String(r.console_id || "").trim();
          if (cid && !isSSD(cid)) ids.add(cid);
        }
        const items = [];
        Array.from(ids).sort(gmSort).forEach((cid) => { if (!have.has(cid)) items.push({ value: cid, label: cid }); });
        SSD_IDS.forEach((sid) => { if (!have.has(sid)) items.push({ value: sid, label: SSD_LABELS[sid] }); });
        return items;
      });

      function installLabel(c) {
        const parts = [];
        if (c.install_type) parts.push(c.install_type);
        if (c.slot_position != null && c.slot_position !== "" && Number(c.slot_position) > 0) parts.push("slot " + c.slot_position);
        return parts.join(" · ");
      }

      async function load() {
        loading.value = true;
        try {
          game.value = decodeURIComponent((router.query.value && router.query.value.game) || "");
          const want = game.value.trim().toLowerCase();
          let lib = PSV.unwrap(await PSV.apiCached("/api/fetch_game_library"));
          lib = Array.isArray(lib) ? lib : (lib && lib.games) || [];
          if (!lib.length) {
            lib = PSV.unwrap(await PSV.apiCached("/api/fetch_games", {}, 300000));
            lib = Array.isArray(lib) ? lib : (lib && lib.games) || [];
          }
          meta.value = lib.find((g) => String(g.game_title || "").trim().toLowerCase() === want) || {};

          let cg = PSV.unwrap(await PSV.apiCached("/api/fetch_console_games", {}, 300000));
          cg = Array.isArray(cg) ? cg : (cg && cg.console_games) || [];
          allRows.value = cg;

          const cons = [];
          const sd = [];
          for (const r of cg) {
            const it = String(r.install_type || "").trim().toLowerCase();
            if (it === "session") continue;
            if (String(r.game_title || "").trim().toLowerCase() !== want) continue;
            const cid = String(r.console_id || "").trim();
            if (!cid) continue;
            const entry = { console_id: cid, install_type: r.install_type || "", slot_position: r.slot_position, status: r.status };
            if (isSSD(cid)) { entry.label = SSD_LABELS[cid] || cid; sd.push(entry); }
            else { entry.label = cid; cons.push(entry); }
          }
          consoles.value = cons.sort((a, b) => gmSort(a.console_id, b.console_id));
          ssds.value = sd.sort((a, b) => gmSort(a.console_id, b.console_id));
        } catch (e) {
          game.value = decodeURIComponent((router.query.value && router.query.value.game) || "");
          consoles.value = []; ssds.value = [];
        } finally { loading.value = false; }
      }

      function openMove() {
        if (locCount.value < 2) { showToast("Only one location — nothing to move", "text"); return; }
        moveFrom.value = "";
        fromPicker.value = true;
        haptic("light");
      }
      function onFrom(v) { moveFrom.value = v; toPicker.value = true; haptic("light"); }
      async function onTo(v) {
        const ok = await confirmBox("Move game", game.value + " — " + locLabel(moveFrom.value) + " → " + locLabel(v), "Move", "Cancel", false);
        if (!ok) return;
        doMove(moveFrom.value, v);
      }
      async function doMove(from, to) {
        moving.value = true;
        try {
          const res = await PSV.api("/api/move_console_game", {
            method: "POST", headers: HJSON,
            body: JSON.stringify({ game_title: game.value, from_console: from, to_console: to }),
          });
          asOk(res);
          showToast("Moved ✓ " + locLabel(from) + " → " + locLabel(to), "success");
          await load();
        } catch (e) { showToast(String((e && e.message) || e), "fail"); }
        finally { moving.value = false; }
      }

      function openInstall() {
        if (!instItems.value.length) { showToast("Already on every console + SSD", "text"); return; }
        instLoc.value = "";
        instPicker.value = true;
        haptic("light");
      }
      function onInstallLoc(v) { instLoc.value = v; instTypePicker.value = true; haptic("light"); }
      async function onInstallType(v) {
        const ok = await confirmBox("Install game", game.value + " — " + locLabel(instLoc.value) + " (" + v + ")", "Install", "Cancel", false);
        if (!ok) return;
        doInstall(instLoc.value, v);
      }
      async function doInstall(loc, type) {
        installing.value = true;
        try {
          await PSV.api("/api/add_console_game", {
            method: "POST", headers: HJSON,
            body: JSON.stringify({ console_id: loc, console_name: loc, game_id: game.value, game_title: game.value, install_type: type, slot_position: 1 }),
          });
          try {
            await PSV.api("/api/update_game_library_install", {
              method: "PUT", headers: HJSON,
              body: JSON.stringify({ game_title: game.value, console_id: loc, installed: true }),
            });
          } catch (_e) {}
          try { PSV.invalidate("/api/fetch_console_games"); PSV.invalidate("/api/fetch_game_library"); } catch (_e2) {}
          showToast("Installed on " + locLabel(loc) + " ✓", "success");
          await load();
        } catch (e) { showToast(String((e && e.message) || e), "fail"); }
        finally { installing.value = false; }
      }
      async function askRemove(c) {
        const loc = c.console_id || c.id;
        const ok = await confirmBox("Remove install", game.value + " — " + locLabel(loc) + " မှ ဖျက်မလား?", "Remove", "Cancel", true);
        if (!ok) return;
        try {
          await PSV.api("/api/remove_console_game", {
            method: "DELETE", headers: HJSON,
            body: JSON.stringify({ console_id: loc, game_title: game.value }),
          });
          try {
            await PSV.api("/api/update_game_library_install", {
              method: "PUT", headers: HJSON,
              body: JSON.stringify({ game_title: game.value, console_id: loc, installed: false }),
            });
          } catch (_e) {}
          try { PSV.invalidate("/api/fetch_console_games"); PSV.invalidate("/api/fetch_game_library"); } catch (_e2) {}
          showToast("Removed from " + locLabel(loc), "success");
          await load();
        } catch (e) { showToast(String((e && e.message) || e), "fail"); }
      }

      onMounted(load);
      return { game, meta, consoles, ssds, loading, moving, locCount, fromPicker, toPicker, fromItems, toItems, installLabel, openMove, onFrom, onTo,
               installing, instPicker, instTypePicker, instItems, instTypeItems, openInstall, onInstallLoc, onInstallType, askRemove };
    },
  };

  // ── VIEW: Food ──────────────────────────────────────────
  const Food = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Food" back="/more" />
        <van-skeleton title :row="4" v-if="loading" style="margin:12px" />
        <van-empty v-else-if="!list.length" description="No food items" />
        <van-cell-group v-else inset style="margin-top:8px">
          <van-cell v-for="(f, i) in list" :key="i" :title="f.item_name || f.name || f.title" :label="f.category || '-'">
            <template #value><span class="pv-amount">{{ fKs(f.price ?? f.sell_price ?? f.unit_price) }} Ks</span></template>
          </van-cell>
        </van-cell-group>
      </div>
    `,
    setup() {
      const list = ref([]);
      const loading = ref(true);
      // Flatten a dict-of-dicts (category -> {item: price}) OR a flat dict (item -> price).
      function flattenFood(d) {
        const out = [];
        if (Array.isArray(d)) return d;
        const obj = d || {};
        for (const k in obj) {
          const v = obj[k];
          if (v && typeof v === "object" && !Array.isArray(v)) {
            // grouped: category -> {item_name: price}
            for (const name in v) {
              out.push({ item_name: name, category: k, price: v[name] });
            }
          } else if (Array.isArray(v)) {
            v.forEach((x) => out.push({ item_name: (x && (x.item_name || x.name)) || x, category: k, price: x && x.price }));
          } else {
            // flat dict: item_name -> price
            out.push({ item_name: k, category: null, price: v });
          }
        }
        return out;
      }
      async function load() {
        loading.value = true;
        try {
          let d = PSV.unwrap(await PSV.apiCached("/api/fetch_food_menu", {}, 300000));
          if (d == null || (typeof d === "object" && !Array.isArray(d) && !Object.keys(d).length)) d = PSV.unwrap(await PSV.apiCached("/api/fetch_food_prices"));
          list.value = flattenFood(d);
        } catch (e) { list.value = []; }
        finally { loading.value = false; }
      }
      onMounted(load);
      return { list, loading, fKs };
    },
  };

  // ── VIEW: Promotions ────────────────────────────────────
  const Promotions = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Promotions" back="/more" />
        <van-skeleton title :row="3" v-if="loading" style="margin:12px" />
        <van-empty v-else-if="!list.length" description="No active promos" />
        <van-cell-group v-else inset style="margin-top:8px">
          <van-cell v-for="p in list" :key="p.id" :title="p.promo_name || p.name" :label="(p.discount_type||'') + ' ' + (p.discount_value ?? '')">
            <template #value><van-tag type="success">Active</van-tag></template>
          </van-cell>
        </van-cell-group>
      </div>
    `,
    setup() {
      const list = ref([]);
      const loading = ref(true);
      async function load() {
        loading.value = true;
        try { const d = PSV.unwrap(await PSV.apiCached("/api/promotions/active")); list.value = (d && (d.promotions || d)) || []; }
        catch (e) { list.value = []; }
        finally { loading.value = false; }
      }
      onMounted(load);
      return { list, loading };
    },
  };

  // ── VIEW: Salary ────────────────────────────────────────
  const Salary = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Salary" back="/more" />
        <van-skeleton title :row="3" v-if="loading" style="margin:12px" />
        <template v-else>
          <div v-if="ownerOnly" class="psv-owner-card">
            <div class="psv-owner-card__ico">🔒</div>
            <div class="psv-owner-card__t">Owner only</div>
            <div class="psv-owner-card__s">Requesting or approving a salary advance needs the owner (admin) account. Ask an admin to action it from the dashboard.</div>
            <div v-if="serverMsg" class="psv-owner-card__m">{{ serverMsg }}</div>
            <div v-if="apiStatus" class="psv-owner-card__m" style="opacity:.75">API: {{ apiStatus }}</div>
          </div>
          <template v-else>
            <van-notice-bar wrapable text="Read-only — advances are settled by an admin" left-icon="info-o" />
            <van-cell-group inset title="This month" style="margin-top:8px">
              <van-cell v-for="a in advances" :key="a.advance_date + a.staff_name" :title="a.staff_name" :label="a.advance_date + ' · ' + (a.repayment_status || '')" :value="fKs(a.amount) + ' Ks'" />
              <van-cell v-if="!advances.length" title="No advances this month" />
            </van-cell-group>
          </template>
        </template>
      </div>
    `,
    setup() {
      // Owner 2026-09-20 16:50: salary advance is owner-only (admin = owner) — the staff role
      // gets a locked card and never even calls the endpoint (the API is already 403 for them).
      // The API is the real gate (staff get a clean 403 -> the locked card below); we do NOT
      // pre-block on the client role, because an absent role defaults to "staff" and that locked
      // the admin out (owner report 2026-09-20 16:52).
      const loading = ref(true);
      const ownerOnly = ref(false);
      const serverMsg = ref("");
      const apiStatus = ref("");
      const advances = ref([]);
      async function load() {
        loading.value = true;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/dashboard/salary/advances"));
          advances.value = (d && (d.advances || d)) || [];
          ownerOnly.value = false;
        } catch (e) {
          const msg = String((e && e.message) || "");
          // 403 → owner-only; 401 → dashboard account required (same wall).
          const _st = (e && (e.status || e.code)) || (/owner|admin|403/i.test(msg) ? 403 : "");
          apiStatus.value = _st ? String(_st) + " (owner-only)" : msg;
          if (isOwnerBlock(e) || /401|unauthor|user not found/i.test(msg)) { ownerOnly.value = true; serverMsg.value = msg; }
          else { ownerOnly.value = true; serverMsg.value = msg; }
        } finally { loading.value = false; }
      }
      onMounted(load);
      return { loading, ownerOnly, serverMsg, apiStatus, advances, fKs };
    },
  };

  // ── VIEW: Sessions — Move / Swap (WAVE 3) ──────────────
  // The server enforces the real guards (target must be Free for a move; both
  // bookings Active for a swap) and returns success:false with a message. We
  // flag busy destinations up front and surface the server refusal verbatim.
  const SessionsTools = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Sessions" back="/more" />
        <van-tabs v-model:active="tab" sticky>
          <van-tab title="Move">
            <van-pull-refresh v-model="refreshing" @refresh="load">
              <van-skeleton title :row="3" v-if="loading" style="margin:12px" />
              <van-empty v-else-if="!active.length" description="No live sessions" />
              <van-cell-group v-else inset style="margin-top:8px">
                <van-cell v-for="c in active" :key="cid(c)" :title="cid(c)" is-link @click="pickSource(c, 'move')">
                  <template #label>{{ c.current_member || c.customer_name || 'Guest' }}<span v-if="c.current_game"> · {{ c.current_game }}</span></template>
                </van-cell>
              </van-cell-group>
            </van-pull-refresh>
            <div class="psv-note">Pick a live session, then a destination console. A busy destination is flagged and refused by the server.</div>
          </van-tab>
          <van-tab title="Swap">
            <van-pull-refresh v-model="refreshing" @refresh="load">
              <van-skeleton title :row="3" v-if="loading" style="margin:12px" />
              <van-empty v-else-if="active.length < 2" description="Need at least two live sessions" />
              <van-cell-group v-else inset style="margin-top:8px">
                <van-cell v-for="c in active" :key="cid(c)" :title="cid(c)" is-link @click="pickSource(c, 'swap')">
                  <template #label>{{ c.current_member || c.customer_name || 'Guest' }}<span v-if="c.current_game"> · {{ c.current_game }}</span></template>
                </van-cell>
              </van-cell-group>
            </van-pull-refresh>
            <div class="psv-note">Pick two live sessions to swap their consoles.</div>
          </van-tab>
        </van-tabs>

        <van-popup v-model:show="pick" position="bottom" round style="max-height:75vh">
          <div class="psv-sheet">
            <div class="psv-sheet__handle"></div>
            <div class="psv-sheet__body">
              <div class="psv-sheet-title">{{ mode === 'move' ? '🔀 Move to console' : '🔁 Swap with session' }}</div>
              <div class="psv-note" v-if="src">From {{ cid(src) }}<span v-if="src.current_member || src.customer_name"> · {{ src.current_member || src.customer_name }}</span></div>
              <van-empty v-if="!targets.length" :description="mode === 'move' ? 'No other consoles' : 'No other live sessions'" />
              <div v-for="t in targets" :key="cid(t)" class="psv-list-row" @click="choose(t)">
                <div class="psv-list-row__main">
                  <div class="psv-list-row__title">{{ cid(t) }}</div>
                  <div class="psv-list-row__sub">{{ t.status || '-' }}<template v-if="t.current_member || t.customer_name"> · {{ t.current_member || t.customer_name }}</template></div>
                </div>
                <span v-if="mode === 'move' && !isFree(t)" class="psv-pill psv-pill--warn">busy</span>
                <van-icon name="arrow" />
              </div>
            </div>
          </div>
        </van-popup>

        <van-dialog v-model:show="conflict.show" title="Console busy" show-cancel-button confirm-button-text="Continue" @confirm="confirmGo">
          <div style="padding:16px 16px 4px">{{ conflict.msg }}</div>
        </van-dialog>
      </div>
    `,
    setup() {
      const tab = ref(0);
      const list = ref([]);
      const loading = ref(true);
      const refreshing = ref(false);
      const pick = ref(false);
      const mode = ref("move");
      const src = ref(null);
      const targets = ref([]);
      const conflict = reactive({ show: false, msg: "", pending: null });
      function cid(c) { return c && (c.console_id || c.id); }
      function isFree(c) { return String((c && c.status) || "").toLowerCase() === "free"; }
      const active = computed(() => list.value.filter((c) => String(c.status || "").toLowerCase() === "active"));
      async function load() {
        loading.value = true;
        try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_console_status")); list.value = (d && d.consoles) || []; }
        catch (e) { showToast("Load failed: " + e.message, "fail"); list.value = []; }
        finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(load);
      function pickSource(c, m) {
        haptic("light"); mode.value = m; src.value = c;
        targets.value = m === "move"
          ? list.value.filter((x) => cid(x) !== cid(c))
          : active.value.filter((x) => cid(x) !== cid(c));
        pick.value = true;
      }
      function choose(t) {
        if (!src.value) return;
        if (mode.value === "swap") { doSwap(t); return; }
        if (!isFree(t)) {
          conflict.msg = "Console " + cid(t) + " is " + (t.status || "busy") + ". The move will be refused by the server.";
          conflict.pending = () => doMove(t);
          conflict.show = true; haptic("medium"); return;
        }
        doMove(t);
      }
      function confirmGo() { const f = conflict.pending; conflict.pending = null; if (f) f(); }
      async function doMove(t) {
        pick.value = false; haptic("medium");
        try {
          asOk(await PSV.api("/api/sessions/move", { method: "POST", headers: HJSON, body: JSON.stringify({ booking_id: src.value.booking_id, to_console_id: cid(t) }) }));
          showToast("Moved to " + cid(t) + " ✓", "success"); load();
        } catch (e) { showToast(String(e.message || "Move failed"), "fail"); }
      }
      async function doSwap(t) {
        pick.value = false; haptic("medium");
        try {
          asOk(await PSV.api("/api/sessions/swap", { method: "POST", headers: HJSON, body: JSON.stringify({ booking_id_1: src.value.booking_id, booking_id_2: t.booking_id }) }));
          showToast("Sessions swapped ✓", "success"); load();
        } catch (e) { showToast(String(e.message || "Swap failed"), "fail"); }
      }
      return { tab, loading, refreshing, pick, mode, src, targets, active, conflict, cid, isFree, pickSource, choose, confirmGo, load };
    },
  };

  // ── VIEW: Stock-out — manual deduction (WAVE 3) ─────────
  const StockOut = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Stock-out" back="/more" />
        <div class="psv-pad">
          <div class="psv-field-card">
            <div class="psv-field-label">Item</div>
            <div class="psv-field psv-field--tap" @click="openPicker">
              <span v-if="item.id" class="psv-field__value">{{ item.item_name }} <span class="psv-field__sub">· {{ item.quantity }} in stock</span></span>
              <span v-else class="psv-field__ph">Select an item…</span>
              <van-icon name="arrow" />
            </div>
          </div>
          <div class="psv-field-card">
            <div class="psv-field-label">Quantity</div>
            <input v-model.number="qty" class="psv-input" type="number" inputmode="numeric" placeholder="0" />
          </div>
          <div class="psv-field-card">
            <div class="psv-field-label">Reason / note</div>
            <input v-model="reason" class="psv-input" type="text" placeholder="e.g. damaged, staff meal" />
          </div>
          <div class="psv-card psv-receipt">
            <div class="psv-row"><span>Item</span><b>{{ item.item_name || '—' }}</b></div>
            <div class="psv-row"><span>Quantity</span><b>{{ Number(qty) || 0 }}</b></div>
            <div class="psv-row"><span>Unit price</span><b class="psv-tabnum">{{ fKs(item.unit_price) }} Ks</b></div>
            <div class="psv-row psv-receipt__total"><span>Value</span><b class="psv-tabnum">{{ fKs((Number(qty) || 0) * (Number(item.unit_price) || 0)) }} Ks</b></div>
          </div>
          <button class="psv-btn psv-btn--primary psv-btn--block" :disabled="busy || !item.id || !(Number(qty) > 0)" @click="submit">
            <span v-if="!busy">Record stock-out</span><span v-else>Working…</span>
          </button>
        </div>
        <van-popup v-model:show="picker" position="bottom" round style="max-height:70vh">
          <div class="psv-sheet">
            <div class="psv-sheet__handle"></div>
            <van-search v-model="q" placeholder="Search item" />
            <div class="psv-sheet__body">
              <div v-if="!filtered.length" class="psv-empty">No items</div>
              <div v-for="s in filtered" :key="s.id" class="psv-list-row" @click="pick(s)">
                <div class="psv-list-row__main"><div class="psv-list-row__title">{{ s.item_name }}</div><div class="psv-list-row__sub">{{ s.category || '-' }} · {{ s.quantity }} in stock</div></div>
                <van-icon name="arrow" />
              </div>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      const picker = ref(false);
      const q = ref("");
      const stock = ref([]);
      const item = reactive({ id: "", item_name: "", quantity: 0, unit_price: 0 });
      const qty = ref(0);
      const reason = ref("");
      const busy = ref(false);
      const filtered = computed(() => {
        const s = q.value.trim().toLowerCase();
        if (!s) return stock.value;
        return stock.value.filter((x) => String(x.item_name || "").toLowerCase().includes(s));
      });
      async function openPicker() {
        haptic("light"); picker.value = true;
        if (!stock.value.length) {
          try { const d = PSV.unwrap(await PSV.apiCached("/api/dashboard/inventory?limit=500")); stock.value = Array.isArray(d) ? d : ((d && d.items) || []); }
          catch (e) { showToast("Load failed: " + e.message, "fail"); }
        }
      }
      function pick(s) { item.id = s.id; item.item_name = s.item_name; item.quantity = Number(s.quantity) || 0; item.unit_price = Number(s.unit_price) || 0; picker.value = false; haptic("light"); }
      async function submit() {
        const n = Number(qty.value) || 0;
        if (!item.id || n <= 0 || busy.value) return;
        busy.value = true; haptic("medium");
        try {
          const r = asOk(await PSV.apiCached("/api/dashboard/stock-out", { method: "POST", headers: HJSON, body: JSON.stringify({ item_id: item.id, quantity: n, unit_price: item.unit_price, notes: reason.value, staff_name: PSV.getStaff().name }) }));
          const data = PSV.unwrap(r);
          const nq = data && data.new_quantity;
          showToast("Stock-out recorded ✓" + (nq != null ? (" · new qty " + nq) : ""), "success");
          if (nq != null) item.quantity = nq;
          qty.value = 0; reason.value = "";
        } catch (e) { showToast(String(e.message || "Stock-out failed"), "fail"); }
        finally { busy.value = false; }
      }
      return { picker, q, stock, item, qty, reason, busy, filtered, openPicker, pick, submit, fKs };
    },
  };

  // ── VIEW: Low-stock alerts (WAVE 3) ─────────────────────
  const StockAlerts = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Stock alerts" back="/more" />
        <van-pull-refresh v-model="refreshing" @refresh="load">
          <van-skeleton title :row="3" v-if="loading" style="margin:12px" />
          <van-empty v-else-if="!list.length" description="Alert မရှိပါ" />
          <template v-else>
          <div class="psv-card" style="margin:10px 14px;padding:12px">
            <div style="font-size:19px;font-weight:800">{{ list.length }} alert</div>
            <div style="font-size:12px;color:#666">
              <b style="color:#c62828">{{ list.filter(a => a.status === \'out\').length }} ကုန်</b>
              &nbsp;·&nbsp;
              <b style="color:#b25e09">{{ list.filter(a => a.status === \'low\').length }} နည်း</b>
            </div>
          </div>
          <van-cell-group inset style="margin-top:8px">
            <van-cell v-for="a in list" :key="a.name + a.kind" :title="(a.kind === 'ingredient' ? '🧺 ' : '🛒 ') + (a.name || a.item_name)" :label="a.kind === 'ingredient' ? ('left ' + a.qty) : ('Qty ' + a.qty + (a.reorder_level > 0 ? ' / reorder ' + a.reorder_level : '') + (a.shortage > 0 ? ' · short ' + a.shortage : ''))">
              <template #value><van-tag :type="a.status === 'out' ? 'danger' : 'warning'">{{ a.status === 'out' ? 'ကုန်' : 'နည်း' }}</van-tag></template>
            </van-cell>
          </van-cell-group>
          </template>
        </van-pull-refresh>
      </div>
    `,
    setup() {
      const list = ref([]); const loading = ref(true); const refreshing = ref(false);
      async function load() {
        loading.value = true;
        try { const d = PSV.unwrap(await PSV.apiCached("/api/alerts/stock", {}, 5000)); list.value = Array.isArray(d) ? d : ((d && d.items) || []); }
        catch (e) { showToast("Load failed: " + e.message, "fail"); list.value = []; }
        finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(load);
      return { list, loading, refreshing, load };
    },
  };

  // ── VIEW: Stock check — reconcile (WAVE 3) ──────────────
  const StockCheck = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Stock check" back="/more" />
        <van-skeleton title :row="4" v-if="loading" style="margin:12px" />
        <template v-else>
          <div class="psv-card psv-rows" style="margin-top:8px">
            <div class="psv-row"><span>Date</span><b>{{ date }}</b></div>
            <div class="psv-row"><span>Progress</span><b>{{ checked }} / {{ items.length }} ({{ pct }}%)</b></div>
          </div>
          <van-cell-group inset style="margin-top:10px">
            <van-cell v-for="it in items" :key="it.item_name" center>
              <template #title>
                <span>{{ it.item_name }}</span>
                <span class="psv-check__sys">sys {{ it.system_qty }}{{ it.unit ? ' ' + it.unit : '' }}</span>
                <span v-if="variance(it) !== null" class="psv-check__var" :class="variance(it) === 0 ? 'is-ok' : 'is-bad'">Δ {{ variance(it) }}</span>
              </template>
              <template #right-icon>
                <input class="psv-check__in" type="number" inputmode="numeric" :value="entry(it)" placeholder="—" @input="setEntry(it, $event)" />
              </template>
            </van-cell>
          </van-cell-group>
          <div style="padding:14px 16px">
            <button class="psv-btn psv-btn--primary psv-btn--block" :disabled="busy || !dirtyCount" @click="submit">
              <span v-if="!busy">Save {{ dirtyCount }} count{{ dirtyCount === 1 ? '' : 's' }}</span><span v-else>Saving…</span>
            </button>
          </div>
        </template>
      </div>
    `,
    setup() {
      const items = ref([]);
      const loading = ref(true);
      const busy = ref(false);
      const date = ref("");
      const counts = reactive({});
      const entry = (it) => (counts[it.item_name] != null ? counts[it.item_name] : (it.actual_qty != null ? String(it.actual_qty) : ""));
      const checked = computed(() => items.value.filter((it) => entry(it) !== "").length);
      const pct = computed(() => items.value.length ? Math.round(checked.value / items.value.length * 100) : 0);
      const dirtyCount = computed(() => Object.keys(counts).filter((k) => counts[k] !== "" && counts[k] != null).length);
      function setEntry(it, e) { counts[it.item_name] = e.target.value; }
      function variance(it) { const e = entry(it); if (e === "" || e == null) return null; return Number(it.system_qty) - Number(e); }
      async function load() {
        loading.value = true;
        try { const d = PSV.unwrap(await PSV.apiCached("/api/dashboard/stock-check")); items.value = (d && d.items) || []; date.value = (d && d.date) || PSV.todayMMT(); }
        catch (e) { showToast("Load failed: " + e.message, "fail"); items.value = []; }
        finally { loading.value = false; }
      }
      onMounted(load);
      async function submit() {
        const payload = [];
        for (const name in counts) { const v = counts[name]; if (v === "" || v == null) continue; payload.push({ item_name: name, actual_qty: Number(v) }); }
        if (!payload.length) { showToast("Enter at least one count", "warning"); return; }
        busy.value = true; haptic("medium");
        try {
          asOk(await PSV.apiCached("/api/dashboard/stock-check", { method: "POST", headers: HJSON, body: JSON.stringify({ date: date.value, items: payload, checked_by: PSV.getStaff().name }) }));
          showToast("Saved " + payload.length + " count(s) ✓", "success");
          Object.keys(counts).forEach((k) => delete counts[k]);
          load();
        } catch (e) { showToast(String(e.message || "Save failed"), "fail"); }
        finally { busy.value = false; }
      }
      return { items, loading, busy, date, checked, pct, dirtyCount, entry, setEntry, variance, submit };
    },
  };

  // ── VIEW: Account balances — read-only (WAVE 3) ────────
  const Balances = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Account balances" back="/more" />
        <van-pull-refresh v-model="refreshing" @refresh="load">
          <van-skeleton title :row="4" v-if="loading" style="margin:12px 16px" />
          <template v-else>
            <div v-if="blocked" class="psv-owner-card">
              <div class="psv-owner-card__ico">🔒</div>
              <div class="psv-owner-card__t">Owner-only</div>
              <div class="psv-owner-card__s">Owner-only — ask the owner to view these account balances.</div>
            </div>
            <van-empty v-else-if="err" image="error" :description="err" />
            <template v-else>
              <div class="psv-readonly">🔒 Read-only — balances shown for reference only</div>
              <div class="psv-acc-grid">
                <div v-for="a in accounts" :key="a.label" class="psv-acc-card" :style="a.active === false ? 'opacity:0.55' : ''">
                  <div class="psv-acc-card__top">
                    <span class="psv-acc-card__ico">{{ a.icon }}</span>
                    <span class="psv-acc-card__label">{{ a.label }}</span>
                    <span v-if="a.owner_only" class="psv-soon" style="margin-left:auto">Owner only</span>
                    <span v-else-if="a.active === false" class="psv-soon" style="margin-left:auto">Inactive</span>
                    <span v-else class="psv-acc-card__type">{{ a.type || 'Account' }}</span>
                  </div>
                  <div class="psv-acc-card__bal psv-tabnum">{{ fKs(a.balance) }} <span class="psv-acc-card__unit">Ks</span></div>
                  <div v-if="isAdmin && a.fee_pct > 0" class="psv-acc-card__fee" style="margin-top:4px;font-size:12px;line-height:1.4;color:var(--pv-muted,#94a3b8);font-variant-numeric:tabular-nums">− {{ a.fee_pct }}% fee {{ fKs(Math.round(a.fee_amount)) }} · net {{ fKs(Math.round(a.net_balance)) }} Ks</div>
                  <div class="psv-acc-card__meta">{{ a.last ? ('Updated ' + fmtWhen(a.last)) : (a.owner_only ? 'Owner account' : 'Shop account') }}</div>
                  <div v-if="isAdmin" style="margin-top:8px;text-align:right"><button class="psv-xfer-mini" @click="openEdit(a)">✏️ Edit</button></div>
                </div>
              </div>
              <van-empty v-if="!accounts.length" image="search" description="No accounts to show" />
              <div class="psv-note" style="text-align:center">
                {{ isAdmin ? 'All accounts — owner-only accounts are marked.' : 'Shop accounts only. Owner-only accounts need the owner.' }}
              </div>
            </template>
          </template>
        </van-pull-refresh>

        <van-popup v-model:show="editShow" position="bottom" round :close-on-click-overlay="!editBusy">
          <div class="psv-sheet">
            <div class="psv-sheet__handle"></div>
            <div class="psv-sheet__body">
              <div class="psv-sheet-title">✏️ Edit live balance</div>
              <div class="psv-acc-card" style="margin-bottom:12px">
                <div class="psv-acc-card__top">
                  <span class="psv-acc-card__ico">{{ editAccount.icon }}</span>
                  <span class="psv-acc-card__label">{{ editAccount.label }}</span>
                </div>
                <div class="psv-acc-card__bal psv-tabnum">Current: {{ fKs(editAccount.balance) }} <span class="psv-acc-card__unit">Ks</span></div>
              </div>
              <div class="psv-field-card">
                <div class="psv-field-label">New live balance (Ks)</div>
                <input class="psv-input psv-tabnum" type="tel" inputmode="numeric" v-model="editTargetStr" placeholder="0" />
              </div>
              <div class="psv-field-card">
                <div class="psv-field-label">Reason (optional)</div>
                <input class="psv-input psv-input--text" type="text" v-model="editReason" placeholder="e.g. correction" />
              </div>
              <div class="psv-note" style="margin:4px 2px 12px">Sets the balance to an absolute value and records an audited adjustment entry.</div>
              <div v-if="editErr" class="psv-err-banner" style="margin-bottom:10px">{{ editErr }}</div>
              <button class="psv-btn psv-btn--primary psv-btn--block" :disabled="editBusy" @click="saveEdit">{{ editBusy ? 'Saving…' : 'Save balance' }}</button>
              <button class="psv-btn psv-btn--ghost psv-btn--block" style="margin-top:10px" :disabled="editBusy" @click="editShow = false">Cancel</button>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      const accounts = ref([]); const loading = ref(true); const refreshing = ref(false);
      const blocked = ref(false); const err = ref(""); const role = ref("");
      const isAdmin = computed(() => String(role.value || "").toLowerCase() === "admin");
      function mapRows(rows, fallbackOwnerOnly) {
        return (rows || []).map((r) => {
          const label = r.label || r.name || r.account || "Account";
          return {
            key: label, label: label, icon: accIcon(label),
            type: r.type || (r.owner_only ? "Owner-only" : ""),
            balance: Number(r.balance) || 0,
            owner_only: !!(r.owner_only || r.ownerOnly || fallbackOwnerOnly),
            active: !(r.active === false),
            last: r.last_movement || r.last_updated || null,
            fee_pct: Number(r.fee_pct) || 0,
            fee_amount: Number(r.fee_amount) || 0,
            net_balance: (r.net_balance != null) ? Number(r.net_balance) : 0,
            fee_note: r.fee_note || "",
          };
        });
      }
      async function load() {
        loading.value = true; err.value = ""; blocked.value = false;
        // Role-aware endpoint — the server decides which accounts a token may see
        // (staff → 5 shop accounts, admin → all 7 with owner_only flags).
        // We render exactly what comes back; no client-side role guessing.
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/accounts/balances")) || {};
          role.value = d.role || role.value;
          let rows = d.accounts || [];
          if (!rows.length) rows = [].concat(d.operating || [], d.capital || []);
          accounts.value = mapRows(rows);
        } catch (e) {
          const m = String((e && e.message) || e || "");
          // 403 → the role is not allowed this view at all.
          if (isOwnerBlock(e) || /403|owner|admin|not permitted|401|unauthor|user not found/i.test(m)) {
            blocked.value = true; accounts.value = []; return;
          }
          try {
            const t = PSV.unwrap(await PSV.apiCached("/api/accounts/transferable")) || {};
            role.value = t.role || role.value;
            accounts.value = mapRows(t.accounts || []);
          } catch (e2) {
            try {
              const f = PSV.unwrap(await PSV.apiCached("/api/finance/account-balances")) || {};
              accounts.value = mapRows([].concat(f.operating || [], f.capital || []), true);
            } catch (e3) {
              accounts.value = [];
              err.value = String((e3 && e3.message) || m || "Could not load balances — pull to refresh");
            }
          }
        } finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(load);

      // ── owner live balance edit ──
      const editShow = ref(false); const editBusy = ref(false); const editErr = ref("");
      const editAccount = ref({ label: "", icon: "🏦", balance: 0 });
      const editTargetStr = ref(""); const editReason = ref("");
      function openEdit(a) {
        editAccount.value = { label: a.label, icon: a.icon || accIcon(a.label), balance: Number(a.balance) || 0 };
        editTargetStr.value = String(Math.round(Number(a.balance) || 0));
        editReason.value = ""; editErr.value = ""; editShow.value = true; haptic("light");
      }
      async function saveEdit() {
        if (editBusy.value) return;
        const t = String(editTargetStr.value).trim();
        const target = Math.round(Number(t));
        if (t === "" || isNaN(target)) { editErr.value = "Enter a numeric balance."; return; }
        if (target < 0) { editErr.value = "Balance cannot be negative."; return; }
        const label = editAccount.value.label;
        const old = Math.round(Number(editAccount.value.balance) || 0);
        editBusy.value = true; editErr.value = "";
        try {
          const d = await adjustBalanceCall(label, target, editReason.value);
          const nb = (d && d.new_balance != null) ? d.new_balance : target;
          editShow.value = false;
          try { PSV.invalidate("/api/accounts"); } catch (_e) {}
          showToast(label + ": " + fKs(old) + " → " + fKs(nb) + " Ks", "success");
          load();
        } catch (e) { editErr.value = friendlyBalanceEditError(e); }
        finally { editBusy.value = false; }
      }
      return { accounts, loading, refreshing, blocked, err, role, isAdmin, load, fKs, fmtWhen,
               editShow, editBusy, editErr, editAccount, editTargetStr, editReason, openEdit, saveEdit };
    },
  };

  // ══ WAVE 5 — payment-account helpers ═══════════════════════
  const ACC_ICONS = { "Cash": "💰", "WavePay": "📱", "KPay": "💳", "AYA Pay": "💳", "MMQR - CB": "🏦", "Main (ACM)": "🏦", "KBZ Bank": "🏦" };
  const accIcon = (name) => ACC_ICONS[String(name || "")] || "🏦";
  function fmtWhen(iso) {
    if (!iso) return "";
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return String(iso);
      return d.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    } catch (_e) { return String(iso); }
  }

  // ── Owner live balance edit (absolute target → audited adjustment row) ──
  // Shared by the Balances + AccountBalances edit panels. Absolute target means a
  // double-submit is naturally idempotent (server recomputes delta from live balance).
  async function adjustBalanceCall(account, target, reason) {
    const payload = { account: account, target_balance: Math.round(Number(target) || 0) };
    if (reason) payload.note = String(reason).trim();
    const raw = await PSV.apiCached("/api/accounts/adjust-balance", { method: "POST", headers: HJSON, body: JSON.stringify(payload) });
    return PSV.unwrap(raw) || {};
  }

  function friendlyBalanceEditError(e) {
    const m = String((e && e.message) || e || "Balance edit failed");
    if (/owner|admin|not permitted|403|not allowed/i.test(m)) return "Not allowed — owner (admin) only.";
    if (/out of range|too large/i.test(m)) return "Amount out of range.";
    if (/unknown account|not found|404/i.test(m)) return "Unknown account.";
    return m;
  }

  // ── VIEW: Account Balances — owner-only, Main (ACM) + KBZ Bank (WAVE 5) ──
  // Endpoint: GET /api/finance/account-balances  (403 for staff). Exactly two cards.
  const AccountBalances = {
    components: { PageHeader },
    template: `
      <div class="pv-page" style="min-height:72vh">
        <PageHeader title="Account Balances" back="/more" />
        <van-pull-refresh v-model="refreshing" @refresh="load">
          <van-skeleton title :row="4" v-if="loading" style="margin:12px 16px" />
          <template v-else>
            <div v-if="blocked" class="psv-owner-card">
              <div class="psv-owner-card__ico">🔒</div>
              <div class="psv-owner-card__t">Owner-only</div>
              <div class="psv-owner-card__s">Owner-only — ask the owner to view these account balances.</div>
              <div class="psv-owner-card__m">Main (ACM) &amp; KBZ Bank are restricted to the owner / admin account.</div>
            </div>
            <van-empty v-else-if="err" image="error" :description="err" />
            <template v-else>
              <div class="psv-acc-grid">
                <div v-for="a in accounts" :key="a.label" class="psv-acc-card">
                  <div class="psv-acc-card__top">
                    <span class="psv-acc-card__ico">{{ a.icon }}</span>
                    <span class="psv-acc-card__label">{{ a.label }}</span>
                    <span class="psv-acc-card__type">{{ a.type || 'Account' }}</span>
                  </div>
                  <div class="psv-acc-card__bal psv-tabnum">{{ fKs(a.balance) }} <span class="psv-acc-card__unit">Ks</span></div>
                  <div class="psv-acc-card__meta">{{ a.last ? ('Updated ' + fmtWhen(a.last)) : 'Owner account' }}</div>
                  <div v-if="isAdmin" style="margin-top:8px;text-align:right"><button class="psv-xfer-mini" @click="openEdit(a)">✏️ Edit</button></div>
                </div>
              </div>
              <div class="psv-readonly">🔒 Owner-only — restricted account balances</div>
            </template>
          </template>
        </van-pull-refresh>

        <van-popup v-model:show="editShow" position="bottom" round :close-on-click-overlay="!editBusy">
          <div class="psv-sheet">
            <div class="psv-sheet__handle"></div>
            <div class="psv-sheet__body">
              <div class="psv-sheet-title">✏️ Edit live balance</div>
              <div class="psv-acc-card" style="margin-bottom:12px">
                <div class="psv-acc-card__top">
                  <span class="psv-acc-card__ico">{{ editAccount.icon }}</span>
                  <span class="psv-acc-card__label">{{ editAccount.label }}</span>
                </div>
                <div class="psv-acc-card__bal psv-tabnum">Current: {{ fKs(editAccount.balance) }} <span class="psv-acc-card__unit">Ks</span></div>
              </div>
              <div class="psv-field-card">
                <div class="psv-field-label">New live balance (Ks)</div>
                <input class="psv-input psv-tabnum" type="tel" inputmode="numeric" v-model="editTargetStr" placeholder="0" />
              </div>
              <div class="psv-field-card">
                <div class="psv-field-label">Reason (optional)</div>
                <input class="psv-input psv-input--text" type="text" v-model="editReason" placeholder="e.g. correction" />
              </div>
              <div class="psv-note" style="margin:4px 2px 12px">Sets the balance to an absolute value and records an audited adjustment entry.</div>
              <div v-if="editErr" class="psv-err-banner" style="margin-bottom:10px">{{ editErr }}</div>
              <button class="psv-btn psv-btn--primary psv-btn--block" :disabled="editBusy" @click="saveEdit">{{ editBusy ? 'Saving…' : 'Save balance' }}</button>
              <button class="psv-btn psv-btn--ghost psv-btn--block" style="margin-top:10px" :disabled="editBusy" @click="editShow = false">Cancel</button>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      const accounts = ref([]); const loading = ref(true); const refreshing = ref(false);
      const blocked = ref(false); const err = ref("");
      const isAdmin = computed(() => String((PSV.getStaff() || {}).role || "").toLowerCase() === "admin");
      async function load() {
        loading.value = true; err.value = "";
        try {
          // Canonical owner-only endpoint. Falls back to the /api/accounts/balances alias.
          let d = null;
          try { d = PSV.unwrap(await PSV.apiCached("/api/finance/account-balances")); }
          catch (e1) {
            if (isOwnerBlock(e1)) throw e1;
            d = PSV.unwrap(await PSV.apiCached("/api/accounts/balances"));
          }
          let rows = (d && d.accounts) || [];
          if (!rows.length) rows = [].concat((d && d.operating) || [], (d && d.capital) || []);
          // Contract: ONLY Main (ACM) + KBZ Bank — enforce even if the server ever widens.
          rows = rows.filter((r) => /ACM|KBZ/i.test(String((r && (r.label || r.name || r.account)) || "")));
          accounts.value = rows.map((r) => {
            const label = r.label || r.name || r.account || "Account";
            return { label: label, icon: accIcon(label), type: r.type || "", balance: Number(r.balance) || 0, last: r.last_movement || r.last_updated || null };
          });
          blocked.value = false;
        } catch (e) {
          accounts.value = [];
          const m = String((e && e.message) || e || "");
          if (isOwnerBlock(e) || /403|owner|admin|401|unauthor|not permitted|user not found/i.test(m)) blocked.value = true;
          else err.value = m || "Could not load balances — pull to refresh";
        } finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(load);

      // ── owner live balance edit ──
      const editShow = ref(false); const editBusy = ref(false); const editErr = ref("");
      const editAccount = ref({ label: "", icon: "🏦", balance: 0 });
      const editTargetStr = ref(""); const editReason = ref("");
      function openEdit(a) {
        editAccount.value = { label: a.label, icon: a.icon || accIcon(a.label), balance: Number(a.balance) || 0 };
        editTargetStr.value = String(Math.round(Number(a.balance) || 0));
        editReason.value = ""; editErr.value = ""; editShow.value = true; haptic("light");
      }
      async function saveEdit() {
        if (editBusy.value) return;
        const t = String(editTargetStr.value).trim();
        const target = Math.round(Number(t));
        if (t === "" || isNaN(target)) { editErr.value = "Enter a numeric balance."; return; }
        if (target < 0) { editErr.value = "Balance cannot be negative."; return; }
        const label = editAccount.value.label;
        const old = Math.round(Number(editAccount.value.balance) || 0);
        editBusy.value = true; editErr.value = "";
        try {
          const d = await adjustBalanceCall(label, target, editReason.value);
          const nb = (d && d.new_balance != null) ? d.new_balance : target;
          editShow.value = false;
          try { PSV.invalidate("/api/accounts"); } catch (_e) {}
          showToast(label + ": " + fKs(old) + " → " + fKs(nb) + " Ks", "success");
          load();
        } catch (e) { editErr.value = friendlyBalanceEditError(e); }
        finally { editBusy.value = false; }
      }
      return { accounts, loading, refreshing, blocked, err, load, fKs, fmtWhen, isAdmin,
               editShow, editBusy, editErr, editAccount, editTargetStr, editReason, openEdit, saveEdit };
    },
  };

  // ── VIEW: Transfer — move money between payment accounts (WAVE 5) ──
  // From/To are whatever /api/accounts/transferable returns (role-filtered server-side).
  // The client NEVER hardcodes the role rules — it renders the returned list verbatim.
  const TransferScreen = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Transfer" back="/more" />

        <van-skeleton title :row="4" v-if="loading" style="margin:12px 16px" />

        <template v-else-if="done">
          <div class="psv-xfer-done">
            <div class="psv-xfer-done__ico">✅</div>
            <div class="psv-xfer-done__t">Transfer complete</div>
            <div class="psv-xfer-done__ref">Ref {{ done.ref }}</div>
            <div class="psv-card psv-rows psv-xfer-done__bal">
              <div class="psv-row"><span>{{ done.from_account }}</span><b class="psv-tabnum">{{ fKs(done.from_balance) }} Ks</b></div>
              <div class="psv-row"><span>{{ done.to_account }}</span><b class="psv-tabnum">{{ fKs(done.to_balance) }} Ks</b></div>
            </div>
            <div class="psv-note" style="text-align:center">{{ fKs(done.amount) }} Ks moved from {{ done.from_account }} to {{ done.to_account }}.</div>
            <div class="psv-pad" style="padding-top:0">
              <button class="psv-btn psv-btn--primary psv-btn--block" @click="transferAgain">Transfer again</button>
              <button class="psv-btn psv-btn--ghost psv-btn--block" style="margin-top:10px" @click="goBack">Back to menu</button>
            </div>
          </div>
        </template>

        <template v-else-if="loadErr">
          <div class="psv-pad">
            <div class="psv-owner-card" style="margin:0">
              <div class="psv-owner-card__ico">🔄</div>
              <div class="psv-owner-card__t">Not available yet</div>
              <div class="psv-owner-card__s">{{ loadErr }}</div>
            </div>
            <button class="psv-btn psv-btn--ghost psv-btn--block" style="margin-top:14px" @click="load">Retry</button>
          </div>
        </template>

        <template v-else>
          <div class="psv-pad">
            <div v-if="errMsg" class="psv-err-banner">{{ errMsg }}</div>

            <div class="psv-field-card">
              <div class="psv-field-label">From account</div>
              <div class="psv-xfer-acct">
                <span class="psv-xfer-acct__ico">{{ iconOf(from) }}</span>
                <span class="psv-xfer-acct__name" :style="from && activeOf(from) === false ? 'opacity:0.55' : ''">{{ from || 'Select account' }}</span>
                <span v-if="from && activeOf(from) === false" class="psv-soon" style="margin-left:auto">Inactive</span>
                <span class="psv-xfer-acct__bal psv-tabnum">{{ balOf(from) != null ? fKs(balOf(from)) + ' Ks' : '—' }}</span>
              </div>
              <div class="psv-xfer-actions">
                <button class="psv-xfer-mini" @click="pick('from')">Change</button>
                <button class="psv-xfer-swap" @click="swap" aria-label="Swap From and To">⇅ Swap</button>
              </div>
            </div>

            <div class="psv-field-card">
              <div class="psv-field-label">To account</div>
              <div class="psv-xfer-acct">
                <span class="psv-xfer-acct__ico">{{ iconOf(to) }}</span>
                <span class="psv-xfer-acct__name" :style="to && activeOf(to) === false ? 'opacity:0.55' : ''">{{ to || 'Select account' }}</span>
                <span v-if="to && activeOf(to) === false" class="psv-soon" style="margin-left:auto">Inactive</span>
                <span class="psv-xfer-acct__bal psv-tabnum">{{ balOf(to) != null ? fKs(balOf(to)) + ' Ks' : '—' }}</span>
              </div>
              <div class="psv-xfer-actions">
                <button class="psv-xfer-mini" @click="pick('to')">Change</button>
              </div>
            </div>

            <div class="psv-field-card">
              <div class="psv-field-label">Amount (Ks)</div>
              <input class="psv-input psv-tabnum" type="tel" inputmode="numeric" v-model="amountStr" placeholder="0" />
              <div class="psv-xfer-quick" v-if="quick.length">
                <button v-for="q in quick" :key="q" class="psv-chip" @click="amountStr = String(q)">{{ fKs(q) }}</button>
              </div>
            </div>

            <div class="psv-field-card">
              <div class="psv-field-label">Note (optional)</div>
              <input class="psv-input psv-input--text" type="text" v-model="note" placeholder="e.g. cash float top-up" />
            </div>

            <div class="psv-card psv-rows" v-if="from && to && amount > 0">
              <div class="psv-section-title" style="margin:2px 2px 6px">After transfer</div>
              <div class="psv-row"><span>{{ from }}</span><b class="psv-tabnum">{{ fKs(fromAfter) }} Ks</b></div>
              <div class="psv-row"><span>{{ to }}</span><b class="psv-tabnum">{{ fKs(toAfter) }} Ks</b></div>
            </div>

            <button class="psv-btn psv-btn--primary psv-btn--block" :disabled="!canReview" @click="openConfirm">Review transfer</button>
            <div class="psv-note">You can move money between: {{ allowedNames }}. Final balances are confirmed by the server.</div>
          </div>
        </template>

        <van-popup v-model:show="pickShow" position="bottom" round>
          <van-picker :columns="columns" :title="pickWhich === 'from' ? 'From account' : 'To account'" @confirm="onPick" @cancel="pickShow = false" />
        </van-popup>

        <van-popup v-model:show="confirmShow" position="bottom" round :close-on-click-overlay="!busy">
          <div class="psv-sheet">
            <div class="psv-sheet__handle"></div>
            <div class="psv-sheet__body">
              <div class="psv-sheet-title">Confirm transfer</div>
              <div class="psv-xfer-confirm">
                <div class="psv-xfer-flow">
                  <span class="psv-xfer-flow__a">{{ from }}</span>
                  <span class="psv-xfer-flow__arrow">→</span>
                  <span class="psv-xfer-flow__b">{{ to }}</span>
                </div>
                <div class="psv-xfer-big psv-tabnum">{{ fKs(amount) }} <span>Ks</span></div>
                <div class="psv-xfer-newbal">
                  This moves <b>{{ fKs(amount) }} Ks</b> from <b>{{ from }}</b> to <b>{{ to }}</b>.
                  <template v-if="note"><br>Note: {{ note }}</template>
                  <br>New balances: <b>{{ from }}</b> {{ fKs(fromAfter) }} Ks · <b>{{ to }}</b> {{ fKs(toAfter) }} Ks
                </div>
              </div>
              <div v-if="errMsg" class="psv-err-banner" style="margin-top:10px">{{ errMsg }}</div>
              <button class="psv-btn psv-btn--primary psv-btn--block" :disabled="busy" @click="doTransfer">{{ busy ? 'Transferring…' : 'Confirm transfer' }}</button>
              <button class="psv-btn psv-btn--ghost psv-btn--block" style="margin-top:10px" :disabled="busy" @click="confirmShow = false">Cancel</button>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      const loading = ref(true); const refreshing = ref(false);
      const accounts = ref([]); const role = ref("staff");
      const from = ref(""); const to = ref("");
      const amountStr = ref(""); const note = ref("");
      const pickShow = ref(false); const pickWhich = ref("from");
      const confirmShow = ref(false); const busy = ref(false);
      const errMsg = ref(""); const loadErr = ref(""); const done = ref(null);
      // One idempotency key per attempt: a double-tap cannot double-post. A NEW key is
      // minted on load, after success, and after any error (i.e. on every new attempt).
      const clientRef = ref(PSV.genClientRef());

      const amount = computed(() => { const n = Math.floor(Number(amountStr.value) || 0); return n > 0 ? n : 0; });
      const balances = computed(() => { const m = {}; accounts.value.forEach((a) => { m[a.label] = Number(a.balance) || 0; }); return m; });
      function balOf(name) { return (name && (name in balances.value)) ? balances.value[name] : null; }
      function iconOf(name) { return accIcon(name); }
      function activeOf(name) { const a = accounts.value.find((x) => x.label === name); return a ? a.active !== false : true; }
      const fromAfter = computed(() => Math.max(0, (balOf(from.value) || 0) - amount.value));
      const toAfter = computed(() => (balOf(to.value) || 0) + amount.value);
      const columns = computed(() => accounts.value.map((a) => ({ text: a.label + (a.owner_only ? " (owner)" : (a.active === false ? " (inactive)" : "")), value: a.label })));
      const quick = computed(() => {
        const b = balOf(from.value) || 0;
        return [5000, 10000, 20000, 50000, 100000, 200000].filter((x) => x <= b).slice(-4);
      });
      const allowedNames = computed(() => accounts.value.map((a) => a.label).join(", ") || "—");
      // Review is allowed whenever the form is plausibly complete; the insufficient-balance
      // check happens in openConfirm() so the user gets a clear message (not a dead button).
      const canReview = computed(() => !!from.value && !!to.value && from.value !== to.value && amount.value > 0);

      async function load() {
        loading.value = true; loadErr.value = "";
        try {
          const raw = await PSV.apiCached("/api/accounts/transferable");
          const d = PSV.unwrap(raw) || {};
          const list = Array.isArray(d) ? d : (d.accounts || []);
          accounts.value = list.map((a) => {
            const label = a.label || a.account || a.key || "Account";
            return { label: label, balance: Number(a.balance) || 0, owner_only: !!(a.owner_only || a.ownerOnly || /ACM|KBZ/i.test(label)), active: !(a.active === false) };
          });
          role.value = d.role || ((PSV.getStaff() || {}).role) || "staff";
          if (!from.value || !accounts.value.some((a) => a.label === from.value)) from.value = accounts.value[0] ? accounts.value[0].label : "";
          if (!to.value || !accounts.value.some((a) => a.label === to.value) || to.value === from.value) {
            const other = accounts.value.find((a) => a.label !== from.value);
            to.value = other ? other.label : "";
          }
          errMsg.value = "";
        } catch (e) {
          const m = String((e && e.message) || e || "");
          loadErr.value = /not found|404|not available|405/i.test(m) ? "This screen is not available yet — please try again shortly." : (m || "Could not load accounts");
        } finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(load);

      function pick(which) { pickWhich.value = which; pickShow.value = true; haptic("light"); }
      function onPick({ selectedOptions }) {
        if (!selectedOptions || !selectedOptions[0]) { pickShow.value = false; return; }
        const val = selectedOptions[0].value;
        if (pickWhich.value === "from") {
          if (val === to.value) to.value = from.value; // never allow from == to
          from.value = val;
        } else {
          if (val === from.value) from.value = to.value;
          to.value = val;
        }
        pickShow.value = false; errMsg.value = "";
      }
      function swap() { const t = from.value; from.value = to.value; to.value = t; errMsg.value = ""; haptic("light"); }

      function openConfirm() {
        errMsg.value = "";
        if (from.value === to.value) { errMsg.value = "From and To must be different accounts."; return; }
        if (amount.value <= 0) { errMsg.value = "Enter an amount greater than 0."; return; }
        if (amount.value > (balOf(from.value) || 0)) { errMsg.value = "Insufficient balance in " + from.value + " — available " + fKs(balOf(from.value) || 0) + " Ks."; return; }
        haptic("light"); confirmShow.value = true;
      }

      function friendlyTransferError(e) {
        const m = String((e && e.message) || e || "Transfer failed");
        if (/insufficient/i.test(m)) return m + " — reduce the amount or choose another account.";
        if (/owner-only|not permitted|not allowed|403|owner only/i.test(m)) return "Not allowed — that account is owner-only for your role.";
        if (/must be different|same account/i.test(m)) return "From and To must be different accounts.";
        if (/duplicate|client_ref|409/i.test(m)) return "This transfer was already submitted — check history before retrying.";
        if (/not found|404|not available|405/i.test(m)) return "Transfers are not available yet — please try again shortly.";
        return m;
      }

      async function doTransfer() {
        if (busy.value) return;
        busy.value = true; errMsg.value = "";
        const payload = {
          from_account: from.value, to_account: to.value, amount: amount.value,
          note: note.value || "", staff_name: (PSV.getStaff() || {}).name || "", client_ref: clientRef.value,
        };
        try {
          const raw = await PSV.apiCached("/api/accounts/transfer", { method: "POST", headers: HJSON, body: JSON.stringify(payload) });
          const d = PSV.unwrap(raw) || {};
          const bl = d.balances || {};
          const fromBal = (bl[from.value] != null) ? bl[from.value] : (d.from_balance != null ? d.from_balance : fromAfter.value);
          const toBal = (bl[to.value] != null) ? bl[to.value] : (d.to_balance != null ? d.to_balance : toAfter.value);
          done.value = {
            ref: d.ref || d.reference || "-", amount: Number(d.amount || amount.value),
            from_account: d.from_account || from.value, to_account: d.to_account || to.value,
            from_balance: Number(fromBal) || 0, to_balance: Number(toBal) || 0,
          };
          confirmShow.value = false;
          try { PSV.invalidate("/api/accounts"); } catch (_e) {}
        } catch (e) {
          errMsg.value = friendlyTransferError(e);
          clientRef.value = PSV.genClientRef(); // failed attempt done → fresh key next try
        } finally { busy.value = false; }
      }

      function transferAgain() { done.value = null; amountStr.value = ""; note.value = ""; errMsg.value = ""; clientRef.value = PSV.genClientRef(); load(); haptic("light"); }
      function goBack() { router.push("/more"); }

      return {
        loading, refreshing, accounts, role, from, to, amountStr, note, pickShow, pickWhich, confirmShow, busy,
        errMsg, loadErr, done, amount, quick, columns, allowedNames, canReview, fromAfter, toAfter,
        balOf, iconOf, activeOf, pick, onPick, swap, openConfirm, doTransfer, transferAgain, goBack, load, fKs, fmtWhen,
      };
    },
  };

  // ── VIEW: Transfer history (WAVE 6) ─────────────────────
  // Rows: date/time · from → to · amount · staff · ref — newest first.
  // Source: GET /api/accounts/transfers?limit=50 (admin: all, staff: own only).
  // The scope chip reflects the role the server scopes by, so a staff token never
  // implies they can see other staff's transfers.
  const TransferHistory = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Transfer history" back="/more" />
        <van-pull-refresh v-model="refreshing" @refresh="load">
          <van-skeleton title :row="5" v-if="loading" style="margin:12px 16px" />
          <template v-else>
            <div v-if="unavailable" class="psv-owner-card">
              <div class="psv-owner-card__ico">🧾</div>
              <div class="psv-owner-card__t">Not available yet</div>
              <div class="psv-owner-card__s">{{ unavailable }}</div>
              <button class="psv-btn psv-btn--ghost psv-btn--block" style="margin-top:14px" @click="load">Retry</button>
            </div>
            <van-empty v-else-if="err" image="error" :description="err" />
            <template v-else>
              <div class="psv-scope" :class="isAdmin ? 'psv-scope--all' : 'psv-scope--mine'">
                <span class="psv-scope__ico">{{ isAdmin ? '🏦' : '👤' }}</span>
                <span class="psv-scope__t">{{ isAdmin ? 'All staff transfers' : 'Your transfers only' }}</span>
                <span class="psv-scope__n">{{ rows.length }}</span>
              </div>
              <van-empty v-if="!rows.length" image="search" description="No transfers yet" />
              <div v-else class="psv-th-list">
                <div v-for="t in rows" :key="t.id || t.ref" class="psv-th-row">
                  <div class="psv-th-row__top">
                    <span class="psv-th-row__flow">
                      <span class="psv-th-row__ico">{{ iconOf(t.from_account) }}</span>
                      <b>{{ t.from_account }}</b>
                      <span class="psv-th-row__arrow">→</span>
                      <span class="psv-th-row__ico">{{ iconOf(t.to_account) }}</span>
                      <b>{{ t.to_account }}</b>
                    </span>
                    <span class="psv-th-row__amt psv-tabnum">{{ fKs(t.amount) }} Ks</span>
                  </div>
                  <div class="psv-th-row__meta">
                    <span>{{ fmtWhen(t.created_at) }}</span>
                    <span v-if="t.staff_name">· {{ t.staff_name }}</span>
                    <span class="psv-th-row__ref">· {{ t.ref }}</span>
                  </div>
                </div>
              </div>
              <div class="psv-note" style="text-align:center">{{ isAdmin ? 'Showing every account transfer.' : 'Showing transfers you created.' }}</div>
            </template>
          </template>
        </van-pull-refresh>
      </div>
    `,
    setup() {
      const rows = ref([]); const loading = ref(true); const refreshing = ref(false);
      const err = ref(""); const unavailable = ref(""); const role = ref("");
      const isAdmin = computed(() => String(role.value || "").toLowerCase() === "admin");
      function normalize(list) {
        const arr = Array.isArray(list) ? list.slice() : [];
        // Newest first (defensive: never trust server ordering).
        arr.sort((a, b) => {
          const ta = Date.parse(a && a.created_at) || 0, tb = Date.parse(b && b.created_at) || 0;
          if (tb !== ta) return tb - ta;
          return (Number(b && b.id) || 0) - (Number(a && a.id) || 0);
        });
        return arr.map((t) => ({
          id: t.id, ref: t.ref || "-",
          from_account: t.from_account || "?", to_account: t.to_account || "?",
          amount: Number(t.amount) || 0,
          staff_name: t.staff_name || "", created_at: t.created_at || "",
        }));
      }
      async function load() {
        loading.value = true; err.value = ""; unavailable.value = "";
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/accounts/transfers?limit=50")) || {};
          role.value = d.role || d.scope || role.value || String((PSV.getStaff() || {}).role || "");
          rows.value = normalize(d.transfers || d.rows || (Array.isArray(d) ? d : []));
        } catch (e) {
          const m = String((e && e.message) || e || "");
          rows.value = [];
          if (/not found|404|405|not available|not implemented/i.test(m)) unavailable.value = "Transfer history is not available yet — please try again shortly.";
          else if (isOwnerBlock(e) || /403|owner|admin|401|unauthor|not permitted/i.test(m)) unavailable.value = "Owner-only — ask the owner.";
          else err.value = m || "Could not load transfer history — pull to refresh";
        } finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(load);
      return { rows, loading, refreshing, err, unavailable, role, isAdmin, load, fKs, fmtWhen, iconOf: (n) => accIcon(n) };
    },
  };

  // ── VIEW: Daily Balance — open/close daily balance per operational account ──
  // Owner 2026-09-24: staff opens/closes the daily balance for the 5 shop accounts
  // (Cash, WavePay, KPay, AYA Pay, MMQR - CB). Owner accounts (Main (ACM) + KBZ Bank) excluded.
  const DailyBalance = {
    components: { PageHeader },
    template: `
      <div class="pv-page" style="min-height:72vh">
        <PageHeader title="Daily Balance" back="/more" />
        <van-pull-refresh v-model="refreshing" @refresh="load">
          <van-skeleton title :row="4" v-if="loading" style="margin:12px 16px" />
          <template v-else>
            <van-empty v-if="err" image="error" :description="err" />
            <template v-else>
              <div class="psv-note" style="text-align:center;padding:8px 16px 0">{{ date }}</div>
              <div v-for="a in accounts" :key="a.account" class="psv-card" style="margin:10px 14px">
                <div class="psv-acc-card__top">
                  <span class="psv-acc-card__ico">{{ accIcon(a.account) }}</span>
                  <span class="psv-acc-card__label">{{ a.account }}</span>
                  <span class="psv-pill" :class="a.status === 'closed' ? 'psv-pill--gold' : 'psv-pill--warn'">{{ a.status === 'closed' ? 'Closed' : 'Open' }}</span>
                </div>
                <div class="psv-acc-card__bal psv-tabnum">{{ fKs(a.live_balance) }} <span class="psv-acc-card__unit">Ks</span></div>
                <div class="psv-acc-card__meta">Live balance now</div>
                <div class="psv-rows" style="margin-top:8px">
                  <div class="psv-row"><span>Opening</span><b class="psv-tabnum">{{ a.opening_set ? fKs(a.opening_balance) + ' Ks' : (a.suggested_opening != null ? fKs(a.suggested_opening) + ' Ks (သယ်မည်)' : '—') }}</b></div>
                  <div class="psv-row" v-if="a.prev_closing != null"><span>မနေ့ Closing</span><b class="psv-tabnum">{{ fKs(a.prev_closing) }} Ks</b></div>
                  <div class="psv-row" v-if="a.opening_mismatch != null && a.opening_mismatch !== 0"><span style="color:#f87171">⚠️ မနေ့ closing နှင့် ကွာ</span><b class="psv-tabnum" style="color:#f87171">{{ (a.opening_mismatch > 0 ? '+' : '') + fKs(a.opening_mismatch) }} Ks</b></div>
                  <div class="psv-row" v-if="a.status === 'closed'"><span>Closing</span><b class="psv-tabnum">{{ fKs(a.closing_balance) }} Ks</b></div>
                  <div class="psv-row" v-if="a.status === 'closed'"><span>Variance (Actual − Recorded)</span><b class="psv-tabnum" :style="a.variance !== 0 ? 'color:#f87171' : ''">{{ (a.variance > 0 ? '+' : '') + fKs(a.variance) }} Ks</b></div>
                </div>
                <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
                  <button v-if="!a.opening_set" class="psv-btn psv-btn--ghost psv-btn--block" @click="openSheet(a, 'open')">🔓 Open balance</button>
                  <button v-if="a.opening_set && a.status !== 'closed'" class="psv-btn psv-btn--primary psv-btn--block" @click="openSheet(a, 'close')">🔒 Close balance</button>
                  <button v-if="a.can_reset" class="psv-btn psv-btn--ghost psv-btn--block" @click="resetRow(a)">↺ ပြန်ပြင် (owner)</button>
                </div>
              </div>
              <div class="psv-card" style="margin:10px 14px">
                <div style="font-weight:700;padding:4px 0 10px">📜 History (7 days)</div>
                <div v-if="histLoading" class="psv-note">Loading history…</div>
                <div v-else-if="!histGroups.length" class="psv-note">No history yet</div>
                <template v-else>
                  <div v-for="g in histGroups" :key="g.date" style="margin-bottom:12px">
                    <div style="font-size:12px;color:#8a93a6;margin-bottom:4px">{{ g.date }}</div>
                    <table class="psv-table" style="width:100%">
                      <tbody>
                        <tr v-for="h in g.rows" :key="h.account">
                          <td style="padding:3px 0">{{ h.account }}</td>
                          <td class="psv-tabnum" style="text-align:right;padding:3px 4px">{{ h.opening_balance > 0 ? fKs(h.opening_balance) : '—' }}</td>
                          <td class="psv-tabnum" style="text-align:right;padding:3px 4px">{{ h.status === 'closed' ? fKs(h.closing_balance) : '—' }}</td>
                          <td class="psv-tabnum" style="text-align:right;padding:3px 0" :style="h.variance != null && h.variance !== 0 ? 'color:#f87171' : ''">{{ h.status === 'closed' && h.variance != null ? ((h.variance > 0 ? '+' : '') + fKs(h.variance)) : '—' }}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </template>
              </div>
              <div class="psv-readonly">🔒 Owner accounts (Main (ACM) &amp; KBZ Bank) are excluded from daily balance.</div>
            </template>
          </template>
        </van-pull-refresh>

        <van-popup v-model:show="sheetShow" position="bottom" round :close-on-click-overlay="!busy">
          <div class="psv-sheet">
            <div class="psv-sheet__handle"></div>
            <div class="psv-sheet__body">
              <div style="font-size:16px;font-weight:700;margin-bottom:12px">{{ sheetMode === 'open' ? '🔓 Open' : '🔒 Close' }} — {{ sheetAccount }}</div>
              <div class="psv-field-card">
                <div class="psv-field-label">{{ sheetMode === 'open' ? 'Opening balance' : 'Closing balance' }} (Ks)</div>
                <input class="psv-input psv-tabnum" type="tel" inputmode="numeric" v-model="amountStr" placeholder="0" />
                <div class="psv-xfer-quick" v-if="quick.length">
                  <button v-for="q in quick" :key="q" class="psv-chip" @click="amountStr = String(q)">{{ fKs(q) }}</button>
                </div>
              </div>
              <div class="psv-note" v-if="sheetMode === 'open' && sheetPrev != null">မနေ့ closing {{ fKs(sheetPrev) }} Ks မှ အလိုအလျောက် သယ်ထားသည် — မှန်ရင် Save နှိပ်ပါ။</div>
              <div class="psv-note" v-if="sheetMode === 'open'">Opening balance = money in this account at the start of today.</div>
              <div class="psv-note" v-else>Closing balance = money counted in this account at the end of today. Variance = counted − system (live) balance.</div>
              <div class="psv-btn-row" style="margin-top:12px">
                <button class="psv-btn psv-btn--ghost psv-btn--block" @click="sheetShow = false" :disabled="busy">Cancel</button>
                <button class="psv-btn psv-btn--primary psv-btn--block" @click="submit" :disabled="busy || !canSubmit">Save</button>
              </div>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      const accounts = ref([]); const loading = ref(true); const refreshing = ref(false);
      const err = ref(""); const date = ref("");
      const sheetShow = ref(false); const sheetMode = ref("open"); const sheetAccount = ref("");
      const hist = ref([]); const histLoading = ref(false);
      const sheetLive = ref(0); const amountStr = ref(""); const busy = ref(false); const sheetPrev = ref(null);
      const amount = computed(() => { const n = Math.floor(Number(amountStr.value) || 0); return n > 0 ? n : 0; });
      const canSubmit = computed(() => !!sheetAccount.value && amount.value > 0);
      const quick = computed(() => [sheetLive.value, 10000, 20000, 50000, 100000].filter((x, i, arr) => x > 0 && arr.indexOf(x) === i).slice(0, 5));
      const histGroups = computed(() => {
        const m = {};
        for (const h of hist.value) { (m[h.date] = m[h.date] || []).push(h); }
        return Object.keys(m).sort().reverse().map((d) => ({ date: d, rows: m[d] }));
      });
      function norm(rows) {
        return (rows || []).map((r) => ({
          account: r.account,
          status: r.status || "open",
          opening_balance: Number(r.opening_balance) || 0,
          opening_set: !!(r.opened_by || r.opened_at || (Number(r.opening_balance) > 0)),
          closing_balance: Number(r.closing_balance) || 0,
          prev_closing: (r.prev_closing == null) ? null : Number(r.prev_closing),
          suggested_opening: (r.suggested_opening == null) ? null : Number(r.suggested_opening),
          carried: !!r.carried,
          opening_mismatch: (r.opening_mismatch == null) ? null : Number(r.opening_mismatch),
          can_reset: !!r.can_reset,
          variance: (r.variance == null) ? null : Number(r.variance),
          live_balance: Number(r.live_balance) || 0,
          opened_by: r.opened_by || "",
          closed_by: r.closed_by || "",
        }));
      }
      async function load() {
        loading.value = true; err.value = "";
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/accounts/daily-balances/today")) || {};
          date.value = d.date || "";
          accounts.value = norm(d.accounts || []);
        } catch (e) {
          accounts.value = [];
          const m = String((e && e.message) || e || "");
          err.value = /not found|404|not available|405/i.test(m) ? "Daily balance is not available yet — please try again shortly." : (m || "Could not load daily balances — pull to refresh");
        } finally { loading.value = false; refreshing.value = false; }
      }
      onMounted(load);
      async function loadHistory() {
        histLoading.value = true;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/accounts/daily-balances/history?days=7")) || {};
          hist.value = (d.history || []).map((h) => ({
            date: h.date, account: h.account, status: h.status,
            opening_balance: Number(h.opening_balance) || 0,
            closing_balance: Number(h.closing_balance) || 0,
            variance: (h.variance == null) ? null : Number(h.variance),
            opened_by: h.opened_by || "", closed_by: h.closed_by || "",
          }));
        } catch (_e) { hist.value = []; }
        finally { histLoading.value = false; }
      }
      onMounted(() => { load(); loadHistory(); });
      function openSheet(a, mode) {
        sheetAccount.value = a.account; sheetMode.value = mode; sheetLive.value = a.live_balance;
        // Owner 2026-09-29 (1): opening is carried from yesterday's closing — prefill it.
        sheetPrev.value = (mode === "open") ? (a.suggested_opening != null ? a.suggested_opening : a.prev_closing) : null;
        const pre = (mode === "open" && sheetPrev.value != null) ? sheetPrev.value : a.live_balance;
        amountStr.value = String(pre || ""); sheetShow.value = true; haptic("light");
      }
      async function submit() {
        if (busy.value || !canSubmit.value) return;
        busy.value = true;
        const isOpen = sheetMode.value === "open";
        const payload = { account: sheetAccount.value, [isOpen ? "opening_balance" : "closing_balance"]: amount.value, [isOpen ? "opened_by" : "closed_by"]: (PSV.getStaff() || {}).name || "" };
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/accounts/daily-balances/" + (isOpen ? "open" : "close"), { method: "POST", headers: HJSON, body: JSON.stringify(payload) })) || {};
          sheetShow.value = false;
          showToast(d.message || (isOpen ? "Opened " : "Closed ") + sheetAccount.value, "success");
          try { PSV.invalidate("/api/accounts"); } catch (_e) {}
          await load();
        } catch (e) {
          const m = String((e && e.message) || e || "");
          showToast(m || "Could not save", "fail");
        } finally { busy.value = false; }
      }
      // Owner 2026-09-29 (2): admin correction path — wipe today's open/close for one account.
      async function resetRow(a) {
        const ok = await confirmBox("↺ ပြန်ပြင် — " + a.account, "ဒီနေ့စာ open/close ကို ဖျက်ပြီး ပြန်လုပ်မလား? (owner only)", "ဖျက်ပြီး ပြန်လုပ်", "မလုပ်တော့", true);
        if (!ok) return;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/accounts/daily-balances/reset", { method: "POST", headers: HJSON, body: JSON.stringify({ account: a.account }) })) || {};
          showToast(d.message || "Reset ပြီးပါပြီ", "success");
          try { PSV.invalidate("/api/accounts"); } catch (_e) {}
          await load(); await loadHistory();
        } catch (e) {
          showToast(String((e && e.message) || e) || "Reset မရပါ", "fail");
        }
      }
      return { accounts, loading, refreshing, err, date, histGroups, histLoading, sheetShow, sheetMode, sheetAccount, sheetPrev, amountStr, busy, amount, canSubmit, quick, load, loadHistory, openSheet, submit, resetRow, accIcon, fKs };
    },
  };

  // ── VIEW: Gift / Free card (WAVE 3) ─────────────────────
  const GiftCard = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Gift / Free card" back="/more" />
        <van-notice-bar wrapable text="Grants free minutes with no payment. Requires the owner PIN." left-icon="info-o" />
        <van-cell-group inset style="margin-top:8px">
          <van-field v-model="form.member_id" label="Member ID" placeholder="auto" />
          <van-field v-model="form.name" label="Name" placeholder="Name" />
          <van-field v-model="form.phone" label="Phone" type="tel" placeholder="09..." />
          <van-field v-model.number="form.initial_mins" type="number" label="Free minutes" placeholder="0" />
          <van-field v-model="form.pin" type="password" label="Owner PIN" placeholder="Enter owner PIN" autocomplete="off" />
        </van-cell-group>
        <div class="psv-note">A wrong PIN is rejected with 403 and nothing is created. The PIN is never logged or stored.</div>
        <div style="padding:14px 16px">
          <van-button type="primary" block :loading="busy" @click="submit">Issue gift card</van-button>
        </div>
      </div>
    `,
    setup() {
      const form = reactive({ member_id: "", name: "", phone: "", initial_mins: 0, pin: "" });
      const busy = ref(false);
      async function nextId() { try { const id = PSV.unwrap(await PSV.apiCached("/api/next_member_id")); if (id) form.member_id = String(id); } catch (_e) {} }
      onMounted(nextId);
      async function submit() {
        busy.value = true; haptic("medium");
        try {
          // PIN lives only in this request body — never persisted or logged.
          asOk(await PSV.apiCached("/api/members/register", { method: "POST", headers: HJSON, body: JSON.stringify({ member_id: form.member_id, name: form.name, phone: form.phone, staff: PSV.getStaff().name, initial_mins: form.initial_mins, mins_added: form.initial_mins, amount: 0, is_gift: true, pin: form.pin }) }));
          showToast("Gift card issued ✓ " + form.member_id, "success");
          form.name = ""; form.phone = ""; form.initial_mins = 0; nextId();
        } catch (e) {
          const m = String((e && e.message) || "");
          if (/pin|owner|403|not allowed/i.test(m)) showToast("Owner PIN required — wrong or missing PIN.", "fail");
          else showToast(m || "Gift card failed", "fail");
        }
        finally { form.pin = ""; busy.value = false; }
      }
      return { form, busy, submit };
    },
  };

  // ── VIEW: Rank / Bonus table (WAVE 3) ──────────────────
  const RankBonus = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Rank / Bonus" back="/more" />
        <van-skeleton title :row="4" v-if="loading" style="margin:12px" />
        <template v-else>
          <div class="psv-card psv-rows" style="margin-top:8px">
            <div class="psv-row"><span>Master from</span><b class="psv-tabnum">{{ fKs(thresholds.master_threshold) }} Ks</b></div>
            <div class="psv-row"><span>Immortal from</span><b class="psv-tabnum">{{ fKs(thresholds.immortal_threshold) }} Ks</b></div>
          </div>
          <div class="psv-table-wrap">
            <table class="psv-table">
              <thead><tr><th>Amount (Ks)</th><th>Warrior</th><th>Master</th><th>Immortal</th></tr></thead>
              <tbody>
                <tr v-for="r in rows" :key="r.threshold">
                  <td class="psv-tabnum">{{ fKs(r.threshold) }}</td>
                  <td class="psv-tabnum">{{ r.warrior_bonus }}</td>
                  <td class="psv-tabnum">{{ r.master_bonus }}</td>
                  <td class="psv-tabnum">{{ r.immortal_bonus }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="psv-note">Bonus minutes granted on top-up, by rank tier.</div>
        </template>
      </div>
    `,
    setup() {
      const loading = ref(true); const rows = ref([]);
      const thresholds = reactive({ master_threshold: 0, immortal_threshold: 0 });
      async function load() {
        loading.value = true;
        const [b, t] = await Promise.allSettled([PSV.apiCached("/api/fetch_bonus_table", {}, 600000), PSV.apiCached("/api/fetch_rank_thresholds", {}, 600000)]);
        rows.value = b.status === "fulfilled" ? (PSV.unwrap(b.value) || []) : [];
        if (t.status === "fulfilled") { const d = PSV.unwrap(t.value) || {}; thresholds.master_threshold = d.master_threshold || 0; thresholds.immortal_threshold = d.immortal_threshold || 0; }
        loading.value = false;
      }
      onMounted(load);
      return { loading, rows, thresholds, fKs };
    },
  };

  // ── Registration + boot ─────────────────────────────────
  function registerApp() {
    router.register("/", Home);
    router.register("/sales", Sales);
    router.register("/drafts", Drafts);
    router.register("/members", Members);
    router.register("/members/register", MemberRegister);
    router.register("/bookings", Bookings);
    router.register("/timeline", TimelineGrid);
    router.register("/more", More);
    router.register("/print", PrintScreen);
    router.register("/me", MeScreen);
    router.register("/deposit", Deposit);
    router.register("/reconciliation", Reconciliation);
    router.register("/consoles", Consoles);
    router.register("/food-orders", FoodOrders);
    router.register("/inventory", Inventory);
    router.register("/recipes", RecipeCost);
    router.register("/reports", Reports);
    router.register("/attendance", Attendance);
    router.register("/opex", Opex);
    router.register("/staff", Staff);
    router.register("/games", Games);
    router.register("/games/detail", GameDetail);
    router.register("/food", Food);
    router.register("/promotions", Promotions);
    router.register("/salary", Salary);
    router.register("/notifications", NotificationsScreen);
    router.register("/sessions", SessionsTools);
    router.register("/stock-out", StockOut);
    router.register("/stock-alerts", StockAlerts);
    router.register("/stock-check", StockCheck);
    router.register("/balances", Balances);
    router.register("/account-balances", AccountBalances);
    router.register("/transfer", TransferScreen);
    router.register("/transfer-history", TransferHistory);
    router.register("/daily-balance", DailyBalance);
    router.register("/gift-card", GiftCard);
    router.register("/rank-bonus", RankBonus);
  }

  // ── VIEW: Standalone staff login (no Telegram context) ──
  const LoginScreen = {
    emits: ["logged-in"],
    template: `
      <div class="pv-login">
        <div class="pv-login__hero">
          <img class="pv-login__brandlogo" src="psvibe-logo-ui.png?v=blue2" alt="PS VIBE" style="height:46px;display:block;margin:0 auto" />
        </div>
        <div class="pv-login__card">
          <div class="pv-login__title">Staff Sign In</div>
          <div class="pv-login__sub">PS5 Gaming Lounge · Staff App</div>
          <van-form @submit="onSubmit">
            <div class="pv-login__fields">
              <van-field v-model="username" name="username" label="Username" placeholder="staff username" :rules="[{ required: true, message: 'Username required' }]" />
              <van-field v-model="password" type="password" name="password" label="Password" placeholder="" :rules="[{ required: true, message: 'Password required' }]" />
            </div>
            <div class="pv-login__row">
              <van-checkbox v-model="remember" shape="square">Remember me</van-checkbox>
            </div>
            <div v-if="errorMsg" class="pv-login__error">{{ errorMsg }}</div>
            <van-button class="pv-login__cta" type="primary" block native-type="submit" :loading="busy" loading-text="Signing in...">Login</van-button>
          </van-form>
          <div class="pv-login__hint">Sign in with the staff account created by the owner in the PS VIBE dashboard.</div>
        </div>
        <div class="pv-login__foot">PS VIBE · Staff App</div>
      </div>
    `,
    setup(_, { emit }) {
      let _savedCred = null;
      try { _savedCred = JSON.parse(localStorage.getItem("pv_staff_remember") || "null"); } catch (_e) { _savedCred = null; }
      const username = ref(_savedCred && _savedCred.u ? _savedCred.u : "");
      const password = ref(_savedCred && _savedCred.p ? _savedCred.p : "");
      const remember = ref(_savedCred ? !!_savedCred.r : true);
      const busy = ref(false);
      const errorMsg = ref("");
      async function onSubmit() {
        if (busy.value) return;
        busy.value = true;
        errorMsg.value = "";
        haptic("medium");
        try {
          await PSV.login(username.value.trim(), password.value, remember.value);
          try {
            if (remember.value) {
              localStorage.setItem("pv_staff_remember", JSON.stringify({ u: username.value.trim(), p: password.value, r: true }));
            } else {
              localStorage.removeItem("pv_staff_remember");
            }
          } catch (_e) {}
          showToast("Welcome " + (PSV.getStaff().name || "") + " ✓", "success");
          emit("logged-in");
        } catch (e) {
          const msg = (e && e.message) ? e.message : "Login failed";
          errorMsg.value = msg;
          showToast(msg, "fail");
        } finally { busy.value = false; }
      }
      return { username, password, remember, busy, errorMsg, onSubmit };
    },
  };

  // ══════════════════════════════════════════════════════
  //  APP-MODE (standalone) premium screens
  //  Styling lives in native-theme.css under html.psv-native.
  //  All API paths reuse the existing endpoints — UI only.
  // ══════════════════════════════════════════════════════
  const DEPOSIT_METHODS = ["Cash", "MMQR-Wave"];

  // ── VIEW: Deposit (app mode top-up) ─────────────────────
  const Deposit = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Deposit" back="/" />
        <div class="psv-pad">
          <div class="psv-field-card">
            <div class="psv-field-label">Member</div>
            <div class="psv-field psv-field--tap" @click="openPicker">
              <span v-if="member.id" class="psv-field__value">{{ member.name }} <span class="psv-field__sub">· {{ member.id }}</span></span>
              <span v-else class="psv-field__ph">Search member…</span>
              <van-icon name="arrow" />
            </div>
          </div>

          <div class="psv-field-card">
            <div class="psv-field-label">Amount (Ks)</div>
            <input v-model.number="amount" class="psv-input" type="number" inputmode="numeric" placeholder="0" />
            <div class="psv-chips">
              <button v-for="q in quick" :key="q" type="button" class="psv-chip" @click="amount = q">{{ fKs(q) }}</button>
            </div>
          </div>

          <div class="psv-field-card">
            <div class="psv-field-label">Payment method</div>
            <div class="psv-chips">
              <button v-for="m in methods" :key="m" type="button" class="psv-chip" :class="{ 'psv-chip--on': method === m }" @click="method = m">{{ m }}</button>
            </div>
          </div>

          <div class="psv-card psv-receipt">
            <div class="psv-receipt__title">Receipt preview</div>
            <div class="psv-row"><span>Member</span><b>{{ member.name || '—' }}</b></div>
            <div class="psv-row" v-if="member.id"><span>Tier</span><b>{{ tierLabel }}</b></div>
            <div class="psv-row"><span>Amount</span><b class="psv-tabnum">{{ fKs(amount) }} Ks</b></div>
            <div class="psv-row"><span>Method</span><b>{{ method }}</b></div>
            <div class="psv-row" v-if="Number(amount) > 0"><span>Base</span><b class="psv-tabnum">{{ preview.base }} mins</b></div>
            <div class="psv-row" v-if="Number(amount) > 0 && preview.bonus > 0"><span>Bonus</span><b class="psv-tabnum">+{{ preview.bonus }} mins</b></div>
            <div class="psv-row psv-receipt__total" v-if="Number(amount) > 0"><span>Credit</span><b class="psv-tabnum">{{ preview.total }} mins</b></div>
            <div class="psv-row" v-if="preview.before != null"><span>Before Bal</span><b class="psv-tabnum">{{ preview.before }} mins</b></div>
            <div class="psv-row" v-if="preview.after != null"><span>After Bal</span><b class="psv-tabnum">{{ preview.after }} mins</b></div>
          </div>

          <button class="psv-btn psv-btn--primary psv-btn--block" :disabled="busy || !member.id || !(Number(amount) > 0)" @click="submit">
            <span v-if="!busy">Confirm Deposit</span><span v-else>Processing…</span>
          </button>
        </div>

        <!-- 🧾 Top-up receipt (WAVE 2) — same PSV.printVoucher / 576px pipeline -->
        <van-popup v-model:show="receiptOpen" position="bottom" round class="psv-sheet" :style="{ maxHeight: '90vh' }">
          <div class="psv-sheet__handle"></div>
          <div class="psv-sheet__body">
            <div class="psv-sheet-title">🧾 Top-up Receipt</div>
            <div class="psv-paper">
              <img v-if="receiptPng" :src="receiptPng" alt="top-up receipt" class="psv-paper__img" />
              <div v-else class="psv-skeleton" style="height:300px"></div>
            </div>
            <div class="psv-card psv-receipt">
              <div class="psv-row"><span>Member</span><b>{{ receipt.member }}</b></div>
              <div class="psv-row"><span>Amount</span><b class="psv-tabnum">{{ fKs(receipt.amount) }} Ks</b></div>
              <div class="psv-row"><span>Method</span><b>{{ receipt.method }}</b></div>
              <div class="psv-row" v-if="Number(receipt.bonus) > 0"><span>Bonus</span><b class="psv-tabnum">+{{ receipt.bonus }} mins</b></div>
              <div class="psv-row"><span>Credit</span><b class="psv-tabnum">{{ receipt.total_mins }} mins</b></div>
              <div class="psv-row"><span>New balance</span><b class="psv-tabnum">{{ receipt.new_balance }} mins</b></div>
              <div class="psv-row"><span>Staff</span><b>{{ receipt.staff }}</b></div>
              <div class="psv-row"><span>Time</span><b>{{ receipt.time }}</b></div>
            </div>
            <div class="psv-btn-row">
              <button class="psv-btn psv-btn--ghost" @click="receiptOpen = false">Close</button>
              <button class="psv-btn psv-btn--primary" :disabled="printingReceipt" @click="printReceipt">{{ printingReceipt ? 'Printing…' : '🖨 Print receipt' }}</button>
            </div>
          </div>
        </van-popup>

        <van-popup v-model:show="picker" position="bottom" round style="max-height:70vh">
          <div class="psv-sheet">
            <div class="psv-sheet__handle"></div>
            <van-search v-model="q" placeholder="Search name / phone / ID" />
            <div class="psv-sheet__body">
              <div v-if="!filtered.length" class="psv-empty">No members found</div>
              <div v-for="m in filtered" :key="m.id" class="psv-list-row" @click="pick(m)">
                <div class="psv-avatar">{{ initials(m.name || m.id) }}</div>
                <div class="psv-list-row__main"><div class="psv-list-row__title">{{ m.name || m.id }}</div><div class="psv-list-row__sub">ID {{ m.id }} · {{ m.phone || '-' }}</div></div>
                <van-icon name="arrow" />
              </div>
            </div>
          </div>
        </van-popup>
      </div>
    `,
    setup() {
      const picker = ref(false);
      const q = ref("");
      const members = ref([]);
      const member = reactive({ id: "", name: "" });
      const amount = ref(0);
      const method = ref("Cash");
      const busy = ref(false);
      const quick = [10000, 20000, 50000, 100000];
      const filtered = computed(() => {
        const s = q.value.trim().toLowerCase();
        if (!s) return members.value;
        return members.value.filter((m) => (((m.name || "") + " " + (m.id || "") + " " + (m.phone || "")).toLowerCase().includes(s)));
      });
      function initials(s) { return String(s || "?").trim().slice(0, 2).toUpperCase(); }
      async function openPicker() {
        haptic("light"); picker.value = true;
        if (!members.value.length) {
          try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_members?limit=300")); members.value = (d && d.members) || []; }
          catch (e) { showToast("Load failed: " + e.message, "fail"); }
        }
      }
      function pick(m) { member.id = m.id; member.name = m.name || m.id; picker.value = false; tier.value = m.tier || ""; haptic("light"); loadConfigOnce(); loadMemberPreview(m.id); }

      // ── Top-up bonus + balance preview (owner Osmo, 2026-10-14): show the tier-based
      // bonus minutes and the Before/After balance on the Deposit screen, like Sale. ──
      const cfg = reactive({ base_rate: 10000, bonus_table: [], loaded: false });
      const tier = ref("");
      const beforeBal = ref(null);
      const tierLabel = computed(() => tier.value || "Warrior");
      function calcTopupBonus(rank, amt, table) {
        if (amt <= 0) return 0;
        if (!Array.isArray(table) || !table.length) return 0;
        let chosen = null;
        for (const row of table) {
          const thr = Number(row.threshold ?? row[0] ?? 0) || 0;
          if (thr <= amt && (chosen === null || thr > Number(chosen.threshold ?? chosen[0] ?? 0))) chosen = row;
        }
        if (chosen === null) return 0;
        if (rank === "Immortal") return Number(chosen.immortal_bonus ?? chosen[3] ?? 0) || 0;
        if (rank === "Master") return Number(chosen.master_bonus ?? chosen[2] ?? 0) || 0;
        return Number(chosen.warrior_bonus ?? chosen[1] ?? 0) || 0;
      }
      const preview = computed(() => {
        const amt = Number(amount.value) || 0;
        const base = cfg.base_rate > 0 ? Math.round((amt * 60) / cfg.base_rate) : amt;
        const bonus = calcTopupBonus(tierLabel.value, amt, cfg.bonus_table);
        const total = Math.round(base) + bonus;
        const before = (beforeBal.value == null) ? null : Number(beforeBal.value);
        return { base: Math.round(base), bonus, total, before, after: before == null ? null : before + total };
      });
      async function loadConfigOnce() {
        if (cfg.loaded) return;
        cfg.loaded = true;
        const [base, bonus] = await Promise.allSettled([
          PSV.apiCached("/api/fetch_base_rate", {}, 600000),
          PSV.apiCached("/api/fetch_bonus_table", {}, 600000),
        ]);
        if (base.status === "fulfilled") { const v = Number(PSV.unwrap(base.value)); if (!isNaN(v) && v > 0) cfg.base_rate = v; }
        if (bonus.status === "fulfilled") { const b = PSV.unwrap(bonus.value); if (Array.isArray(b) && b.length) cfg.bonus_table = b; }
      }
      async function loadMemberPreview(id) {
        beforeBal.value = null;
        try { const v = Number(PSV.unwrap(await PSV.apiCached("/api/fetch_wallet_mins/" + encodeURIComponent(id)))); if (!isNaN(v)) beforeBal.value = v; } catch (_e) {}
        try { const d = PSV.unwrap(await PSV.apiCached("/api/fetch_member_data/" + encodeURIComponent(id))); if (d && d.rank_raw) tier.value = d.rank_raw; } catch (_e) {}
      }
      // 🧾 WAVE 2 top-up receipt (reuses the PrintScreen / printVoucher 576px pipeline)
      const receiptOpen = ref(false);
      const receiptPng = ref("");
      const printingReceipt = ref(false);
      const receipt = reactive({ voucher_no: "", member: "", amount: 0, method: "Cash", bonus: 0, total_mins: 0, new_balance: 0, staff: "", time: "" });
      function currentTopupVoucher() {
        const items = [{ name: "Top-up Credit", qty: 1, price: Number(receipt.amount) || 0 }];
        if (Number(receipt.bonus) > 0) items.push({ name: "Rank Bonus", qty: 1, price: 0 });
        return {
          voucher_no: receipt.voucher_no || ("TOP-" + Date.now()),
          date: PSV.todayMMT(),
          time: receipt.time || new Date().toTimeString().slice(0, 5),
          staff: receipt.staff,
          member: receipt.member,
          items: items,
          total: Number(receipt.amount) || 0,
          payment: receipt.method,
          balance: "New balance: " + (Number(receipt.total_mins) || 0) + " mins",
          notes: "TOP-UP RECEIPT" + (Number(receipt.bonus) > 0 ? (" | Bonus: +" + receipt.bonus + " mins") : ""),
        };
      }
      async function openReceipt(v) {
        receipt.voucher_no = v.voucher_no || "";
        receipt.member = v.member || "";
        receipt.amount = Number(v.amount) || 0;
        receipt.method = v.method || "Cash";
        receipt.bonus = Number(v.bonus) || 0;
        receipt.total_mins = Number(v.total_mins) || 0;
        receipt.new_balance = Number(v.new_balance) || 0;
        receipt.staff = v.staff || "";
        receipt.time = v.time || new Date().toTimeString().slice(0, 5);
        receiptOpen.value = true;
        try { receiptPng.value = await PSV.renderVoucherPng(currentTopupVoucher()); } catch (_e) { receiptPng.value = ""; }
      }
      async function printReceipt() {
        printingReceipt.value = true;
        try { await PSV.printVoucher(currentTopupVoucher()); } finally { printingReceipt.value = false; }
      }
      async function submit() {
        const amt = Number(amount.value) || 0;
        if (!member.id || amt <= 0 || busy.value) return;
        busy.value = true; haptic("medium");
        const _mName = member.name || member.id; const _mId = member.id; const _mMethod = method.value;
        try {
          const res = PSV.unwrap(await PSV.apiCached("/api/topup/log", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ member_id: _mId, amount: amt, payment_method: _mMethod, staff_name: PSV.getStaff().name, client_ref: PSV.genClientRef() }) }));
          if (res && res.duplicate) showToast("Already applied — " + (res.balance_mins ?? "?") + " mins", "warning");
          else showToast("Deposit done ✓ balance " + (res.balance_mins ?? "?"), "success");
          // 🧾 Auto-offer the top-up receipt
          const bonus = (res && res.bonus_mins != null) ? res.bonus_mins : 0;
          const totalMins = (res && res.mins_added != null) ? res.mins_added : ((res && res.base_mins != null ? res.base_mins : 0) + Number(bonus || 0));
          const newBal = (res && res.balance_mins != null) ? res.balance_mins : totalMins;
          openReceipt({ voucher_no: (res && res.voucher_no) || ("TOP-" + Date.now()), member: _mName + " (" + _mId + ")", amount: amt, method: _mMethod, bonus: bonus, total_mins: totalMins, new_balance: newBal, staff: PSV.getStaff().name });
          amount.value = 0; member.id = ""; member.name = "";
        } catch (e) { showToast("Error: " + e.message, "fail"); }
        finally { busy.value = false; }
      }
      return { picker, q, members, member, amount, method, busy, quick, filtered, methods: DEPOSIT_METHODS, initials, openPicker, pick, submit, fKs, receiptOpen, receiptPng, printingReceipt, receipt, printReceipt, tier, tierLabel, preview };
    },
  };

  // ── VIEW: Print / 80mm voucher preview (app mode) ───────
  const PrintScreen = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Print" back="/" />
        <div class="psv-pad">
          <div class="psv-card psv-printer">
            <div class="psv-printer__row">
              <div class="psv-printer__dot" :class="{ 'is-on': connected }"></div>
              <div class="psv-list-row__main">
                <div class="psv-list-row__title">{{ connected ? (printerName || 'Printer') : 'No printer connected' }}</div>
                <div class="psv-list-row__sub">{{ statusText }}</div>
              </div>
              <button class="psv-chip" type="button" @click="checkStatus">Check</button>
            </div>
          </div>

          <div class="psv-btn-row">
            <button class="psv-btn psv-btn--primary" type="button" @click="choosePrinter">{{ connecting ? 'Working…' : (connected ? '🔗 Change printer' : '🔗 Choose printer') }}</button>
          </div>

          <div class="psv-section-title">Paper width</div>
          <div class="psv-btn-row" style="gap:8px">
            <button class="psv-chip" :class="{ 'psv-chip--on': paperMm === 80 }" type="button" @click="setWidth(80)">80mm</button>
            <button class="psv-chip" :class="{ 'psv-chip--on': paperMm === 58 }" type="button" @click="setWidth(58)">58mm</button>
          </div>

          <van-popup v-model:show="pickerOpen" position="bottom" round :style="{ maxHeight: '70vh' }">
            <div class="psv-pad">
              <div class="psv-section-title">Paired Bluetooth printers</div>
              <div v-if="!printers.length" class="psv-list-row__sub" style="padding:8px 0">
                No paired printers found. Pair the printer in Android Settings → Bluetooth first, then tap Choose printer again.
              </div>
              <div v-for="p in printers" :key="p.address" class="psv-list-row" @click="connectPrinter(p)">
                <div class="psv-list-row__main">
                  <div class="psv-list-row__title">{{ p.name }}</div>
                  <div class="psv-list-row__sub">{{ p.address }} · {{ p.type || 'bt' }}</div>
                </div>
                <van-icon name="arrow" />
              </div>
              <button class="psv-btn psv-btn--ghost psv-btn--block" style="margin-top:10px" @click="pickerOpen=false">Close</button>
            </div>
          </van-popup>

          <div class="psv-section-title">{{ paperMm }}mm voucher preview</div>
          <div class="psv-paper">
            <img v-if="png" :src="png" alt="voucher preview" class="psv-paper__img" />
            <div v-else class="psv-skeleton" style="height:360px"></div>
          </div>

          <div class="psv-btn-row">
            <button class="psv-btn psv-btn--ghost" @click="testPrint">Test print</button>
            <button class="psv-btn psv-btn--primary" :disabled="printing" @click="doPrint">{{ printing ? 'Printing…' : 'Print voucher' }}</button>
          </div>
        </div>
      </div>
    `,
    setup() {
      const png = ref("");
      const printing = ref(false);
      const connected = ref(false);
      const paperMm = ref(PSV.getPaperWidth ? PSV.getPaperWidth() : 80);
      const printerName = ref("");
      const statusText = ref("Tap Check to query the printer");
      // Printer pairing (2026-09-20 fix): the plugin REQUIRES an explicit connect()
      // before printImage/testPrint — without it every print silently fell back to
      // "saving image instead". These refs drive the Choose-printer picker.
      const printers = ref([]);
      const pickerOpen = ref(false);
      const connecting = ref(false);
      const SAVED_KEY = "psv_printer";
      function savedPrinter() { try { return JSON.parse(localStorage.getItem(SAVED_KEY) || "null"); } catch (_e) { return null; } }
      const sample = {
        voucher_no: PSV.genVoucherNo(),
        date: PSV.todayMMT(), time: "18:30",
        staff: PSV.getStaff().name || "Staff",
        member: "M-0001",
        items: [ { name: "Game time (60m)", qty: 1, price: 10000 }, { name: "Chicken noodle", qty: 2, price: 4000 } ],
        total: 18000, payment: "Cash", balance: "1,240 mins",
      };
      function currentVoucher() { return (window.PSVLastVoucher && window.PSVLastVoucher.raw) || sample; }
      async function render() {
        try { png.value = await PSV.renderVoucherPng(currentVoucher()); }
        catch (_e) { png.value = ""; }
      }
      function plugin() { const c = window.Capacitor; return c && c.Plugins && c.Plugins.PSVPrinter; }
      async function checkStatus() {
        const P = plugin();
        if (!P) { statusText.value = "Native printer unavailable (web preview mode)"; connected.value = false; return; }
        try { const s = await P.status(); connected.value = !!(s && s.connected); printerName.value = (s && (s.name || s.address)) || ""; statusText.value = connected.value ? "Connected" : "Disconnected"; }
        catch (_e) { statusText.value = "Status error"; }
      }
      async function testPrint() {
        const P = plugin();
        if (!P || !P.testPrint) { showToast("Test print needs the native app", "warning"); return; }
        try { await P.testPrint(); showToast("Test page sent ✓", "success"); } catch (_e) { showToast("Test failed", "fail"); }
      }
      async function doPrint() {
        printing.value = true; haptic("medium");
        try { await PSV.printVoucher(currentVoucher()); } finally { printing.value = false; }
      }
      // Paper width chip — persists to localStorage (psv_paper_mm) + pushes to the native plugin.
      async function setWidth(mm) {
        paperMm.value = (Number(mm) === 58) ? 58 : 80;
        try { if (PSV.setPaperWidth) await PSV.setPaperWidth(paperMm.value); } catch (_e) {}
        render();
        showToast(paperMm.value + "mm paper ✓", "success");
      }
      async function choosePrinter() {
        const P = plugin();
        if (!P || !P.listPrinters) { showToast("Printer needs the native app", "warning"); return; }
        connecting.value = true;
        try {
          const res = await P.listPrinters();
          printers.value = (res && res.printers) || [];
          pickerOpen.value = true;
        } catch (e) { showToast((e && e.message) || "Could not list printers", "fail"); }
        finally { connecting.value = false; }
      }
      async function connectPrinter(p) {
        const P = plugin();
        if (!P || !P.connect) { showToast("Connect needs the native app", "warning"); return; }
        connecting.value = true;
        statusText.value = "Connecting to " + (p.name || p.address) + "…";
        try {
          await P.connect({ address: p.address, mode: "auto" });
          try { localStorage.setItem(SAVED_KEY, JSON.stringify({ address: p.address, name: p.name || p.address })); } catch (_e) {}
          pickerOpen.value = false;
          showToast("Printer connected ✓", "success");
          await checkStatus();
        } catch (e) { statusText.value = "Connect failed"; showToast((e && e.message) || "Connect failed", "fail"); }
        finally { connecting.value = false; }
      }
      // Re-connect to the saved printer on entry so Print works without re-picking.
      async function autoConnect() {
        const P = plugin();
        const s = savedPrinter();
        if (!P || !P.connect || !s || !s.address) return;
        try {
          const st = P.status ? await P.status().catch(function () { return null; }) : null;
          if (!st || !st.connected) await P.connect({ address: s.address, mode: "auto" });
        } catch (_e) {}
      }
      onMounted(() => { render(); checkStatus(); autoConnect().then(checkStatus); });
      return { png, printing, connected, printerName, statusText, checkStatus, testPrint, doPrint, paperMm, setWidth,
        printers, pickerOpen, connecting, choosePrinter, connectPrinter };
    },
  };

  // ── VIEW: Me (app mode) ─────────────────────────────────
  const MeScreen = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Me" back="/" />
        <div class="psv-pad">
          <div class="psv-card psv-profile">
            <div class="psv-avatar psv-avatar--lg" style="overflow:hidden">
              <img v-if="photoSrc" :src="photoSrc" alt="" style="width:100%;height:100%;object-fit:cover" />
              <template v-else>{{ initials }}</template>
            </div>
            <div class="psv-list-row__main">
              <div class="psv-profile__name">{{ staff.name || 'Staff' }}</div>
              <span class="psv-account-role">{{ staff.role || 'staff' }}</span>
            </div>
          </div>

          <div class="psv-section-title">Profile</div>
          <div class="psv-card psv-list">
            <div class="psv-list-row" @click="pickPhoto">
              <div class="psv-list-row__main"><div class="psv-list-row__title">Profile picture</div><div class="psv-list-row__sub">{{ photoSrc ? 'Tap to change' : 'Upload a picture' }}</div></div>
              <van-icon name="photograph" />
            </div>
            <div class="psv-list-row" @click="openPw">
              <div class="psv-list-row__main"><div class="psv-list-row__title">Change password</div><div class="psv-list-row__sub">Update your sign-in password</div></div>
              <van-icon name="arrow" />
            </div>
            <div class="psv-row"><span>Username</span><b>{{ staff.username || '-' }}</b></div>
            <div class="psv-list-row" @click="testApi">
              <div class="psv-list-row__main"><div class="psv-list-row__title">Test connection</div><div class="psv-list-row__sub">Check the app can reach the server</div></div>
              <van-icon name="replay" />
            </div>
          </div>
          <input ref="fileEl" type="file" accept="image/*" style="display:none" @change="onPhoto" />

          <div class="psv-section-title">Shift</div>
          <div class="psv-card psv-rows">
            <div class="psv-row"><span>Today</span><b class="psv-tabnum">{{ fKs(summary.minsToday) }} mins</b></div>
            <div class="psv-row"><span>Sales today</span><b class="psv-tabnum">{{ summary.salesToday }}</b></div>
            <div class="psv-row"><span>Attendance</span><b>{{ attendance.status }}</b></div>
            <div class="psv-row" v-if="attendance.check_in || attendance.check_out"><span>In / Out</span><b>{{ attendance.check_in || '-' }} / {{ attendance.check_out || '-' }}</b></div>
          </div>
          <div class="psv-btn-row">
            <button class="psv-btn psv-btn--ghost" :disabled="attBusy || attendance.open" @click="checkIn">Check in</button>
            <button class="psv-btn psv-btn--primary" :disabled="attBusy || !attendance.open" @click="checkOut">Check out</button>
          </div>

          <div class="psv-section-title">Settings</div>
          <div class="psv-card psv-list">
            <div class="psv-list-row" @click="goNotifications">
              <div class="psv-list-row__main"><div class="psv-list-row__title">Notifications</div><div class="psv-list-row__sub">View session & booking alerts</div></div>
              <van-icon name="arrow" />
            </div>
            <div class="psv-list-row">
              <div class="psv-list-row__main"><div class="psv-list-row__title">Push alerts</div><div class="psv-list-row__sub">Device notifications</div></div>
              <van-switch v-model="notify" size="22" @change="onNotify" />
            </div>
            <div class="psv-list-row" @click="goPrint">
              <div class="psv-list-row__main"><div class="psv-list-row__title">Printer settings</div><div class="psv-list-row__sub">80mm Bluetooth printer</div></div>
              <van-icon name="arrow" />
            </div>
          </div>

          <div class="psv-section-title">About</div>
          <div class="psv-card psv-list">
            <div class="psv-row"><span>App version</span><b>{{ appVersion }}</b></div>
            <div class="psv-list-row" @click="checkUpdate">
              <div class="psv-list-row__main"><div class="psv-list-row__title">Check for updates</div><div class="psv-list-row__sub">{{ updateText }}</div></div>
              <van-icon name="arrow" />
            </div>
          </div>

          <van-popup v-model:show="pwOpen" position="bottom" round>
            <div style="padding:14px 16px">
              <div style="font-weight:700;margin-bottom:8px">Change password</div>
              <van-field v-model="pwCur" type="password" label="Current" placeholder="current password" />
              <van-field v-model="pwNew" type="password" label="New" placeholder="min 6 characters" />
              <van-field v-model="pwNew2" type="password" label="Confirm" placeholder="repeat new password" />
              <div style="display:flex;gap:8px;margin-top:12px">
                <van-button block plain @click="pwOpen=false">Cancel</van-button>
                <van-button block type="primary" :loading="pwSaving" :disabled="!pwOk" @click="savePw">Save</van-button>
              </div>
            </div>
          </van-popup>

          <div style="height:18px"></div>
          <button class="psv-btn psv-btn--danger psv-btn--block" style="margin-top:6px" @click="logout">Log out</button>
          <div class="psv-foot">PS VIBE · {{ staff.name }} ({{ staff.role }})</div>
        </div>
      </div>
    `,
    setup() {
      const staff = reactive({ name: PSV.getStaff().name || "", role: PSV.getStaff().role || "",
                               username: PSV.getStaff().username || "", photo_url: PSV.getStaff().photo_url || "" });
      const initials = computed(() => String(staff.name || "?").trim().slice(0, 2).toUpperCase());
      // Owner 2026-09-20 17:22: editable profile — upload a picture + change the password.
      const fileEl = ref(null);
      const photo = ref(staff.photo_url || "");
      const photoSrc = computed(() => {
        if (photo.value) {
          if (/^(https?:|data:)/i.test(photo.value)) return photo.value;
          return (PSV.apiOrigin ? PSV.apiOrigin() : "") + photo.value;
        }
        try { return PSV.avatarSrc ? PSV.avatarSrc() : ""; } catch (_e) { return ""; }
      });
      // "Test connection" — pins down why an API call fails (owner 17:39/17:43).
      async function testApi() {
        try {
          const r = await PSV.api("/auth/me");
          const d = PSV.unwrap(r) || {};
          showToast("API OK ✓ · " + (d.username || "user") + " · " + (d.role || ""), "success");
        } catch (e) { showToast("API FAIL ✗ · " + String((e && e.message) || e), "fail"); }
      }
      function pickPhoto() { haptic("light"); try { if (fileEl.value) fileEl.value.click(); } catch (_e) {} }
      async function _upPhoto(url, f) {
        const fd = new FormData();
        fd.append("file", f);
        return await PSV.upload(url, fd);
      }
      // Preflight-free upload: token in the multipart form, no Authorization header.
      async function _upPhotoPlain(f) {
        const fd = new FormData();
        fd.append("token", PSV.apiToken());
        fd.append("file", f);
        return await PSV.uploadPlain("/api/profile/photo", fd);
      }
      async function onPhoto(e) {
        const f = e && e.target && e.target.files && e.target.files[0];
        if (!f) return;
        if (f.size > 2 * 1024 * 1024) { showToast("Image must be smaller than 2 MB", "warning"); return; }
        try {
          let r = null;
          try {
            const _fd = new FormData();
            _fd.append("file", f);
            r = await PSV.uploadDirect("/api/profile/photo", _fd);
          }
          catch (e0) {
            if (/network/i.test(String(e0 && e0.message))) { r = await _upPhoto("https://ps-vibe.com/auth/profile/photo", f); }
            else { throw e0; }
          }
          const url = (r && r.photo_url) || "";
          // Keep the phone copy as a fallback (the login response can arrive without photo_url);
          // the version bump below still forces the fresh image to render.
          try { PSV.bumpAvatar(); } catch (_e4) {}
          try { PSV.bumpAvatar(); } catch (_e5) {}            // bust the WebView image cache
          photo.value = url;                                   // show it right away (versioned by avatarSrc)
          staff.photo_url = url;
          try { PSV.getStaff().photo_url = url; } catch (_e2) {}
          showToast("Profile picture updated ✓", "success");
        } catch (err) {
          // Keep the picture on this phone so it still shows, and say why the upload failed.
          try {
            const fr = new FileReader();
            fr.onload = function () {
              const du = String(fr.result || "");
              photo.value = du;
              try { PSV.setLocalAvatar(du); } catch (_e) {}
              showToast("Saved on this phone (upload failed: " + String((err && err.message) || "error") + ")", "warning");
            };
            fr.readAsDataURL(f);
          } catch (_e2) { showToast("Upload failed: " + String((err && err.message) || "error"), "fail"); }
        }
        finally { try { e.target.value = ""; } catch (_e3) {} }
      }
      const pwOpen = ref(false), pwCur = ref(""), pwNew = ref(""), pwNew2 = ref(""), pwSaving = ref(false);
      const pwOk = computed(() => !!pwCur.value && String(pwNew.value).length >= 6 && pwNew.value === pwNew2.value);
      function openPw() { pwCur.value = ""; pwNew.value = ""; pwNew2.value = ""; pwOpen.value = true; haptic("light"); }
      // Owner 2026-09-20 17:39: "Network error" — the phone reached no server. Fall back to the
      // explicit absolute origin when the first attempt fails at the network layer, and report
      // exactly what failed so a screenshot is enough to diagnose.
      async function _changePw(url) {
        return await PSV.api(url, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ current_password: pwCur.value, new_password: pwNew.value }) });
      }
      // Preflight-free route (owner 17:44): token travels in the body, content-type text/plain.
      async function _changePwPlain() {
        return await PSV.apiPlain("/api/profile/password", {
          token: PSV.apiToken(), current_password: pwCur.value, new_password: pwNew.value });
      }
      async function savePw() {
        if (!pwOk.value) { showToast("Check the fields (min 6 chars, both must match)", "warning"); return; }
        pwSaving.value = true;
        try {
          let done = false, lastErr = null;
          // Primary: the normal /api/* path with JSON + Authorization — exactly how every other
          // working call in this app talks to the server (the /auth/* POSTs were the anomaly).
          try {
            await PSV.apiDirect("/api/profile/password", { token: (PSV.apiToken ? PSV.apiToken() : ""),
              current_password: pwCur.value, new_password: pwNew.value });
            done = true;
          } catch (e0) {
            lastErr = e0;
            // Only retry the legacy route when the failure was at the network layer; a real
            // answer (400 wrong current password, 401, …) must be shown as-is.
            if (/network/i.test(String(e0 && e0.message))) {
              try { await _changePw("https://ps-vibe.com/auth/change-password"); done = true; }
              catch (e1) { lastErr = e1; }
            }
          }
          if (!done) throw (lastErr || new Error("failed"));
          pwOpen.value = false;
          showToast("Password changed ✓", "success");
        } catch (e) {
          const m = String((e && e.message) || "Failed");
          showToast("Password change failed: " + m, "fail");
        }
        finally { pwSaving.value = false; }
      }
      const notify = ref(true);
      const appVersion = ref("1.0.0");
      const updateText = ref("Up to date");
      const summary = reactive({ minsToday: 0, salesToday: 0 });
      const attendance = reactive({ status: "Not checked in", check_in: "", check_out: "", open: false });
      const attBusy = ref(false);
      function goPrint() { haptic("light"); router.push("/print"); }
      function goNotifications() { haptic("light"); router.push("/notifications"); }
      // 🕐 Attendance: today's row + check-in / check-out (Wave 2 contract)
      async function loadAttendance() {
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/attendance/today?staff_name=" + encodeURIComponent(staff.name || "")));
          const row = (d && d.today) || null;
          if (!row) { attendance.status = "Not checked in"; attendance.check_in = ""; attendance.check_out = ""; attendance.open = false; return; }
          const st = String(row.status || "").toLowerCase();
          attendance.check_in = row.check_in ? String(row.check_in).slice(11, 16) : "";
          attendance.check_out = row.check_out ? String(row.check_out).slice(11, 16) : "";
          attendance.open = ["checked_in", "present", "late"].includes(st) && !row.check_out;
          attendance.status = row.check_out ? "Checked out" : (st === "late" ? "Late" : (st === "checked_in" || st === "present" ? "Checked in" : (row.status || "-")));
        } catch (_e) { /* attendance is best-effort */ }
      }
      async function checkIn() {
        if (attBusy.value) return; attBusy.value = true; haptic("medium");
        try {
          await PSV.apiCached("/api/save_attendance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ staff_name: staff.name, status: "Present" }) });
          showToast("Checked in ✓", "success"); await loadAttendance();
        } catch (e) { showToast("Check-in failed: " + e.message, "fail"); }
        finally { attBusy.value = false; }
      }
      async function checkOut() {
        if (attBusy.value) return; attBusy.value = true; haptic("medium");
        try {
          await PSV.apiCached("/api/save_attendance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ staff_name: staff.name, status: "check-out" }) });
          showToast("Checked out ✓", "success"); await loadAttendance();
        } catch (e) { showToast("Check-out failed: " + e.message, "fail"); }
        finally { attBusy.value = false; }
      }
      function load() {
        try {
          const info = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.PSVShell;
          if (info && info.getAppInfo) { info.getAppInfo().then((a) => { if (a && a.versionName) appVersion.value = a.versionName; }).catch(() => {}); }
        } catch (_e) {}
        PSV.apiCached("/api/sales/list-today").then((r) => { const d = PSV.unwrap(r); if (Array.isArray(d)) { summary.salesToday = d.length; summary.minsToday = d.reduce((a, x) => a + (Number(x.mins) || 0), 0); } }).catch(() => {});
        loadAttendance();
      }
      async function checkUpdate() {
        try {
          const r = await fetch((PSV.apiOrigin ? PSV.apiOrigin() : "") + "/staff-app/version.json", { cache: "no-store" });
          if (r.ok) { const v = await r.json(); updateText.value = "Latest " + (v.version || "?"); }
          else updateText.value = "Up to date";
        } catch (_e) { updateText.value = "Up to date"; }
        haptic("light");
      }
      function onNotify() { haptic("light"); showToast(notify.value ? "Notifications on" : "Notifications off", "success"); }
      function logout() { haptic("medium"); PSV.logout(); showToast("Logged out", "success"); }
      onMounted(load);
      return { staff, initials, notify, appVersion, updateText, summary, attendance, attBusy, checkIn, checkOut, goPrint, goNotifications, checkUpdate, onNotify, logout, fKs, fileEl, photo, photoSrc, pickPhoto, onPhoto, pwOpen, pwCur, pwNew, pwNew2, pwSaving, pwOk, openPw, savePw, testApi };
    },
  };

  // ── VIEW: Notification Center (app + Telegram modes) ──
  const NotificationsScreen = {
    components: { PageHeader },
    template: `
      <div class="pv-page">
        <PageHeader title="Notifications" back="/" />
        <van-pull-refresh v-model="refreshing" @refresh="load">
          <div v-if="loading" class="psv-notif-pad"><van-skeleton title :row="4" /></div>
          <template v-else>
            <div v-if="!items.length" class="psv-notif-empty">
              <div class="psv-notif-empty__ico">🔔</div>
              <div class="psv-notif-empty__txt">No notifications yet</div>
              <div class="psv-notif-empty__sub">Session and booking reminders will appear here.</div>
            </div>
            <template v-else>
              <div class="psv-notif-bar">
                <span class="psv-notif-bar__count">{{ unread }} unread</span>
                <van-button size="small" :disabled="!unread" @click="readAll">Mark all read</van-button>
              </div>
              <div v-for="grp in groups" :key="grp.label">
                <div class="psv-notif-group">{{ grp.label }}</div>
                <div class="psv-notif-list">
                  <div v-for="n in grp.items" :key="n.id" class="psv-notif-item" :class="{ 'is-unread': !n.read_at }" @click="openNotif(n)">
                    <div class="psv-notif-ico" :class="'psv-notif-ico--' + icoType(n.type)">{{ icoEmoji(n.type) }}</div>
                    <div class="psv-notif-main">
                      <div class="psv-notif-title">{{ n.title || 'Notification' }}</div>
                      <div v-if="n.body" class="psv-notif-body">{{ n.body }}</div>
                      <div class="psv-notif-time">{{ rel(n.created_at) }}</div>
                    </div>
                    <span v-if="!n.read_at" class="psv-notif-dot"></span>
                  </div>
                </div>
              </div>
            </template>
          </template>
        </van-pull-refresh>
      </div>
    `,
    setup() {
      const items = ref([]);
      const unread = ref(0);
      const loading = ref(true);
      const refreshing = ref(false);

      function icoType(t) {
        t = String(t || "").toLowerCase();
        if (t === "session_reminder") return "session";
        if (t === "booking_reminder") return "booking";
        return "generic";
      }
      function icoEmoji(t) {
        const k = icoType(t);
        return k === "session" ? "\u23f1\ufe0f" : (k === "booking" ? "\ud83d\udcc5" : "\ud83d\udd14");
      }
      function rel(ts) {
        if (!ts) return "";
        const d = new Date(String(ts).replace(" ", "T"));
        if (isNaN(d.getTime())) return String(ts);
        const s = Math.floor((Date.now() - d.getTime()) / 1000);
        if (s < 60) return "just now";
        if (s < 3600) return Math.floor(s / 60) + "m ago";
        if (s < 86400) return Math.floor(s / 3600) + "h ago";
        if (s < 172800) return "yesterday";
        return Math.floor(s / 86400) + "d ago";
      }
      const groups = computed(() => {
        const today = PSV.todayMMT();
        const yd = new Date(Date.now() + (6 * 60 + 30) * 60000 - 86400000).toISOString().slice(0, 10);
        const g = { Today: [], Yesterday: [], Earlier: [] };
        for (const n of items.value) {
          const d = new Date(String(n.created_at || "").replace(" ", "T"));
          let key = "Earlier";
          if (!isNaN(d.getTime())) {
            const mmt = new Date(d.getTime() + (6 * 60 + 30) * 60000).toISOString().slice(0, 10);
            if (mmt === today) key = "Today";
            else if (mmt === yd) key = "Yesterday";
          }
          g[key].push(n);
        }
        return ["Today", "Yesterday", "Earlier"].filter((k) => g[k].length).map((k) => ({ label: k, items: g[k] }));
      });
      async function load() {
        loading.value = true;
        try {
          const d = PSV.unwrap(await PSV.apiCached("/api/staff/notifications?limit=50"));
          items.value = (d && d.items) || [];
          unread.value = Number((d && d.unread) || 0) || 0;
        } catch (_e) { items.value = []; unread.value = 0; }
        finally { loading.value = false; refreshing.value = false; }
      }
      async function markRead(n) {
        if (!n || n.read_at) return;
        n.read_at = new Date().toISOString();
        unread.value = Math.max(0, unread.value - 1);
        try { await PSV.apiCached("/api/staff/notifications/" + n.id + "/read", { method: "POST" }); } catch (_e) {}
      }
      function openNotif(n) {
        haptic("light");
        markRead(n);
        const bid = n && (n.booking_id || n.bookingId);
        if (bid) { showToast("Booking #" + bid, "text"); openBooking(bid); return; }
        const t = String((n && n.type) || "");
        if (t.indexOf("session") >= 0) { router.push("/consoles"); return; }
        router.push("/bookings");
      }
      async function readAll() {
        haptic("light");
        try { await PSV.apiCached("/api/staff/notifications/read-all", { method: "POST" }); } catch (_e) {}
        items.value.forEach((n) => { if (!n.read_at) n.read_at = new Date().toISOString(); });
        unread.value = 0;
        showToast("All marked read", "success");
      }
      onMounted(load);
      return { items, unread, loading, refreshing, groups, load, openNotif, readAll, rel, icoType, icoEmoji };
    },
  };

  // ── Global bottom-chrome sync (2026-09-20, Osmo: "Scroll ဆွဲလည်း အောက်ဆုံးထိ အပြည့်မပေါ်ဘူး") ──
  // The bottom tab bar's real height changes with font scaling, safe-area insets
  // and gesture navigation, so a hardcoded padding can leave the last row hidden
  // behind it. Measure the bar instead and publish it as --psv-tabbar-h; also
  // measure the Android system-navigation overlap (Android WebView reports
  // env(safe-area-inset-bottom) as 0) as --psv-sysnav-h.
  function psvSyncChrome() {
    try {
      const tb = document.querySelector(".van-tabbar");
      if (tb) {
        const h = Math.round(tb.getBoundingClientRect().height);
        if (h > 0) document.documentElement.style.setProperty("--psv-tabbar-h", h + "px");
      }
      let sys = 0;
      const vv = window.visualViewport;
      if (vv && window.innerHeight > vv.height) {
        const d = Math.round(window.innerHeight - vv.height - (vv.offsetTop || 0));
        if (d > 0 && d < 140) sys = d;
      }
      document.documentElement.style.setProperty("--psv-sysnav-h", sys + "px");
      // The native bridge pins #psv-update-banner at the bottom (position:fixed; bottom:0).
      // Reserve its height or it covers the last rows of a tall grid (owner 2026-09-20 11:53:
      // "Timeline က page တခုတည်းမပေါ်တော့ပြန်ဘူး").
      const bnr = document.getElementById("psv-update-banner");
      const bh = bnr ? Math.round(bnr.getBoundingClientRect().height) : 0;
      document.documentElement.style.setProperty("--psv-banner-h", (bh > 0 ? bh : 0) + "px");
    } catch (_e) {}
  }

  // Recompute the chrome whenever the native update banner appears/disappears so the
  // #app bottom padding and the timeline fit react immediately (2026-09-20).
  try {
    const _bannerObs = new MutationObserver(function () {
      psvSyncChrome();
      try { window.dispatchEvent(new Event("psv:chrome")); } catch (_e) {}
    });
    _bannerObs.observe(document.body, { childList: true });
  } catch (_e) {}

  const App = {
    components: { LoginScreen },
    template: `
      <div v-if="needLogin">
        <LoginScreen @logged-in="onLoggedIn" />
      </div>
      <div v-else>
        <component :is="activeView" />
        <van-tabbar v-if="!nativeMode" v-model="tab" active-color="#818cf8" inactive-color="#64748b" :safe-area-inset-bottom="true" class="app-tabbar">
          <van-tabbar-item name="/" icon="wap-home-o">Home</van-tabbar-item>
          <van-tabbar-item name="/sales" icon="balance-list-o">Sales</van-tabbar-item>
          <van-tabbar-item name="/members" icon="friends-o">Members</van-tabbar-item>
          <van-tabbar-item name="/bookings" icon="calendar-o">Bookings</van-tabbar-item>
          <van-tabbar-item name="/more" icon="apps-o">More</van-tabbar-item>
        </van-tabbar>
        <van-tabbar v-else v-model="tab" class="app-tabbar psv-tabbar" active-color="var(--psv-gold)" inactive-color="var(--psv-text-dim)" :safe-area-inset-bottom="true" :border="false">
          <van-tabbar-item name="/" icon="wap-home-o">Home</van-tabbar-item>
          <van-tabbar-item name="/sales" icon="shopping-cart-o">Sale</van-tabbar-item>
          <van-tabbar-item name="/bookings" icon="calendar-o">Booking</van-tabbar-item>
          <van-tabbar-item name="/print" icon="printer">Print</van-tabbar-item>
          <van-tabbar-item name="/more" icon="apps-o">Menu</van-tabbar-item>
        </van-tabbar>
      </div>

      <!-- WAVE 4 — friendly rate-limit state (429 / Cloudflare challenge).
           Never renders raw HTML; auto-retries GETs 2s→4s→8s, then offers Retry. -->
      <div v-if="rl.show" class="psv-rl" role="alert" aria-live="polite">
        <div class="psv-rl__card">
          <div class="psv-rl__spin" :class="{ 'is-off': rl.exhausted }"></div>
          <div class="psv-rl__title">{{ rl.exhausted ? 'Server is busy' : 'Server is busy — retrying…' }}</div>
          <div class="psv-rl__sub">{{ rl.sub }}</div>
          <button class="psv-btn psv-btn--primary psv-btn--block" :disabled="rl.retrying" @click="retry">{{ rl.retrying ? 'Retrying…' : 'Retry' }}</button>
        </div>
      </div>
    `,
    setup() {
      const activeView = computed(() => router.routes[router.current.value] || Home);
      const validTabs = NATIVE ? TABS_NATIVE : TABS_TG;
      const fallbackTab = NATIVE ? "/more" : "/more";
      const tab = computed({
        get: () => (validTabs.includes(router.current.value) ? router.current.value : fallbackTab),
        set: (v) => { if (v && v !== router.current.value) { haptic("light"); router.push(v); } },
      });
      const needLogin = computed(() => authGate.value);
      function onLoggedIn() { authGate.value = false; haptic("light"); }

      // ── Global rate-limit state (WAVE 4) ──────────────────
      // api.js emits psv:rate-limit / psv:rate-limit-clear around the backoff
      // and psv:retry when the user taps the Retry button.
      const rl = reactive({ show: false, exhausted: false, attempt: 0, max: 1, retrying: false, sub: "" });
      let _rlTimer = null;
      function _onRateLimit(e) {
        const d = (e && e.detail) || {};
        rl.show = true;
        rl.attempt = d.attempt || 1;
        rl.max = d.max || 1;
        rl.exhausted = !!d.exhausted;
        rl.retrying = false;
        rl.sub = rl.exhausted
          ? "The server is rate-limited. Please wait a moment, then tap Retry."
          : "Please wait — attempt " + rl.attempt + " of " + rl.max + ".";
        if (_rlTimer) { clearTimeout(_rlTimer); _rlTimer = null; }
        if (!rl.exhausted) {
          _rlTimer = setTimeout(function () { rl.show = false; }, (d.delayMs || 2000) + 3000);
        }
      }
      function _onRateLimitClear() {
        if (_rlTimer) { clearTimeout(_rlTimer); _rlTimer = null; }
        rl.show = false; rl.exhausted = false; rl.retrying = false;
      }
      function retry() {
        haptic("light");
        rl.retrying = true;
        try { PSV.retryNow(); } catch (_e) {}
        setTimeout(function () { rl.retrying = false; rl.show = false; }, 1200);
      }
      onMounted(() => {
        window.addEventListener("psv:rate-limit", _onRateLimit);
        window.addEventListener("psv:rate-limit-clear", _onRateLimitClear);
        // Keep the reserved bottom space in sync with the real tab bar.
        psvSyncChrome();
        requestAnimationFrame(psvSyncChrome);
        setTimeout(psvSyncChrome, 350);
        window.addEventListener("resize", psvSyncChrome);
        window.addEventListener("orientationchange", psvSyncChrome);
        if (window.visualViewport) window.visualViewport.addEventListener("resize", psvSyncChrome);
      });
      watch(activeView, () => { nextTick(psvSyncChrome); });
      return { activeView, tab, needLogin, onLoggedIn, nativeMode: NATIVE, rl, retry };
    },
  };

  function boot() {
    registerApp();

    // Auth gate decision BEFORE first render (avoids firing API calls behind the login screen).
    // The Telegram path is UNCHANGED — it is never gated.
    if (!(tg && tg.initData)) {
      if (!PSV.isAuthed() && !PSV.loadStoredAuth()) authGate.value = true;
      window.addEventListener("psv-auth-expired", () => { authGate.value = true; });
    }

    const app = createApp(App);
    app.use(vant);
    app.component("PageHeader", PageHeader);
    app.component("PSVPicker", PSVPicker);
    // Templates can render the avatar (server photo or the phone-local copy) with $avatar()
    app.config.globalProperties.$avatar = function () { try { return PSV.avatarSrc ? PSV.avatarSrc() : ""; } catch (_e) { return ""; } };
    app.component("SaleForm", SaleForm);
    app.component("BookingForm", BookingForm);
    app.component("Home", Home);
    app.component("Sales", Sales);
    app.component("Members", Members);
    app.component("MemberRegister", MemberRegister);
    app.component("Bookings", Bookings);
    app.component("TimelineGrid", TimelineGrid);
    app.component("More", More);
    app.component("Deposit", Deposit);
    app.component("PrintScreen", PrintScreen);
    app.component("MeScreen", MeScreen);
    app.component("Consoles", Consoles);
    app.component("FoodOrders", FoodOrders);
    app.component("Inventory", Inventory);
    app.component("RecipeCost", RecipeCost);
    app.component("Reports", Reports);
    app.component("Attendance", Attendance);
    app.component("Opex", Opex);
    app.component("Staff", Staff);
    app.component("Games", Games);
    app.component("GameDetail", GameDetail);
    app.component("Food", Food);
    app.component("Promotions", Promotions);
    app.component("Salary", Salary);
    app.component("NotificationsScreen", NotificationsScreen);
    app.component("AccountBalances", AccountBalances);
    app.component("TransferScreen", TransferScreen);
    app.component("TransferHistory", TransferHistory);
    app.component("DailyBalance", DailyBalance);

    // WAVE 6 — Android back closes the top overlay first, then navigates.
    // Every Vant popup / action-sheet / dialog exposes a `show` prop; while one is
    // open we register a closer so router.back() dismisses it before stepping back.
    // (ActionSheet and Dialog render a Popup internally, so `van-popup` covers all.)
    try {
      const OVERLAY_COMPONENTS = { "van-popup": 1, "van-action-sheet": 1, "van-dialog": 1 };
      app.mixin({
        created() {
          const nm = this.$options && this.$options.name;
          if (!nm || !OVERLAY_COMPONENTS[nm]) return;
          if (!this.$props || !("show" in this.$props)) return;
          const self = this;
          const closer = function () {
            try { self.$emit("update:show", false); } catch (_e) { return false; }
            return true;
          };
          this.$watch(function () { return self.show; }, function (v) {
            if (v) router.pushOverlay(closer); else router.popOverlay(closer);
          }, { immediate: true, flush: "sync" });
        },
      });
    } catch (_e) { /* overlays still work; back just navigates */ }

    // Global compact picker (owner 2026-09-20 16:01: the big wheel pickers in Stock in /
  // Sales were inconvenient) — searchable bottom sheet, tap to select.
  app.component("PSVPicker", PSVPicker);
  app.mount("#app");
    router.start();

    if (tg) { tg.ready(); tg.expand(); }

    // Inside Telegram → ensure the standalone(native) theme is OFF (head script may
    // have set it if the SDK had not loaded yet when it ran).
    if (tg && tg.initData) {
      try { document.documentElement.classList.remove("psv-native"); } catch (_e) {}
    }

    (async () => {
      if (!(tg && tg.initData)) return; // standalone handled above
      if (!PSV.isAuthed()) {
        const ok = await PSV.authenticate(true);
        if (!ok) showToast("Authorization failed", "fail");
      }
    })();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();


// ── Client error telemetry (2026-10-30) ────────────────────────────────────
(function () {
  function report(kind, msg, stack) {
    try {
      fetch("/api/app-error", {
        method: "POST", keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app: "staff", version: (window.PSV_APP_VERSION || ""),
          screen: location.hash || "", kind: kind,
          message: String(msg || "").slice(0, 500),
          stack: String(stack || "").slice(0, 4000),
          ua: navigator.userAgent,
        }),
      });
    } catch (_e) {}
  }
  window.addEventListener("error", function (e) { report("error", e.message, e.error && e.error.stack); });
  window.addEventListener("unhandledrejection", function (e) {
    report("promise", (e.reason && e.reason.message) || e.reason, e.reason && e.reason.stack);
  });
})();

console.log("[psv] timeline-fit-20261109 loaded");

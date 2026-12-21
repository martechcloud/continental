/* =========================================================
   C-Bazaar – Activity page
   Shows the logged-in partner's orders that are not completed yet:
   Order ID, date, items and status. Orders are looked up by the
   partner's verified phone number (Firebase login), so they show
   on any device. The database rules only return a partner's own orders.
   ========================================================= */
(() => {
  "use strict";

  const ORDERS_COLLECTION = "orders";
  // Orders with these statuses are hidden (capital letters / extra spaces don't matter)
  const HIDE_STATUSES = ["order completed"];
  const LOAD_TIMEOUT_MS = 15000;
  const MAX_ORDERS = 500;       // safety cap on orders read per visit
  const ITEMS_PREVIEW = 3;      // items shown before "+ n more"

  const $ = (s, el = document) => el.querySelector(s);
  const inr = (n) => {
    const v = Math.round(Number(n) * 100) / 100, whole = Number.isInteger(v);
    return "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const HIDDEN = new Set(HIDE_STATUSES.map(norm));

  /* ---------- Partner session (quick hint; the real check is the Firebase login) ---------- */
  let user = null;
  try { user = JSON.parse(localStorage.getItem("cb_user")); } catch {}
  if (!user || !/^[6-9]\d{9}$/.test(user.phone || "")) {
    location.replace("index.html#home");
    return;
  }
  const prettyPhone = user.phone.replace(/(\d{5})(\d{5})/, "$1 $2");
  $("#partnerPhone").textContent = prettyPhone;
  $("#menuPhone").textContent = "+91 " + prettyPhone;
  $("#year").textContent = new Date().getFullYear();

  /* ---------- Account menu ---------- */
  const accountBtn = $("#accountBtn"), accountMenu = $("#accountMenu");
  function toggleAccount(open = accountMenu.hidden) {
    accountMenu.hidden = !open;
    accountBtn.setAttribute("aria-expanded", String(open));
  }
  accountBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleAccount(); });
  document.addEventListener("click", (e) => { if (!accountMenu.hidden && !e.target.closest("#account")) toggleAccount(false); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !accountMenu.hidden) { toggleAccount(false); accountBtn.focus(); }
  });
  $("#logoutBtn").addEventListener("click", async () => {
    try { const fb = await window.cbFirebase(); await fb.authMod.signOut(fb.auth); } catch {}
    try { localStorage.removeItem("cb_user"); } catch {}
    location.href = "index.html#home";
  });

  /* ---------- Firestore ---------- */
  class SetupError extends Error {}
  function leave() {
    try { localStorage.removeItem("cb_user"); } catch {}
    location.replace("index.html#home");
    return new Promise(() => {});
  }
  function firestore() {
    if (!window.cbRequirePartner) return Promise.reject(new SetupError("firebase-init.js is missing."));
    // Must be logged in with this number AND be in the partners collection (see firebase-init.js)
    return window.cbRequirePartner(user.phone).then((fb) => fb || leave(), (e) => { throw e && e.setup ? new SetupError(e.message) : e; });
  }

  // This partner's orders. Filtered by phone only (no Firestore index needed);
  // sorted newest-first on the page.
  async function fetchOrders() {
    const { db, fs } = await firestore();
    const q = fs.query(
      fs.collection(db, ORDERS_COLLECTION),
      fs.where("partnerPhone", "==", user.phone),
      fs.limit(MAX_ORDERS),
    );
    const snap = await fs.getDocs(q);
    return snap.docs.map((doc) => {
      const d = doc.data();
      return {
        id: doc.id,
        at: d.createdAt && typeof d.createdAt.toMillis === "function" ? d.createdAt.toMillis() : 0,
        items: Array.isArray(d.items) ? d.items : [],
        billTotal: typeof d.billTotal === "number" ? d.billTotal : null,
        status: d.status,
      };
    });
  }

  /* ---------- Display helpers ---------- */
  const qtyText = (v) => (/^\d+$/.test(String(v ?? "").trim()) ? "Qty " + v : String(v ?? ""));
  const dateText = (ms) => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
  const statusLabel = (s) => { const t = String(s ?? "").trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : "—"; };
  function statusClass(s) {
    const t = norm(s);
    if (!t) return "s-unknown";
    if (/cancel|reject|fail/.test(t)) return "s-cancel";
    if (/placed|received|new|pending/.test(t)) return "s-placed";
    return "s-moving"; // confirmed, packed, dispatched, out for delivery…
  }

  /* ---------- Page states ---------- */
  const state = $("#state"), card = $("#actCard"), tools = $("#actTools"), rowsEl = $("#actRows");
  function showState(kind, text = "") {
    const S = {
      loading: ["", "Loading your orders…", ""],
      none:    ["🧾", "No orders yet", "Orders you place from the Daily Deals page will show here."],
      done:    ["✅", "No active orders", "All your orders are completed. Completed orders are not shown here."],
      error:   ["⚠️", "Couldn't load your orders", text || "Please check your internet connection and try again."],
    }[kind];
    card.hidden = true;
    tools.hidden = kind !== "done";   // allow Refresh after "No active orders"
    state.hidden = false;
    $("#stateSpin").hidden = kind !== "loading";
    $("#stateIco").hidden = kind === "loading";
    $("#stateIco").textContent = S[0];
    $("#stateTitle").textContent = S[1];
    $("#stateText").textContent = S[2];
    $("#stateShop").hidden = !(kind === "none" || kind === "done");
    $("#retryBtn").hidden = kind !== "error";
    if (kind === "done") $("#actCount").textContent = "";
  }

  function itemLi(it) {
    return `<li><span class="a-name">${esc(it && it.name)}</span> <span class="a-qty">${esc(qtyText(it && it.volume))}</span></li>`;
  }

  function render(rows) {
    state.hidden = true;
    card.hidden = false;
    tools.hidden = false;
    $("#actCount").innerHTML = `<b>${rows.length}</b> active order${rows.length === 1 ? "" : "s"}`;
    rowsEl.innerHTML = rows.map((r) => {
      const items = Array.isArray(r.items) ? r.items : [];
      const first = items.slice(0, ITEMS_PREVIEW), rest = items.slice(ITEMS_PREVIEW);
      const summary = items.length
        ? `${items.length} item${items.length === 1 ? "" : "s"}${typeof r.billTotal === "number" ? " · " + inr(r.billTotal) : ""}`
        : "—";
      return `
        <tr>
          <td class="c-id"><span class="a-id">${esc(r.id)}</span></td>
          <td class="c-date">${r.at ? esc(dateText(r.at)) : "—"}</td>
          <td class="c-items">
            <p class="a-sum">${esc(summary)}</p>
            ${first.length ? `<ul class="a-items">${first.map(itemLi).join("")}</ul>` : ""}
            ${rest.length ? `<details class="a-more"><summary>+ ${rest.length} more</summary><ul class="a-items">${rest.map(itemLi).join("")}</ul></details>` : ""}
          </td>
          <td class="c-status"><span class="status ${statusClass(r.status)}">${esc(statusLabel(r.status))}</span></td>
        </tr>`;
    }).join("");
  }

  /* ---------- Load ---------- */
  let loading = false, loadedAt = 0;
  async function load() {
    if (loading) return;
    loading = true;
    showState("loading");
    const refreshBtn = $("#refreshBtn");
    refreshBtn.disabled = true;
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out loading orders")), LOAD_TIMEOUT_MS); });
      const rows = await Promise.race([fetchOrders(), timeout]);
      const active = rows.filter((r) => !HIDDEN.has(norm(r.status))).sort((a, b) => b.at - a.at);
      loadedAt = Date.now();
      if (!active.length) showState(rows.length ? "done" : "none");
      else render(active);
    } catch (err) {
      console.error("[C-Bazaar] Could not load orders:", err);
      showState("error",
        err instanceof SetupError ? err.message
        : err && err.code === "failed-precondition" ? "Order activity is being set up. Please try again in a few minutes."
        : err && err.code === "permission-denied" ? "Order activity isn't available right now. Please try again later."
        : "");
    } finally {
      clearTimeout(timer);
      loading = false;
      refreshBtn.disabled = false;
    }
  }

  $("#retryBtn").addEventListener("click", load);
  $("#refreshBtn").addEventListener("click", load);
  // Coming back to the page (e.g. from WhatsApp) after a while: get the latest status
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && loadedAt && Date.now() - loadedAt > 60000) load();
  });

  load();
})();

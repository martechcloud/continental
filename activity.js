/* =========================================================
   C-Bazaar – Activity page
   Shows the logged-in partner's orders that are not completed yet:
   Order ID, date, items and status. Orders are looked up by PARTNER ID,
   so a partner sees all their orders whichever of their numbers they log
   in with (including orders staff placed for them). The database rules
   only return a partner's own orders.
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
  if (user.role === "admin" || user.role === "staff") { location.replace("orders.html"); return; } // staff: all partner orders
  const prettyPhone = user.phone.replace(/(\d{5})(\d{5})/, "$1 $2");
  // Account menu: the partner's customer name (the number if no name is filled in)
  function showName(name) {
    const shown = name || "+91 " + prettyPhone;
    $("#menuPhone").textContent = shown;
    $("#accountBtn").setAttribute("aria-label", "Account, " + shown);
  }
  showName(user.name);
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
    await window.cbSignOut();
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
    return window.cbRequirePartner(user.phone).then((fb) => {
      if (fb && fb.partner && fb.partner.name !== user.name) {
        showName(fb.partner.name);
        try { localStorage.setItem("cb_user", JSON.stringify({ ...user, name: fb.partner.name })); } catch {}
      }
      return fb;
    }).then((fb) => fb || leave(), (e) => { throw e && e.setup ? new SetupError(e.message) : e; });
  }

  // All orders of this partner account – by partner ID only, whichever of the
  // partner's numbers is logged in. Starts with the saved partner ID (in parallel
  // with the partner check); asks again if the check finds a different ID.
  const toRow = (doc) => {
    const d = doc.data({ serverTimestamps: "estimate" });
    return {
      id: doc.id,
      at: d.createdAt && typeof d.createdAt.toMillis === "function" ? d.createdAt.toMillis() : 0,
      items: Array.isArray(d.items) ? d.items : [],
      originalItems: Array.isArray(d.originalItems) ? d.originalItems : null,   // set when C-Bazaar changed quantities
      billTotal: typeof d.billTotal === "number" ? d.billTotal : null,
      originalBillTotal: typeof d.originalBillTotal === "number" ? d.originalBillTotal : null,
      status: d.status,
      paidAmount: typeof d.paidAmount === "number" ? d.paidAmount : null,
    };
  };
  // LIVE: the partner's orders (by partner ID) stay connected; every change in Firestore
  // (status, items, payment) shows here straight away. Starts with the partner ID saved on
  // this device while the login check runs; switches if the check says otherwise.
  let unsub = null, listeningFor = "";
  function stopListening() { if (unsub) { unsub(); unsub = null; } listeningFor = ""; }
  function listen(fs, db, id, onRows, onError) {
    if (listeningFor === id && unsub) return;
    stopListening();
    listeningFor = id;
    const q = fs.query(fs.collection(db, ORDERS_COLLECTION), fs.where("partnerId", "==", id), fs.limit(MAX_ORDERS));
    unsub = fs.onSnapshot(q, (snap) => onRows(snap.docs.map(toRow)), onError);
  }
  // Resolves with the first list; later changes go to onRows
  function watchOrders(onRows) {
    return new Promise((resolve, reject) => {
      let first = true;
      const deliver = (rows) => { if (first) { first = false; resolve(rows); } else onRows(rows); };
      const fail = (err) => { stopListening(); if (first) { first = false; reject(err); } else onRows(null, err); };
      const gate = firestore();
      window.cbFirebase().then(({ auth, db, fs }) => {
        const u = auth.currentUser;
        if (!u || u.phoneNumber !== "+91" + user.phone) return;              // gate sends them to the login
        if (user.partnerId) listen(fs, db, String(user.partnerId), deliver, fail);   // early start
        return gate.then(({ partner }) => listen(fs, db, String(partner.id), deliver, fail));
      }).catch(fail);
    });
  }

  /* ---------- Display helpers ---------- */
  const qtyText = (v) => (/^\d+$/.test(String(v ?? "").trim()) ? "Qty " + v : String(v ?? ""));
  const dateText = (ms) => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
  const statusLabel = (s) => { const t = String(s ?? "").trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : "—"; };
  // What's still to pay: partial payment → bill − paid; payment pending → the whole bill
  function dueHtml(r) {
    const t = norm(r.status);
    if (typeof r.billTotal !== "number") return "";
    if (t === "partial payment" && typeof r.paidAmount === "number")
      return `<span class="a-due">Paid ${esc(inr(r.paidAmount))} · <b>Pending ${esc(inr(Math.max(0, Math.round((r.billTotal - r.paidAmount) * 100) / 100)))}</b></span>`;
    if (t === "payment pending") return `<span class="a-due"><b>Pending ${esc(inr(r.billTotal))}</b></span>`;
    return "";
  }
  function statusClass(s) {
    const t = norm(s);
    if (!t) return "s-unknown";
    if (/cancel|reject|fail/.test(t)) return "s-cancel";
    if (/partial/.test(t)) return "s-partial";
    if (/payment/.test(t)) return "s-pending";
    if (/complete/.test(t)) return "s-complete";
    if (/deliver/.test(t)) return "s-done";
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

  // "5kg (ordered 10kg)" / "Not available" when C-Bazaar changed a quantity
  function itemLi(it, orig, added) {
    const zero = /^0+(\.0+)?\s*[a-zA-Z]*$/.test(String(it && it.volume || "").trim());
    const changed = orig && it && orig.volume !== it.volume;
    const qty = zero ? `<span class="a-na">Not available</span>` : `<span class="a-qty">${esc(qtyText(it && it.volume))}</span>`;
    return `<li><span class="a-name">${esc(it && it.name)}</span> ${qty}${changed ? ` <span class="a-was">(ordered ${esc(qtyText(orig.volume))})</span>` : ""}${added ? ` <span class="a-was">(added by C-Bazaar)</span>` : ""}</li>`;
  }

  function render(rows) {
    state.hidden = true;
    card.hidden = false;
    tools.hidden = false;
    $("#actCount").innerHTML = `<b>${rows.length}</b> active order${rows.length === 1 ? "" : "s"}`;
    rowsEl.innerHTML = rows.map((r) => {
      const items = Array.isArray(r.items) ? r.items : [];
      const first = items.slice(0, ITEMS_PREVIEW), rest = items.slice(ITEMS_PREVIEW);
      const orig = r.originalItems || [];
      const li = (it, i) => itemLi(it, orig[i], !!r.originalItems && i >= orig.length);
      const summary = items.length
        ? `${items.length} item${items.length === 1 ? "" : "s"}${typeof r.billTotal === "number" ? " · " + inr(r.billTotal) : ""}`
        : "—";
      return `
        <tr>
          <td class="c-id"><span class="a-id">${esc(r.id)}</span></td>
          <td class="c-date">${r.at ? esc(dateText(r.at)) : "—"}</td>
          <td class="c-items">
            <p class="a-sum">${esc(summary)}</p>
            ${first.length ? `<ul class="a-items">${first.map((it, i) => li(it, i)).join("")}</ul>` : ""}
            ${rest.length ? `<details class="a-more"><summary>+ ${rest.length} more</summary><ul class="a-items">${rest.map((it, i) => li(it, i + ITEMS_PREVIEW)).join("")}</ul></details>` : ""}
            ${r.originalItems ? `<span class="a-edited">Updated by C-Bazaar${r.originalBillTotal != null && r.originalBillTotal !== r.billTotal ? " · was " + esc(inr(r.originalBillTotal)) : ""}</span>` : ""}
          </td>
          <td class="c-status"><span class="status ${statusClass(r.status)}">${esc(statusLabel(r.status))}</span>${dueHtml(r)}</td>
        </tr>`;
    }).join("");
  }

  /* ---------- Load (then live) ---------- */
  let loading = false;
  function showRows(rows) {
    const active = rows.filter((r) => !HIDDEN.has(norm(r.status))).sort((a, b) => b.at - a.at);
    if (!active.length) showState(rows.length ? "done" : "none");
    else render(active);
    $("#liveDot").hidden = false;
  }
  function errorText(err) {
    return err instanceof SetupError ? err.message
      : err && err.code === "failed-precondition" ? "Order activity is being set up. Please try again in a few minutes."
      : err && err.code === "permission-denied" ? "Order activity isn't available right now. Please try again later."
      : "";
  }
  async function load() {
    if (loading) return;
    loading = true;
    stopListening();
    $("#liveDot").hidden = true;
    showState("loading");
    const refreshBtn = $("#refreshBtn");
    refreshBtn.disabled = true;
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out loading orders")), LOAD_TIMEOUT_MS); });
      const rows = await Promise.race([watchOrders((later, err) => {
        if (err) { console.error("[C-Bazaar] Live updates stopped:", err); $("#liveDot").hidden = true; showState("error", errorText(err)); return; }
        showRows(later);
      }), timeout]);
      showRows(rows);
    } catch (err) {
      console.error("[C-Bazaar] Could not load orders:", err);
      stopListening();
      showState("error", errorText(err));
    } finally {
      clearTimeout(timer);
      loading = false;
      refreshBtn.disabled = false;
    }
  }

  $("#retryBtn").addEventListener("click", load);
  $("#refreshBtn").addEventListener("click", load);
  window.addEventListener("pagehide", stopListening);

  load();
})();

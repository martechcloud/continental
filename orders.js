/* =========================================================
   C-Bazaar – Staff: partner orders
   For numbers in the "admins" collection (admin / staff).
   STAFF
   - "Order placed": every order still waiting, all partners
   - "Delivered": orders delivered today and yesterday
   ADMIN
   - every order of every partner, any status: tabs Order placed / Delivered /
     Payment pending / Partial payment / Completed / All
   - can edit items at any status and set any of the 5 statuses
     (partial payment: amount paid so far → partner sees what's pending;
      completed: how the payment was collected – cash or online)
   Staff can:
   - change an order only from "order placed" to "order delivered"
   - while "order placed": change quantities with the product's volume tags
     (or "0 · Not available") and add items; items already in the bill can't be removed.
     The customer's original items + total are kept (originalItems / originalBillTotal).
   The database rules allow nothing else.
   ========================================================= */
(() => {
  "use strict";

  const ORDERS = "orders";
  const PLACED = "order placed", DELIVERED = "order delivered", PENDING = "payment pending", PARTIAL = "partial payment", COMPLETED = "order completed";
  const STATUSES = [PLACED, DELIVERED, PENDING, PARTIAL, COMPLETED];   // the order admins can set
  const STATUS_LABEL = { [PLACED]: "Order placed", [DELIVERED]: "Order delivered", [PENDING]: "Payment pending", [PARTIAL]: "Partial payment", [COMPLETED]: "Order completed" };
  const STATUS_CLASS = { [PLACED]: "s-placed", [DELIVERED]: "s-done", [PENDING]: "s-pending", [PARTIAL]: "s-partial", [COMPLETED]: "s-complete" };
  const MODES = { cash: "Cash", online: "Online" };
  const MAX_ADMIN = 1000;       // admin: latest orders loaded
  const LOAD_TIMEOUT_MS = 15000;
  const MAX_ORDERS = 500;
  const ITEMS_PREVIEW = 3;
  const CONFIRM_MS = 4000;      // "Tap again to confirm" window

  const $ = (s, el = document) => el.querySelector(s);
  const inr = (n) => {
    const v = Math.round(Number(n) * 100) / 100, whole = Number.isInteger(v);
    return "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const pretty = (p) => String(p || "").replace(/(\d{5})(\d{5})/, "$1 $2");
  const dateText = (ms) => new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const qtyText = (v) => (/^\d+$/.test(String(v ?? "").trim()) ? "Qty " + v : String(v ?? ""));
  const msOf = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : 0);

  /* ---------- Session (hint; the real check is cbRequireStaff) ---------- */
  let user = null;
  try { user = JSON.parse(localStorage.getItem("cb_user")); } catch {}
  if (!user || !/^[6-9]\d{9}$/.test(user.phone || "")) { location.replace("index.html#home"); return; }
  if (user.role !== "admin" && user.role !== "staff") { location.replace("activity.html"); return; } // partners: their own page
  const ADMIN = user.role === "admin";   // page view only – the rules check the role again
  const ROLE = ADMIN ? "Admin" : "Staff";
  let myName = user.name || "";   // staff member's name (admins/{number}.name)
  const nameOr = (name, phone) => name || (phone ? "+91 " + pretty(phone) : "");
  function showName() {
    $("#menuPhone").textContent = nameOr(myName, user.phone);
    $("#accountBtn").setAttribute("aria-label", "Account, " + nameOr(myName, user.phone));
  }
  $("#menuRole").textContent = ROLE.toLowerCase();
  $("#staffTag").textContent = ROLE;
  showName();
  $("#year").textContent = new Date().getFullYear();

  /* ---------- Account menu ---------- */
  const accountBtn = $("#accountBtn"), accountMenu = $("#accountMenu");
  function toggleAccount(open = accountMenu.hidden) { accountMenu.hidden = !open; accountBtn.setAttribute("aria-expanded", String(open)); }
  accountBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleAccount(); });
  document.addEventListener("click", (e) => { if (!accountMenu.hidden && !e.target.closest("#account")) toggleAccount(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !accountMenu.hidden) { toggleAccount(false); accountBtn.focus(); } });
  $("#logoutBtn").addEventListener("click", async () => { await window.cbSignOut(); location.href = "index.html#home"; });

  /* ---------- Toast ---------- */
  const toastEl = $("#toast"); let toastT;
  function toast(text) { toastEl.textContent = text; toastEl.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove("show"), 2600); }

  /* ---------- Firestore ---------- */
  class SetupError extends Error {}
  function leave() { try { localStorage.removeItem("cb_user"); } catch {} location.replace("index.html#home"); return new Promise(() => {}); }
  function firestore() {
    if (!window.cbRequireStaff) return Promise.reject(new SetupError("firebase-init.js is missing."));
    return window.cbRequireStaff(user.phone).then((fb) => {
      if (fb && fb.staff) { myName = fb.staff.name || ""; showName(); }
      return fb || leave();
    }, (e) => { throw e && e.setup ? new SetupError(e.message) : e; });
  }
  // Start of yesterday (this device's time) – "Delivered" shows today + yesterday
  function startOfYesterday() { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 1); return d; }

  let partners = new Map();   // partner ID → { tradeName, name, phones }
  async function fetchAll() {
    const { db, fs } = await firestore();
    const col = fs.collection(db, ORDERS);
    if (ADMIN) {   // every order, newest first (single-field order: no extra index needed)
      const [snap, pSnap] = await Promise.all([
        fs.getDocs(fs.query(col, fs.orderBy("createdAt", "desc"), fs.limit(MAX_ADMIN))),
        fs.getDocs(fs.collection(db, "partners")),
      ]);
      setPartners(pSnap);
      return { ...group(snap.docs.map(row).sort((a, b) => b.at - a.at)), capped: snap.docs.length >= MAX_ADMIN };
    }
    const [placed, delivered, partnerSnap] = await Promise.all([
      fs.getDocs(fs.query(col, fs.where("status", "==", PLACED), fs.limit(MAX_ORDERS))),
      // one field only (no extra Firestore index needed); status is checked below
      fs.getDocs(fs.query(col, fs.where("deliveredAt", ">=", fs.Timestamp.fromDate(startOfYesterday())), fs.limit(MAX_ORDERS))),
      fs.getDocs(fs.collection(db, "partners")),
    ]);
    setPartners(partnerSnap);
    return {
      placed: placed.docs.map(row).sort((a, b) => b.at - a.at),
      delivered: delivered.docs.map(row).filter((r) => norm(r.status) === DELIVERED).sort((a, b) => b.deliveredAt - a.deliveredAt),
    };
  }
  function setPartners(snap) {
    partners = new Map(snap.docs.map((d) => { const x = d.data(); return [d.id, { tradeName: x.tradeName || "", name: x.name || "", phones: Array.isArray(x.phones) ? x.phones.map(String) : [] }]; }));
  }
  function row(doc) {
      const d = doc.data();
      return {
        id: doc.id, partnerId: d.partnerId || "", partnerPhone: d.partnerPhone || "",
        at: msOf(d.createdAt), deliveredAt: msOf(d.deliveredAt), deliveredBy: d.deliveredBy || "", deliveredByName: d.deliveredByName || "",
        placedBy: d.placedBy || "", placedByName: d.placedByName || "",
        items: Array.isArray(d.items) ? d.items : [], billTotal: typeof d.billTotal === "number" ? d.billTotal : null,
        status: d.status, source: d.source || "",
        originalItems: Array.isArray(d.originalItems) ? d.originalItems : null,
        originalBillTotal: typeof d.originalBillTotal === "number" ? d.originalBillTotal : null,
        editedBy: d.editedBy || "", editedByName: d.editedByName || "", editedAt: msOf(d.editedAt),
        statusBy: d.statusBy || "", statusByName: d.statusByName || "", statusAt: msOf(d.statusAt),
        paidAmount: typeof d.paidAmount === "number" ? d.paidAmount : null, paymentMode: d.paymentMode || "",
      };
  }
  // Admin: split all orders into the status tabs
  function group(all) {
    const out = { all };
    TABS.forEach((t) => { if (t.status) out[t.key] = all.filter((r) => norm(r.status) === t.status); });
    out.delivered.sort((a, b) => (b.deliveredAt || b.at) - (a.deliveredAt || a.at));
    return out;
  }
  const findRow = (id) => (ADMIN ? data.all || [] : [...(data.placed || []), ...(data.delivered || [])]).find((r) => r.id === id);

  // Who the order is for (by partner ID; older orders by number)
  function partnerOf(r) {
    let p = r.partnerId && partners.get(r.partnerId);
    if (!p && r.partnerPhone) p = [...partners.values()].find((x) => x.phones.includes(r.partnerPhone));
    return p || { tradeName: "", name: "", phones: [] };
  }

  /* ---------- Page state ---------- */
  const state = $("#state"), card = $("#actCard"), tools = $("#actTools"), rowsEl = $("#actRows");
  let data = {}, tab = "placed";

  const TABS = ADMIN
    ? [
        { key: "placed", label: "Order placed", short: "Placed", status: PLACED, none: ["🎉", "No orders waiting", "Every order has been delivered."] },
        { key: "delivered", label: "Delivered", status: DELIVERED, none: ["🚚", "No delivered orders", "Orders marked delivered show here."] },
        { key: "pending", label: "Payment pending", short: "Unpaid", status: PENDING, none: ["💰", "No payment pending", "Orders waiting for payment show here."] },
        { key: "partial", label: "Partial payment", short: "Part paid", status: PARTIAL, none: ["🧾", "No partial payments", "Orders paid in part show here."] },
        { key: "completed", label: "Completed", status: COMPLETED, none: ["✅", "No completed orders", "Completed orders show here."] },
        { key: "all", label: "All", none: ["📦", "No orders yet", "Orders of all partners show here."] },
      ]
    : [
        { key: "placed", label: "Order placed", status: PLACED, none: ["🎉", "No orders waiting", "Every order has been delivered."] },
        { key: "delivered", label: "Delivered", small: "today & yesterday", status: DELIVERED, none: ["🚚", "Nothing delivered yet", "Orders marked delivered today or yesterday show here."] },
      ];
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const tabsEl = $(".ord-tabs");
  tabsEl.innerHTML = TABS.map((t, i) => `<button type="button" role="tab" class="ord-tab" id="tab${cap(t.key)}" data-tab="${t.key}" aria-selected="${i === 0}" aria-controls="actCard">${t.short ? `<span class="t-full">${esc(t.label)}</span><span class="t-short" aria-hidden="true">${esc(t.short)}</span>` : esc(t.label)}${t.small ? ` <small>${esc(t.small)}</small>` : ""} <b id="count${cap(t.key)}">–</b></button>`).join("");
  tabsEl.addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) setTab(b.dataset.tab); });

  function showState(kind, text = "") {
    const S = {
      loading: ["", "Loading orders…", ""],
      none: (TABS.find((t) => t.key === tab) || TABS[0]).none,
      error: ["⚠️", "Couldn't load orders", text || "Please check your internet connection and try again."],
    }[kind];
    card.hidden = true;
    state.hidden = false;
    tools.hidden = kind === "loading" || kind === "error";
    $("#stateSpin").hidden = kind !== "loading";
    $("#stateIco").hidden = kind === "loading";
    $("#stateIco").textContent = S[0];
    $("#stateTitle").textContent = S[1];
    $("#stateText").textContent = S[2];
    $("#retryBtn").hidden = kind !== "error";
  }

  // "Qty 5 (ordered Qty 10)", "Not available", "added by C-Bazaar"
  function itemLi(it, orig, added) {
    const zero = multiplier(it && it.name, it && it.volume) === 0;
    const changed = orig && orig.volume !== it.volume;
    const qty = zero ? `<span class="a-na">Not available</span>` : `<span class="a-qty">${esc(qtyText(it && it.volume))}</span>`;
    return `<li><span class="a-name">${esc(it && it.name)}</span> ${qty}`
      + (changed ? ` <span class="a-was">(ordered ${esc(qtyText(orig.volume))})</span>` : "")
      + (added ? ` <span class="a-was">(added)</span>` : "") + `</li>`;
  }
  const itemsHtml = (r) => {
    const orig = r.originalItems;
    const li = (it, i) => itemLi(it, orig && orig[i], !!orig && i >= orig.length);
    const first = r.items.slice(0, ITEMS_PREVIEW), rest = r.items.slice(ITEMS_PREVIEW);
    return (first.length ? `<ul class="a-items">${first.map((it, i) => li(it, i)).join("")}</ul>` : "")
      + (rest.length ? `<details class="a-more"><summary>+ ${rest.length} more</summary><ul class="a-items">${rest.map((it, i) => li(it, i + ITEMS_PREVIEW)).join("")}</ul></details>` : "");
  };

  /* ---------- Quantity / price (same rules as the Order page) ----------
     A plain number ("3") = that many packs. A weight ("300g") is compared with the
     pack size in the product name ("… - 100g") → 3 packs. "0" = not available. */
  const round2 = (n) => Math.round(n * 100) / 100;
  const UNITS = { g: ["g", 1], kg: ["g", 1000], ml: ["ml", 1], l: ["ml", 1000] };
  function amount(text) {
    const m = String(text).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(kg|g|ml|l)$/);
    return m ? { base: UNITS[m[2]][0], value: parseFloat(m[1]) * UNITS[m[2]][1] } : null;
  }
  function packSize(name) {
    const all = [...String(name).matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l)(?![a-z])/gi)];
    return all.length ? { ...amount(all[all.length - 1][1] + all[all.length - 1][2]), text: all[all.length - 1][0].replace(/\s+/g, "") } : null;
  }
  const isCount = (v) => /^\d+(\.\d+)?$/.test(String(v ?? "").trim());
  function multiplier(name, volume) {
    if (isCount(volume)) return parseFloat(volume);
    if (/^0+(\.0+)?\s*[a-z]*$/i.test(String(volume ?? "").trim())) return 0;   // "0kg"
    const want = amount(volume), pack = packSize(name);
    if (!want || !pack || want.base !== pack.base || !pack.value) return null;
    return want.value / pack.value;
  }
  function rateText(name, packPrice, volume) {
    if (isCount(volume)) return `${volume} × ${inr(packPrice)}`;
    const pack = packSize(name);
    return pack ? `${inr(packPrice)} per ${pack.text}` : inr(packPrice);
  }

  function statusPill(s) {
    const k = norm(s);
    return `<span class="status ${STATUS_CLASS[k] || "s-moving"}">${esc(STATUS_LABEL[k] || cap(String(s || "—").trim()))}</span>`;
  }
  // Who set the current status
  function byLine(r) {
    const k = norm(r.status);
    const who = k === DELIVERED && r.deliveredBy ? nameOr(r.deliveredByName, r.deliveredBy)
      : r.statusBy ? nameOr(r.statusByName, r.statusBy) : "";
    return who ? `<span class="a-by">by ${esc(who)}</span>` : "";
  }
  // "Paid ₹2,500 · Pending ₹2,500" / "Paid by cash"
  function payNote(r) {
    const k = norm(r.status);
    if (k === PARTIAL && r.paidAmount != null && r.billTotal != null)
      return `<span class="a-pay">Paid ${esc(inr(r.paidAmount))} · <b>Pending ${esc(inr(Math.max(0, round2(r.billTotal - r.paidAmount))))}</b></span>`;
    if (k === COMPLETED && MODES[r.paymentMode]) return `<span class="a-pay">Paid by ${MODES[r.paymentMode].toLowerCase()}</span>`;
    return "";
  }
  function actionsHtml(r) {
    const id = esc(r.id), k = norm(r.status);
    if (ADMIN) {
      const opts = (STATUSES.includes(k) ? "" : `<option value="" selected disabled>${esc(String(r.status || "—"))}</option>`)
        + STATUSES.map((s) => `<option value="${s}"${s === k ? " selected" : ""}>${STATUS_LABEL[s]}</option>`).join("");
      const paid = k === PARTIAL && r.paidAmount != null ? r.paidAmount : "";
      return `<span class="row-actions"><button type="button" class="edit-btn" data-edit="${id}">✎ Edit items</button></span>
           <div class="st-box" data-st-box="${id}">
             <label class="st-label" for="st-${id}">Change status</label>
             <div class="st-row">
               <select class="st-select" id="st-${id}" data-st="${id}" data-tone="${STATUS_CLASS[k] || ""}">${opts}</select>
               <button type="button" class="st-save" data-st-save="${id}" disabled>Update</button>
             </div>
             <div class="st-extra" data-extra="partial" hidden>
               <label class="st-amt"><span>Paid ₹</span><input type="number" inputmode="decimal" min="1" step="any" placeholder="Amount received" value="${esc(paid)}" aria-label="Amount paid for ${id}" /></label>
               <p class="st-due" aria-live="polite"></p>
             </div>
             <div class="st-extra st-modes" data-extra="mode" role="radiogroup" aria-label="Payment collected by" hidden>
               ${Object.entries(MODES).map(([v, t]) => `<label class="st-chip"><input type="radio" name="pm-${id}" value="${v}"${k === COMPLETED && r.paymentMode === v ? " checked" : ""} /><span>${v === "cash" ? "💵" : "📲"} ${t}</span></label>`).join("")}
             </div>
           </div>`;
    }
    return k === PLACED ? `<span class="row-actions">
             <button type="button" class="edit-btn" data-edit="${id}">✎ Edit items</button>
             <button type="button" class="mark-btn" data-id="${id}">✓ Mark delivered</button>
           </span>` : "";
  }

  function render() {
    TABS.forEach((t) => {
      $("#count" + cap(t.key)).textContent = (data[t.key] || []).length;
      $("#tab" + cap(t.key)).setAttribute("aria-selected", String(t.key === tab));
    });
    const T = TABS.find((t) => t.key === tab);
    const byDelivery = tab === "delivered";
    $("#dateHead").textContent = byDelivery ? "Delivered" : "Placed";
    $("#tableCaption").textContent = ADMIN ? T.label + " – all partners" : tab === "placed" ? "Orders waiting for delivery" : "Orders delivered today and yesterday";
    const rows = data[tab] || [];
    tools.hidden = false;
    $("#actCount").innerHTML = ADMIN
      ? `<b>${rows.length}</b> order${rows.length === 1 ? "" : "s"}${data.capped ? ` · latest ${MAX_ADMIN} loaded` : ""}`
      : `<b>${rows.length}</b> ${tab === "placed" ? "waiting" : "delivered today &amp; yesterday"}`;
    if (!rows.length) return showState("none");
    state.hidden = true;
    card.hidden = false;
    rowsEl.innerHTML = rows.map((r) => {
      const p = partnerOf(r);
      const items = r.items;
      const summary = items.length ? `${items.length} item${items.length === 1 ? "" : "s"}${r.billTotal != null ? " · " + inr(r.billTotal) : ""}` : "—";
      const when = byDelivery ? r.deliveredAt || r.at : r.at;
      const placedNote = byDelivery && r.at ? `<span class="a-by">Placed ${esc(dateText(r.at))}</span>` : "";
      return `
        <tr data-id="${esc(r.id)}">
          <td class="c-id"><span class="a-id">${esc(r.id)}</span>${r.source === "staff" ? `<span class="a-by">by ${esc(nameOr(r.placedByName, r.placedBy) || "staff")}</span>` : ""}</td>
          <td class="c-date">${when ? esc(dateText(when)) : "—"}${placedNote}</td>
          <td class="c-partner a-partner">
            <b>${esc(p.tradeName || p.name || "Partner")}</b>
            ${r.partnerPhone ? `<a class="a-call" href="tel:+91${esc(r.partnerPhone)}">📞 ${esc(pretty(r.partnerPhone))}</a>` : ""}
          </td>
          <td class="c-items">
            <p class="a-sum">${esc(summary)}${r.originalBillTotal != null && r.originalBillTotal !== r.billTotal ? ` <span class="a-was">(was ${esc(inr(r.originalBillTotal))})</span>` : ""}</p>
            ${itemsHtml(r)}
            ${r.editedBy ? `<span class="a-edited">✎ Edited by ${esc(nameOr(r.editedByName, r.editedBy))}${r.editedAt ? " · " + esc(dateText(r.editedAt)) : ""}</span>` : ""}
          </td>
          <td class="c-status">${statusPill(r.status)}<div class="st-info">${payNote(r)}${norm(r.status) === PLACED && !ADMIN ? "" : byLine(r)}</div><div class="st-acts">${actionsHtml(r)}</div></td>
        </tr>`;
    }).join("");
    if (ADMIN) rowsEl.querySelectorAll(".st-box").forEach(readBox);
  }

  /* ---------- Admin: set status (choose, then Update) ----------
     Partial payment asks for the amount paid so far (less than the bill);
     Order completed asks how it was collected (cash / online). */
  function readBox(box) {
    const r = findRow(box.dataset.stBox);
    const sel = $(".st-select", box), next = sel.value, cur = r ? norm(r.status) : "";
    const amtIn = $('[data-extra="partial"] input', box), due = $(".st-due", box);
    const mode = (box.querySelector('[data-extra="mode"] input:checked') || {}).value || "";
    const out = { r, next, valid: !!r && STATUSES.includes(next), changed: next !== cur, amount: null, mode: "" };
    $('[data-extra="partial"]', box).hidden = next !== PARTIAL;
    $('[data-extra="mode"]', box).hidden = next !== COMPLETED;
    sel.dataset.tone = STATUS_CLASS[next] || "";
    due.textContent = ""; due.classList.remove("bad");
    if (r && next === PARTIAL) {
      const a = round2(Number(amtIn.value));
      const bill = r.billTotal;
      if (amtIn.value.trim() === "" || !Number.isFinite(a)) { out.valid = false; due.textContent = bill != null ? "Bill " + inr(bill) + " – enter the amount received" : ""; }
      else if (bill == null || a <= 0 || a >= bill) { out.valid = false; due.classList.add("bad"); due.textContent = "Enter more than ₹0 and less than the bill (" + inr(bill || 0) + ")"; }
      else { out.amount = a; due.innerHTML = "Pending <b>" + esc(inr(round2(bill - a))) + "</b> of " + esc(inr(bill)); out.changed ||= a !== r.paidAmount; }
    }
    if (r && next === COMPLETED) {
      if (!MODES[mode]) out.valid = false;
      else { out.mode = mode; out.changed ||= mode !== r.paymentMode; }
    }
    $(".st-save", box).disabled = !(out.valid && out.changed);
    return out;
  }
  const onBox = (e) => { const box = e.target.closest(".st-box"); if (box && !e.target.closest(".st-save")) readBox(box); };
  rowsEl.addEventListener("change", onBox);
  rowsEl.addEventListener("input", onBox);
  rowsEl.addEventListener("click", async (e) => {
    const b = e.target.closest(".st-save");
    if (!b || b.disabled || !ADMIN) return;
    const box = b.closest(".st-box"), id = box.dataset.stBox;
    const { r, next, valid, changed, amount, mode } = readBox(box);
    if (!valid || !changed) return;
    const controls = [...box.querySelectorAll("select, input, button")];
    controls.forEach((c) => (c.disabled = true)); b.textContent = "Saving…";
    try {
      const { db, fs } = await firestore();
      const upd = { status: next, statusAt: fs.serverTimestamp(), statusBy: user.phone, statusByName: myName };
      if (next === DELIVERED) Object.assign(upd, { deliveredAt: fs.serverTimestamp(), deliveredBy: user.phone, deliveredByName: myName });
      if (next === PARTIAL) upd.paidAmount = amount;
      if (next === COMPLETED) upd.paymentMode = mode;
      await fs.updateDoc(fs.doc(db, ORDERS, id), upd);
      const now = Date.now();
      Object.assign(r, { status: next, statusAt: now, statusBy: user.phone, statusByName: myName },
        next === DELIVERED ? { deliveredAt: now, deliveredBy: user.phone, deliveredByName: myName } : {},
        next === PARTIAL ? { paidAmount: amount } : {}, next === COMPLETED ? { paymentMode: mode } : {});
      data = { ...group(data.all), capped: data.capped };
      toast(`${id} → ${STATUS_LABEL[next]}${next === PARTIAL ? " · pending " + inr(round2(r.billTotal - amount)) : next === COMPLETED ? " · " + MODES[mode] : ""}`);
      render();
    } catch (err) {
      console.error("[C-Bazaar] Could not update order:", err);
      controls.forEach((c) => (c.disabled = false)); b.textContent = "Update"; readBox(box);
      if (err && (err.code === "permission-denied" || err.code === "not-found")) {
        toast("This order can't be changed (maybe already updated). Refreshing…");
        load();
      } else toast("Couldn't save. Please check your internet connection and try again.");
    }
  });

  /* ---------- Mark delivered (tap, then tap again to confirm) ---------- */
  let armed = null, armT = null;
  function disarm() {
    if (armed && armed.isConnected) { armed.classList.remove("confirm"); armed.textContent = "✓ Mark delivered"; }
    armed = null; clearTimeout(armT);
  }
  rowsEl.addEventListener("click", (e) => {
    const ed = e.target.closest(".edit-btn");
    if (ed) { disarm(); openEditor(ed.dataset.edit, ed); }
  });
  rowsEl.addEventListener("click", async (e) => {
    const b = e.target.closest(".mark-btn");
    if (!b || b.disabled) return;
    if (armed !== b) {                      // first tap: ask to confirm
      disarm();
      armed = b; b.classList.add("confirm"); b.textContent = "Tap again to confirm";
      armT = setTimeout(disarm, CONFIRM_MS);
      return;
    }
    disarm();
    const id = b.dataset.id;
    b.disabled = true; b.textContent = "Saving…";
    try {
      const { db, fs } = await firestore();
      await fs.updateDoc(fs.doc(db, ORDERS, id), { status: DELIVERED, deliveredAt: fs.serverTimestamp(), deliveredBy: user.phone, deliveredByName: myName });
      const i = data.placed.findIndex((r) => r.id === id);
      if (i >= 0) {
        const [r] = data.placed.splice(i, 1);
        data.delivered.unshift({ ...r, status: DELIVERED, deliveredAt: Date.now(), deliveredBy: user.phone, deliveredByName: myName });
      }
      toast(`${id} marked as delivered`);
      render();
    } catch (err) {
      console.error("[C-Bazaar] Could not update order:", err);
      b.disabled = false; b.textContent = "✓ Mark delivered";
      if (err && (err.code === "permission-denied" || err.code === "not-found")) {
        toast("This order can't be changed (maybe already updated). Refreshing…");
        load();
      } else toast("Couldn't save. Please check your internet connection and try again.");
    }
  });

  /* ---------- Edit items: volume tags + add items (no typing) ---------- */
  const edWrap = $("#edWrap"), edList = $("#edList"), edSave = $("#edSave"), edMsg = $("#edMsg");
  const edAdd = $("#edAdd"), edPicker = $("#edPicker"), edPickList = $("#edPickList");
  const HIDDEN_STATUSES = ["inactive", "hidden", "disabled"];
  const ZERO = "0";                         // the "Not available" tag
  let ed = null;   // { order, lines: [{ item, orig, product, volume, packPrice, isNew }], opener }
  let productsP = null;                     // today's products (loaded when the editor first opens)

  function loadProducts() {
    return (productsP ||= firestore().then(({ db, fs }) => fs.getDocs(fs.collection(db, "products"))).then((snap) => {
      const m = new Map();
      snap.docs.forEach((d) => {
        const p = { id: d.id, ...d.data() };
        if (p.name && Number.isFinite(Number(p.price)) && !HIDDEN_STATUSES.includes(String(p.status || "active").toLowerCase())) m.set(p.id, p);
      });
      return m;
    }).catch((e) => { productsP = null; throw e; }));
  }
  const volumesOf = (p) => {
    const v = p && Array.isArray(p.volumes) ? p.volumes.map((x) => String(x).trim()).filter(Boolean) : [];
    return v.length ? v : ["1"];
  };
  const linePrice = (l) => {
    if (!l.volume || l.packPrice == null) return null;
    const m = multiplier(l.item ? l.item.name : l.product.name, l.volume);
    return m == null ? null : round2(l.packPrice * m);
  };

  async function openEditor(id, opener) {
    const order = findRow(id);
    if (!order || (!ADMIN && norm(order.status) !== PLACED)) return;
    const p = partnerOf(order);
    $("#edSub").textContent = order.id + " · " + (p.tradeName || p.name || "Partner");
    ed = { order, lines: [], opener, loading: true };
    edList.innerHTML = `<li class="ed-loading">Loading today's products…</li>`;
    edPicker.hidden = true; edAdd.hidden = false; edAdd.disabled = true;
    edMsg.textContent = ""; edSave.disabled = true; edSave.textContent = "Save changes";
    edWrap.hidden = false;
    document.body.classList.add("ed-open");
    let products;
    try { products = await loadProducts(); }
    catch (err) {
      console.error("[C-Bazaar] Could not load products:", err);
      edList.innerHTML = `<li class="ed-loading">Couldn't load products. Please check your internet connection and try again.</li>`;
      return;
    }
    if (!ed || ed.order !== order) return;   // closed meanwhile
    const origItems = order.originalItems || order.items;
    ed.lines = order.items.map((item, i) => {
      const orig = origItems[i] || null;
      const product = products.get(item.sku) || null;
      // price of 1 pack: from the customer's order (what they agreed), else today's price
      const base = orig && typeof orig.price === "number" ? orig : (typeof item.price === "number" ? item : null);
      const m = base ? multiplier(item.name, base.volume) : null;
      const packPrice = base && m > 0 ? base.price / m : product ? Number(product.price) : null;
      return { item, orig, product, volume: String(item.volume ?? ""), packPrice, isNew: false };
    });
    ed.loading = false;
    edAdd.disabled = false;
    drawEditor();
    setTimeout(() => (edList.querySelector("input:checked") || $(".ed-x")).focus(), 50);
  }

  function tagsFor(l, i) {
    let vols = l.product ? volumesOf(l.product) : [];
    if (!l.isNew && l.volume && l.volume !== ZERO && multiplier(l.item.name, l.volume) !== 0 && !vols.includes(l.volume)) vols = [l.volume, ...vols];
    if (!l.product && !vols.length && l.volume) vols = [l.volume];
    const tag = (v, label) => `
      <label class="vol-tag${v === ZERO ? " vol-zero" : ""}">
        <input type="radio" name="ed${i}" value="${esc(v)}"${v === l.volume || (v === ZERO && !l.isNew && multiplier(l.item.name, l.volume) === 0) ? " checked" : ""} />
        <span>${esc(label)}</span>
      </label>`;
    return vols.map((v) => tag(v, v)).join("") + (l.isNew ? "" : tag(ZERO, "0 · Not available"));
  }

  function drawEditor() {
    edList.innerHTML = ed.lines.map((l, i) => {
      const name = l.item ? l.item.name : l.product.name;
      const ordered = l.isNew ? "New item" : l.orig ? "Ordered: " + qtyText(l.orig.volume) : "Added earlier";
      return `
        <li class="ed-item${l.isNew ? " is-new" : ""}" data-i="${i}">
          <p class="ed-name">${esc(name)}</p>
          <span class="ed-price" data-price></span>
          <p class="ed-meta">${esc(ordered)}${l.packPrice != null ? " · " + esc(inr(l.packPrice)) + " per pack" : ""}${!l.product && !l.isNew ? " · not in today's list" : ""}</p>
          ${l.isNew ? `<button type="button" class="ed-undo" data-undo aria-label="Take ${esc(name)} off again">✕</button>` : ""}
          <div class="vol-tags ed-tags" role="radiogroup" aria-label="Quantity of ${esc(name)}">${tagsFor(l, i)}</div>
        </li>`;
    }).join("");
    refreshEditor();
  }

  function changedLines() {
    return ed.lines.filter((l) => l.isNew || l.volume !== String(l.item.volume ?? ""));
  }

  function refreshEditor() {
    if (!ed || ed.loading) return false;
    let total = 0;
    ed.lines.forEach((l, i) => {
      const li = edList.querySelector(`.ed-item[data-i="${i}"]`);
      const price = linePrice(l);
      $("[data-price]", li).textContent = price != null ? inr(price) : l.volume ? "—" : "Choose";
      if (price != null) total += price;
      li.classList.toggle("zero", multiplier(l.item ? l.item.name : l.product.name, l.volume) === 0);
      li.classList.toggle("changed", !l.isNew && l.volume !== String(l.item.volume ?? ""));
    });
    $("#edTotal").textContent = inr(round2(total));
    const was = ed.order.originalBillTotal != null ? ed.order.originalBillTotal : ed.order.billTotal;
    $("#edOld").textContent = was != null && round2(total) !== was ? "Customer ordered " + inr(was) : "";
    const missing = ed.lines.some((l) => !l.volume);
    edSave.disabled = missing || !changedLines().length;
    edMsg.textContent = missing ? "Choose a quantity for the new item." : "";
    return !missing;
  }

  edList.addEventListener("change", (e) => {
    const r = e.target.closest('input[type="radio"]');
    if (!r) return;
    ed.lines[+r.closest(".ed-item").dataset.i].volume = r.value;
    refreshEditor();
  });
  edList.addEventListener("click", (e) => {
    if (!e.target.closest("[data-undo]")) return;
    ed.lines.splice(+e.target.closest(".ed-item").dataset.i, 1);   // only items added just now
    drawEditor();
  });

  // + Add item: tap a product from today's list
  edAdd.addEventListener("click", async () => {
    const products = await loadProducts().catch(() => null);
    if (!products || !ed) return;
    const inBill = new Set(ed.lines.map((l) => (l.item ? l.item.sku : l.product.id)));
    const list = [...products.values()].filter((p) => !inBill.has(p.id))
      .sort((a, b) => (a.sortOrder ?? 1e9) - (b.sortOrder ?? 1e9) || String(a.name).localeCompare(String(b.name)));
    edPickList.innerHTML = list.length
      ? list.map((p) => `<li><button type="button" class="ed-pick" data-pick="${esc(p.id)}"><span>${esc(p.name)}</span><b>${esc(inr(p.price))}</b></button></li>`).join("")
      : `<li class="ed-loading">Every product is already in this bill.</li>`;
    edPicker.hidden = false; edAdd.hidden = true;
    (edPickList.querySelector("button") || $("#edPickClose")).focus();
  });
  edPickList.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-pick]");
    if (!b) return;
    const p = (await loadProducts()).get(b.dataset.pick);
    if (!p) return;
    ed.lines.push({ item: null, orig: null, product: p, volume: "", packPrice: Number(p.price), isNew: true });
    edPicker.hidden = true; edAdd.hidden = false;
    drawEditor();
    const last = edList.lastElementChild;
    if (last.scrollIntoView) last.scrollIntoView({ block: "nearest" });
    last.querySelector("input").focus();
  });
  $("#edPickClose").addEventListener("click", () => { edPicker.hidden = true; edAdd.hidden = false; edAdd.focus(); });

  function closeEditor() {
    if (edWrap.hidden) return;
    edWrap.hidden = true;
    document.body.classList.remove("ed-open");
    const back = ed && ed.opener && ed.opener.isConnected ? ed.opener : null;
    ed = null;
    if (back) back.focus();
  }
  edWrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]") && !edSave.classList.contains("saving")) closeEditor(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !edWrap.hidden && !edSave.classList.contains("saving")) closeEditor(); });

  edSave.addEventListener("click", async () => {
    if (!ed || !refreshEditor() || !changedLines().length) return;
    const order = ed.order;
    const items = ed.lines.map((l) => {
      if (l.isNew) {
        return { sku: l.product.id, name: l.product.name, volume: l.volume, rate: rateText(l.product.name, l.packPrice, l.volume), price: linePrice(l) };
      }
      if (l.volume === String(l.item.volume ?? "")) return l.item;               // unchanged
      const price = linePrice(l);
      return { ...l.item, volume: l.volume, rate: l.packPrice != null ? rateText(l.item.name, l.packPrice, l.volume) : l.item.rate, price };
    });
    const billTotal = round2(items.reduce((sum, it) => sum + (typeof it.price === "number" ? it.price : 0), 0));
    edSave.disabled = true; edSave.classList.add("saving"); edSave.textContent = "Saving…";
    try {
      const { db, fs } = await firestore();
      const originalItems = order.originalItems || order.items;              // the customer's order, kept as it was
      const originalBillTotal = order.originalBillTotal != null ? order.originalBillTotal : order.billTotal;
      await fs.updateDoc(fs.doc(db, ORDERS, order.id), {
        items, itemCount: items.length, billTotal, originalItems, originalBillTotal,
        editedAt: fs.serverTimestamp(), editedBy: user.phone, editedByName: myName,
      });
      Object.assign(order, { originalItems, originalBillTotal, items, billTotal, editedBy: user.phone, editedByName: myName, editedAt: Date.now() });
      edSave.classList.remove("saving");
      closeEditor();
      toast(`${order.id} updated · new total ${inr(billTotal)}`);
      render();
    } catch (err) {
      console.error("[C-Bazaar] Could not save item changes:", err);
      edSave.classList.remove("saving"); edSave.disabled = false; edSave.textContent = "Save changes";
      if (err && (err.code === "permission-denied" || err.code === "not-found")) {
        edMsg.textContent = "This order can't be edited any more (maybe it was just delivered). Refreshing the list…";
        setTimeout(() => { closeEditor(); load(); }, 1800);
      } else edMsg.textContent = "Couldn't save. Please check your internet connection and try again.";
    }
  });

  /* ---------- Tabs ---------- */
  function setTab(t) { tab = t; disarm(); render(); }

  /* ---------- Load ---------- */
  let loading = false, loadedAt = 0;
  async function load() {
    if (loading) return;
    loading = true;
    disarm();
    showState("loading");
    $("#refreshBtn").disabled = true;
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out loading orders")), LOAD_TIMEOUT_MS); });
      data = await Promise.race([fetchAll(), timeout]);
      loadedAt = Date.now();
      render();
    } catch (err) {
      console.error("[C-Bazaar] Could not load orders:", err);
      showState("error",
        err instanceof SetupError ? err.message
        : err && err.code === "permission-denied" ? "Staff access isn't set up yet. Please publish the latest database rules."
        : err && err.code === "failed-precondition" ? "Order list is being set up. Please try again in a few minutes."
        : "");
    } finally {
      clearTimeout(timer);
      loading = false;
      $("#refreshBtn").disabled = false;
    }
  }
  $("#retryBtn").addEventListener("click", load);
  $("#refreshBtn").addEventListener("click", load);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && loadedAt && Date.now() - loadedAt > 60000) load();
  });
  load();
})();

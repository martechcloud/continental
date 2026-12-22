/* =========================================================
   C-Bazaar – Admin: Partners
   - full list of partners (search, All / Active / Inactive)
   - add a partner, or change any of its details (the Partner ID stays fixed:
     orders and logins are linked to it)
   - every partner must be DISTINCT: its own trade name, its own customer name,
     1–3 mobile numbers that belong to no other partner
   - partners are never deleted here: set them Inactive to stop their login
   The database rules allow writes only for admins, and only in this shape.
   ========================================================= */
(() => {
  "use strict";

  const LOAD_TIMEOUT_MS = 15000;
  const MAX_PHONES = 3;

  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pretty = (p) => String(p || "").replace(/(\d{5})(\d{5})/, "$1 $2");
  // Same comparison as the import: capitals, extra spaces, dots and commas don't count
  const key = (t) => String(t || "").toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  // "+91 98765-43210", 919876543210, 09876543210 → "9876543210" ("" if empty, null if not valid)
  function cleanPhone(v) {
    let d = String(v || "").replace(/\D/g, "");
    if (!d) return "";
    if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
    if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    return /^[6-9]\d{9}$/.test(d) ? d : null;
  }

  /* ---------- Session: admins only ---------- */
  let user = null;
  try { user = JSON.parse(localStorage.getItem("cb_user")); } catch {}
  if (!user || !/^[6-9]\d{9}$/.test(user.phone || "")) { location.replace("index.html#home"); return; }
  if (user.role !== "admin") { location.replace(user.role === "staff" ? "orders.html" : "activity.html"); return; }
  let myName = user.name || "";
  const showName = () => { $("#menuPhone").textContent = myName || "+91 " + pretty(user.phone); };
  showName();
  $("#year") && ($("#year").textContent = new Date().getFullYear());

  /* ---------- Account menu ---------- */
  const accountBtn = $("#accountBtn"), accountMenu = $("#accountMenu");
  function toggleAccount(open = accountMenu.hidden) { accountMenu.hidden = !open; accountBtn.setAttribute("aria-expanded", String(open)); }
  accountBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleAccount(); });
  document.addEventListener("click", (e) => { if (!accountMenu.hidden && !e.target.closest("#account")) toggleAccount(false); });
  $("#logoutBtn").addEventListener("click", async () => { await window.cbSignOut(); location.href = "index.html#home"; });

  /* ---------- Toast ---------- */
  const toastEl = $("#toast"); let toastT;
  function toast(text) { toastEl.textContent = text; toastEl.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove("show"), 2800); }

  /* ---------- Firestore ---------- */
  class SetupError extends Error {}
  function leave() { try { localStorage.removeItem("cb_user"); } catch {} location.replace("index.html#home"); return new Promise(() => {}); }
  function firestore() {
    if (!window.cbRequireStaff) return Promise.reject(new SetupError("firebase-init.js is missing."));
    return window.cbRequireStaff(user.phone).then((fb) => {
      if (!fb) return leave();
      if (!fb.staff || fb.staff.role !== "admin") { location.replace("orders.html"); return new Promise(() => {}); }
      if (fb.staff.name !== undefined && fb.staff.name !== myName) { myName = fb.staff.name || ""; showName(); }
      return fb;
    }, (e) => { throw e && e.setup ? new SetupError(e.message) : e; });
  }

  let partners = [];   // { id, uid, tradeName, name, address, phones, active, source }
  let userPhones = new Map();   // staff / admin numbers (Users page) – a number can't be both
  async function fetchPartners() {
    const { db, fs } = await firestore();
    const [snap] = await Promise.all([
      fs.getDocs(fs.collection(db, "partners")),
      fs.getDocs(fs.collection(db, "admins")).then((us) => {
        userPhones = new Map(us.docs.map((d) => [d.id, d.get ? d.get("name") : (d.data().name || "")]));
      }, () => { userPhones = new Map(); }),   // older rules: no user list – the check is skipped
    ]);
    return snap.docs.map((d) => {
      const x = d.data();
      return {
        id: d.id, uid: d.id,
        tradeName: String(x.tradeName || "").trim(), name: String(x.name || "").trim(), address: String(x.address || "").trim(),
        phones: Array.isArray(x.phones) ? x.phones.map(String) : [],
        active: x.active !== false, source: x.source || "",
      };
    });
  }
  const byName = (a, b) => (!a.tradeName - !b.tradeName) || a.tradeName.localeCompare(b.tradeName) || a.id.localeCompare(b.id, undefined, { numeric: true });   // unnamed last

  /* ---------- List ---------- */
  const state = $("#state"), list = $("#ptList"), bar = $("#ptBar"), countEl = $("#ptCount");
  let show = "all", search = "";
  function showState(kind, text = "") {
    const S = {
      loading: ["", "Loading partners…", ""],
      none: ["👥", "No partners yet", "Tap Add partner to add the first one."],
      nomatch: ["🔍", "No partners match", "Try another name, number or ID."],
      error: ["⚠️", "Couldn't load partners", text || "Please check your internet connection and try again."],
    }[kind];
    list.hidden = true; countEl.hidden = true; state.hidden = false;
    $("#stateSpin").hidden = kind !== "loading";
    $("#stateIco").hidden = kind === "loading";
    $("#stateIco").textContent = S[0];
    $("#stateTitle").textContent = S[1];
    $("#stateText").textContent = S[2];
    $("#retryBtn").hidden = kind !== "error";
  }
  function matches(p) {
    if (show === "active" && !p.active) return false;
    if (show === "inactive" && p.active) return false;
    if (!search) return true;
    const digits = search.replace(/\D/g, "");
    return key(p.tradeName).includes(search) || key(p.name).includes(search) || key(p.id).includes(search)
      || (digits.length >= 3 && p.phones.some((x) => x.includes(digits)));
  }
  function render() {
    $("#cAll").textContent = partners.length;
    $("#cActive").textContent = partners.filter((p) => p.active).length;
    $("#cInactive").textContent = partners.filter((p) => !p.active).length;
    document.querySelectorAll(".pt-tabs [data-show]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.show === show)));
    bar.hidden = false;
    if (!partners.length) return showState("none");
    const rows = partners.filter(matches).sort(byName);
    if (!rows.length) return showState("nomatch");
    state.hidden = true; list.hidden = false; countEl.hidden = false;
    countEl.innerHTML = `<b>${rows.length}</b> partner${rows.length === 1 ? "" : "s"}${rows.length !== partners.length ? ` of ${partners.length}` : ""}`;
    list.innerHTML = rows.map((p) => {
      const warn = [];
      if (!p.tradeName) warn.push("No trade name");
      if (!p.name) warn.push("No customer name");
      if (!p.phones.length) warn.push("No mobile number – can't log in");
      return `
      <li class="pt-card${p.active ? "" : " is-off"}" data-id="${esc(p.id)}">
        <div class="pt-top">
          <div class="pt-names">
            <h3>${esc(p.tradeName || "—")}</h3>
            <p class="pt-cust">${esc(p.name || "—")}</p>
          </div>
          <span class="status ${p.active ? "s-done" : "s-cancel"}">${p.active ? "Active" : "Inactive"}</span>
        </div>
        ${p.address ? `<p class="pt-addr">${esc(p.address)}</p>` : ""}
        <div class="pt-phones">${p.phones.map((x) => `<a class="a-call" href="tel:+91${esc(x)}">📞 ${esc(pretty(x))}</a>`).join("")}</div>
        ${warn.length ? `<p class="pt-warn">⚠ ${esc(warn.join(" · "))}</p>` : ""}
        <div class="pt-foot">
          <span class="pt-id">ID ${esc(p.id)}</span>
          <button type="button" class="edit-btn" data-edit="${esc(p.id)}">✎ Edit</button>
        </div>
      </li>`;
    }).join("");
  }
  $("#ptSearch").addEventListener("input", (e) => { search = key(e.target.value); render(); });
  document.querySelector(".pt-tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-show]"); if (b) { show = b.dataset.show; render(); } });
  list.addEventListener("click", (e) => { const b = e.target.closest("[data-edit]"); if (b) openForm(partners.find((p) => p.id === b.dataset.edit), b); });
  $("#addBtn").addEventListener("click", (e) => openForm(null, e.currentTarget));

  /* ---------- Add / edit form ---------- */
  const wrap = $("#pfWrap"), form = $("#pfForm"), saveBtn = $("#pfSave"), msg = $("#pfMsg");
  const F = { uid: $("#pfUid"), trade: $("#pfTrade"), name: $("#pfName"), address: $("#pfAddress"), active: $("#pfActive"), phones: [$("#pfPhone1"), $("#pfPhone2"), $("#pfPhone3")] };
  let editing = null, opener = null;   // editing: the partner being changed (null = new)
  function nextId() {
    const nums = partners.map((p) => Number(p.id)).filter((n) => Number.isInteger(n) && n >= 0);
    let n = nums.length ? Math.max(...nums) + 1 : 1;
    while (partners.some((p) => p.id === String(n))) n++;
    return String(n);
  }
  function setErr(field, text) {
    const el = form.querySelector(`[data-err="${field}"]`);
    if (el) el.textContent = text || "";
    const input = { uid: F.uid, tradeName: F.trade, name: F.name, phone1: F.phones[0], phone2: F.phones[1], phone3: F.phones[2] }[field];
    if (input) input.classList.toggle("bad", !!text);
  }
  function clearErrs() { form.querySelectorAll("[data-err]").forEach((el) => setErr(el.dataset.err, "")); msg.textContent = ""; }
  function syncActive() { $("#pfActiveText").textContent = F.active.checked ? "Active" : "Inactive"; }
  F.active.addEventListener("change", syncActive);

  function openForm(p, from) {
    editing = p || null; opener = from || null;
    clearErrs();
    $("#pfTitle").textContent = p ? "Edit partner" : "Add partner";
    $("#pfSub").textContent = p ? (p.tradeName || "Partner") + " · ID " + p.id : "A new partner can log in with any of its numbers.";
    F.uid.value = p ? p.id : nextId();
    F.uid.readOnly = !!p;
    $("#pfUidHint").textContent = p ? "Can't be changed – orders and logins are linked to it." : "Suggested next ID – you can change it.";
    F.trade.value = p ? p.tradeName : "";
    F.name.value = p ? p.name : "";
    F.address.value = p ? p.address : "";
    F.phones.forEach((inp, i) => (inp.value = p && p.phones[i] ? p.phones[i] : ""));
    F.active.checked = p ? p.active : true; syncActive();
    saveBtn.disabled = false; saveBtn.textContent = p ? "Save changes" : "Add partner";
    wrap.hidden = false; document.body.classList.add("ed-open");
    setTimeout(() => (p ? F.trade : F.trade).focus(), 50);
  }
  function closeForm() {
    if (wrap.hidden || saveBtn.classList.contains("saving")) return;
    wrap.hidden = true; document.body.classList.remove("ed-open");
    if (opener && opener.isConnected) opener.focus();
    editing = null;
  }
  wrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeForm(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { if (!wrap.hidden) closeForm(); else if (!accountMenu.hidden) toggleAccount(false); } });
  // Tidy numbers as they're typed / pasted (+91, spaces, dashes)
  F.phones.forEach((inp, i) => inp.addEventListener("blur", () => { const c = cleanPhone(inp.value); if (c) inp.value = c; setErr("phone" + (i + 1), ""); }));

  // Check everything; returns the partner to save, or null (errors shown)
  function validate() {
    clearErrs();
    let ok = true;
    const bad = (field, text) => { setErr(field, text); ok = false; };
    const others = partners.filter((p) => !editing || p.id !== editing.id);
    const uid = F.uid.value.trim();
    if (!editing) {
      if (!uid) bad("uid", "Enter a Partner ID.");
      else if (!/^[A-Za-z0-9_-]{1,40}$/.test(uid)) bad("uid", "Use only letters, numbers, - or _ (no spaces).");
      else if (partners.some((p) => p.id.toLowerCase() === uid.toLowerCase())) bad("uid", `ID ${uid} is already used by another partner.`);
    }
    const tradeName = F.trade.value.trim().replace(/\s+/g, " "), name = F.name.value.trim().replace(/\s+/g, " ");
    if (!tradeName) bad("tradeName", "Enter the trade name.");
    else { const o = others.find((p) => key(p.tradeName) === key(tradeName)); if (o) bad("tradeName", `Already used by partner ${o.id} (${o.name || "no customer name"}). Each partner needs its own trade name.`); }
    if (!name) bad("name", "Enter the customer name.");
    else { const o = others.find((p) => key(p.name) === key(name)); if (o) bad("name", `Already used by partner ${o.id} (${o.tradeName || "no trade name"}). Each partner needs its own customer name.`); }
    const phones = [];
    F.phones.forEach((inp, i) => {
      const field = "phone" + (i + 1), c = cleanPhone(inp.value);
      if (c === "") return;
      if (c === null) return bad(field, "Enter a valid 10-digit mobile number.");
      if (phones.includes(c)) return bad(field, "Same as another number above.");
      const o = others.find((p) => p.phones.includes(c));
      if (o) return bad(field, `This number belongs to partner ${o.id} (${o.tradeName || o.name}). A number can belong to one partner only.`);
      if (userPhones.has(c)) return bad(field, `This is the number of a staff / admin user${userPhones.get(c) ? " (" + userPhones.get(c) + ")" : ""}. Staff numbers can't be partner numbers.`);
      inp.value = c; phones.push(c);
    });
    if (!phones.length && !form.querySelector('[data-err^="phone"]:not(:empty)')) bad("phone1", "Enter at least one mobile number.");
    if (phones.length > MAX_PHONES) bad("phone1", `At most ${MAX_PHONES} numbers.`);
    if (!ok) {
      msg.textContent = "Please fix the highlighted fields.";
      const first = form.querySelector(".bad");
      if (first) first.focus();
      return null;
    }
    return { uid: editing ? editing.id : uid, tradeName, name, address: F.address.value.trim(), phones, active: F.active.checked };
  }

  async function save() {
    const p = validate();
    if (!p) return;
    const before = editing;
    saveBtn.disabled = true; saveBtn.classList.add("saving"); saveBtn.textContent = "Saving…"; msg.textContent = "";
    try {
      const { db, fs } = await firestore();
      const data = {
        uid: p.uid, tradeName: p.tradeName, name: p.name, address: p.address, phones: p.phones, active: p.active,
        source: before ? before.source || "admin" : "admin",
        updatedAt: fs.serverTimestamp(), updatedBy: user.phone, updatedByName: myName,
      };
      await fs.setDoc(fs.doc(db, "partners", p.uid), data);
      const row = { id: p.uid, uid: p.uid, tradeName: p.tradeName, name: p.name, address: p.address, phones: p.phones, active: p.active, source: data.source };
      if (before) partners = partners.map((x) => (x.id === before.id ? row : x)); else partners.push(row);
      saveBtn.classList.remove("saving");
      closeForm();
      render();
      toast(before ? `${p.tradeName} updated` : `${p.tradeName} added (ID ${p.uid})`);
    } catch (err) {
      console.error("[C-Bazaar] Could not save partner:", err);
      saveBtn.classList.remove("saving"); saveBtn.disabled = false; saveBtn.textContent = before ? "Save changes" : "Add partner";
      msg.textContent = err && err.code === "permission-denied"
        ? (before ? "Not allowed. Please make sure the latest database rules are published (and that you're an admin)."
                  : "Not allowed. This Partner ID may already exist, or the latest database rules aren't published yet.")
        : "Couldn't save. Please check your internet connection and try again.";
    }
  }
  saveBtn.addEventListener("click", save);
  form.addEventListener("submit", (e) => { e.preventDefault(); save(); });

  /* ---------- Load ---------- */
  let loading = false;
  async function load() {
    if (loading) return;
    loading = true;
    showState("loading");
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out loading partners")), LOAD_TIMEOUT_MS); });
      partners = await Promise.race([fetchPartners(), timeout]);
      render();
    } catch (err) {
      console.error("[C-Bazaar] Could not load partners:", err);
      showState("error", err instanceof SetupError ? err.message : err && err.code === "permission-denied" ? "Access isn't set up yet. Please publish the latest database rules." : "");
    } finally { clearTimeout(timer); loading = false; }
  }
  $("#retryBtn").addEventListener("click", load);
  load();
})();

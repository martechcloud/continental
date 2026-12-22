/* =========================================================
   C-Bazaar – Admin: Users (staff and admins)
   One document per person: admins/{10-digit number}
     { phone, role: "admin" | "staff", name, active, updatedAt, updatedBy, updatedByName }
   - list everyone; add a user as Staff or Admin; change name / role / Active
   - the number is the login, so it can't be changed (add a new user instead)
   - nobody is deleted: Inactive stops the login
   - you can't change your own user (no locking yourself out)
   - a number that belongs to a partner, or a name another user has, is refused
   The database rules allow this only for admins, and only in this shape.
   ========================================================= */
(() => {
  "use strict";

  const LOAD_TIMEOUT_MS = 15000;
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pretty = (p) => String(p || "").replace(/(\d{5})(\d{5})/, "$1 $2");
  const key = (t) => String(t || "").toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();
  function cleanPhone(v) {
    let d = String(v || "").replace(/\D/g, "");
    if (!d) return "";
    if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
    if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    return /^[6-9]\d{9}$/.test(d) ? d : null;
  }
  const ROLE_LABEL = { admin: "Admin", staff: "Staff" };

  /* ---------- Session: admins only ---------- */
  let user = null;
  try { user = JSON.parse(localStorage.getItem("cb_user")); } catch {}
  if (!user || !/^[6-9]\d{9}$/.test(user.phone || "")) { location.replace("index.html#home"); return; }
  if (user.role !== "admin") { location.replace(user.role === "staff" ? "orders.html" : "activity.html"); return; }
  let myName = user.name || "";
  const showName = () => { $("#menuPhone").textContent = myName || "+91 " + pretty(user.phone); };
  showName();

  /* ---------- Account menu ---------- */
  const accountBtn = $("#accountBtn"), accountMenu = $("#accountMenu");
  function toggleAccount(open = accountMenu.hidden) { accountMenu.hidden = !open; accountBtn.setAttribute("aria-expanded", String(open)); }
  accountBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleAccount(); });
  document.addEventListener("click", (e) => { if (!accountMenu.hidden && !e.target.closest("#account")) toggleAccount(false); });
  $("#logoutBtn").addEventListener("click", async () => { await window.cbSignOut(); location.href = "index.html#home"; });

  const toastEl = $("#toast"); let toastT;
  function toast(text) { toastEl.textContent = text; toastEl.classList.add("show"); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove("show"), 2800); }

  /* ---------- Firestore ---------- */
  class SetupError extends Error {}
  function firestore() {
    if (!window.cbRequireStaff) return Promise.reject(new SetupError("firebase-init.js is missing."));
    return window.cbRequireStaff(user.phone).then((fb) => {
      if (!fb) { try { localStorage.removeItem("cb_user"); } catch {} location.replace("index.html#home"); return new Promise(() => {}); }
      if (!fb.staff || fb.staff.role !== "admin") { location.replace("orders.html"); return new Promise(() => {}); }
      if (fb.staff.name !== undefined && fb.staff.name !== myName) { myName = fb.staff.name || ""; showName(); }
      return fb;
    }, (e) => { throw e && e.setup ? new SetupError(e.message) : e; });
  }

  let users = [];            // { phone, name, role, active }
  let partnerPhones = new Map();   // number → partner (trade name) – a number can't be both
  async function fetchAll() {
    const { db, fs } = await firestore();
    const [us, ps] = await Promise.all([fs.getDocs(fs.collection(db, "admins")), fs.getDocs(fs.collection(db, "partners"))]);
    partnerPhones = new Map();
    ps.docs.forEach((d) => { const x = d.data(); (Array.isArray(x.phones) ? x.phones : []).forEach((p) => partnerPhones.set(String(p), { id: d.id, name: x.tradeName || x.name || "" })); });
    return us.docs.filter((d) => /^[6-9]\d{9}$/.test(d.id)).map((d) => {
      const x = d.data();
      return { phone: d.id, name: String(x.name || "").trim(), role: x.role === "admin" ? "admin" : "staff", active: x.active !== false };
    });
  }
  const isMe = (u) => u.phone === user.phone;
  const order = (a, b) => (isMe(b) - isMe(a)) || (a.role === b.role ? 0 : a.role === "admin" ? -1 : 1) || (!a.name - !b.name) || a.name.localeCompare(b.name) || a.phone.localeCompare(b.phone);

  /* ---------- List ---------- */
  const state = $("#state"), list = $("#ptList"), bar = $("#ptBar"), countEl = $("#ptCount");
  let show = "all", search = "";
  function showState(kind, text = "") {
    const S = {
      loading: ["", "Loading users…", ""],
      nomatch: ["🔍", "No users match", "Try another name or number."],
      error: ["⚠️", "Couldn't load users", text || "Please check your internet connection and try again."],
    }[kind];
    list.hidden = true; countEl.hidden = true; state.hidden = false;
    $("#stateSpin").hidden = kind !== "loading";
    $("#stateIco").hidden = kind === "loading";
    $("#stateIco").textContent = S[0];
    $("#stateTitle").textContent = S[1];
    $("#stateText").textContent = S[2];
    $("#retryBtn").hidden = kind !== "error";
  }
  function matches(u) {
    if (show !== "all" && u.role !== show) return false;
    if (!search) return true;
    const digits = search.replace(/\D/g, "");
    return key(u.name).includes(search) || (digits.length >= 3 && u.phone.includes(digits));
  }
  function render() {
    $("#cAll").textContent = users.length;
    $("#cAdmin").textContent = users.filter((u) => u.role === "admin").length;
    $("#cStaff").textContent = users.filter((u) => u.role === "staff").length;
    document.querySelectorAll(".pt-tabs [data-show]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.show === show)));
    bar.hidden = false;
    const rows = users.filter(matches).sort(order);
    if (!rows.length) return showState("nomatch");
    state.hidden = true; list.hidden = false; countEl.hidden = false;
    countEl.innerHTML = `<b>${rows.length}</b> user${rows.length === 1 ? "" : "s"}${rows.length !== users.length ? ` of ${users.length}` : ""}`;
    list.innerHTML = rows.map((u) => {
      const partner = partnerPhones.get(u.phone);
      const warn = [];
      if (!u.name) warn.push("No name – orders will show the number instead");
      if (partner) warn.push(`This number is also partner ${partner.id} (${partner.name}) – they'll log in as ${ROLE_LABEL[u.role].toLowerCase()}`);
      return `
      <li class="pt-card${u.active ? "" : " is-off"}" data-id="${esc(u.phone)}">
        <div class="pt-top">
          <div class="pt-names">
            <h3>${esc(u.name || "No name")}</h3>
            <p class="pt-cust">+91 ${esc(pretty(u.phone))}</p>
          </div>
          <div class="pt-tags">
            <span class="status s-${u.role}">${ROLE_LABEL[u.role]}</span>
            ${u.active ? "" : `<span class="status s-cancel">Inactive</span>`}
          </div>
        </div>
        ${warn.length ? `<p class="pt-warn">⚠ ${esc(warn.join(" · "))}</p>` : ""}
        <div class="pt-foot">
          ${isMe(u) ? `<span class="pt-you">You</span>` : `<a class="a-call" href="tel:+91${esc(u.phone)}">📞 Call</a>`}
          ${isMe(u) ? `<span class="muted small">Another admin can change your user</span>` : `<button type="button" class="edit-btn" data-edit="${esc(u.phone)}">✎ Edit</button>`}
        </div>
      </li>`;
    }).join("");
  }
  $("#ptSearch").addEventListener("input", (e) => { search = key(e.target.value); render(); });
  document.querySelector(".pt-tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-show]"); if (b) { show = b.dataset.show; render(); } });
  list.addEventListener("click", (e) => { const b = e.target.closest("[data-edit]"); if (b) openForm(users.find((u) => u.phone === b.dataset.edit), b); });
  $("#addBtn").addEventListener("click", (e) => openForm(null, e.currentTarget));

  /* ---------- Add / edit form ---------- */
  const wrap = $("#pfWrap"), form = $("#pfForm"), saveBtn = $("#pfSave"), msg = $("#pfMsg");
  const F = { phone: $("#pfPhone"), name: $("#pfName"), active: $("#pfActive") };
  const roleInput = (r) => form.querySelector(`input[name="role"][value="${r}"]`);
  let editing = null, opener = null;
  function setErr(field, text) {
    const el = form.querySelector(`[data-err="${field}"]`);
    if (el) el.textContent = text || "";
    const input = { phone: F.phone, name: F.name }[field];
    if (input) input.classList.toggle("bad", !!text);
  }
  function clearErrs() { form.querySelectorAll("[data-err]").forEach((el) => setErr(el.dataset.err, "")); msg.textContent = ""; }
  function syncActive() { $("#pfActiveText").textContent = F.active.checked ? "Active" : "Inactive"; }
  F.active.addEventListener("change", syncActive);
  F.phone.addEventListener("blur", () => { const c = cleanPhone(F.phone.value); if (c) F.phone.value = c; });

  function openForm(u, from) {
    if (u && isMe(u)) return;
    editing = u || null; opener = from || null;
    clearErrs();
    $("#pfTitle").textContent = u ? "Edit user" : "Add user";
    $("#pfSub").textContent = u ? (u.name || "No name") + " · +91 " + pretty(u.phone) : "They log in with this number (SMS code).";
    F.phone.value = u ? u.phone : "";
    F.phone.readOnly = !!u;
    $("#pfPhoneHint").textContent = u ? "Can't be changed – it's their login. For a new number, add a new user." : "";
    F.name.value = u ? u.name : "";
    roleInput(u ? u.role : "staff").checked = true;
    F.active.checked = u ? u.active : true; syncActive();
    saveBtn.disabled = false; saveBtn.textContent = u ? "Save changes" : "Add user";
    wrap.hidden = false; document.body.classList.add("ed-open");
    setTimeout(() => (u ? F.name : F.phone).focus(), 50);
  }
  function closeForm() {
    if (wrap.hidden || saveBtn.classList.contains("saving")) return;
    wrap.hidden = true; document.body.classList.remove("ed-open");
    if (opener && opener.isConnected) opener.focus();
    editing = null;
  }
  wrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeForm(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { if (!wrap.hidden) closeForm(); else if (!accountMenu.hidden) toggleAccount(false); } });

  function validate() {
    clearErrs();
    let ok = true;
    const bad = (field, text) => { setErr(field, text); ok = false; };
    let phone = editing ? editing.phone : cleanPhone(F.phone.value);
    if (!editing) {
      if (phone === "") bad("phone", "Enter the mobile number.");
      else if (phone === null) bad("phone", "Enter a valid 10-digit mobile number.");
      else if (phone === user.phone) bad("phone", "That's your own number.");
      else if (users.some((u) => u.phone === phone)) {
        const u = users.find((x) => x.phone === phone);
        bad("phone", `Already a user: ${u.name || "no name"} (${ROLE_LABEL[u.role]}). Use Edit on their card.`);
      } else if (partnerPhones.has(phone)) {
        const p = partnerPhones.get(phone);
        bad("phone", `This number belongs to partner ${p.id} (${p.name}). Remove it from the partner first.`);
      } else F.phone.value = phone;
    }
    const name = F.name.value.trim().replace(/\s+/g, " ");
    if (!name) bad("name", "Enter their name (it's shown on the orders they handle).");
    else { const o = users.find((u) => u.phone !== phone && key(u.name) === key(name)); if (o) bad("name", `Already used by +91 ${pretty(o.phone)}. Each user needs their own name.`); }
    if (!ok) { msg.textContent = "Please fix the highlighted fields."; const first = form.querySelector(".bad"); if (first) first.focus(); return null; }
    return { phone, name, role: form.querySelector('input[name="role"]:checked').value, active: F.active.checked };
  }

  async function save() {
    const u = validate();
    if (!u) return;
    const before = editing;
    saveBtn.disabled = true; saveBtn.classList.add("saving"); saveBtn.textContent = "Saving…"; msg.textContent = "";
    try {
      const { db, fs } = await firestore();
      await fs.setDoc(fs.doc(db, "admins", u.phone), {
        phone: u.phone, role: u.role, name: u.name, active: u.active,
        updatedAt: fs.serverTimestamp(), updatedBy: user.phone, updatedByName: myName,
      });
      if (before) users = users.map((x) => (x.phone === before.phone ? u : x)); else users.push(u);
      saveBtn.classList.remove("saving");
      closeForm();
      render();
      toast(before ? `${u.name} updated` : `${u.name} added as ${ROLE_LABEL[u.role]}`);
    } catch (err) {
      console.error("[C-Bazaar] Could not save user:", err);
      saveBtn.classList.remove("saving"); saveBtn.disabled = false; saveBtn.textContent = before ? "Save changes" : "Add user";
      msg.textContent = err && err.code === "permission-denied"
        ? "Not allowed. Please make sure the latest database rules are published."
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
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out loading users")), LOAD_TIMEOUT_MS); });
      users = await Promise.race([fetchAll(), timeout]);
      render();
    } catch (err) {
      console.error("[C-Bazaar] Could not load users:", err);
      showState("error", err instanceof SetupError ? err.message : err && err.code === "permission-denied" ? "Access isn't set up yet. Please publish the latest database rules." : "");
    } finally { clearTimeout(timer); loading = false; }
  }
  $("#retryBtn").addEventListener("click", load);
  load();
})();

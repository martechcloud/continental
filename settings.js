/* =========================================================
   C-Bazaar – Admin: Settings
   settings/app { pendingAlert: { enabled, threshold }, updatedAt, updatedBy, updatedByName }
   Pending bills alert: on Daily Deals a partner whose pending bills are ABOVE the threshold
   sees a popup (order.js). Rules: everyone logged in reads it, only admins write it.
   Popup ad: settings/app.ad = the ONE running ad { id, type: launch|drop|update|offer, title,
   message, sku?, oldPrice?, image?, imageUrl?, startAt, endAt, frequency: once|daily|visit, created… }.
   A new ad can only start when none is running (closed, or past its end date). Closing moves it
   to ads/{id} { ad, closedAt, closedBy, closedByName } – the "Past ads" list (Run again).
   ========================================================= */
(() => {
  "use strict";

  const LOAD_TIMEOUT_MS = 15000;
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pretty = (p) => String(p || "").replace(/(\d{5})(\d{5})/, "$1 $2");
  const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  function readNum(v) {
    const t = String(v ?? "").replace(/[₹,\s]/g, "");
    if (!t) return "";
    return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
  }

  /* ---------- Session: admins only ---------- */
  let user = null;
  try { user = JSON.parse(localStorage.getItem("cb_user")); } catch {}
  if (!user || !/^[6-9]\d{9}$/.test(user.phone || "")) { location.replace("index.html#home"); return; }
  if (user.role !== "admin") { location.replace(user.role === "staff" ? "orders.html" : "activity.html"); return; }
  let myName = user.name || "";
  const showName = () => { $("#menuPhone").textContent = myName || "+91 " + pretty(user.phone); };
  showName();

  const accountBtn = $("#accountBtn"), accountMenu = $("#accountMenu");
  function toggleAccount(open = accountMenu.hidden) { accountMenu.hidden = !open; accountBtn.setAttribute("aria-expanded", String(open)); }
  accountBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleAccount(); });
  document.addEventListener("click", (e) => { if (!accountMenu.hidden && !e.target.closest("#account")) toggleAccount(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !accountMenu.hidden) toggleAccount(false); });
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

  /* ---------- Form ---------- */
  const form = $("#paForm"), on = $("#paOn"), limit = $("#paLimit"), saveBtn = $("#paSave"), msg = $("#paMsg");
  let saved = { enabled: false, threshold: 0 };
  function preview() {
    $("#paOnText").textContent = on.checked ? "On" : "Off";
    const v = readNum(limit.value), el = $("#paPreview");
    if (!on.checked) { el.className = "st-preview is-off"; el.textContent = "Off – partners never see the popup."; return; }
    el.className = "st-preview";
    el.textContent = typeof v === "number"
      ? `On – a partner with pending bills above ${inr(v)} sees: “Your total ₹X worth of bills are pending. Please contact C-Bazaar to clear them.”`
      : "On – enter the limit below.";
  }
  on.addEventListener("change", preview);
  limit.addEventListener("input", () => { form.querySelector('[data-err="limit"]').textContent = ""; limit.classList.remove("bad"); preview(); });
  function fill(s, meta) {
    saved = s;
    on.checked = !!s.enabled;
    limit.value = typeof s.threshold === "number" ? s.threshold : "";
    $("#paMeta").textContent = meta || "";
    preview();
  }
  function metaText(d) {
    const t = d && d.updatedAt && d.updatedAt.toDate ? d.updatedAt.toDate() : null;
    return t ? `Last changed ${t.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}, ${t.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}${d.updatedByName ? " by " + d.updatedByName : ""}.` : "Not saved yet.";
  }

  async function save(e) {
    if (e) e.preventDefault();
    msg.textContent = "";
    const v = readNum(limit.value);
    const err = form.querySelector('[data-err="limit"]');
    if (v === "" || v === null) { err.textContent = "Enter the amount in ₹, e.g. 5000 (0 = any pending amount)."; limit.classList.add("bad"); limit.focus(); return; }
    if (v > 100000000) { err.textContent = "That's too large."; limit.classList.add("bad"); limit.focus(); return; }
    const next = { enabled: on.checked, threshold: Math.round(v * 100) / 100 };
    saveBtn.disabled = true; saveBtn.textContent = "Saving…";
    try {
      const { db, fs } = await firestore();
      // merge: keeps the running popup ad
      await fs.setDoc(fs.doc(db, "settings", "app"), { pendingAlert: next, updatedAt: fs.serverTimestamp(), updatedBy: user.phone, updatedByName: myName }, { merge: true });
      const now = new Date();
      fill(next, `Last changed ${now.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}, ${now.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })}${myName ? " by " + myName : ""}.`);
      toast(next.enabled ? `Pending bills alert on · above ${inr(next.threshold)}` : "Pending bills alert off");
    } catch (err2) {
      console.error("[C-Bazaar] Could not save settings:", err2);
      msg.textContent = err2 && err2.code === "permission-denied"
        ? "Not allowed. Please make sure the latest database rules are published."
        : "Couldn't save. Please check your internet connection and try again.";
    } finally { saveBtn.disabled = false; saveBtn.textContent = "Save"; }
  }
  form.addEventListener("submit", save);

  /* ---------- Popup ad ---------- */
  const HIDDEN = ["inactive", "hidden", "disabled"];
  const TYPES = { launch: "🆕 New launch", drop: "🔻 Price drop", update: "🔄 Price update", offer: "🎁 Offer" };
  const FREQ = { once: "once only", daily: "once a day", visit: "every visit" };
  const ms = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : t instanceof Date ? t.getTime() : 0);
  const dstr = (t) => new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  let products = [], runningAd = null, history = [];
  const byId = (id) => products.find((p) => p.id === id);
  const shownProducts = () => products.filter((p) => !HIDDEN.includes(String(p.status || "active").toLowerCase()) && Number(p.price) > 0);
  const adState = (ad, now = Date.now()) => (!ad ? "none" : now < ms(ad.startAt) ? "scheduled" : now <= ms(ad.endAt) ? "running" : "ended");

  // Same look as the popup partners see on Daily Deals (order.js)
  function adCard(ad) {
    const p = ad.sku ? byId(ad.sku) : null;
    const img = ad.imageUrl || (p && p.imageUrl) || "";
    const price = p ? `<p class="adc-price"><b>${inr(p.price)}</b>${ad.type === "drop" && ad.oldPrice ? `<s>${inr(ad.oldPrice)}</s>` : ""}</p>` : "";
    return `<div class="adc">
      ${img ? `<img class="adc-img" src="${esc(img)}" alt="" />` : ""}
      <span class="adc-badge adc-${esc(ad.type)}">${esc(TYPES[ad.type] || "")}</span>
      <h4 class="adc-title">${esc(ad.title || "Title")}</h4>
      ${ad.message ? `<p class="adc-msg">${esc(ad.message)}</p>` : ""}
      ${price}
      <div class="adc-btns">${p ? `<span class="btn btn-primary btn-sm">View product</span>` : ""}<span class="btn btn-ghost btn-sm">Close</span></div>
    </div>`;
  }
  function renderAds() {
    const st = adState(runningAd);
    const box = $("#adRunning");
    if (st === "none") box.innerHTML = "";
    else {
      const label = st === "running" ? `<span class="ad-live">● Running</span> until ${dstr(ms(runningAd.endAt))}`
        : st === "scheduled" ? `<span class="ad-sched">Scheduled</span> ${dstr(ms(runningAd.startAt))} – ${dstr(ms(runningAd.endAt))}`
        : `<span class="ad-ended">Ended</span> ${dstr(ms(runningAd.endAt))}`;
      box.innerHTML = `<div class="ad-run">
        <div class="ad-run-info"><p>${label}</p><p class="muted small">Shown ${esc(FREQ[runningAd.frequency] || "")} to each partner${runningAd.createdByName ? " · started by " + esc(runningAd.createdByName) : ""}</p>
          <button type="button" class="btn btn-ghost btn-sm ad-close-btn" id="adCloseBtn">${st === "ended" ? "Move to past ads" : "Close ad"}</button></div>
        <div class="ad-prev">${adCard(runningAd)}</div></div>`;
      $("#adCloseBtn").addEventListener("click", closeAd);
    }
    const blocked = st === "running" || st === "scheduled";
    $("#adNewBtn").hidden = blocked || !$("#adForm").hidden;
    $("#adHistWrap").hidden = !history.length;
    $("#adHist").innerHTML = history.map((h, i) => `<li>
      <div><b>${esc(h.ad.title)}</b><small>${esc(TYPES[h.ad.type] || "")} · ${dstr(ms(h.ad.startAt))} – ${dstr(ms(h.ad.endAt))}${h.closedByName ? " · closed by " + esc(h.closedByName) : ""}</small></div>
      ${blocked ? "" : `<button type="button" class="btn btn-ghost btn-sm" data-again="${i}">Run again</button>`}</li>`).join("");
  }
  $("#adHist").addEventListener("click", (e) => { const b = e.target.closest("[data-again]"); if (b) openAdForm(history[Number(b.dataset.again)].ad); });

  // ---- form ----
  const af = { form: $("#adForm"), product: $("#adProduct"), old: $("#adOld"), head: $("#adHead"), msg: $("#adMsg"), start: $("#adStart"), end: $("#adEnd"), freq: $("#adFreq"), btn: $("#adStartBtn") };
  let edited = { head: false, msg: false, freq: false }, adPhoto = null;
  const typeNow = () => (af.form.querySelector('input[name="adType"]:checked') || {}).value || "launch";
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const fromYmd = (v, end) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ""); if (!m) return null; return end ? new Date(+m[1], +m[2] - 1, +m[3], 23, 59, 59) : new Date(+m[1], +m[2] - 1, +m[3]); };
  function autoText() {
    const t = typeNow(), p = byId(af.product.value), old = readNum(af.old.value);
    const head = t === "offer" ? "Special offer" : !p ? "" : t === "launch" ? `New at C-Bazaar: ${p.name}` : t === "drop" ? `Price drop! ${p.name}` : `Price update: ${p.name}`;
    const msg = t === "offer" ? "" : !p ? "" : t === "launch" ? `Now available at ${inr(p.price)}. Order today!`
      : t === "drop" ? `Now ${inr(p.price)}${typeof old === "number" && old > 0 ? ` (was ${inr(old)})` : ""}. Grab it before stock runs out.` : `New price: ${inr(p.price)}.`;
    if (!edited.head) af.head.value = head;
    if (!edited.msg) af.msg.value = msg;
    if (!edited.freq) af.freq.value = t === "offer" ? "daily" : "once";
  }
  function adErr(k, t) { const el = af.form.querySelector(`[data-err="${k}"]`); if (el) el.textContent = t || ""; }
  function draft() {
    const t = typeNow(), sku = af.product.value || null, old = readNum(af.old.value);
    const ad = { type: t, title: af.head.value.trim(), message: af.msg.value.trim(), frequency: af.freq.value };
    if (sku) ad.sku = sku;
    if (t === "drop" && typeof old === "number" && old > 0) ad.oldPrice = old;
    if (adPhoto) ad.imageUrl = adPhoto.url;
    return ad;
  }
  function syncForm() {
    const t = typeNow();
    $("#adOldField").hidden = t !== "drop";
    $("#adProductLabel").textContent = t === "offer" ? "Product (optional – adds a View product button)" : "Product";
    const p = byId(af.product.value);
    $("#adNowPrice").textContent = p ? `(now ${inr(p.price)})` : "";
    $("#adPreview").innerHTML = adCard(draft());
  }
  function fillProducts(keep) {
    const t = typeNow();
    const list = shownProducts().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    af.product.innerHTML = `<option value="">${t === "offer" ? "— No product —" : "Choose a product…"}</option>` + list.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} · ${esc(inr(p.price))}</option>`).join("");
    af.product.value = keep && list.some((p) => p.id === keep) ? keep : "";
  }
  function openAdForm(from) {
    edited = { head: !!from, msg: !!from, freq: !!from };
    adPhoto = null; $("#adPhotoImg").innerHTML = "<span>No photo</span>"; $("#adPhotoUndo").hidden = true; $("#adPhotoNote").textContent = ""; $("#adPhotoBtn").textContent = "📷 Add photo";
    af.form.querySelectorAll("[data-err]").forEach((el) => (el.textContent = "")); $("#adFormMsg").textContent = "";
    af.form.querySelector(`input[name="adType"][value="${from ? from.type : "launch"}"]`).checked = true;
    fillProducts(from && from.sku);
    af.old.value = from && from.oldPrice ? from.oldPrice : "";
    const today = new Date(); af.start.value = ymd(today); af.end.value = ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7));
    if (from) {
      af.head.value = from.title; af.msg.value = from.message || ""; af.freq.value = from.frequency || "once";
      if (from.imageUrl && !from.sku) { adPhoto = { url: from.imageUrl, image: from.image, done: true }; $("#adPhotoImg").innerHTML = `<img src="${esc(from.imageUrl)}" alt="" />`; $("#adPhotoUndo").hidden = false; }
    } else autoText();
    af.form.hidden = false; $("#adNewBtn").hidden = true;
    syncForm();
    af.form.scrollIntoView({ block: "start", behavior: "smooth" });
  }
  function closeAdForm() { af.form.hidden = true; renderAds(); }
  $("#adNewBtn").addEventListener("click", () => openAdForm(null));
  $("#adCancel").addEventListener("click", closeAdForm);
  af.form.addEventListener("change", (e) => {
    if (e.target.name === "adType") { fillProducts(af.product.value); autoText(); }
    if (e.target === af.product) autoText();
    if (e.target === af.freq) edited.freq = true;
    syncForm();
  });
  af.form.addEventListener("input", (e) => {
    if (e.target === af.head) edited.head = true;
    if (e.target === af.msg) edited.msg = true;
    if (e.target === af.old) autoText();
    syncForm();
  });

  // ---- photo (same shrinking as product photos: 800 px WebP, JPEG fallback) ----
  async function shrink(file) {
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); }
    catch { src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("bad image")); i.src = URL.createObjectURL(file); }); }
    const w0 = src.width || src.naturalWidth, h0 = src.height || src.naturalHeight;
    if (!w0 || !h0) throw new Error("bad image");
    const k = Math.min(1, 800 / Math.max(w0, h0)), c = document.createElement("canvas");
    c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(src, 0, 0, c.width, c.height);
    const toBlob = (type, q) => new Promise((res) => c.toBlob(res, type, q));
    let blob = await toBlob("image/webp", 0.8);
    if (!blob || blob.type !== "image/webp") blob = await toBlob("image/jpeg", 0.82);
    if (!blob || blob.size > 2 * 1024 * 1024) throw new Error("bad image");
    return { blob, ext: blob.type === "image/webp" ? "webp" : "jpg" };
  }
  $("#adPhotoBtn").addEventListener("click", () => $("#adPhotoFile").click());
  $("#adPhotoFile").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0]; adErr("photo", "");
    if (!f) return;
    if (!/^image\//.test(f.type)) return adErr("photo", "Choose a picture (JPG, PNG or WebP).");
    if (f.size > 20 * 1024 * 1024) return adErr("photo", "That picture is too large (over 20 MB).");
    try {
      const p = await shrink(f);
      adPhoto = { ...p, url: URL.createObjectURL(p.blob) };
      $("#adPhotoImg").innerHTML = `<img src="${esc(adPhoto.url)}" alt="" />`; $("#adPhotoUndo").hidden = false; $("#adPhotoBtn").textContent = "📷 Change photo";
      $("#adPhotoNote").textContent = `${Math.max(1, Math.round(p.blob.size / 1024))} KB · uploaded when you tap Start ad`;
      syncForm();
    } catch { adErr("photo", "Couldn't read that picture. Please try another one."); }
  });
  $("#adPhotoUndo").addEventListener("click", () => { adPhoto = null; $("#adPhotoFile").value = ""; $("#adPhotoImg").innerHTML = "<span>No photo</span>"; $("#adPhotoUndo").hidden = true; $("#adPhotoNote").textContent = ""; $("#adPhotoBtn").textContent = "📷 Add photo"; syncForm(); });

  class AdBusy extends Error {}
  const newId = () => "ad-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  async function startAd(e) {
    e.preventDefault();
    af.form.querySelectorAll("[data-err]").forEach((el) => (el.textContent = "")); $("#adFormMsg").textContent = "";
    const t = typeNow(), d = draft(), p = d.sku ? byId(d.sku) : null;
    let ok = true;
    if (t !== "offer" && !p) { adErr("product", "Choose the product."); ok = false; }
    if (t === "drop" && p && !(d.oldPrice > Number(p.price))) { adErr("old", `Enter the old price – higher than today's ${inr(p.price)}.`); ok = false; }
    if (!d.title) { adErr("title", "Enter a title."); ok = false; }
    const start = fromYmd(af.start.value, false), end = fromYmd(af.end.value, true);
    if (!start || !end) { adErr("dates", "Choose the start and end dates."); ok = false; }
    else if (end <= start) { adErr("dates", "The end must be after the start."); ok = false; }
    else if (end.getTime() < Date.now()) { adErr("dates", "The end date is in the past."); ok = false; }
    if (!ok) { $("#adFormMsg").textContent = "Please fix the highlighted fields."; return; }
    af.btn.disabled = true; af.btn.textContent = "Starting…";
    try {
      const { db, fs } = await firestore();
      const id = newId();
      const ad = { id, ...d, startAt: fs.Timestamp.fromDate(start), endAt: fs.Timestamp.fromDate(end), createdAt: fs.Timestamp.now(), createdBy: user.phone, createdByName: myName };
      if (adPhoto && !adPhoto.done) {
        af.btn.textContent = "Uploading photo…";
        const { storage, st } = await window.cbStorage();
        const path = `ads/ad-${id.slice(3)}-${Date.now()}.${adPhoto.ext}`, ref = st.ref(storage, path);
        await st.uploadBytes(ref, adPhoto.blob, { contentType: adPhoto.blob.type, cacheControl: "public, max-age=86400" });
        adPhoto.done = true; adPhoto.image = path;
        adPhoto.url = `https://firebasestorage.googleapis.com/v0/b/${ref.bucket}/o/${encodeURIComponent(path)}?alt=media`;
      }
      if (adPhoto) { ad.imageUrl = adPhoto.url; if (adPhoto.image) ad.image = adPhoto.image; } else delete ad.imageUrl;
      const ref = fs.doc(db, "settings", "app");
      let archived = null;
      await fs.runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists() ? snap.data() || {} : {};
        const st = adState(cur.ad);
        archived = cur.ad || null;
        if (st === "running" || st === "scheduled") throw new AdBusy();
        if (cur.ad) tx.set(fs.doc(db, "ads", cur.ad.id), { ad: cur.ad, closedAt: fs.serverTimestamp(), closedBy: user.phone, closedByName: myName });
        tx.set(ref, { ...cur, ad, updatedAt: fs.serverTimestamp(), updatedBy: user.phone, updatedByName: myName });
      });
      if (archived) history.unshift({ ad: archived, closedByName: myName });
      runningAd = ad;
      af.form.hidden = true; renderAds();
      toast(adState(ad) === "scheduled" ? `Ad scheduled from ${dstr(start)}` : "Ad is running · partners see it on Daily Deals");
    } catch (err) {
      console.error("[C-Bazaar] Could not start ad:", err);
      $("#adFormMsg").textContent = err instanceof AdBusy ? "Another admin just started an ad. Close it first."
        : err && /unauthorized|permission/.test(err.code || "") ? "Not allowed. Please make sure the latest database and Storage rules are published."
        : "Couldn't start the ad. Please check your internet connection and try again.";
    } finally { af.btn.disabled = false; af.btn.textContent = "Start ad"; }
  }
  af.form.addEventListener("submit", startAd);

  async function closeAd() {
    const btn = $("#adCloseBtn"); btn.disabled = true; btn.textContent = "Closing…";
    try {
      const { db, fs } = await firestore();
      const ref = fs.doc(db, "settings", "app");
      let closed = null;
      await fs.runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists() ? snap.data() || {} : {};
        if (!cur.ad) return;
        closed = cur.ad;
        const { ad, ...rest } = cur;
        tx.set(fs.doc(db, "ads", ad.id), { ad, closedAt: fs.serverTimestamp(), closedBy: user.phone, closedByName: myName });
        tx.set(ref, { ...rest, updatedAt: fs.serverTimestamp(), updatedBy: user.phone, updatedByName: myName });
      });
      if (closed) history.unshift({ ad: closed, closedByName: myName });
      runningAd = null; renderAds();
      toast("Ad closed · partners won't see it any more");
    } catch (err) {
      console.error("[C-Bazaar] Could not close ad:", err);
      btn.disabled = false; btn.textContent = "Close ad";
      toast(err && err.code === "permission-denied" ? "Not allowed – publish the latest database rules." : "Couldn't close the ad. Please try again.");
    }
  }

  /* ---------- Load ---------- */
  function showState(kind, text = "") {
    const loadingNow = kind === "loading";
    $("#setBox").hidden = true; $("#adBox").hidden = true; $("#state").hidden = false;
    $("#stateSpin").hidden = !loadingNow;
    $("#stateIco").hidden = loadingNow; $("#stateIco").textContent = loadingNow ? "" : "⚠️";
    $("#stateTitle").textContent = loadingNow ? "Loading settings…" : "Couldn't load settings";
    $("#stateText").textContent = loadingNow ? "" : text || "Please check your internet connection and try again.";
    $("#retryBtn").hidden = loadingNow;
  }
  let loading = false;
  async function load() {
    if (loading) return;
    loading = true; showState("loading");
    let timer;
    try {
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out")), LOAD_TIMEOUT_MS); });
      const [snap, ps, hs] = await Promise.race([firestore().then(({ db, fs }) => Promise.all([
        fs.getDoc(fs.doc(db, "settings", "app")),
        fs.getDocs(fs.collection(db, "products")),
        fs.getDocs(fs.query(fs.collection(db, "ads"), fs.orderBy("closedAt", "desc"), fs.limit(10))).catch((e) => { console.warn("[C-Bazaar] Past ads:", e && e.code); return { docs: [] }; }),
      ])), timeout]);
      const d = snap.exists() ? snap.data() || {} : {};
      products = ps.docs.map((x) => ({ id: x.id, ...x.data() }));
      history = hs.docs.map((x) => x.data()).filter((x) => x && x.ad);
      runningAd = d.ad || null;
      renderAds();
      $("#adBox").hidden = false;
      const pa = d.pendingAlert || {};
      fill({ enabled: pa.enabled === true, threshold: typeof pa.threshold === "number" ? pa.threshold : 0 }, snap.exists() ? metaText(d) : "Not saved yet – the alert is off.");
      $("#state").hidden = true; $("#setBox").hidden = false;
    } catch (err) {
      console.error("[C-Bazaar] Could not load settings:", err);
      showState("error", err instanceof SetupError ? err.message
        : err && err.code === "permission-denied" ? "Not allowed. Please make sure the latest database rules are published." : "");
    } finally { clearTimeout(timer); loading = false; }
  }
  $("#retryBtn").addEventListener("click", load);
  load();
})();

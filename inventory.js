/* =========================================================
   C-Bazaar – Admin: Inventory Master
   Every product in "products" with all its details + the stock quantity.
   The admin can change: name, English name, purchase price, C-Bazaar price, competitor price, pack quantity
   and unit, volume tags, shown / hidden, sort order, and the quantity in stock
   (counted in the product's unit).
   Stock lives in ONE document, inventory/stock { stock: { SKU: qty } }: delivering an
   order reduces it automatically (Partner orders page). The first time an admin opens
   this page it's set up from the old per-product "stock" numbers.
   Purchase prices live in ONE admin-only document, inventory/purchase { price: { SKU: rupees } }
   (not on the product, because partners can read products).
   Below zero = delivered more than was counted → shown in red ("recount").
   Photo: the admin picks a new picture; it's shrunk in the browser (800 px, WebP like the
   import script) and uploaded to Storage products/<SKU>-<time>.webp when they save, then the
   product's image / imageUrl point to it. The old file stays in Storage (nothing is deleted).
   The SKU (document ID) stays as it is.
   Add product: next free SKU (CB-038 …), photo required; saved in one transaction that
   refuses if that SKU exists (product + stock + purchase price). Marked source "admin" so
   the items.xlsx import never hides or overwrites it.
   The database rules allow this only for admins, and only these fields.
   ========================================================= */
(() => {
  "use strict";

  const LOAD_TIMEOUT_MS = 15000;
  const HIDDEN = ["inactive", "hidden", "disabled"];
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pretty = (p) => String(p || "").replace(/(\d{5})(\d{5})/, "$1 $2");
  const key = (t) => String(t || "").toLowerCase().replace(/\s+/g, " ").trim();
  const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const num = (n) => Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const round2 = (n) => Math.round(n * 100) / 100;
  // "1,250.50" / "₹ 40" → 1250.5 ; "" → "" ; not a number → null
  function readNum(v) {
    const t = String(v ?? "").replace(/[₹,\s]/g, "");
    if (!t) return "";
    return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
  }

  // Same pack-size logic as the Daily Deals page (order.js)
  const UNITS = { g: ["g", 1], kg: ["g", 1000], ml: ["ml", 1], l: ["ml", 1000] };
  function amount(text) {
    const m = String(text).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(kg|g|ml|l)$/);
    return m ? { base: UNITS[m[2]][0], value: parseFloat(m[1]) * UNITS[m[2]][1] } : null;
  }
  function packSize(name) {
    const all = [...String(name).matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l)(?![a-z])/gi)];
    return all.length ? amount(all[all.length - 1][1] + all[all.length - 1][2]) : null;
  }
  const isCount = (v) => /^\d+(\.\d+)?$/.test(String(v).trim());
  const splitTags = (t) => String(t || "").split(",").map((x) => x.trim().replace(/\s+/g, "")).filter(Boolean);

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

  let products = [];
  let invMissing = false;
  const toRow = (id, x) => ({
    id, name: String(x.name || "").trim(), englishName: String(x.englishName || "").trim(),
    price: Number(x.price) || 0, competitorPrice: Number(x.competitorPrice) || 0,
    quantity: typeof x.quantity === "number" ? x.quantity : null, unit: x.unit ? String(x.unit) : "",
    volumes: Array.isArray(x.volumes) ? x.volumes.map(String) : [],
    status: String(x.status || "active").toLowerCase(), sortOrder: typeof x.sortOrder === "number" ? x.sortOrder : null,
    stock: typeof x.stock === "number" ? x.stock : null, imageUrl: x.imageUrl || "", purchase: null,
  });
  async function fetchProducts() {
    const { db, fs } = await firestore();
    const invRef = fs.doc(db, "inventory", "stock");
    const [snap, inv, buy] = await Promise.all([fs.getDocs(fs.collection(db, "products")), fs.getDoc(invRef),
      // purchase prices: if the newest rules aren't published yet, the page still opens
      fs.getDoc(fs.doc(db, "inventory", "purchase")).catch((e) => { console.warn("[C-Bazaar] Purchase prices not readable:", e && e.code); return null; })]);
    const rows = snap.docs.map((d) => toRow(d.id, d.data()));
    const paid = (buy && buy.exists() && (buy.data() || {}).price) || {};
    rows.forEach((p) => { p.purchase = typeof paid[p.id] === "number" ? paid[p.id] : null; });
    if (inv.exists()) {
      const stock = (inv.data() || {}).stock || {};
      rows.forEach((p) => { p.stock = typeof stock[p.id] === "number" ? stock[p.id] : null; });
    } else {
      // First time: set up inventory/stock from the numbers saved on the products
      const stock = {};
      rows.forEach((p) => { if (typeof p.stock === "number") stock[p.id] = p.stock; });
      await fs.setDoc(invRef, { stock, updatedAt: fs.serverTimestamp(), updatedBy: user.phone, updatedByName: myName });
    }
    return rows;
  }
  const isActive = (p) => !HIDDEN.includes(p.status);
  const noStock = (p) => p.stock == null || p.stock <= 0;
  const bySort = (a, b) => (a.sortOrder ?? 1e9) - (b.sortOrder ?? 1e9) || a.name.localeCompare(b.name);
  const unitOf = (p) => p.unit || "";

  /* ---------- List ---------- */
  const state = $("#state"), list = $("#ptList"), bar = $("#ptBar"), countEl = $("#ptCount");
  let show = "all", search = "";
  function showState(kind, text = "") {
    const S = {
      loading: ["", "Loading products…", ""],
      none: ["📦", "No products yet", "Tap Add product to add the first one."],
      nomatch: ["🔍", "No products match", "Try another name or SKU."],
      error: ["⚠️", "Couldn't load products", text || "Please check your internet connection and try again."],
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
    if (show === "active" && !isActive(p)) return false;
    if (show === "inactive" && isActive(p)) return false;
    if (show === "nostock" && !noStock(p)) return false;
    return !search || key(p.name).includes(search) || key(p.englishName).includes(search) || key(p.id).includes(search);
  }
  function stockHtml(p) {
    if (p.stock == null) return `<span class="inv-stock is-unset">Stock: not set</span>`;
    if (p.stock < 0) return `<span class="inv-stock is-neg">Below zero <b>${esc(num(p.stock))}</b> ${esc(unitOf(p))} · recount</span>`;
    return `<span class="inv-stock${p.stock <= 0 ? " is-zero" : ""}">${p.stock <= 0 ? "Out of stock" : "In stock"} <b>${esc(num(p.stock))}</b> ${esc(unitOf(p))}</span>`;
  }
  // margin per pack: C-Bazaar price − purchase price
  function buyHtml(p) {
    if (p.purchase == null) return `<p class="inv-buy is-unset">Purchase price: not set</p>`;
    const m = round2(p.price - p.purchase), pct = p.purchase > 0 ? Math.round((m / p.purchase) * 100) : null;
    return `<p class="inv-buy">Purchase <b>${inr(p.purchase)}</b> · <span class="${m < 0 ? "inv-loss" : "inv-margin"}">${m < 0 ? "Loss" : "Margin"} ${inr(Math.abs(m))}${pct != null ? ` (${Math.abs(pct)}%)` : ""}</span></p>`;
  }
  function render() {
    $("#cAll").textContent = products.length;
    $("#cActive").textContent = products.filter(isActive).length;
    $("#cInactive").textContent = products.filter((p) => !isActive(p)).length;
    $("#cNoStock").textContent = products.filter(noStock).length;
    document.querySelectorAll(".pt-tabs [data-show]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.show === show)));
    bar.hidden = false;
    if (!products.length) return showState("none");
    const rows = products.filter(matches).sort(bySort);
    if (!rows.length) return showState("nomatch");
    state.hidden = true; list.hidden = false; countEl.hidden = false;
    countEl.innerHTML = `<b>${rows.length}</b> product${rows.length === 1 ? "" : "s"}${rows.length !== products.length ? ` of ${products.length}` : ""}`;
    list.innerHTML = rows.map((p) => `
      <li class="pt-card inv-card${isActive(p) ? "" : " is-off"}" data-id="${esc(p.id)}">
        ${p.imageUrl ? `<img class="inv-img" src="${esc(p.imageUrl)}" alt="" loading="lazy" decoding="async" width="76" height="76" />` : `<span class="inv-img" aria-hidden="true"></span>`}
        <div class="inv-body">
          <div class="pt-top">
            <div class="pt-names">
              <h3>${esc(p.name || "—")}</h3>
              ${p.englishName ? `<span class="inv-en">${esc(p.englishName)}</span>` : ""}
              <span class="inv-sku">SKU ${esc(p.id)}${p.sortOrder != null ? ` · #${esc(p.sortOrder)}` : ""}</span>
            </div>
            <span class="status ${isActive(p) ? "s-done" : "s-cancel"}">${isActive(p) ? "Shown" : "Hidden"}</span>
          </div>
          <div class="inv-prices"><b>${inr(p.price)}</b>${p.competitorPrice > 0 ? `<s>${inr(p.competitorPrice)}</s>` : ""}</div>
          ${buyHtml(p)}
          <p class="inv-meta">Pack: ${p.quantity != null ? esc(num(p.quantity)) + " " : ""}${esc(p.unit || "—")}</p>
          <div class="inv-tags">${p.volumes.map((v) => `<span>${esc(v)}</span>`).join("")}</div>
          <div class="pt-foot">
            ${stockHtml(p)}
            <button type="button" class="edit-btn" data-edit="${esc(p.id)}">✎ Edit</button>
          </div>
        </div>
      </li>`).join("");
  }
  $("#ptSearch").addEventListener("input", (e) => { search = key(e.target.value); render(); });
  document.querySelector(".pt-tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-show]"); if (b) { show = b.dataset.show; render(); } });
  list.addEventListener("click", (e) => { const b = e.target.closest("[data-edit]"); if (b) openForm(products.find((p) => p.id === b.dataset.edit), b); });
  // next free SKU: CB-001 … → highest number + 1
  const takenSkus = new Set();   // used by someone else since this page loaded
  function nextSku() {
    let n = 0;
    [...takenSkus].forEach((id) => { const m = /^CB-(\d+)$/i.exec(id); if (m) n = Math.max(n, Number(m[1])); });
    products.forEach((p) => { const m = /^CB-(\d+)$/i.exec(p.id); if (m) n = Math.max(n, Number(m[1])); });
    return "CB-" + String(n + 1).padStart(3, "0");
  }
  function blankProduct() {
    const sorts = products.map((p) => p.sortOrder).filter((x) => typeof x === "number");
    return { id: nextSku(), isNew: true, name: "", englishName: "", purchase: null, price: 0, competitorPrice: 0, quantity: null, unit: "",
             volumes: [], status: "active", sortOrder: (sorts.length ? Math.max(...sorts) : 0) + 1, stock: null, imageUrl: "" };
  }
  $("#addBtn").addEventListener("click", (e) => openForm(blankProduct(), e.currentTarget));

  /* ---------- Photo ---------- */
  const PHOTO_MAX_PX = 800, PHOTO_MAX_IN = 20 * 1024 * 1024, PHOTO_MAX_OUT = 2 * 1024 * 1024;
  let newPhoto = null;   // { blob, ext, url } chosen in the form, uploaded on save
  async function shrinkPhoto(file) {
    let src;
    try { src = await createImageBitmap(file, { imageOrientation: "from-image" }); }
    catch {
      src = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("bad image")); i.src = URL.createObjectURL(file); });
    }
    const w0 = src.width || src.naturalWidth, h0 = src.height || src.naturalHeight;
    if (!w0 || !h0) throw new Error("bad image");
    const k = Math.min(1, PHOTO_MAX_PX / Math.max(w0, h0));
    const c = document.createElement("canvas");
    c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);   // transparent PNG → white, not black
    g.drawImage(src, 0, 0, c.width, c.height);
    const toBlob = (type, q) => new Promise((res) => c.toBlob(res, type, q));
    let blob = await toBlob("image/webp", 0.8);
    // older iPhones can't make WebP → JPEG
    if (!blob || blob.type !== "image/webp") blob = await toBlob("image/jpeg", 0.82);
    if (!blob) throw new Error("bad image");
    return { blob, ext: blob.type === "image/webp" ? "webp" : "jpg" };
  }
  function showPhoto(url) {
    $("#pfPhotoImg").innerHTML = url ? `<img src="${esc(url)}" alt="" />` : `<span>No photo</span>`;
  }
  async function pickPhoto(file) {
    setErr("photo", "");
    if (!file) return;
    if (!/^image\//.test(file.type)) return setErr("photo", "Choose a picture (JPG, PNG or WebP).");
    if (file.size > PHOTO_MAX_IN) return setErr("photo", "That picture is too large (over 20 MB).");
    $("#pfPhotoNote").textContent = "Preparing photo…";
    try {
      const p = await shrinkPhoto(file);
      if (p.blob.size > PHOTO_MAX_OUT) throw new Error("too big");
      if (newPhoto) URL.revokeObjectURL(newPhoto.url);
      newPhoto = { ...p, url: URL.createObjectURL(p.blob) };
      showPhoto(newPhoto.url);
      $("#pfPhotoNote").textContent = `New photo · ${Math.max(1, Math.round(p.blob.size / 1024))} KB · saved when you tap Save changes`;
      $("#pfPhotoUndo").hidden = false;
    } catch (e) {
      console.warn("[C-Bazaar] Photo:", e);
      $("#pfPhotoNote").textContent = "";
      setErr("photo", "Couldn't read that picture. Please try another one.");
    }
  }
  function resetPhoto() {
    if (newPhoto) URL.revokeObjectURL(newPhoto.url);
    newPhoto = null;
    $("#pfPhotoFile").value = "";
    $("#pfPhotoUndo").hidden = true;
    $("#pfPhotoNote").textContent = "";
    setErr("photo", "");
    if (editing) showPhoto(editing.imageUrl);
  }
  $("#pfPhotoBtn").addEventListener("click", () => $("#pfPhotoFile").click());
  $("#pfPhotoFile").addEventListener("change", (e) => pickPhoto(e.target.files && e.target.files[0]));
  $("#pfPhotoUndo").addEventListener("click", resetPhoto);
  async function uploadPhoto(id) {
    if (!window.cbStorage) throw Object.assign(new Error("no storage"), { code: "setup" });
    const { storage, st } = await window.cbStorage();
    const path = `products/${String(id).replace(/[^A-Za-z0-9_-]/g, "-")}-${Date.now()}.${newPhoto.ext}`;
    const ref = st.ref(storage, path);
    await st.uploadBytes(ref, newPhoto.blob, { contentType: newPhoto.blob.type, cacheControl: "public, max-age=86400" });
    return { image: path, imageUrl: `https://firebasestorage.googleapis.com/v0/b/${ref.bucket}/o/${encodeURIComponent(path)}?alt=media` };
  }

  /* ---------- Edit form ---------- */
  const wrap = $("#pfWrap"), form = $("#pfForm"), saveBtn = $("#pfSave"), msg = $("#pfMsg");
  const F = { stock: $("#pfStock"), name: $("#pfName"), english: $("#pfEnglish"), buy: $("#pfBuy"), price: $("#pfPrice"), market: $("#pfMarket"), qty: $("#pfQty"), unit: $("#pfUnit"), volumes: $("#pfVolumes"), sort: $("#pfSort"), active: $("#pfActive") };
  const INPUT_OF = { stock: F.stock, name: F.name, englishName: F.english, purchase: F.buy, price: F.price, competitorPrice: F.market, quantity: F.qty, volumes: F.volumes, sortOrder: F.sort };
  let editing = null, opener = null;
  function setErr(field, text) {
    const el = form.querySelector(`[data-err="${field}"]`);
    if (el) el.textContent = text || "";
    if (INPUT_OF[field]) INPUT_OF[field].classList.toggle("bad", !!text);
  }
  function clearErrs() { form.querySelectorAll("[data-err]").forEach((el) => setErr(el.dataset.err, "")); msg.textContent = ""; }
  function syncActive() { $("#pfActiveText").textContent = F.active.checked ? "Shown" : "Hidden"; }
  function syncUnit() { const u = F.unit.value.trim(); $("#pfStockUnit").textContent = u ? `(in ${u})` : ""; }
  function syncTags() { $("#pfTagPreview").innerHTML = splitTags(F.volumes.value).map((v) => `<span>${esc(v)}</span>`).join(""); }
  F.active.addEventListener("change", syncActive);
  F.unit.addEventListener("input", syncUnit);
  F.volumes.addEventListener("input", syncTags);
  function syncMargin() {
    const b = readNum(F.buy.value), pr = readNum(F.price.value), el = $("#pfMargin");
    if (typeof b !== "number" || typeof pr !== "number" || !(pr > 0)) { el.textContent = ""; el.className = "pf-hint"; return; }
    const m = round2(pr - b);
    el.textContent = m < 0 ? `Loss of ${inr(-m)} per pack at the C-Bazaar price.` : `Margin ${inr(m)} per pack${b > 0 ? ` (${Math.round((m / b) * 100)}%)` : ""}.`;
    el.className = "pf-hint" + (m < 0 ? " inv-loss" : "");
  }
  F.buy.addEventListener("input", syncMargin);
  F.price.addEventListener("input", syncMargin);

  function openForm(p, from) {
    if (!p) return;
    editing = p; opener = from || null;
    clearErrs();
    resetPhoto();
    $("#pfTitle").textContent = p.isNew ? "Add product" : "Edit product";
    $("#pfSub").textContent = p.isNew ? `New SKU ${p.id} · set automatically` : "SKU " + p.id;
    $("#pfPhotoBtn").textContent = p.isNew ? "📷 Add photo" : "📷 Change photo";
    F.stock.value = p.stock ?? "";
    F.name.value = p.name;
    F.english.value = p.englishName;
    F.buy.value = p.purchase ?? "";
    F.price.value = p.price || "";
    F.market.value = p.competitorPrice || "";
    F.qty.value = p.quantity ?? "";
    F.unit.value = p.unit;
    F.volumes.value = p.volumes.join(", ");
    F.sort.value = p.sortOrder ?? "";
    F.active.checked = isActive(p);
    $("#unitList").innerHTML = [...new Set(products.map((x) => x.unit).filter(Boolean))].sort().map((u) => `<option value="${esc(u)}"></option>`).join("");
    syncActive(); syncUnit(); syncTags(); syncMargin();
    saveBtn.disabled = false; saveBtn.textContent = p.isNew ? "Add product" : "Save changes";
    wrap.hidden = false; document.body.classList.add("ed-open");
    setTimeout(() => (p.isNew ? F.name : F.stock).focus(), 50);
  }
  function closeForm() {
    if (wrap.hidden || saveBtn.classList.contains("saving")) return;
    wrap.hidden = true; document.body.classList.remove("ed-open");
    if (opener && opener.isConnected) opener.focus();
    editing = null;
    resetPhoto();
  }
  wrap.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeForm(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { if (!wrap.hidden) closeForm(); else if (!accountMenu.hidden) toggleAccount(false); } });

  function validate() {
    clearErrs();
    let ok = true;
    const bad = (field, text) => { setErr(field, text); ok = false; };
    const stock = readNum(F.stock.value);
    if (stock === "") bad("stock", "Enter the quantity in stock (0 if none).");
    else if (stock === null) bad("stock", "Enter a number, e.g. 250 or 12.5.");
    else if (stock > 10000000) bad("stock", "That's too large.");
    // (stock below zero only comes from deliveries; when you count, enter 0 or more)
    const name = F.name.value.trim().replace(/\s+/g, " ");
    if (!name) bad("name", "Enter the product name.");
    else { const o = products.find((p) => p.id !== editing.id && key(p.name) === key(name)); if (o) bad("name", `Already used by SKU ${o.id}.`); }
    const englishName = F.english.value.trim().replace(/\s+/g, " ");
    if (englishName) { const o = products.find((p) => p.id !== editing.id && key(p.englishName) === key(englishName)); if (o) bad("englishName", `Already used by SKU ${o.id}.`); }
    const purchase = readNum(F.buy.value);
    if (purchase === null) bad("purchase", "Enter a number, e.g. 140 or 89.50, or leave it empty.");
    else if (purchase > 10000000) bad("purchase", "That's too large.");
    const price = readNum(F.price.value);
    if (price === "" || price === null || !(price > 0)) bad("price", "Enter the C-Bazaar price (more than ₹0).");
    const market = readNum(F.market.value);
    if (market === null) bad("competitorPrice", "Enter a number, or leave it empty.");
    else if (typeof market === "number" && typeof price === "number" && market > 0 && market < price) bad("competitorPrice", "Lower than the C-Bazaar price – partners would see a higher price than the market.");
    const qty = readNum(F.qty.value);
    if (qty === null) bad("quantity", "Enter a number, or leave it empty.");
    const sort = readNum(F.sort.value);
    if (sort === null) bad("sortOrder", "Enter a whole number, or leave it empty.");
    const volumes = [...new Set(splitTags(F.volumes.value))];
    if (!volumes.length) bad("volumes", "Add at least one tag, e.g. 1 or 100g.");
    else if (volumes.length > 20) bad("volumes", "At most 20 tags.");
    else {
      const wrong = volumes.filter((v) => !isCount(v) && !amount(v));
      const pack = packSize(name);
      const unpriced = volumes.filter((v) => amount(v) && (!pack || amount(v).base !== pack.base));
      if (wrong.length) bad("volumes", `Not a valid tag: ${wrong.join(", ")}. Use a number (packs) or a weight / volume like 250g, 1kg, 500ml, 1l.`);
      else if (unpriced.length) bad("volumes", pack
        ? `${unpriced.join(", ")} can't be priced: the name's pack size is in ${pack.base === "g" ? "g / kg" : "ml / l"}.`
        : `${unpriced.join(", ")} can't be priced: add the pack size at the end of the name, e.g. "… - 100g".`);
    }
    if (editing.isNew && !newPhoto) bad("photo", "Add a photo of the product.");
    if (!ok) { msg.textContent = "Please fix the highlighted fields."; const first = form.querySelector(".bad"); if (first) first.focus(); return null; }
    return {
      name, englishName: englishName || null, purchase: purchase === "" ? null : round2(purchase), price: round2(price), competitorPrice: round2(market || 0),
      quantity: qty === "" ? null : qty, unit: F.unit.value.trim() || null,
      volumes, status: F.active.checked ? "active" : "inactive",
      sortOrder: sort === "" ? (editing.sortOrder ?? 9999) : Math.round(sort),
      stock: round2(stock),
    };
  }

  async function save() {
    const v = validate();
    if (!v) return;
    const before = editing;
    saveBtn.disabled = true; saveBtn.classList.add("saving"); saveBtn.textContent = "Saving…"; msg.textContent = "";
    try {
      const { db, fs } = await firestore();
      const { stock, purchase, ...details } = v;
      if (newPhoto) {
        // uploaded once: a retry after a failed save reuses the same file
        if (!newPhoto.done) {
          saveBtn.textContent = "Uploading photo…";
          try { newPhoto.done = await uploadPhoto(before.id); }
          catch (e) { e.photo = true; throw e; }
          saveBtn.textContent = "Saving…";
        }
        Object.assign(details, newPhoto.done);
      }
      const who = { updatedAt: fs.serverTimestamp(), updatedBy: user.phone, updatedByName: myName };
      if (before.isNew) return await createProduct(fs, db, before, v, details, who);
      const batch = fs.writeBatch(db);   // details + stock saved together
      batch.update(fs.doc(db, "products", before.id), { ...details, ...who });
      // only this product's number (a delivery at the same moment keeps its own change)
      batch.update(fs.doc(db, "inventory", "stock"), new fs.FieldPath("stock", before.id), stock,
        "updatedAt", who.updatedAt, "updatedBy", who.updatedBy, "updatedByName", who.updatedByName);
      // purchase price (admin-only document); only written when it changed
      if (purchase !== before.purchase) {
        batch.set(fs.doc(db, "inventory", "purchase"), { price: { [before.id]: purchase == null ? fs.deleteField() : purchase }, ...who }, { merge: true });
      }
      await batch.commit();
      const row = { ...before, ...v, unit: v.unit || "", englishName: v.englishName || "", ...(details.imageUrl ? { imageUrl: details.imageUrl } : {}) };
      products = products.map((p) => (p.id === before.id ? row : p));
      saveBtn.classList.remove("saving");
      closeForm();
      render();
      toast(`${v.name} saved · stock ${num(v.stock)}${row.unit ? " " + row.unit : ""}`);
    } catch (err) {
      console.error("[C-Bazaar] Could not save product:", err);
      saveBtn.classList.remove("saving"); saveBtn.disabled = false; saveBtn.textContent = before.isNew ? "Add product" : "Save changes";
      if (err instanceof SkuTaken) {
        // someone added a product meanwhile: take the next SKU and let them tap again
        takenSkus.add(err.message);
        before.id = nextSku();
        $("#pfSub").textContent = `New SKU ${before.id} · set automatically`;
        msg.textContent = `SKU ${err.message} was just used by another product. This one will be ${before.id} – tap Add product again.`;
        return;
      }
      msg.textContent = err && err.photo
        ? (/unauthorized|permission/.test(err.code || "") ? "Photo upload not allowed. Please make sure the latest Storage rules are published." : "Couldn't upload the photo. Please check your internet connection and try again.")
        : err && err.code === "permission-denied"
        ? "Not allowed. Please make sure the latest database rules are published."
        : "Couldn't save. Please check your internet connection and try again.";
    }
  }
  class SkuTaken extends Error {}
  async function createProduct(fs, db, before, v, details, who) {
    const id = before.id, ref = fs.doc(db, "products", id);
    const data = { sku: id, ...details, source: "admin", createdAt: who.updatedAt, ...who };
    if (data.englishName == null) delete data.englishName;
    await fs.runTransaction(db, async (tx) => {
      if ((await tx.get(ref)).exists()) throw new SkuTaken(id);
      tx.set(ref, data);
      tx.update(fs.doc(db, "inventory", "stock"), new fs.FieldPath("stock", id), v.stock,
        "updatedAt", who.updatedAt, "updatedBy", who.updatedBy, "updatedByName", who.updatedByName);
      if (v.purchase != null) tx.set(fs.doc(db, "inventory", "purchase"), { price: { [id]: v.purchase }, ...who }, { merge: true });
    });
    const row = { ...before, ...v, isNew: false, unit: v.unit || "", englishName: v.englishName || "", imageUrl: details.imageUrl };
    products = [...products, row];
    saveBtn.classList.remove("saving");
    closeForm();
    show = "all"; search = ""; $("#ptSearch").value = "";
    render();
    toast(`${v.name} added as ${id} · stock ${num(v.stock)}${row.unit ? " " + row.unit : ""}`);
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
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out loading products")), LOAD_TIMEOUT_MS); });
      products = await Promise.race([fetchProducts(), timeout]);
      render();
    } catch (err) {
      console.error("[C-Bazaar] Could not load products:", err);
      showState("error", err instanceof SetupError ? err.message : "");
    } finally { clearTimeout(timer); loading = false; }
  }
  $("#retryBtn").addEventListener("click", load);
  load();
})();

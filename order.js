/* =========================================================
   C-Bazaar – Order page
   Loads products from Firestore, lets partners pick a quantity
   (volume) in a popup, add it to the cart, and send the order
   to C-Bazaar on WhatsApp.
   ========================================================= */
(() => {
  "use strict";

  const COLLECTION = "products";
  const HIDDEN_STATUSES = ["inactive", "hidden", "disabled"];
  const LOAD_TIMEOUT_MS = 15000;

  /* ---------- Order settings ---------- */
  const WHATSAPP_NUMBER = "918983450203";  // orders are sent here on WhatsApp (country code + number)
  const ORDERS_COLLECTION = "orders";       // every order is saved here in Firestore first
  const SAVE_TIMEOUT_MS = 15000;
  // "Track your order" link in the WhatsApp message (sample address until the site is hosted)
  const TRACK_URL = "https://martechcloud.github.io/continental/activity.html";

  const $ = (s, el = document) => el.querySelector(s);
  // ₹1,000 for whole rupees, ₹37.50 when there are paise
  const inr = (n) => {
    const v = Number(n), whole = Number.isInteger(Math.round(v * 100) / 100);
    return "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------- Partner session ----------
     cb_user is a quick hint for this page; the real check is the Firebase login (see firestore()). */
  let user = null;
  try { user = JSON.parse(localStorage.getItem("cb_user")); } catch {}
  if (!user || !/^[6-9]\d{9}$/.test(user.phone || "")) {
    location.replace("index.html#home");
    return;
  }
  const prettyPhone = user.phone.replace(/(\d{5})(\d{5})/, "$1 $2");
  // Staff / admin (numbers in the "admins" collection) order FOR partners from this page.
  // The role here is only a hint: firestore() checks it, and the database rules enforce it.
  const STAFF = user.role === "admin" || user.role === "staff";
  if (STAFF) {
    document.body.classList.add("staff-mode");
    $("#staffTag").textContent = (user.role === "admin" ? "Admin" : "Staff") + " · ordering for partners";
    $("#staffTag").hidden = false;
    $("#partnerPick").hidden = false;
    // Activity links → the staff list of all partner orders
    document.querySelectorAll('a[href="activity.html"]').forEach((a) => {
      a.href = "orders.html";
      if (a.classList.contains("icon-btn")) { a.setAttribute("aria-label", "Partner orders"); a.title = "Partner orders"; }
    });
    const actText = (a) => [...a.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    document.querySelectorAll(".act-link, .am-link").forEach((a) => { const t = actText(a); if (t) t.textContent = " Partner orders "; });
    const track = [...document.querySelectorAll(".ck-done a.btn-ghost")].find((a) => a.getAttribute("href") === "orders.html");
    if (track) track.textContent = "See all partner orders";
    if (user.role === "admin") addPartnersLink();
  }
  // Admin: "Partners", "Users", "Inventory Master", "Reports" and "Settings" pages in the account menu
  function addPartnersLink() {
    const menu = document.getElementById("accountMenu");
    if (!menu || menu.querySelector('a[href="partners.html"]')) return;
    const a = document.createElement("a");
    a.className = "am-link"; a.href = "partners.html";
    a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19.5c0-3.2 2.5-5.3 5.5-5.3s5.5 2.1 5.5 5.3M15.5 5.2a3 3 0 0 1 0 5.6M17.5 14.6c1.8.6 3 2.4 3 4.9"/></svg> Partners ';
    const links = menu.querySelectorAll(".am-link");
    const after = links[0];
    if (after) after.after(a); else menu.querySelector(".am-logout").before(a);
    const u = document.createElement("a");
    u.className = "am-link"; u.href = "users.html";
    u.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7.5" r="3.5"/><path d="M5 20.5c0-4 3.1-6.5 7-6.5s7 2.5 7 6.5M18.5 4.5l1 1 2-2"/></svg> Users ';
    a.after(u);
    const inv = document.createElement("a");
    inv.className = "am-link"; inv.href = "inventory.html";
    inv.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 7.5 12 3l8.5 4.5v9L12 21l-8.5-4.5z"/><path d="M3.5 7.5 12 12l8.5-4.5M12 12v9"/></svg> Inventory Master ';
    u.after(inv);
    const rp = document.createElement("a");
    rp.className = "am-link"; rp.href = "reports.html";
    rp.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20.5h16M6.5 17V11M11 17V6.5M15.5 17v-4M20 17V8.5"/></svg> Reports ';
    inv.after(rp);
    const st = document.createElement("a");
    st.className = "am-link"; st.href = "settings.html";
    st.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M4.2 7.5l2.1 1.2M17.7 15.3l2.1 1.2M4.2 16.5l2.1-1.2M17.7 8.7l2.1-1.2"/></svg> Settings ';
    rp.after(st);
  }
  // Account menu: customer name (partner) / staff name; the number if no name is filled in
  function showName(name) {
    const shown = name || "+91 " + prettyPhone;
    $("#menuPhone").textContent = shown;
    $("#accountBtn").setAttribute("aria-label", "Account, " + shown);
  }
  showName(user.name);
  let myName = user.name || "";   // confirmed from Firestore below

  /* ---------- Account menu (phone number → Log out) ---------- */
  const accountBtn = $("#accountBtn"), accountMenu = $("#accountMenu");
  function toggleAccount(open = accountMenu.hidden) {
    accountMenu.hidden = !open;
    accountBtn.setAttribute("aria-expanded", String(open));
  }
  accountBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleAccount(); });
  document.addEventListener("click", (e) => { if (!accountMenu.hidden && !e.target.closest("#account")) toggleAccount(false); });
  $("#logoutBtn").addEventListener("click", async () => {
    await window.cbSignOut();
    location.href = "index.html#home";
  });
  $("#year").textContent = new Date().getFullYear();

  const grid = $("#grid"), state = $("#state");
  const products = new Map(); // sku → product

  /* ---------- Cart (saved on this device, per partner number) ---------- */
  const CART_KEY = "cb_cart_" + user.phone;
  let cart = {};
  try { cart = JSON.parse(localStorage.getItem(CART_KEY)) || {}; } catch { cart = {}; }
  const saveCart = () => { try { localStorage.setItem(CART_KEY, JSON.stringify(cart)); } catch {} };

  /* ---------- Quantity / price helpers ----------
     Volumes come from the "Volumes" column, e.g. "100g,200g,1kg" or "1,2,3".
     - A plain number ("3") means that many packs → price × 3
     - A weight/volume ("300g") is compared with the pack size in the product
       name ("… - 100g") → price × 3
     If it can't be worked out, no total is shown. */
  const UNITS = { g: ["g", 1], kg: ["g", 1000], ml: ["ml", 1], l: ["ml", 1000] };
  function amount(text) {
    const m = String(text).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(kg|g|ml|l)$/);
    return m ? { base: UNITS[m[2]][0], value: parseFloat(m[1]) * UNITS[m[2]][1] } : null;
  }
  function packSize(name) {
    const all = [...String(name).matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l)(?![a-z])/gi)];
    return all.length ? amount(all[all.length - 1][1] + all[all.length - 1][2]) : null;
  }
  const isCount = (volume) => /^\d+(\.\d+)?$/.test(String(volume).trim());
  // How many "packs" (as priced) a volume is, e.g. 300g of a 100g pack → 3
  function multiplier(p, volume) {
    if (isCount(volume)) return parseFloat(volume);
    const want = amount(volume), pack = packSize(p.name);
    if (!want || !pack || want.base !== pack.base || !pack.value) return null;
    return want.value / pack.value;
  }
  const round2 = (n) => Math.round(n * 100) / 100;
  function totalFor(p, volume) {
    const m = multiplier(p, volume);
    return m == null ? null : round2(Number(p.price) * m);
  }
  function marketTotalFor(p, volume) {
    const m = multiplier(p, volume), market = Number(p.competitorPrice);
    return m == null || !(market > 0) ? null : round2(market * m);
  }
  // "₹40 per 100g" or "3 × ₹45"
  function rateText(p, volume) {
    if (isCount(volume)) return `${volume} × ${inr(p.price)}`;
    const all = [...String(p.name).matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l)(?![a-z])/gi)];
    return all.length ? `${inr(p.price)} per ${all[all.length - 1][0].replace(/\s+/g, "")}` : inr(p.price);
  }
  const volumesOf = (p) => {
    const v = Array.isArray(p.volumes) ? p.volumes.map((x) => String(x).trim()).filter(Boolean) : [];
    return v.length ? v : ["1"];
  };

  /* ---------- Firestore ---------- */
  class SetupError extends Error {}

  // Not logged in with Firebase (or logged in with another number): back to the login.
  // Returns a promise that never settles, so no error flashes while the page changes.
  function leave() {
    try { localStorage.removeItem("cb_user"); } catch {}
    location.replace("index.html#home");
    return new Promise(() => {});
  }

  // Shared Firebase loader (firebase-init.js) → { db, fs, auth, authMod }, only for the logged-in partner
  function firestore() {
    if (!window.cbRequirePartner) return Promise.reject(new SetupError("firebase-init.js is missing."));
    // Partner: logged in with this number AND in the partners collection.
    // Staff: logged in with this number AND in the admins collection (see firebase-init.js).
    const check = STAFF ? window.cbRequireStaff : window.cbRequirePartner;
    return check(user.phone).then((fb) => {
      if (fb) {
        const n = (fb.partner && fb.partner.name) || (fb.staff && fb.staff.name) || "";
        if (n !== myName) { myName = n; showName(n); try { localStorage.setItem("cb_user", JSON.stringify({ ...user, name: n })); } catch {} }
      }
      return fb;
    }).then((fb) => fb || leave(), (e) => { throw e && e.setup ? new SetupError(e.message) : e; });
  }

  // Products are fetched at the same time as the partner check (not after it), saving a trip to the server.
  // The page only shows them once the check has passed.
  // LIVE: after the first list, the products stay connected to Firestore – a price, tag or
  // product changed in Inventory Master shows here by itself (onLive gets each new list).
  const toProduct = (d) => {
    const x = d.data();
    // only what the page uses (also keeps the saved copy small)
    return { id: d.id, name: x.name, price: x.price, competitorPrice: x.competitorPrice, volumes: x.volumes,
             status: x.status, sortOrder: x.sortOrder, imageUrl: x.imageUrl };
  };
  let unsubProducts = null;
  async function fetchProducts(onLive) {
    const gate = firestore();
    const read = window.cbFirebase().then(({ auth, db, fs }) => {
      const u = auth.currentUser;
      if (!u || u.phoneNumber !== "+91" + user.phone) return new Promise(() => {}); // gate sends them to the login
      if (!fs.onSnapshot || unsubProducts) return fs.getDocs(fs.collection(db, COLLECTION));
      return new Promise((resolve, reject) => {
        let first = true;
        unsubProducts = fs.onSnapshot(fs.collection(db, COLLECTION), (snap) => {
          if (first) { first = false; resolve(snap); } else onLive(snap.docs.map(toProduct));
        }, (err) => { unsubProducts = null; if (first) { first = false; reject(err); } else console.error("[C-Bazaar] Live product updates stopped:", err); });
      });
    });
    read.catch(() => {}); // reported below, after the gate
    await gate;
    const snap = await read;
    return snap.docs.map(toProduct);
  }
  window.addEventListener("pagehide", () => { if (unsubProducts) { unsubProducts(); unsubProducts = null; } });

  /* Last product list saved on this device: shown instantly on the next visit,
     then replaced with the latest from Firestore. Orders always use the latest prices. */
  const PRODUCTS_KEY = "cb_products";
  const PRODUCTS_MAX_AGE = 24 * 60 * 60 * 1000;
  function savedProducts() {
    try {
      const c = JSON.parse(localStorage.getItem(PRODUCTS_KEY));
      if (c && c.phone === user.phone && Date.now() - c.at < PRODUCTS_MAX_AGE && Array.isArray(c.list) && c.list.length) return c.list;
    } catch {}
    return null;
  }
  const saveProducts = (list) => { try { localStorage.setItem(PRODUCTS_KEY, JSON.stringify({ phone: user.phone, at: Date.now(), list })); } catch {} };

  // Saves an order to the "orders" collection (document ID = order ID).
  // Re-saving the same order is safe: it writes the identical document again.
  async function saveOrder(o) {
    const { db, fs, partner, staff } = await firestore();
    if (!STAFF) o.partner = { id: partner.id, tradeName: partner.tradeName, phone: user.phone };
    if (STAFF) o.placedByName = (staff && staff.name) || "";
    const data = {
      orderId: o.id,
      partnerId: o.partner.id,     // partner's UID in the partners collection
      partnerPhone: o.partner.phone,
      items: o.items,
      itemCount: o.items.length,
      billTotal: o.total,          // bill total in ₹
      status: "order placed",
      source: STAFF ? "staff" : "website",
      createdAt: fs.Timestamp.fromMillis(o.at),
    };
    if (STAFF) { data.placedBy = user.phone; data.placedByName = o.placedByName; } // which staff member placed it
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out saving order")), SAVE_TIMEOUT_MS); });
    try { await Promise.race([fs.setDoc(fs.doc(db, ORDERS_COLLECTION, o.id), data), timeout]); }
    finally { clearTimeout(timer); }
  }

  /* ---------- Rendering ---------- */
  function showSkeletons(n = 8) {
    grid.setAttribute("aria-busy", "true");
    grid.innerHTML = Array.from({ length: n }, () =>
      `<div class="product skeleton" aria-hidden="true"><div class="p-img"></div><div class="sk-line"></div><div class="sk-line short"></div><div class="p-prices"></div></div>`
    ).join("");
  }

  const imageOf = (p) => (typeof p.imageUrl === "string" && p.imageUrl.startsWith("https://") ? p.imageUrl : "");

  function card(p, i) {
    const price = Number(p.price), market = Number(p.competitorPrice);
    const saving = market > price ? market - price : 0;
    const pct = saving ? Math.round((saving / market) * 100) : 0;
    const img = imageOf(p);
    return `
      <article class="product" data-id="${esc(p.id)}" style="--i:${i % 24}" tabindex="0" role="button"
               aria-haspopup="dialog" aria-label="${esc(p.name)} – select quantity">
        ${saving ? `<span class="save-badge">${pct}% OFF</span>` : ""}
        <span class="cart-tag" hidden></span>
        <div class="p-img${img ? "" : " noimg"}">
          ${img ? `<img src="${esc(img)}" alt="" loading="${i < 8 ? "eager" : "lazy"}" decoding="async" />` : ""}
        </div>
        <h3 class="p-name">${esc(p.name)}</h3>
        <div class="p-prices">
          <div class="p-market"><small>Market price</small>${market ? `<s>${inr(market)}</s>` : "<span>—</span>"}</div>
          <div class="p-ours"><small>C-Bazaar price</small><b>${inr(price)}</b></div>
        </div>
        <p class="p-save${saving ? "" : " none"}">${saving ? `You save ${inr(saving)}` : "Best market rate"}</p>
      </article>`;
  }

  // Green border + "✓ 300g" tag on products that are in the cart
  function paintCartState(id) {
    const el = grid.querySelector(`.product[data-id="${CSS.escape(id)}"]`);
    if (!el) return;
    const item = cart[id];
    el.classList.toggle("in-cart", !!item);
    const tag = $(".cart-tag", el);
    tag.hidden = !item;
    tag.textContent = item ? "✓ " + item.volume : "";
  }

  function render(list) {
    list = list
      .filter((p) => p.name && Number.isFinite(Number(p.price)))
      .filter((p) => !HIDDEN_STATUSES.includes(String(p.status || "active").toLowerCase()))
      .sort((a, b) => (a.sortOrder ?? 1e9) - (b.sortOrder ?? 1e9) || String(a.name).localeCompare(String(b.name)));

    grid.setAttribute("aria-busy", "false");
    products.clear();
    if (!list.length) {
      grid.innerHTML = "";
      return showState("📦", "No products yet", "Today's deals will appear here soon. Please check back later.");
    }
    state.hidden = true;
    list.forEach((p) => products.set(p.id, p));
    grid.innerHTML = list.map(card).join("");

    // Drop cart items for products that are no longer on sale
    const stale = Object.keys(cart).filter((id) => !products.has(id));
    if (stale.length) { stale.forEach((id) => delete cart[id]); saveCart(); }
    list.forEach((p) => paintCartState(p.id));
    updateCartCount();

    // If an image fails to load, show a placeholder instead of a broken icon
    grid.querySelectorAll(".p-img img").forEach((im) =>
      im.addEventListener("error", () => { im.parentElement.classList.add("noimg"); im.remove(); }, { once: true })
    );
  }

  function showState(ico, title, text, retry = false) {
    $("#stateIco").textContent = ico;
    $("#stateTitle").textContent = title;
    $("#stateText").textContent = text;
    $("#retryBtn").hidden = !retry;
    state.hidden = false;
  }

  /* ---------- Quantity popup ---------- */
  const sheet = $("#sheet"), sheetWrap = $("#sheetWrap"), tags = $("#volTags");
  const addBtn = $("#addBtn"), removeBtn = $("#removeBtn");
  let current = null, lastFocus = null;

  function selectedVolume() {
    const r = tags.querySelector("input:checked");
    return r ? r.value : null;
  }

  function updateAddButton() {
    const vol = selectedVolume();
    const inCart = current && cart[current.id];
    addBtn.disabled = !vol || (inCart && inCart.volume === vol);
    const total = vol ? totalFor(current, vol) : null;
    const verb = inCart ? (inCart.volume === vol ? "In cart" : "Update cart") : "Add to cart";
    $(".btn-label", addBtn).textContent = total != null ? `${verb} · ${inr(total)}` : verb;
  }

  function openSheet(id) {
    const p = products.get(id);
    if (!p) return;
    current = p;
    lastFocus = document.activeElement;

    const img = imageOf(p);
    $("#sheetImg").innerHTML = img ? `<img src="${esc(img)}" alt="" />` : "";
    $("#sheetImg").classList.toggle("noimg", !img);
    $("#sheetName").textContent = p.name;
    $("#sheetPrice").textContent = inr(p.price);
    const market = Number(p.competitorPrice);
    $("#sheetMarket").textContent = market > Number(p.price) ? inr(market) : "";

    const chosen = cart[p.id] ? cart[p.id].volume : null;
    tags.innerHTML = volumesOf(p).map((v, i) => `
      <label class="vol-tag">
        <input type="radio" name="vol" value="${esc(v)}"${v === chosen ? " checked" : ""} />
        <span>${esc(v)}</span>
      </label>`).join("");

    removeBtn.hidden = !cart[p.id];
    updateAddButton();

    sheetWrap.classList.add("open");
    sheetWrap.setAttribute("aria-hidden", "false");
    document.body.classList.add("sheet-open");
    setTimeout(() => (tags.querySelector("input:checked") || tags.querySelector("input"))?.focus(), 60);
  }

  function closeSheet() {
    if (!sheetWrap.classList.contains("open")) return;
    sheetWrap.classList.remove("open");
    sheetWrap.setAttribute("aria-hidden", "true");
    document.body.classList.remove("sheet-open");
    current = null;
    // The button that opened the popup may have been redrawn (e.g. inside the cart)
    if (lastFocus && lastFocus.isConnected && lastFocus.focus) lastFocus.focus();
    else if (cartWrap.classList.contains("open")) $("#cartClose").focus();
  }

  tags.addEventListener("change", updateAddButton);

  addBtn.addEventListener("click", () => {
    const vol = selectedVolume();
    if (!current || !vol) return;
    const updating = !!cart[current.id];
    cart[current.id] = { volume: vol, name: current.name, price: Number(current.price), addedAt: Date.now() };
    cartChanged(current.id);
    toast(`${updating ? "Updated" : "Added to cart"}: ${current.name} · ${vol}`);
    closeSheet();
  });

  removeBtn.addEventListener("click", () => {
    if (!current) return;
    const name = current.name;
    delete cart[current.id];
    cartChanged(current.id);
    toast(`Removed from cart: ${name}`);
    closeSheet();
  });

  $("#sheetClose").addEventListener("click", closeSheet);
  $("#sheetScrim").addEventListener("click", closeSheet);
  // Keep keyboard focus inside an open popup/panel
  function trapTab(e, container) {
    const f = [...container.querySelectorAll("button:not([disabled]):not([hidden]), input")].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  document.addEventListener("keydown", (e) => {
    if (sheetWrap.classList.contains("open")) {            // quantity popup is on top
      if (e.key === "Escape") closeSheet();
      if (e.key === "Tab") trapTab(e, sheet);
    } else if (cartWrap.classList.contains("open")) {
      if (e.key === "Escape") closeCart();
      if (e.key === "Tab") trapTab(e, cartDrawer);
    } else if (e.key === "Escape" && !accountMenu.hidden) {
      toggleAccount(false);
      accountBtn.focus();
    }
  });

  // Open the popup from a card (tap/click or Enter/Space)
  grid.addEventListener("click", (e) => {
    const el = e.target.closest(".product[data-id]");
    if (el) openSheet(el.dataset.id);
  });
  grid.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const el = e.target.closest(".product[data-id]");
    if (el) { e.preventDefault(); openSheet(el.dataset.id); }
  });

  /* ---------- Cart panel ----------
     "Complete order" sends the order details to C-Bazaar on WhatsApp. */
  const cartWrap = $("#cartWrap"), cartDrawer = $("#cartDrawer"), cartList = $("#cartList");
  const cartCount = $("#cartCount"), cartBtn = $("#cartBtn");
  const LAST_ORDER_KEY = "cb_last_order_" + user.phone;
  try { localStorage.removeItem("cb_checkout_" + user.phone); localStorage.removeItem("cb_orders_" + user.phone); } catch {} // leftovers from older versions

  function cartChanged(id) {
    saveCart();
    paintCartState(id);
    updateCartCount();
    if (cartWrap.classList.contains("open") && currentView === "cart") renderCart();
  }

  function updateCartCount() {
    const n = Object.keys(cart).length;
    cartCount.textContent = n;
    cartCount.hidden = n === 0;
    cartBtn.setAttribute("aria-label", `View cart, ${n} item${n === 1 ? "" : "s"}`);
    cartCount.classList.remove("bump"); void cartCount.offsetWidth; cartCount.classList.add("bump");
  }

  // Every cart line with its price, plus the order total and savings
  function cartSummary() {
    const lines = Object.entries(cart).filter(([id]) => products.has(id)).map(([id, item]) => {
      const p = products.get(id), v = item.volume;
      return { p, v, price: totalFor(p, v), market: marketTotalFor(p, v) };
    });
    let total = 0, market = 0;
    for (const l of lines) {
      if (l.price == null) continue;
      total += l.price;
      market += l.market != null && l.market > l.price ? l.market : l.price;
    }
    total = round2(total);
    return { lines, total, saving: round2(market - total) };
  }

  function renderCart() {
    const { lines, total, saving } = cartSummary();
    const foot = $("#cartFoot");
    if (!lines.length) {
      foot.hidden = true;
      cartList.innerHTML = `
        <li class="cart-empty">
          <span class="ce-ico">🛒</span>
          <p class="ce-title">Your cart is empty</p>
          <p class="muted">Tap any product and choose a quantity to add it here.</p>
          <button type="button" class="btn btn-primary btn-sm" data-act="browse">Browse deals</button>
        </li>`;
      return;
    }
    foot.hidden = false;
    cartList.innerHTML = lines.map(({ p, v, price }) => {
      const img = imageOf(p);
      return `
        <li class="ci" data-id="${esc(p.id)}">
          <div class="ci-img${img ? "" : " noimg"}">${img ? `<img src="${esc(img)}" alt="" loading="lazy" />` : ""}</div>
          <div class="ci-info">
            <p class="ci-name">${esc(p.name)}</p>
            <p class="ci-meta"><span class="ci-qty">${esc(isCount(v) ? "Qty " + v : v)}</span><span>${esc(rateText(p, v))}</span></p>
            <button type="button" class="ci-edit" data-act="edit">Change quantity</button>
          </div>
          <div class="ci-right">
            <b class="ci-price">${price == null ? "—" : inr(price)}</b>
            <button type="button" class="ci-remove" data-act="remove" aria-label="Remove ${esc(p.name)}">Remove</button>
          </div>
        </li>`;
    }).join("");
    $("#cartItems").textContent = lines.length;
    $("#cartTotal").textContent = inr(total);
    $("#cartSave").textContent = inr(saving);
    $("#cartSaveRow").hidden = !(saving > 0);
  }

  /* --- Views inside the panel: cart → order sent --- */
  const TITLES = { cart: "Your cart", done: "Order placed" };
  let currentView = "cart";
  function showView(view) {
    currentView = view;
    cartDrawer.querySelectorAll(".ck-view").forEach((s) => (s.hidden = s.dataset.view !== view));
    $("#cartTitle").textContent = TITLES[view];
    if (view === "cart") {
      renderCart();
      if (!placing) { $(".btn-label", checkoutBtn).textContent = "Complete order"; checkoutMsg.textContent = ""; }
    }
  }

  // e.g. CB-261221-K7Q2XM (date + 6 random letters/digits, no look-alikes like 0/O, 1/I)
  function newOrderId() {
    const d = new Date(), p = (n) => String(n).padStart(2, "0");
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", rnd = new Uint32Array(6);
    crypto.getRandomValues(rnd);
    const code = Array.from(rnd, (n) => chars[n % chars.length]).join("");
    return `CB-${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${code}`;
  }

  /* --- Staff: partner list for "Order for partner" --- */
  const partnerSelect = $("#partnerSelect");
  const partnersById = new Map();
  let partnersLoaded = false, partnersLoading = null;
  const PARTNER_PHONE = /^[6-9]\d{9}$/;
  function loadPartners() {
    return (partnersLoading ||= (async () => {
      try {
        const { db, fs } = await firestore();
        const snap = await fs.getDocs(fs.collection(db, "partners"));
        const list = snap.docs.map((d) => {
          const x = d.data();
          const phones = Array.isArray(x.phones) ? x.phones.map(String).filter((p) => PARTNER_PHONE.test(p)) : [];
          return { id: d.id, tradeName: String(x.tradeName || "").trim(), name: String(x.name || "").trim(), phone: phones[0], active: x.active !== false };
        }).filter((p) => p.active && p.phone)   // only active partners with a number
          .sort((a, b) => (a.tradeName || a.name).localeCompare(b.tradeName || b.name));
        partnersById.clear();
        list.forEach((p) => partnersById.set(p.id, p));
        const keep = partnerSelect.value;
        // Partner name (trade name – customer name). Two partners with the same name: last 4 digits added.
        const label = (p) => [p.tradeName, p.name].filter(Boolean).join(" - ");   // "Trade Name - Customer Name"
        const count = {};
        list.forEach((p) => { count[label(p)] = (count[label(p)] || 0) + 1; });
        partnerSelect.replaceChildren(new Option(list.length ? "Select partner…" : "No partners found", ""),
          ...list.map((p) => new Option(label(p) + (count[label(p)] > 1 ? " (…" + p.phone.slice(-4) + ")" : ""), p.id)));
        if (partnersById.has(keep)) partnerSelect.value = keep;
        partnersLoaded = true;
        return true;
      } catch (err) {
        console.error("[C-Bazaar] Could not load partners:", err);
        partnerSelect.replaceChildren(new Option("Couldn't load partners", ""));
        return false;
      } finally {
        partnersLoading = null;
      }
    })());
  }
  if (STAFF) {
    if (window.cbSelect) window.cbSelect(partnerSelect);   // themed list (cb-select.js)
    partnerSelect.addEventListener("change", () => { $("#partnerPick").classList.remove("need"); checkoutMsg.textContent = ""; });
    partnerSelect.addEventListener("focus", () => { if (!partnersLoaded) loadPartners(); });
    loadPartners();
  }

  /* --- Complete order → WhatsApp --- */
  function orderMessage(o) {
    const when = new Date(o.at).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
    const out = [
      STAFF ? "*Order confirmation – C-Bazaar*" : "*New order – C-Bazaar*",   // staff: sent to the customer
      `Order ID: ${o.id}`,
      `Date: ${when}`,
      `Partner: ${o.partner.tradeName || "+91 " + o.partner.phone.replace(/(\d{5})(\d{5})/, "$1 $2")}`,
      ...(STAFF ? [`Placed by: ${o.placedByName || "C-Bazaar team"} (C-Bazaar)`] : []),
      "",
      "*Items*",
    ];
    o.items.forEach((it, i) => {
      out.push(`${i + 1}. ${it.name}`);
      out.push(`    ${isCount(it.volume) ? "Qty " + it.volume : it.volume}  (${it.rate})  = ${it.price == null ? "price to confirm" : inr(it.price)}`);
    });
    out.push("", `Items: ${o.items.length}`, `*Total: ${inr(o.total)}*`, "", `Track your order: ${TRACK_URL.replace(/^https:\/\//, "")}`); // shown without https:// (shorter; WhatsApp still makes it a link)
    return out.join("\n");
  }

  const checkoutBtn = $("#checkoutBtn"), checkoutMsg = $("#checkoutMsg");
  let pendingOrder = null; // kept between retries so a retry re-saves the same order (no duplicates)
  let placing = false;

  function setPlacing(on) {
    placing = on;
    checkoutBtn.disabled = on;
    checkoutBtn.classList.toggle("loading", on);
    cartDrawer.classList.toggle("placing", on);
    $(".btn-label", checkoutBtn).textContent = on ? "Placing order…" : "Complete order";
  }

  /* ---------- WhatsApp Business for staff / admin ----------
     Android  → opens the WhatsApp Business app (com.whatsapp.w4b); if it isn't installed,
                Android shows its Play Store page (regular WhatsApp is never used).
     iPhone   → whatsapp:// – iOS has no link that picks WhatsApp Business, so iOS chooses
                (on staff iPhones keep only WhatsApp Business installed).
     Computer → wa.me (WhatsApp Web / desktop app). */
  const UA = navigator.userAgent || "";
  const IS_ANDROID = /Android/i.test(UA);
  const IS_IOS = /iPhone|iPad|iPod/i.test(UA) || (/Macintosh/.test(UA) && navigator.maxTouchPoints > 1);
  function businessLink(phone, text) {
    const q = `phone=${phone}&text=${encodeURIComponent(text)}`;
    if (IS_ANDROID) return `intent://send?${q}#Intent;scheme=whatsapp;package=com.whatsapp.w4b;end`;
    if (IS_IOS) return `whatsapp://send?${q}`;
    return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
  }
  const isWebLink = (url) => /^https:/.test(url);

  // Open WhatsApp in a new tab/app. Returns false if the browser blocked it.
  function openWhatsApp(url) {
    if (!isWebLink(url)) { location.href = url; return true; }   // staff: the WhatsApp Business app opens over the page
    const w = window.open(url, "_blank");
    if (!w) return false;
    try { w.opener = null; } catch {}
    return true;
  }

  async function completeOrder() {
    if (placing) return;
    // Showing the saved list? Get the latest prices first, so the order is never placed at old prices
    if (!fresh) {
      setPlacing(true);
      $(".btn-label", checkoutBtn).textContent = "Checking latest prices…";
      const ok = await load();
      setPlacing(false);
      if (!ok) {
        $(".btn-label", checkoutBtn).textContent = "Try again";
        checkoutMsg.textContent = "Couldn't get the latest prices. Please check your internet connection and try again.";
        return;
      }
      if (cartWrap.classList.contains("open") && currentView === "cart") renderCart();
    }
    const s = cartSummary();
    if (!s.lines.length) return;
    checkoutMsg.textContent = "";
    let forPartner = null;
    if (STAFF) {
      if (!partnersLoaded && !(await loadPartners())) {
        checkoutMsg.textContent = "Couldn't load the partner list. Please check your internet connection and try again.";
        return;
      }
      forPartner = partnersById.get(partnerSelect.value) || null;
      if (!forPartner) {
        $("#partnerPick").classList.add("need");
        checkoutMsg.textContent = "Please select the partner this order is for.";
        partnerSelect.focus();
        return;
      }
    }

    const items = s.lines.map((l) => ({ sku: l.p.id, name: l.p.name, volume: l.v, rate: rateText(l.p, l.v), price: l.price }));
    const sig = JSON.stringify([items, s.total, forPartner && forPartner.id]);
    if (!pendingOrder || pendingOrder.sig !== sig || Date.now() - pendingOrder.at > 30 * 60 * 1000) {
      pendingOrder = { id: newOrderId(), at: Date.now(), sig, items, total: s.total, partner: forPartner };
    }
    const order = pendingOrder;

    // 1) Save the order in Firestore
    setPlacing(true);
    try {
      await saveOrder(order);
    } catch (err) {
      console.error("[C-Bazaar] Could not save order:", err);
      setPlacing(false);
      $(".btn-label", checkoutBtn).textContent = "Try again";
      checkoutMsg.textContent = err instanceof SetupError
        ? err.message
        : err && err.code === "permission-denied"
          ? "Orders can't be saved right now. Please call or WhatsApp C-Bazaar to place your order."
          : "Couldn't place the order. Please check your internet connection and try again.";
      return;
    }
    pendingOrder = null;
    setPlacing(false);

    // 2) Send it on WhatsApp
    // Partner ordering → to C-Bazaar (as before). Staff / admin ordering for a customer →
    // to the CUSTOMER's number, from WhatsApp Business.
    const url = STAFF ? businessLink("91" + order.partner.phone, orderMessage(order))
      : `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(orderMessage(order))}`;
    const opened = openWhatsApp(url);

    // 3) Empty the cart and show the confirmation
    try { localStorage.setItem(LAST_ORDER_KEY, JSON.stringify({ id: order.id, at: order.at, url })); } catch {}
    const ids = Object.keys(cart);
    cart = {};
    saveCart();
    ids.forEach(paintCartState);
    updateCartCount();

    $("#doneOrderId").textContent = order.id;
    $("#doneTitle").textContent = STAFF ? "Order placed for " + (order.partner.tradeName || order.partner.name || "partner") : "Your order is placed";
    if (STAFF) { partnerSelect.value = ""; }  // next order: choose again
    $("#doneText").innerHTML = opened
      ? (STAFF ? "WhatsApp Business has opened with the order details for the customer. Tap <b>Send</b> in WhatsApp."
               : "WhatsApp has opened with your order details. Tap <b>Send</b> in WhatsApp.")
      : (STAFF ? "Now tap the button below and press <b>Send</b> to send the order to the customer."
               : "Now tap the button below and press <b>Send</b> in WhatsApp.");
    const wa = $("#waAgain");
    wa.href = url;
    if (isWebLink(url)) { wa.target = "_blank"; wa.rel = "noopener"; } else { wa.removeAttribute("target"); wa.removeAttribute("rel"); }
    wa.textContent = STAFF ? (opened ? "Open WhatsApp again" : "Send to customer on WhatsApp") : opened ? "Open WhatsApp again" : "Send on WhatsApp";
    showView("done");
  }

  checkoutBtn.addEventListener("click", completeOrder);
  $("#doneBack").addEventListener("click", () => closeCart());

  /* --- Open / close the panel --- */
  let cartLastFocus = null;
  function openCart() {
    toggleAccount(false);
    cartLastFocus = document.activeElement;
    showView("cart");
    cartWrap.classList.add("open");
    cartWrap.setAttribute("aria-hidden", "false");
    document.body.classList.add("cart-open");
    setTimeout(() => $("#cartClose").focus(), 60);
  }
  function closeCart() {
    if (!cartWrap.classList.contains("open")) return;
    cartWrap.classList.remove("open");
    cartWrap.setAttribute("aria-hidden", "true");
    document.body.classList.remove("cart-open");
    (cartLastFocus && cartLastFocus.isConnected ? cartLastFocus : cartBtn).focus();
  }

  cartBtn.addEventListener("click", openCart);
  $("#cartClose").addEventListener("click", closeCart);
  $("#cartScrim").addEventListener("click", closeCart);
  cartList.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    if (b.dataset.act === "browse") return closeCart();
    const id = b.closest(".ci")?.dataset.id;
    if (!id) return;
    if (b.dataset.act === "edit") openSheet(id);
    if (b.dataset.act === "remove") {
      const name = products.get(id)?.name || "item";
      delete cart[id];
      cartChanged(id);
      toast(`Removed from cart: ${name}`);
    }
  });

  /* ---------- Toast ---------- */
  const toastEl = $("#toast"); let toastT;
  function toast(text) {
    toastEl.textContent = text;
    toastEl.classList.add("show");
    clearTimeout(toastT);
    toastT = setTimeout(() => toastEl.classList.remove("show"), 2400);
  }

  /* ---------- Load ---------- */
  let fresh = false;      // true once the latest list from Firestore is on screen
  let shownJSON = "";     // what's on screen, so an unchanged list isn't redrawn
  let loadingNow = null;

  function show(list) {
    const json = JSON.stringify(list);
    if (json === shownJSON) return;
    shownJSON = json;
    render(list);
    if (cartWrap.classList.contains("open") && currentView === "cart") renderCart();
  }

  // A live change from Firestore: redraw, and say so if it touches the cart
  function liveUpdate(list) {
    const before = new Map([...products].map(([id, p]) => [id, p]));
    const inCart = Object.keys(cart);
    show(list);
    saveProducts(list);
    const gone = inCart.filter((id) => before.has(id) && !products.has(id)).map((id) => before.get(id).name);
    const priced = inCart.filter((id) => before.has(id) && products.has(id) && Number(before.get(id).price) !== Number(products.get(id).price));
    if (gone.length) toast(`No longer available, removed from your cart: ${gone.join(", ")}`);
    else if (priced.length) toast("Prices updated for items in your cart");
    // quantity popup open: product gone → close it; otherwise use the new price
    if (current && !products.has(current.id)) closeSheet();
    else if (current) { current = products.get(current.id); updateAddButton(); }
  }

  // Returns true when the latest products are on screen
  function load() {
    return (loadingNow ||= (async () => {
      const showingSaved = !!shownJSON;
      if (!showingSaved) { state.hidden = true; showSkeletons(); }
      let timer;
      try {
        // Don't leave partners staring at loading cards on a weak network
        const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out loading products")), LOAD_TIMEOUT_MS); });
        const list = await Promise.race([fetchProducts(liveUpdate), timeout]);
        fresh = true;
        show(list);
        saveProducts(list);
        return true;
      } catch (err) {
        console.error("[C-Bazaar] Could not load products:", err);
        if (showingSaved) {           // keep the saved list on screen
          if (err instanceof SetupError) showState("🔌", "Products are not connected yet", err.message);
          else toast("Couldn't refresh prices. Showing the last saved list.");
          return false;
        }
        grid.innerHTML = "";
        grid.setAttribute("aria-busy", "false");
        if (err instanceof SetupError) showState("🔌", "Products are not connected yet", err.message);
        else showState("📶", "Couldn't load products", "Please check your internet connection and try again.", true);
        return false;
      } finally {
        clearTimeout(timer);
        loadingNow = null;
      }
    })());
  }

  /* ---------- Partners: pending bills alert (admin Settings → settings/app) ---------- */
  // Pending = "payment pending" bills + the unpaid part of "partial payment" bills (as on the
  // Activity page). Above the admin's limit → popup once each time Daily Deals opens.
  // Then, if that popup didn't show: the popup ad (settings/app.ad) – one at a time.
  async function partnerPopups() {
    let settings = {};
    try {
      const { db, fs } = await firestore();
      const set = await fs.getDoc(fs.doc(db, "settings", "app"));
      settings = set.exists() ? set.data() || {} : {};
    } catch (err) {
      console.warn("[C-Bazaar] Settings not read:", err && (err.code || err.message));
      return;
    }
    if (await checkPendingBills(settings.pendingAlert || {})) return;   // never two popups at once
    showAd(settings.ad);
  }
  async function checkPendingBills(pa) {
    try {
      const fb = await firestore();
      const { db, fs, partner } = fb;
      if (!partner || !partner.id) return false;
      if (pa.enabled !== true || typeof pa.threshold !== "number") return false;
      const snap = await fs.getDocs(fs.query(fs.collection(db, "orders"), fs.where("partnerId", "==", partner.id), fs.limit(500)));
      let due = 0;
      snap.docs.forEach((d) => {
        const o = d.data(), st = String(o.status || "").trim().toLowerCase().replace(/\s+/g, " "), bill = Number(o.billTotal) || 0;
        if (st === "payment pending") due += bill;
        else if (st === "partial payment") due += Math.max(0, bill - (typeof o.paidAmount === "number" ? o.paidAmount : 0));
      });
      due = Math.round(due * 100) / 100;
      if (due > pa.threshold) { showDue(due); return true; }
    } catch (err) {
      console.warn("[C-Bazaar] Pending bills check skipped:", err && (err.code || err.message));
    }
    return false;
  }
  // ---- popup ad ----
  const AD_TYPES = { launch: "🆕 New launch", drop: "🔻 Price drop", update: "🔄 Price update", offer: "🎁 Offer" };
  const tms = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : typeof t === "number" ? t : 0);
  function adDue(ad, now = Date.now()) {
    if (!ad || !ad.id || now < tms(ad.startAt) || now > tms(ad.endAt)) return false;
    if (ad.sku && !products.has(String(ad.sku))) return false;            // product hidden / gone
    let seen = 0;
    try { seen = Number(localStorage.getItem("cb_ad_" + ad.id)) || 0; } catch {}
    if (!seen || ad.frequency === "visit") return true;
    if (ad.frequency === "daily") return new Date(seen).toDateString() !== new Date(now).toDateString();
    return false;                                                         // "once": already seen
  }
  function showAd(ad) {
    if (!adDue(ad)) return;
    const p = ad.sku ? products.get(String(ad.sku)) : null;
    const img = ad.imageUrl || (p ? imageOf(p) : "");
    const wrap = $("#adWrap");
    $("#adImg").hidden = !img; if (img) $("#adImg").src = img;
    $("#adBadge").textContent = AD_TYPES[ad.type] || "";
    $("#adBadge").className = "adc-badge adc-" + (AD_TYPES[ad.type] ? ad.type : "offer");
    $("#adTitle").textContent = ad.title || "";
    $("#adText").textContent = ad.message || ""; $("#adText").hidden = !ad.message;
    const price = $("#adPrice");
    price.hidden = !p;
    if (p) price.innerHTML = `<b>${esc(inr(p.price))}</b>${ad.type === "drop" && Number(ad.oldPrice) > Number(p.price) ? `<s>${esc(inr(ad.oldPrice))}</s>` : ""}`;
    $("#adView").hidden = !p;
    try { localStorage.setItem("cb_ad_" + ad.id, String(Date.now())); } catch {}
    wrap.hidden = false; document.body.classList.add("sheet-open");
    const close = () => { wrap.hidden = true; document.body.classList.remove("sheet-open"); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    wrap.querySelectorAll("[data-adclose]").forEach((b) => (b.onclick = close));
    $("#adView").onclick = () => { close(); openSheet(String(ad.sku)); };
    document.addEventListener("keydown", onKey);
    setTimeout(() => ($("#adView").hidden ? $("#adClose") : $("#adView")).focus(), 50);
  }
  function showDue(amount) {
    const wrap = $("#dueWrap");
    $("#dueText").textContent = `Your total ${inr(amount)} worth of bills are pending. Please contact C-Bazaar to clear them.`;
    wrap.hidden = false; document.body.classList.add("sheet-open");
    const ok = $("#dueOk");
    const close = () => { wrap.hidden = true; document.body.classList.remove("sheet-open"); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    ok.onclick = close;
    document.addEventListener("keydown", onKey);
    setTimeout(() => ok.focus(), 50);
  }

  $("#retryBtn").addEventListener("click", () => load());
  updateCartCount();
  const saved = savedProducts();
  if (saved) show(saved);   // instant: last list on this device
  const firstLoad = load();  // then the latest from Firestore
  if (!STAFF) firstLoad.then(() => partnerPopups());
})();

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
  $("#partnerPhone").textContent = prettyPhone;
  $("#menuPhone").textContent = "+91 " + prettyPhone;

  /* ---------- Account menu (phone number → Log out) ---------- */
  const accountBtn = $("#accountBtn"), accountMenu = $("#accountMenu");
  function toggleAccount(open = accountMenu.hidden) {
    accountMenu.hidden = !open;
    accountBtn.setAttribute("aria-expanded", String(open));
  }
  accountBtn.addEventListener("click", (e) => { e.stopPropagation(); toggleAccount(); });
  document.addEventListener("click", (e) => { if (!accountMenu.hidden && !e.target.closest("#account")) toggleAccount(false); });
  $("#logoutBtn").addEventListener("click", async () => {
    try { const fb = await window.cbFirebase(); await fb.authMod.signOut(fb.auth); } catch {}
    try { localStorage.removeItem("cb_user"); } catch {}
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
    // Must be logged in with this number AND be in the partners collection (see firebase-init.js)
    return window.cbRequirePartner(user.phone).then((fb) => fb || leave(), (e) => { throw e && e.setup ? new SetupError(e.message) : e; });
  }

  async function fetchProducts() {
    const { db, fs } = await firestore();
    const snap = await fs.getDocs(fs.collection(db, COLLECTION));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  // Saves an order to the "orders" collection (document ID = order ID).
  // Re-saving the same order is safe: it writes the identical document again.
  let partnerInfo = null; // { id, tradeName } from the partners collection (set when an order is saved)
  async function saveOrder(o) {
    const { db, fs, partner } = await firestore();
    partnerInfo = partner;
    const data = {
      orderId: o.id,
      partnerId: partner.id,       // partner's UID in the partners collection
      partnerPhone: user.phone,
      items: o.items,
      itemCount: o.items.length,
      billTotal: o.total,          // bill total in ₹
      status: "order placed",
      source: "website",
      createdAt: fs.Timestamp.fromMillis(o.at),
    };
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

  /* --- Complete order → WhatsApp --- */
  function orderMessage(o) {
    const when = new Date(o.at).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
    const out = [
      "*New order – C-Bazaar*",
      `Order ID: ${o.id}`,
      `Date: ${when}`,
      `Partner: ${partnerInfo && partnerInfo.tradeName ? partnerInfo.tradeName + " · " : ""}+91 ${prettyPhone}`,
      "",
      "*Items*",
    ];
    o.items.forEach((it, i) => {
      out.push(`${i + 1}. ${it.name}`);
      out.push(`    ${isCount(it.volume) ? "Qty " + it.volume : it.volume}  (${it.rate})  = ${it.price == null ? "price to confirm" : inr(it.price)}`);
    });
    out.push("", `Items: ${o.items.length}`, "Delivery: FREE", `*Total: ${inr(o.total)}*`);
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

  // Open WhatsApp in a new tab/app. Returns false if the browser blocked it.
  function openWhatsApp(url) {
    const w = window.open(url, "_blank");
    if (!w) return false;
    try { w.opener = null; } catch {}
    return true;
  }

  async function completeOrder() {
    if (placing) return;
    const s = cartSummary();
    if (!s.lines.length) return;
    checkoutMsg.textContent = "";

    const items = s.lines.map((l) => ({ sku: l.p.id, name: l.p.name, volume: l.v, rate: rateText(l.p, l.v), price: l.price }));
    const sig = JSON.stringify([items, s.total]);
    if (!pendingOrder || pendingOrder.sig !== sig || Date.now() - pendingOrder.at > 30 * 60 * 1000) {
      pendingOrder = { id: newOrderId(), at: Date.now(), sig, items, total: s.total };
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
    const url = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(orderMessage(order))}`;
    const opened = openWhatsApp(url);

    // 3) Empty the cart and show the confirmation
    try { localStorage.setItem(LAST_ORDER_KEY, JSON.stringify({ id: order.id, at: order.at, url })); } catch {}
    const ids = Object.keys(cart);
    cart = {};
    saveCart();
    ids.forEach(paintCartState);
    updateCartCount();

    $("#doneOrderId").textContent = order.id;
    $("#doneText").innerHTML = opened
      ? "WhatsApp has opened with your order details. Tap <b>Send</b> in WhatsApp."
      : "Now tap the button below and press <b>Send</b> in WhatsApp.";
    const wa = $("#waAgain");
    wa.href = url;
    wa.textContent = opened ? "Open WhatsApp again" : "Send on WhatsApp";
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
  async function load() {
    state.hidden = true;
    showSkeletons();
    let timer;
    try {
      // Don't leave partners staring at loading cards on a weak network
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Timed out loading products")), LOAD_TIMEOUT_MS); });
      const list = await Promise.race([fetchProducts(), timeout]);
      clearTimeout(timer);
      render(list);
    } catch (err) {
      clearTimeout(timer);
      console.error("[C-Bazaar] Could not load products:", err);
      grid.innerHTML = "";
      grid.setAttribute("aria-busy", "false");
      if (err instanceof SetupError) showState("🔌", "Products are not connected yet", err.message);
      else showState("📶", "Couldn't load products", "Please check your internet connection and try again.", true);
    }
  }

  $("#retryBtn").addEventListener("click", load);
  updateCartCount();
  load();
})();

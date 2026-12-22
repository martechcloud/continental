/* =========================================================
   C-Bazaar – Landing page
   ========================================================= */
(() => {
  "use strict";

  /* ---------- CONFIG ----------
     PURCHASE_URL: the order page partners go to after logging in.
     Login = 6-digit SMS code (Firebase), then the number must be in the "partners" collection. */
  const PURCHASE_URL = "order.html";
  const SMS_RESEND_SECONDS = 30;

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const store = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
    del: (k) => { try { localStorage.removeItem(k); } catch {} },
  };

  /* ================= TOAST ================= */
  const toastEl = $("#toast"); let toastT;
  function toast(text) {
    toastEl.textContent = text;
    toastEl.classList.add("show");
    clearTimeout(toastT);
    toastT = setTimeout(() => toastEl.classList.remove("show"), 2800);
  }

  /* ================= PHONE LOGIN (banner) =================
     1. Anyone enters a number → Firebase sends a 6-digit code by SMS.
     2. Code verified → we look the number up in the "partners" collection.
        Partner → order page. Not a partner → logged out again and shown
        "You're not a C-Bazaar partner" with Call / WhatsApp.
     3. Firebase remembers a partner's login on this device. */
  const entry = $("#entry"), form = $("#loginForm"), done = $("#entryDone");
  const phone = $("#phone"), field = $("#phoneField"), msg = $("#phoneMsg"), btn = $("#loginBtn");
  const otpForm = $("#otpForm"), otp = $("#otp"), otpField = $("#otpField"), otpMsg = $("#otpMsg"), otpBtn = $("#otpBtn");
  const resendBtn = $("#resendBtn"), resendTimer = $("#resendTimer"), notPartner = $("#notPartner");
  const headerCta = $("#headerCta");
  const VALID = /^[6-9]\d{9}$/;

  /* ---- Digit boxes ----
     One box per digit. The typed number is kept in the hidden #phone / #otp
     field, so the rest of the login code works the same. Supports typing,
     Backspace, arrow keys, paste ("+91 98765 43210" too) and SMS autofill. */
  function digitBoxes(group, hidden, n, label, autocomplete) {
    let value = "";
    const boxes = Array.from({ length: n }, (_, i) => {
      const b = document.createElement("input");
      b.type = "text";
      b.className = "dg";
      b.inputMode = "numeric";
      b.pattern = "[0-9]*";
      b.autocomplete = i === 0 ? autocomplete : "off";
      b.setAttribute("aria-label", `${label} digit ${i + 1} of ${n}`);
      group.appendChild(b);
      return b;
    });
    const at = (i) => boxes[Math.max(0, Math.min(i, n - 1))];
    function paint() {
      boxes.forEach((b, i) => { b.value = value[i] || ""; b.classList.toggle("filled", !!value[i]); });
    }
    function changed(focusIdx) {
      paint();
      if (focusIdx != null) at(focusIdx).focus();
      hidden.value = value;
      hidden.dispatchEvent(new Event("input"));
    }
    boxes.forEach((b, i) => {
      b.addEventListener("focus", () => {
        if (i > value.length) return at(value.length).focus(); // fill from the left
        b.select();
      });
      b.addEventListener("input", (e) => {
        let typed = e.inputType === "insertText" && /^\d$/.test(e.data || "") ? e.data : b.value.replace(/\D/g, "");
        if (!typed) { value = value.slice(0, i) + value.slice(i + 1); return changed(i); }
        if (typed.length > 1) {                       // paste / SMS autofill
          if (typed.length > n - i) typed = typed.slice(-(n - i)); // drops a leading 91 / 0
          value = (value.slice(0, i) + typed).slice(0, n);
          return changed(Math.min(value.length, n - 1));
        }
        value = (value.slice(0, i) + typed + value.slice(i + 1)).slice(0, n);
        changed(i + 1);
      });
      b.addEventListener("keydown", (e) => {
        if (e.key === "Backspace" && !value[i] && i > 0) {
          e.preventDefault();
          value = value.slice(0, i - 1) + value.slice(i);
          changed(i - 1);
        } else if (e.key === "ArrowLeft" && i > 0) { e.preventDefault(); at(i - 1).focus(); }
        else if (e.key === "ArrowRight" && i < value.length) { e.preventDefault(); at(i + 1).focus(); }
      });
    });
    return {
      set(v) { value = String(v || "").replace(/\D/g, "").slice(0, n); paint(); hidden.value = value; },
      focus(opts) { at(value.length).focus(opts); },
    };
  }
  const phoneBoxes = digitBoxes(field, phone, 10, "Mobile number", "tel-national");
  const otpBoxes = digitBoxes(otpField, otp, 6, "Code", "one-time-code");
  const pretty = (p) => "+91 " + p.replace(/(\d{5})(\d{5})/, "$1 $2");

  let confirmation = null;   // Firebase "code sent" handle
  let sentTo = "";           // 10-digit number the code was sent to
  let verifier = null;       // invisible reCAPTCHA (Firebase needs it before sending an SMS)
  let resendT = null;

  function setBusy(button, busy, label) {
    button.classList.toggle("loading", busy);
    button.disabled = busy;
    if (label) $(".btn-label", button).textContent = label;
  }

  // Plain-language messages for Firebase errors (details go to the console for you)
  function errorText(e) {
    const code = (e && e.code) || "";
    console.error("[C-Bazaar] Login error:", code, e);
    switch (code) {
      case "auth/invalid-verification-code": return "That code isn't correct. Please check the SMS and try again.";
      case "auth/code-expired": return "This code has expired. Tap Resend code to get a new one.";
      case "auth/too-many-requests": return "Too many attempts. Please wait a few minutes and try again.";
      case "auth/quota-exceeded": return "We can't send codes right now. Please call or WhatsApp C-Bazaar.";
      case "auth/invalid-phone-number": return "Please enter a valid 10-digit mobile number.";
      case "auth/user-disabled": return "This number has been blocked. Please contact C-Bazaar.";
      case "auth/network-request-failed": case "unavailable": return "No internet connection. Please check and try again.";
      case "auth/operation-not-allowed": case "auth/captcha-check-failed": case "auth/invalid-app-credential":
      case "auth/unauthorized-domain": case "auth/argument-error": case "permission-denied":
        return "Login isn't available right now. Please try again later or contact C-Bazaar.";
      default:
        if (e && e.setup) return e.message;
        return "Something went wrong. Please try again.";
    }
  }

  phone.addEventListener("input", () => {
    const ok = VALID.test(phone.value);
    btn.disabled = !ok;
    field.classList.toggle("ok", ok);
    field.classList.remove("error");
    notPartner.hidden = true;
    msg.textContent = phone.value.length === 10 && !ok ? "Indian mobile numbers start with 6, 7, 8 or 9." : "";
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const num = phone.value;
    if (!VALID.test(num)) return fail("Please enter a valid 10-digit mobile number.");
    if (location.protocol === "file:") return fail("Login works only on the website address, not on a file opened from your computer.");
    notPartner.hidden = true;
    msg.textContent = "";
    setBusy(btn, true, "Sending code…");
    try {
      await sendCode(num);
      showOtpStep(num);
    } catch (err) {
      setBusy(btn, false, "Enter");
      fail(errorText(err));
    }
  });

  function showNotPartner() {
    field.classList.remove("ok");
    notPartner.hidden = false;
  }

  function resetVerifier() {
    try { if (verifier) verifier.clear(); } catch {}
    verifier = null;
    const box = document.createElement("div");
    box.id = "recaptcha";
    $("#recaptcha").replaceWith(box);
  }

  async function sendCode(num) {
    const { auth, authMod } = await window.cbFirebase();
    resetVerifier(); // a fresh check for every SMS (also for Resend)
    verifier = new authMod.RecaptchaVerifier(auth, "recaptcha", { size: "invisible" });
    try {
      confirmation = await authMod.signInWithPhoneNumber(auth, "+91" + num, verifier);
      sentTo = num;
    } catch (err) {
      resetVerifier();
      throw err;
    }
  }

  function showOtpStep(num) {
    setBusy(btn, false, "Enter");
    form.hidden = true;
    otpForm.hidden = false;
    $("#otpSentTo").textContent = pretty(num);
    otpBoxes.set("");
    otpBtn.disabled = true;
    otpField.classList.remove("ok", "error");
    otpMsg.className = "msg";
    otpMsg.textContent = "";
    startResendTimer();
    otpBoxes.focus();
  }

  function startResendTimer() {
    clearInterval(resendT);
    let left = SMS_RESEND_SECONDS;
    resendBtn.disabled = true;
    resendTimer.textContent = `in ${left}s`;
    resendT = setInterval(() => {
      left--;
      if (left > 0) { resendTimer.textContent = `in ${left}s`; return; }
      clearInterval(resendT);
      resendTimer.textContent = "";
      resendBtn.disabled = false;
    }, 1000);
  }

  otp.addEventListener("input", () => {
    const ok = otp.value.length === 6;
    otpBtn.disabled = !ok;
    otpField.classList.toggle("ok", ok);
    otpField.classList.remove("error");
    otpMsg.textContent = "";
    if (ok && !otpBtn.classList.contains("loading")) otpForm.requestSubmit ? otpForm.requestSubmit() : otpBtn.click(); // auto-verify when 6 digits are in
  });

  otpForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (otpBtn.classList.contains("loading")) return;
    const code = otp.value;
    if (!/^\d{6}$/.test(code) || !confirmation) return;
    setBusy(otpBtn, true, "Verifying…");
    try {
      const fb = await window.cbFirebase();
      // Already verified (e.g. the partner check below failed on a weak network)? Don't re-use the code.
      let u = fb.auth.currentUser;
      if (!u || u.phoneNumber !== "+91" + sentTo) u = (await confirmation.confirm(code)).user;
      const num = String(u.phoneNumber || "").replace(/^\+91/, "");

      // Logged in → is this number in the partners collection?
      $(".btn-label", otpBtn).textContent = "Checking partner…";
      const partner = await window.cbFindPartner(fb);
      if (!partner) {
        await fb.authMod.signOut(fb.auth);
        store.del("cb_user");
        backToPhone();
        showNotPartner();
        return;
      }
      store.set("cb_user", { phone: num, partnerId: partner.id, tradeName: partner.tradeName, at: Date.now() });
      clearInterval(resendT);
      $(".btn-label", otpBtn).textContent = "Logged in ✓";
      window.location.href = PURCHASE_URL;
    } catch (err) {
      setBusy(otpBtn, false, "Verify");
      otpBtn.disabled = otp.value.length !== 6;
      otpField.classList.remove("ok");
      otpField.classList.add("error");
      otpMsg.className = "msg";
      otpMsg.textContent = errorText(err);
      // Wrong / expired code: clear the boxes. Other errors (e.g. no internet): keep it, tap Verify again.
      if (err && /invalid-verification-code|code-expired/.test(err.code || "")) { otpBoxes.set(""); otpBtn.disabled = true; }
      otpBoxes.focus();
    }
  });

  resendBtn.addEventListener("click", async () => {
    if (!sentTo) return;
    resendBtn.disabled = true;
    otpMsg.className = "msg info";
    otpMsg.textContent = "Sending a new code…";
    try {
      await sendCode(sentTo);
      otpMsg.textContent = "A new code has been sent.";
      otpBoxes.set("");
      otpBtn.disabled = true;
      otpField.classList.remove("ok", "error");
      startResendTimer();
      otpBoxes.focus();
    } catch (err) {
      otpMsg.className = "msg";
      otpMsg.textContent = errorText(err);
      resendBtn.disabled = false;
    }
  });

  function backToPhone() {
    clearInterval(resendT);
    confirmation = null;
    sentTo = "";
    resetVerifier();
    otpForm.hidden = true;
    done.hidden = true;
    form.hidden = false;
    setBusy(btn, false, "Enter");
    btn.disabled = !VALID.test(phone.value);
    msg.textContent = "";
    notPartner.hidden = true;
    phoneBoxes.focus();
  }
  $("#otpChange").addEventListener("click", backToPhone);

  function fail(text) {
    field.classList.remove("ok");
    field.classList.add("error");
    msg.textContent = text;
    phoneBoxes.focus();
  }

  function showWelcome(num) {
    form.hidden = true;
    otpForm.hidden = true;
    done.hidden = false;
    $("#donePhone").textContent = pretty(num);
    headerCta.textContent = "✓ " + pretty(num).slice(4);
  }

  // "Use a different number": log out of Firebase on this device
  $("#changeNumber").addEventListener("click", async () => {
    store.del("cb_user");
    try { const { auth, authMod } = await window.cbFirebase(); await authMod.signOut(auth); } catch {}
    form.reset();
    phoneBoxes.set("");
    field.classList.remove("ok", "error");
    headerCta.textContent = "Partner Login";
    backToPhone();
  });

  // Any "go to login" link: scroll to the banner, highlight the box, focus the input
  function goToEntry(e) {
    e.preventDefault();
    nav.classList.remove("open");
    burger.setAttribute("aria-expanded", "false");
    $("#home").scrollIntoView({ behavior: "smooth" });
    setTimeout(() => {
      entry.classList.remove("pulse"); void entry.offsetWidth; entry.classList.add("pulse");
      if (!form.hidden) phoneBoxes.focus({ preventScroll: true });
    }, 450);
  }

  /* ================= NAV ================= */
  const burger = $("#burger"), nav = $("#nav"), topbar = $("#topbar");
  burger.addEventListener("click", () => {
    const open = nav.classList.toggle("open");
    burger.setAttribute("aria-expanded", open);
  });
  $$("#nav a").forEach((a) => a.addEventListener("click", () => {
    nav.classList.remove("open");
    burger.setAttribute("aria-expanded", "false");
  }));
  headerCta.addEventListener("click", goToEntry);
  $$(".js-to-entry").forEach((a) => a.addEventListener("click", goToEntry));
  window.addEventListener("scroll", () => topbar.classList.toggle("scrolled", scrollY > 8), { passive: true });

  const navObs = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (en.isIntersecting) $$("#nav a").forEach((a) => a.classList.toggle("active", a.getAttribute("href") === "#" + en.target.id));
    });
  }, { rootMargin: "-45% 0px -50% 0px" });
  $$("main section[id]").forEach((s) => navObs.observe(s));

  /* ================= TICKER ================= */
  const promises = [
    "<b>Guaranteed Low Prices</b> — only at Continental Bazaar",
    "🚚 <b>Free Delivery</b> to every partner",
    "⚡ <b>Daily Deals</b> on raw groceries",
    "🤝 <b>80%</b> of tie-up partners buy only from us",
    "🍚 Rice · Sauces · Cornflour · Oil",
    "🏪 For Chinese carts, stalls &amp; hotels",
  ];
  const tickHTML = promises.map((t) => `<span class="tick">${t}</span>`).join("");
  $("#tickerTrack").innerHTML = tickHTML + tickHTML;

  /* ================= COUNTERS ================= */
  function startCounters() {
    $$("[data-count]").forEach((el) => {
      const target = +el.dataset.count, pre = el.dataset.prefix || "", suf = el.dataset.suffix || "";
      const t0 = performance.now(), dur = 1600;
      const step = (t) => {
        const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
        el.textContent = pre + Math.round(target * e) + suf;
        if (k < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }

  /* ================= SCROLL REVEAL ================= */
  const revObs = new IntersectionObserver((entries) => {
    entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add("in"); revObs.unobserve(en.target); } });
  }, { threshold: 0.12 });
  $$(".reveal").forEach((el, i) => { el.style.transitionDelay = (i % 4) * 80 + "ms"; revObs.observe(el); });

  /* ================= TILT + GLOW ================= */
  if (matchMedia("(hover: hover) and (pointer: fine)").matches) $$(".tilt").forEach((card) => {
    card.addEventListener("pointermove", (e) => {
      const r = card.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      card.style.transform = `perspective(700px) rotateX(${(0.5 - y) * 10}deg) rotateY(${(x - 0.5) * 12}deg) translateY(-4px)`;
      card.style.setProperty("--mx", x * 100 + "%");
      card.style.setProperty("--my", y * 100 + "%");
    });
    card.addEventListener("pointerleave", () => { card.style.transform = ""; });
  });

  /* ================= PARTICLES ================= */
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cvs = $("#particles"), ctx = cvs.getContext("2d");
  let W, H, pts = [];
  function sizeCanvas() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    cvs.width = W * dpr; cvs.height = H * dpr;
    cvs.style.width = W + "px"; cvs.style.height = H + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = Math.round(Math.min(70, (W * H) / 22000));
    const cols = ["56,163,74", "141,198,63", "251,204,6"];
    pts = Array.from({ length: n }, () => ({
      x: Math.random() * W, y: Math.random() * H,
      vx: (Math.random() - 0.5) * 0.35, vy: (Math.random() - 0.5) * 0.35,
      r: Math.random() * 2 + 1, c: cols[(Math.random() * 3) | 0],
    }));
  }
  function draw() {
    ctx.clearRect(0, 0, W, H);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      p.x += p.vx; p.y += p.vy;
      if (p.x < 0 || p.x > W) p.vx *= -1;
      if (p.y < 0 || p.y > H) p.vy *= -1;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${p.c},.55)`; ctx.fill();
      for (let j = i + 1; j < pts.length; j++) {
        const q = pts[j], dx = p.x - q.x, dy = p.y - q.y, d = dx * dx + dy * dy;
        if (d < 12000) {
          ctx.strokeStyle = `rgba(56,163,74,${0.14 * (1 - d / 12000)})`;
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
        }
      }
    }
    requestAnimationFrame(draw);
  }
  sizeCanvas();
  addEventListener("resize", sizeCanvas);
  if (!reduce) requestAnimationFrame(draw);

  /* ================= INIT ================= */
  $("#year").textContent = new Date().getFullYear();
  // Sent back from the order/activity page because the number is no longer a partner
  try { if (sessionStorage.getItem("cb_not_partner")) { sessionStorage.removeItem("cb_not_partner"); showNotPartner(); } } catch {}
  startCounters();
  // Already logged in on this device? Show the welcome box instead of the login.
  if (window.cbFirebase) {
    window.cbFirebase().then(({ auth }) => {
      const num = String((auth.currentUser && auth.currentUser.phoneNumber) || "").replace(/^\+91/, "");
      if (VALID.test(num)) {
        const saved = store.get("cb_user", {});
        store.set("cb_user", saved && saved.phone === num ? saved : { phone: num, at: Date.now() }); // keep partner details
        if (form.hidden === false && otpForm.hidden) showWelcome(num);
      } else store.del("cb_user");
    }).catch(() => {});
  }
})();

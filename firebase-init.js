/* =========================================================
   C-Bazaar – shared Firebase loader (used by every page)

   window.cbAuth()      → { app, auth, authMod }
     Loads only Firebase Login (small) and waits until the saved login
     (if any) is restored. Used by the home page.

   window.cbStorage()   → { storage, st }  Firebase Storage, loaded only when needed
                          (Inventory Master photo upload).

   window.cbFirebase()  → { app, auth, authMod, db, fs, live }
     Login + database. Most pages use Firestore Lite: a small, fast version that
     reads/writes with plain web requests. Pages that need LIVE updates (Daily Deals,
     Activity, Partner orders) mark the script tag with data-live:
       <script src="firebase-init.js" data-live></script>
     and get the full Firestore library instead (same functions + onSnapshot).

   window.cbFindPartner(fb) → { id, tradeName, name } or null
     Looks up the logged-in phone number in the "partners" collection
     (partners.phones contains the 10-digit number, active != false).

   window.cbRequirePartner(phone10) → { ...fb, partner } or null
     null = not logged in, logged in with another number, or not a partner.
     A partner found earlier on this device (last 12 h) opens the page at
     once; the check still runs in the background and logs out anyone who
     has been removed. The database rules protect the data either way.

   window.cbFindStaff(fb) → { phone, role: "admin" | "staff", name } or null
     Reads admins/{own 10-digit number} (the rules allow only your own document).

   window.cbRequireStaff(phone10) → { ...fb, staff } or null
     null = not logged in, logged in with another number, or not staff.

   window.cbSignOut()   → logs out and clears this device's saved data.
   ========================================================= */
(() => {
  "use strict";
  const SDK = "https://www.gstatic.com/firebasejs/13.5.1/";
  const LIVE = !!(document.currentScript && document.currentScript.hasAttribute("data-live"));
  const FIRESTORE = LIVE ? "firebase-firestore.js" : "firebase-firestore-lite.js";
  const PARTNER_KEY = "cb_partner";
  const PARTNER_TTL = 12 * 60 * 60 * 1000;
  let core = null, full = null;

  window.cbAuth = function () {
    const cfg = window.CB_FIREBASE_CONFIG;
    if (!cfg || !cfg.projectId || !cfg.apiKey) {
      const e = new Error("Firebase is not connected yet. Paste your web app config into firebase-config.js.");
      e.setup = true;
      return Promise.reject(e);
    }
    return (core ||= Promise.all([
      import(SDK + "firebase-app.js"),
      import(SDK + "firebase-auth.js"),
    ]).then(async ([appMod, authMod]) => {
      const app = appMod.getApps()[0] || appMod.initializeApp(cfg);
      const auth = authMod.getAuth(app);   // partners stay logged in on this device
      auth.languageCode = "en";            // SMS + reCAPTCHA language
      await auth.authStateReady();
      return { app, auth, authMod };
    }).catch((e) => { core = null; throw e; }));
  };

  window.cbFirebase = function () {
    // Login and the database library download at the same time
    return (full ||= Promise.all([window.cbAuth(), import(SDK + FIRESTORE)])
      .then(([c, fs]) => ({ ...c, db: fs.getFirestore(c.app), fs, live: LIVE }))
      .catch((e) => { full = null; throw e; }));
  };

  let stor = null;
  window.cbStorage = function () {
    return (stor ||= Promise.all([window.cbAuth(), import(SDK + "firebase-storage.js")])
      .then(([c, st]) => ({ storage: st.getStorage(c.app), st }))
      .catch((e) => { stor = null; throw e; }));
  };

  /* ---- Partner found earlier on this device ---- */
  function savedPartner(uid) {
    try {
      const c = JSON.parse(localStorage.getItem(PARTNER_KEY));
      if (c && c.uid === uid && Date.now() - c.at < PARTNER_TTL && c.partner && c.partner.id) return c.partner;
    } catch {}
    return null;
  }
  function savePartner(uid, partner) {
    try {
      if (partner) localStorage.setItem(PARTNER_KEY, JSON.stringify({ uid, at: Date.now(), partner }));
      else localStorage.removeItem(PARTNER_KEY);
    } catch {}
  }

  window.cbFindPartner = async function (fb) {
    const u = fb.auth.currentUser;
    const phone10 = String((u && u.phoneNumber) || "").replace(/^\+91/, "");
    if (!/^[6-9]\d{9}$/.test(phone10)) return null;
    const { fs, db } = fb;
    const snap = await fs.getDocs(fs.query(fs.collection(db, "partners"), fs.where("phones", "array-contains", phone10), fs.limit(5)));
    const doc = snap.docs.find((d) => d.get("active") !== false);
    const partner = doc ? { id: doc.id, tradeName: doc.get("tradeName") || "", name: doc.get("name") || "" } : null;
    savePartner(u.uid, partner);
    return partner;
  };

  window.cbFindStaff = async function (fb) {
    const u = fb.auth.currentUser;
    const phone10 = String((u && u.phoneNumber) || "").replace(/^\+91/, "");
    if (!/^[6-9]\d{9}$/.test(phone10)) return null;
    const snap = await fb.fs.getDoc(fb.fs.doc(fb.db, "admins", phone10));
    if (!snap.exists() || snap.get("active") === false) return null;
    const role = snap.get("role");
    if (role !== "admin" && role !== "staff") return null;
    return { phone: phone10, role, name: snap.get("name") || "" };
  };

  window.cbRequireStaff = async function (phone10) {
    const fb = await window.cbFirebase();
    const u = fb.auth.currentUser;
    if (!u || u.phoneNumber !== "+91" + phone10) return null;
    const staff = await window.cbFindStaff(fb);
    return staff ? { ...fb, staff } : null;
  };

  window.cbSignOut = async function () {
    savePartner(null, null);
    try { localStorage.removeItem("cb_user"); localStorage.removeItem("cb_products"); } catch {}
    try { const { auth, authMod } = await window.cbAuth(); await authMod.signOut(auth); } catch {}
  };

  async function notAPartner() {
    try { sessionStorage.setItem("cb_not_partner", "1"); } catch {} // the login page explains why
    await window.cbSignOut();
  }

  let partnerCheck = null, watching = false; // one lookup per page load
  window.cbRequirePartner = async function (phone10) {
    const fb = await window.cbFirebase();
    const u = fb.auth.currentUser;
    if (!u || u.phoneNumber !== "+91" + phone10) return null;
    partnerCheck ||= window.cbFindPartner(fb).catch((e) => { partnerCheck = null; throw e; });

    const saved = savedPartner(u.uid);
    if (saved) {
      // Open the page now; if the background check says "not a partner", log out
      if (!watching) {
        watching = true;
        partnerCheck.then(async (p) => {
          if (!p) { await notAPartner(); location.replace("index.html#home"); }
        }, () => { watching = false; });
      }
      return { ...fb, partner: saved };
    }

    const partner = await partnerCheck;
    if (!partner) { await notAPartner(); return null; }
    return { ...fb, partner };
  };
})();

/* =========================================================
   C-Bazaar – shared Firebase loader (used by every page)

   window.cbFirebase()  → { app, auth, authMod, db, fs }
     Loads the Firebase SDK once and waits until the saved login (if any)
     is restored, so the first database request carries the login.

   window.cbFindPartner(fb) → { id, tradeName, name } or null
     Looks up the logged-in phone number in the "partners" collection
     (partners.phones contains the 10-digit number, active != false).

   window.cbRequirePartner(phone10) → { ...fb, partner } or null
     null = not logged in, logged in with another number, or not a partner.
   ========================================================= */
(() => {
  "use strict";
  const SDK = "https://www.gstatic.com/firebasejs/13.5.1/";
  let ready = null;

  window.cbFirebase = function () {
    const cfg = window.CB_FIREBASE_CONFIG;
    if (!cfg || !cfg.projectId || !cfg.apiKey) {
      const e = new Error("Firebase is not connected yet. Paste your web app config into firebase-config.js.");
      e.setup = true;
      return Promise.reject(e);
    }
    return (ready ||= Promise.all([
      import(SDK + "firebase-app.js"),
      import(SDK + "firebase-auth.js"),
      import(SDK + "firebase-firestore.js"),
    ]).then(async ([appMod, authMod, fs]) => {
      const app = appMod.getApps()[0] || appMod.initializeApp(cfg);
      const auth = authMod.getAuth(app);   // partners stay logged in on this device
      auth.languageCode = "en";            // SMS + reCAPTCHA language
      await auth.authStateReady();
      return { app, auth, authMod, db: fs.getFirestore(app), fs };
    }).catch((e) => { ready = null; throw e; }));
  };

  window.cbFindPartner = async function (fb) {
    const u = fb.auth.currentUser;
    const phone10 = String((u && u.phoneNumber) || "").replace(/^\+91/, "");
    if (!/^[6-9]\d{9}$/.test(phone10)) return null;
    const { fs, db } = fb;
    const snap = await fs.getDocs(fs.query(fs.collection(db, "partners"), fs.where("phones", "array-contains", phone10), fs.limit(5)));
    const doc = snap.docs.find((d) => d.get("active") !== false);
    return doc ? { id: doc.id, tradeName: doc.get("tradeName") || "", name: doc.get("name") || "" } : null;
  };

  let partnerCheck = null; // one lookup per page load
  window.cbRequirePartner = async function (phone10) {
    const fb = await window.cbFirebase();
    const u = fb.auth.currentUser;
    if (!u || u.phoneNumber !== "+91" + phone10) return null;
    const partner = await (partnerCheck ||= window.cbFindPartner(fb).catch((e) => { partnerCheck = null; throw e; }));
    if (!partner) {
      try { sessionStorage.setItem("cb_not_partner", "1"); } catch {} // the login page explains why
      await fb.authMod.signOut(fb.auth);
      return null;
    }
    return { ...fb, partner };
  };
})();

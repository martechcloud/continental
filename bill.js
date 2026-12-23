/* =========================================================
   C-Bazaar – bill PDF (admin, completed orders)
   window.cbBill.make({ order, partner, products }) → Promise<Blob> (application/pdf)
   Same layout as the sample bill: shop header, Invoice, Invoice for / Payable to /
   Invoice # / Due date (left blank), items table (Qty, Unit price = market price, Total price,
   Discount, Final price = C-Bazaar price), subtotal and the bill total.
   The page is drawn on a canvas (so Marathi names print correctly) and saved as a
   JPEG inside a small hand-written PDF – no extra library to download.
   ========================================================= */
(() => {
  "use strict";

  const SHOP = { name: "Continental Bazaar", address: ["At Post Pali,", "Near Hataleshwar Chouk", "91 8087649190"] };
  const NOTE = ["This is a computer-generated PDF and should not", "be considered a final bill."];
  const W = 595.28, H = 841.89;        // A4 in points
  const S = 2.5;                       // canvas pixels per point (≈180 dpi)
  const C = { green: "#34A853", greenText: "#2E9E4C", dark: "#3B7A1E", orange: "#FF9800", orangeText: "#F57C00",
    yellow: "#F9BC15", ink: "#111", text: "#333", grey: "#666", light: "#999", line: "#222" };
  const FONT = `Roboto, "Noto Sans Devanagari", "Nirmala UI", "Segoe UI", Arial, sans-serif`;
  const L = 84, R = 516;               // text margins
  const COL = { qty: 273, unit: 337, total: 399, disc: 453, final: 516 };   // right edges
  const FIRST_ROW = 292, ROW_H = 16;
  const BAR = 790;                     // bottom green bar
  const ROWS_END = BAR - 122;          // last row baseline on the page with the totals
  const ROWS_END_MORE = BAR - 30;      // … on a page that continues

  const money = (n) => "₹" + (Math.round(Number(n) * 100) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const r2 = (n) => Math.round(n * 100) / 100;
  const dayText = (ms) => new Date(ms || Date.now()).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).replace(/ /g, "-");
  const pretty = (p) => String(p || "").replace(/^(\d{5})(\d{5})$/, "$1 $2");

  /* ---------- Quantity (same rules as the Order page) ---------- */
  const UNITS = { g: ["g", 1], kg: ["g", 1000], ml: ["ml", 1], l: ["ml", 1000] };
  function amount(text) {
    const m = String(text).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(kg|g|ml|l)$/);
    return m ? { base: UNITS[m[2]][0], value: parseFloat(m[1]) * UNITS[m[2]][1] } : null;
  }
  function packSize(name) {
    const all = [...String(name).matchAll(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l)(?![a-z])/gi)];
    return all.length ? amount(all[all.length - 1][1] + all[all.length - 1][2]) : null;
  }
  const isCount = (v) => /^\d+(\.\d+)?$/.test(String(v ?? "").trim());
  function packs(name, volume) {
    if (isCount(volume)) return parseFloat(volume);
    if (/^0+(\.0+)?\s*[a-z]*$/i.test(String(volume ?? "").trim())) return 0;
    const want = amount(volume), pack = packSize(name);
    if (!want || !pack || want.base !== pack.base || !pack.value) return null;
    return want.value / pack.value;
  }

  /* One bill line: market price ("Unit price") from the product's competitor price
     when it is above C-Bazaar's price; otherwise no discount. "Not available" (0) lines are left out. */
  function lines(order, products) {
    const out = [];
    for (const it of order.items || []) {
      if (!it || typeof it.price !== "number") continue;
      const m = packs(it.name, it.volume);
      if (m === 0 || it.price <= 0) continue;
      const final = r2(it.price);
      const p = products && it.sku ? products.get(String(it.sku)) : null;
      let qty, unit, total;
      if (m) {
        const ours = final / m, market = p ? Number(p.competitorPrice) || 0 : 0;
        unit = market > ours ? market : ours;
        total = r2(unit * m);
        qty = Number.isInteger(m) ? String(m) : String(r2(m));
      } else {   // quantity we can't turn into packs: show it as ordered, no discount
        qty = String(it.volume ?? ""); unit = final; total = final;
      }
      if (total < final) total = final;
      out.push({ name: String(it.name || it.sku || "Item"), qty, unit, total, disc: r2(total - final), final });
    }
    return out;
  }

  /* ---------- Drawing ---------- */
  let logoP = null;
  function logo() {
    return (logoP ||= new Promise((res) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => { logoP = null; res(null); };
      img.src = "logo-web.png";
    }));
  }
  function text(ctx, s, x, y, { size = 8, weight = 400, color = C.text, align = "left", strike = false, max = 0 } = {}) {
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = "alphabetic";
    let t = String(s ?? "");
    if (max && ctx.measureText(t).width > max) {
      while (t.length > 1 && ctx.measureText(t + "…").width > max) t = t.slice(0, -1);
      t += "…";
    }
    ctx.fillText(t, x, y);
    if (strike) {
      const w = ctx.measureText(t).width, x0 = align === "right" ? x - w : x;
      ctx.fillRect(x0, y - size * 0.32, w, Math.max(0.6, size * 0.07));
    }
  }
  function rule(ctx, y, color = C.line, w = 0.8) { ctx.fillStyle = color; ctx.fillRect(L - 2, y, R - L + 4, w); }

  function page(ctx, img, d, rows, { last, pageNo, pages }) {
    ctx.setTransform(S, 0, 0, S, 0, 0);
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
    // frame + top / bottom bars
    ctx.strokeStyle = C.green; ctx.lineWidth = 0.8; ctx.strokeRect(56.5, 40, 492, BAR + 11 - 40);
    ctx.fillStyle = C.green; ctx.fillRect(56, 40, 493, 11); ctx.fillRect(56, BAR, 493, 11);
    ctx.fillStyle = C.dark; ctx.fillRect(428, 73, 43, 9);
    ctx.fillStyle = C.orange; ctx.fillRect(481, 73, 39, 9);
    // shop
    text(ctx, SHOP.name, L, 94, { size: 17, weight: 700, color: C.greenText });
    SHOP.address.forEach((a, i) => text(ctx, a, L, 108 + i * 12, { size: 8, color: C.grey }));
    if (img) ctx.drawImage(img, 438, 102, 76, 76 * img.naturalHeight / img.naturalWidth);
    text(ctx, "Invoice", L, 158, { size: 24, weight: 700, color: C.yellow });
    text(ctx, "Submitted on", L, 175, { size: 8.5, weight: 700, color: C.greenText });
    text(ctx, d.date, 197, 175, { size: 8.5, weight: 700, color: C.greenText });
    // parties
    text(ctx, "Invoice for", L, 199, { size: 8.5, weight: 700, color: "#444" });
    text(ctx, "Payable to", 197, 199, { size: 8.5, weight: 700, color: "#444" });
    text(ctx, "Invoice #", 276, 199, { size: 8.5, weight: 700, color: "#444" });
    text(ctx, "Due date", 403, 199, { size: 8.5, weight: 700, color: C.orangeText });
    d.billTo.forEach((t, i) => text(ctx, t, L, 212 + i * 12, { size: 8, color: C.grey, max: 108 }));
    text(ctx, SHOP.name, 197, 212, { size: 8, color: C.grey });
    text(ctx, d.id, 276, 212, { size: 8, color: C.grey, max: 122 });
    if (pages > 1) text(ctx, `Page ${pageNo} of ${pages}`, R, 236, { size: 7.5, color: C.light, align: "right" });
    rule(ctx, 250);
    // table
    text(ctx, "Description", L, 274, { size: 9, weight: 700, color: C.ink });
    text(ctx, "Qty", COL.qty, 274, { size: 9, weight: 700, color: C.ink, align: "right" });
    text(ctx, "Unit price", COL.unit, 274, { size: 9, weight: 700, color: C.ink, align: "right" });
    text(ctx, "Total price", COL.total, 274, { size: 9, weight: 700, color: C.ink, align: "right" });
    text(ctx, "Discount", COL.disc, 274, { size: 9, weight: 700, color: C.greenText, align: "right" });
    text(ctx, "Final price", COL.final, 274, { size: 9, weight: 700, color: C.ink, align: "right" });
    rows.forEach((l, i) => {
      const y = FIRST_ROW + i * ROW_H;
      text(ctx, l.name, L, y, { size: 8, color: C.ink, max: 165 });
      text(ctx, l.qty, COL.qty, y, { size: 8, color: C.grey, align: "right", max: 30 });
      text(ctx, money(l.unit), COL.unit, y, { size: 8, color: C.grey, align: "right" });
      text(ctx, money(l.total), COL.total, y, { size: 8, color: l.disc > 0 ? C.light : C.grey, align: "right", strike: l.disc > 0 });
      text(ctx, money(l.disc), COL.disc, y, { size: 8, weight: 700, color: C.greenText, align: "right" });
      text(ctx, money(l.final), COL.final, y, { size: 8, weight: 700, color: C.ink, align: "right" });
    });
    if (!last) { text(ctx, "Continued on next page…", R, BAR - 12, { size: 8, color: C.light, align: "right" }); return; }
    // totals
    const T = BAR - 104;
    rule(ctx, T);
    text(ctx, "Notes:", L, T + 14, { size: 6.5, color: C.light });
    ctx.fillStyle = "#ccc"; ctx.fillRect(L, T + 17, 156, 0.6);
    NOTE.forEach((n, i) => text(ctx, n, L, T + 26 + i * 8, { size: 6.5, color: C.light }));
    text(ctx, "Subtotal", 337, T + 14, { size: 9, color: C.greenText, align: "right" });
    text(ctx, money(d.total), COL.total, T + 14, { size: 9, weight: 700, color: C.ink, align: "right", strike: d.disc > 0 });
    text(ctx, money(d.disc), COL.disc, T + 14, { size: 9, weight: 700, color: C.greenText, align: "right" });
    text(ctx, money(d.final), COL.final, T + 14, { size: 9, weight: 700, color: C.ink, align: "right" });
    text(ctx, "Adjustments", 337, T + 33, { size: 8, color: C.greenText, align: "right" });
    if (d.adjust) text(ctx, money(d.adjust), COL.final, T + 33, { size: 8, weight: 700, color: C.ink, align: "right" });
    text(ctx, money(d.bill), R, T + 60, { size: 15, weight: 700, color: C.greenText, align: "right" });
  }

  /* ---------- PDF: one JPEG per page ---------- */
  function pdf(images) {
    const enc = new TextEncoder(), parts = [], offs = [];
    let len = 0;
    const put = (x) => { const b = typeof x === "string" ? enc.encode(x) : x; parts.push(b); len += b.length; };
    const obj = (n, body) => { offs[n] = len; put(`${n} 0 obj\n`); (Array.isArray(body) ? body : [body]).forEach(put); put("\nendobj\n"); };
    put("%PDF-1.4\n"); put(new Uint8Array([37, 226, 227, 207, 211, 10]));
    const n = images.length, kids = images.map((_, i) => `${3 + i * 3} 0 R`).join(" ");
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    obj(2, `<< /Type /Pages /Kids [${kids}] /Count ${n} >>`);
    images.forEach((im, i) => {
      const p = 3 + i * 3, draw = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
      obj(p, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${p + 1} 0 R >> >> /Contents ${p + 2} 0 R >>`);
      obj(p + 1, [`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.bytes.length} >>\nstream\n`, im.bytes, "\nendstream"]);
      obj(p + 2, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    });
    const xref = len, count = 3 + n * 3;
    put(`xref\n0 ${count}\n0000000000 65535 f \n`);
    for (let i = 1; i < count; i++) put(String(offs[i]).padStart(10, "0") + " 00000 n \n");
    put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: "application/pdf" });
  }

  async function make({ order, partner, products }) {
    const all = lines(order, products);
    const final = r2(all.reduce((t, l) => t + l.final, 0));
    const bill = typeof order.billTotal === "number" ? order.billTotal : final;
    const p = partner || {};
    const d = {
      id: order.id, date: dayText(order.statusAt || order.deliveredAt || order.at),
      billTo: [p.name, p.tradeName, order.partnerPhone ? pretty(order.partnerPhone) : ""].filter(Boolean),
      total: r2(all.reduce((t, l) => t + l.total, 0)), disc: r2(all.reduce((t, l) => t + l.disc, 0)), final,
      adjust: r2(bill - final), bill
    };
    if (!d.billTo.length) d.billTo = ["Partner"];
    // split rows into pages: the last page keeps room for the totals
    const fit = Math.floor((ROWS_END - FIRST_ROW) / ROW_H) + 1, fitMore = Math.floor((ROWS_END_MORE - FIRST_ROW) / ROW_H) + 1;
    const chunks = [];
    let rest = all.slice();
    while (rest.length > fit) { chunks.push(rest.slice(0, fitMore)); rest = rest.slice(fitMore); }
    chunks.push(rest);
    const img = await logo();
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(W * S); canvas.height = Math.round(H * S);
    const ctx = canvas.getContext("2d");
    const images = [];
    for (let i = 0; i < chunks.length; i++) {
      page(ctx, img, d, chunks[i], { last: i === chunks.length - 1, pageNo: i + 1, pages: chunks.length });
      const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.9));
      images.push({ bytes: new Uint8Array(await blob.arrayBuffer()), w: canvas.width, h: canvas.height });
    }
    return pdf(images);
  }

  /* File name: "<Customer name> - <date the order was placed>.pdf", e.g. "Sahil Thombare - 23rd December 2026.pdf"
     (no customer name → trade name; characters files can't have are removed) */
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function ordinal(n) { const t = n % 100; return n + (t >= 11 && t <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"); }
  function longDate(ms) { const d = new Date(ms || Date.now()); return `${ordinal(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; }
  function fileName(order, partner) {
    const p = partner || {};
    const who = String(p.name || p.tradeName || "C-Bazaar Bill").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "C-Bazaar Bill";
    return `${who} - ${longDate(order && order.at)}.pdf`;
  }

  window.cbBill = { make, preload: logo, fileName };
})();

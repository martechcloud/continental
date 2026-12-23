/* =========================================================
   C-Bazaar – themed dropdown
   window.cbSelect(selectElement) puts a C-Bazaar-styled button + list over a
   normal <select>. The <select> stays (hidden) and keeps working as before:
   reading / setting .value, "change" and "focus" events, options added later,
   .focus() – so the page code doesn't change. Long lists (more than 8) get a
   search box. Keyboard: ↑ ↓ Home End Enter Esc, typing jumps to a match.
   EVERY <select> on the page is themed by itself, also ones the page adds later
   (e.g. the status list on each order row); <select data-native> is left alone.
   ========================================================= */
(() => {
  "use strict";
  const VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value");
  const INDEX = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex");
  const CHEVRON = '<svg class="cbs-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  const TICK = '<svg class="cbs-tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const SEARCH_FROM = 9;
  const TOUCH = !!(window.matchMedia && matchMedia("(hover: none)").matches);
  const cssId = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, "\\$&"));
  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
  let uid = 0, current = null;
  // The page sets .value / .selectedIndex in code: tell the themed button (set once, for every select)
  const hooks = new WeakMap();
  const watch = (name, d) => Object.defineProperty(HTMLSelectElement.prototype, name, {
    configurable: true, enumerable: d.enumerable, get() { return d.get.call(this); },
    set(v) { d.set.call(this, v); const h = hooks.get(this); if (h) h(); },
  });
  watch("value", VALUE); watch("selectedIndex", INDEX);

  const live = new Map();   // select → its themed parts (removed when the select leaves the page)
  function cbSelect(sel) {
    if (!sel || sel.dataset.cbs || "native" in sel.dataset) return live.get(sel);
    sel.dataset.cbs = "1";
    const id = "cbs" + ++uid;
    const btn = document.createElement("button");
    btn.type = "button"; btn.id = id + "-btn"; btn.className = "cbs-btn";
    btn.setAttribute("aria-haspopup", "listbox"); btn.setAttribute("aria-expanded", "false");
    btn.innerHTML = `<span class="cbs-val"></span>${CHEVRON}`;
    const val = btn.firstElementChild;
    // Labels point at the button now (a wrapping <label> already reaches it: it comes first)
    const forLabel = sel.id ? document.querySelector(`label[for="${cssId(sel.id)}"]`) : null;
    if (forLabel) { forLabel.htmlFor = btn.id; if (!forLabel.id) forLabel.id = id + "-lab"; }
    const labelEl = forLabel || sel.closest("label");
    const labelText = (labelEl && (labelEl.querySelector(".of-label, span, .st-label") || labelEl).textContent.trim()) || sel.getAttribute("aria-label") || "";
    sel.before(btn);
    sel.classList.add("cbs-native"); sel.tabIndex = -1; sel.setAttribute("aria-hidden", "true");

    const pop = document.createElement("div");
    pop.className = "cbs-pop"; pop.hidden = true;
    pop.innerHTML = `<div class="cbs-search" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4-4"/></svg><input type="search" placeholder="Search…" autocomplete="off" aria-label="Search ${labelText.replace(/"/g, "")}" /></div>
      <ul class="cbs-list" role="listbox" id="${id}-list" tabindex="-1" aria-label="${labelText.replace(/"/g, "")}"></ul><p class="cbs-none" hidden>No match</p>`;
    document.body.append(pop);
    const list = pop.querySelector(".cbs-list"), search = pop.querySelector("input"), none = pop.querySelector(".cbs-none");
    btn.setAttribute("aria-controls", list.id);
    let shown = [], active = -1, typed = "", typedT;

    const opts = () => [...sel.options];
    function refresh() {
      const o = sel.options[INDEX.get.call(sel)];
      val.textContent = o ? o.textContent : "";
      btn.classList.toggle("is-empty", !o || o.value === "");
      btn.classList.toggle("is-set", sel.classList.contains("set"));
      btn.classList.toggle("bad", sel.classList.contains("bad"));   // error look on forms
      if (sel.dataset.tone !== undefined) btn.dataset.tone = sel.dataset.tone;   // status colour (order rows)
      btn.disabled = sel.disabled;
      btn.setAttribute("aria-label", (labelText ? labelText + ": " : "") + val.textContent);
      if (!pop.hidden) render();
    }
    function render() {
      const q = norm(search.value), cur = INDEX.get.call(sel);
      shown = opts().map((o, i) => ({ o, i })).filter(({ o }) => !o.hidden && (!q || norm(o.textContent).includes(q)));
      list.innerHTML = shown.map(({ o, i }, k) => `<li role="option" id="${id}-o${i}" data-k="${k}" class="cbs-opt${o.value === "" ? " is-blank" : ""}" aria-selected="${i === cur}"${o.disabled ? ' aria-disabled="true"' : ""}><span></span>${TICK}</li>`).join("");
      [...list.children].forEach((li, k) => { li.firstChild.textContent = shown[k].o.textContent; });
      none.hidden = shown.length > 0;
      if (active >= shown.length || active < 0) active = Math.max(0, shown.findIndex((s) => s.i === cur));
      mark(false);
    }
    function mark(scroll = true) {
      [...list.children].forEach((li, k) => li.classList.toggle("is-active", k === active));
      const li = list.children[active];
      (search.closest(".cbs-search").hidden ? btn : search).setAttribute("aria-activedescendant", li ? li.id : "");
      if (li && scroll && li.scrollIntoView) li.scrollIntoView({ block: "nearest" });
    }
    function place() {
      const r = btn.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = innerHeight;
      const w = Math.min(Math.max(r.width, 220), vw - 16), left = Math.min(Math.max(8, r.left), vw - w - 8);
      const below = vh - r.bottom - 8, above = r.top - 8, up = below < 260 && above > below;
      pop.style.left = left + "px"; pop.style.width = w + "px";
      pop.style.maxHeight = Math.max(160, Math.min(360, up ? above - 6 : below - 6)) + "px";
      pop.style.top = up ? "" : r.bottom + 6 + "px";
      pop.style.bottom = up ? vh - r.top + 6 + "px" : "";
      pop.classList.toggle("is-up", up);
    }
    function open() {
      if (btn.disabled || !pop.hidden) return;
      if (current && current !== api) current.close(false);
      current = api;
      const many = opts().length >= SEARCH_FROM;
      search.closest(".cbs-search").hidden = !many; search.value = "";
      active = -1; pop.hidden = false; render(); place(); mark();
      btn.setAttribute("aria-expanded", "true"); btn.classList.add("is-open");
      if (many && !TOUCH) search.focus();
      addEventListener("resize", place); addEventListener("scroll", onScroll, true);
    }
    function close(focusBtn = true) {
      if (pop.hidden) return;
      pop.hidden = true; btn.setAttribute("aria-expanded", "false"); btn.classList.remove("is-open");
      btn.removeAttribute("aria-activedescendant");
      removeEventListener("resize", place); removeEventListener("scroll", onScroll, true);
      if (current === api) current = null;
      if (focusBtn) btn.focus({ preventScroll: true });
    }
    function onScroll(e) { if (!pop.contains(e.target)) place(); }
    function choose(k) {
      const s = shown[k];
      if (!s || s.o.disabled) return;
      const changed = INDEX.get.call(sel) !== s.i;
      INDEX.set.call(sel, s.i);
      refresh(); close();
      if (changed) { sel.dispatchEvent(new Event("input", { bubbles: true })); sel.dispatchEvent(new Event("change", { bubbles: true })); }
    }
    function move(to) {
      if (!shown.length) return;
      let k = Math.max(0, Math.min(shown.length - 1, to)), step = to > active ? 1 : -1;
      while (shown[k] && shown[k].o.disabled && k + step >= 0 && k + step < shown.length) k += step;
      active = k; mark();
    }
    function onKey(e) {
      const isOpen = !pop.hidden;
      if (!isOpen) {
        if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) { e.preventDefault(); open(); }
        return;
      }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === "Tab") { e.stopPropagation(); close(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); move(active + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); move(active - 1); }
      else if (e.key === "Home" && e.target === btn) { e.preventDefault(); move(0); }
      else if (e.key === "End" && e.target === btn) { e.preventDefault(); move(shown.length - 1); }
      else if (e.key === "Enter" || (e.key === " " && e.target === btn)) { e.preventDefault(); choose(active); }
      else if (e.target === btn && e.key.length === 1) {   // type to jump
        typed += norm(e.key); clearTimeout(typedT); typedT = setTimeout(() => (typed = ""), 700);
        const k = shown.findIndex((s) => norm(s.o.textContent).startsWith(typed));
        if (k >= 0) { active = k; mark(); }
      }
    }

    btn.addEventListener("click", () => (pop.hidden ? open() : close()));
    btn.addEventListener("keydown", onKey);
    btn.addEventListener("focus", () => sel.dispatchEvent(new Event("focus")));   // pages load data on focus
    search.addEventListener("keydown", onKey);
    search.addEventListener("input", () => { active = 0; render(); });
    list.addEventListener("mousedown", (e) => e.preventDefault());   // keep focus where it is
    list.addEventListener("click", (e) => { const li = e.target.closest(".cbs-opt"); if (li) choose(Number(li.dataset.k)); });
    list.addEventListener("mousemove", (e) => { const li = e.target.closest(".cbs-opt"); if (li && Number(li.dataset.k) !== active) { active = Number(li.dataset.k); mark(false); } });

    // The page sets .value / .selectedIndex, replaces options, toggles classes – keep the button in step
    hooks.set(sel, refresh);
    sel.focus = () => btn.focus();
    sel.addEventListener("change", refresh);
    const mo = new MutationObserver(refresh);
    mo.observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "disabled", "data-tone"] });
    const api = { close, refresh, pop, btn, mo };
    live.set(sel, api);
    refresh();
    return api;
  }
  // one listener for all: a tap outside the open list closes it
  document.addEventListener("pointerdown", (e) => {
    if (current && !current.pop.contains(e.target) && !current.btn.contains(e.target)) current.close(false);
  }, true);
  // selects added later get themed; parts of removed ones are cleaned up
  function scan() {
    live.forEach((api, sel) => { if (!sel.isConnected) { api.close(false); api.mo.disconnect(); api.pop.remove(); live.delete(sel); } });
    document.querySelectorAll("select:not([data-cbs]):not([data-native])").forEach(cbSelect);
  }
  let queued = false;
  new MutationObserver((recs) => {
    if (queued || !recs.some((r) => r.addedNodes.length || r.removedNodes.length)) return;
    queued = true;
    Promise.resolve().then(() => { queued = false; scan(); });
  }).observe(document.documentElement, { childList: true, subtree: true });
  scan();
  window.cbSelect = cbSelect;
})();

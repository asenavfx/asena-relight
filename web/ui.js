/* Asena Relight UI primitives: scrub fields, tooltips, context menus. Chromium 74 syntax. */
(function (global) {
  const h = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  // escape text for innerHTML: pages run with Node, so injected markup = code execution
  const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const kbd = keys => keys.split(' ').map(k => `<kbd>${esc(k)}</kbd>`).join('');

  /* ScrubField: drag horizontally to change, click to type.
     o = { label, get, set, min, max, soft:[lo,hi], digits, unit, onStart, onEnd, key: { state(), toggle() } } */
  function ScrubField(o) {
    const root = h('div', 'sf');
    const kf = h('button', 'kf');
    kf.setAttribute('aria-label', 'Toggle keyframe for ' + o.label);
    kf.dataset.tip = `Keyframe|Alt+Click|Animate ${o.label}. Adds or removes a key at the current frame.`;
    const body = h('div', 'sf-body', `<i class="sf-fill"></i><span class="sf-lbl">${esc(o.label)}</span><span class="sf-val"></span>`);
    body.tabIndex = 0;
    body.setAttribute('role', 'slider'); body.setAttribute('aria-label', o.label);
    const input = h('input', 'sf-input'); input.type = 'text'; input.hidden = true;
    root.append(kf, body, input);
    if (!o.key) kf.classList.add('none');
    const lo = o.soft ? o.soft[0] : o.min, hi = o.soft ? o.soft[1] : o.max, dg = o.digits === undefined ? 2 : o.digits;
    const fmt = v => (+v).toFixed(dg) + (o.unit || '');
    function refresh() {
      const v = o.get();
      body.querySelector('.sf-val').textContent = fmt(v);
      body.querySelector('.sf-fill').style.width = clamp((v - lo) / ((hi - lo) || 1), 0, 1) * 100 + '%';
      body.setAttribute('aria-valuenow', v);
      if (o.key) kf.className = 'kf ' + o.key.state();
    }
    function apply(v) { o.set(clamp(v, o.min, o.max)); refresh(); }
    let drag = null;
    body.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      body.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, v: o.get(), moved: false };
    });
    body.addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 3) return;
      if (!drag.moved) { drag.moved = true; root.classList.add('drag'); if (o.onStart) o.onStart(); }
      // the fill follows the cursor 1:1 across the slider's own width, and a drag stays inside the slider's range
      // (type a value to go beyond it). Shift = fine.
      const per = (hi - lo) / Math.max(40, body.clientWidth) * (e.shiftKey ? 0.1 : 1);
      const v = clamp(drag.v + dx * per, Math.max(lo, o.min), Math.min(hi, o.max));
      if (v === lo || v === hi) { drag.v = v; drag.x = e.clientX; } // pinned at an end: no dead zone on the way back
      apply(v);
    });
    const release = click => {
      if (!drag) return;
      const moved = drag.moved; drag = null; root.classList.remove('drag');
      if (moved) { if (o.onEnd) o.onEnd(); } else if (click) edit();
    };
    body.addEventListener('pointerup', () => release(true));
    body.addEventListener('pointercancel', () => release(false)); // an interrupted drag still ends its edit
    body.addEventListener('lostpointercapture', () => release(false));
    body.addEventListener('keydown', e => {
      const st = (hi - lo) / 100 * (e.shiftKey ? 10 : 1);
      const step = d => { if (o.onStart) o.onStart(); apply(o.get() + d); if (o.onEnd) o.onEnd(); e.preventDefault(); e.stopPropagation(); }; // every start gets its end
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') step(st);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') step(-st);
      else if (e.key === 'Enter') { edit(); e.preventDefault(); }
    });
    function edit() {
      input.value = (+o.get()).toFixed(dg); input.hidden = false; body.hidden = true;
      input.focus(); input.select();
    }
    function done(commit) {
      if (input.hidden) return;
      if (commit) { const v = parseFloat(input.value); if (!isNaN(v)) { if (o.onStart) o.onStart(); apply(v); if (o.onEnd) o.onEnd(); } }
      input.hidden = true; body.hidden = false; refresh();
    }
    input.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); });
    input.addEventListener('blur', () => done(true));
    kf.addEventListener('click', e => { e.stopPropagation(); if (o.key) { o.key.toggle(); refresh(); } });
    body.addEventListener('click', e => { if (e.altKey && o.key) { o.key.toggle(); refresh(); } });
    refresh();
    return { el: root, refresh };
  }

  /* Tooltips: any element with data-tip="Title|Shortcut|Description" (shortcut/description optional). */
  let tipEl = null, tipTimer = 0, tipFor = null;
  function initTooltips() {
    tipEl = h('div', 'tip'); tipEl.hidden = true; document.body.append(tipEl);
    document.addEventListener('pointerover', e => {
      const t = e.target.closest && e.target.closest('[data-tip]');
      if (t === tipFor) return;
      hideTip(); tipFor = t;
      if (t) tipTimer = setTimeout(() => showTip(t), 420);
    });
    document.addEventListener('pointerdown', hideTip, true);
    document.addEventListener('focusin', e => { if (e.target.dataset && e.target.dataset.tip && focusVisible(e.target)) showTip(e.target); });
    document.addEventListener('focusout', e => { if (e.target === tipFor) hideTip(); }); // unrelated focus changes must not cancel a hover tip
  }
  // :focus-visible only exists from Chromium 86; the After Effects panel runs Chromium 74
  function focusVisible(el) { try { return el.matches(':focus-visible'); } catch (e) { return false; } }
  function showTip(t) {
    const parts = t.dataset.tip.split('|');
    tipEl.innerHTML = `<div class="tip-head"><b>${esc(parts[0])}</b>${parts[1] ? `<span class="tip-keys">${kbd(parts[1])}</span>` : ''}</div>${parts[2] ? `<p>${esc(parts[2])}</p>` : ''}`;
    tipEl.hidden = false;
    const r = t.getBoundingClientRect(), tr = tipEl.getBoundingClientRect();
    let x = r.left + r.width / 2 - tr.width / 2, y = r.bottom + 8;
    if (y + tr.height > innerHeight - 8) y = r.top - tr.height - 8; // flip above near the bottom edge
    if (r.right + tr.width + 10 < innerWidth && r.width < 60 && r.left < 80) { x = r.right + 10; y = r.top + r.height / 2 - tr.height / 2; } // rail: to the right
    tipEl.style.left = clamp(x, 8, innerWidth - tr.width - 8) + 'px';
    tipEl.style.top = clamp(y, 8, innerHeight - tr.height - 8) + 'px';
  }
  function hideTip() { clearTimeout(tipTimer); if (tipEl) tipEl.hidden = true; tipFor = null; }

  /* Context menu: items = [{ label, keys, run, disabled } | '-'] */
  let menuEl = null;
  function contextMenu(x, y, items) {
    closeMenu();
    menuEl = h('div', 'menu');
    items.forEach(it => {
      if (it === '-') { menuEl.append(h('div', 'menu-sep')); return; }
      const b = h('button', 'menu-item', `<span>${esc(it.label)}</span>${it.keys ? `<span class="menu-keys">${kbd(it.keys)}</span>` : ''}`);
      b.disabled = !!it.disabled;
      b.onclick = () => { closeMenu(); it.run(); };
      menuEl.append(b);
    });
    document.body.append(menuEl);
    const r = menuEl.getBoundingClientRect();
    menuEl.style.left = clamp(x, 4, innerWidth - r.width - 4) + 'px';
    menuEl.style.top = clamp(y, 4, innerHeight - r.height - 4) + 'px';
    setTimeout(() => document.addEventListener('pointerdown', onDocDown, true));
  }
  function onDocDown(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
  function closeMenu() { if (menuEl) { menuEl.remove(); menuEl = null; document.removeEventListener('pointerdown', onDocDown, true); } }

  /* ---------------- color: HSV wheel + brightness bar + hex / HSV fields (Blender-style) ---------------- */
  function hexToHsv(hex) {
    const n = parseInt((hex || '#ffffff').slice(1), 16), r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    let hh = 0;
    if (d) hh = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: hh * 60, s: mx ? d / mx : 0, v: mx };
  }
  function hsvToRgb(hh, s, v) {
    const f = n => { const k = (n + hh / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return [f(5), f(3), f(1)];
  }
  function hsvToHex(c) { return '#' + hsvToRgb(c.h, c.s, c.v).map(x => Math.round(clamp(x, 0, 1) * 255).toString(16).padStart(2, '0')).join(''); }

  let picker = null;
  function closePicker(silent) { // silent: replaced by another picker, so the owner must not rebuild its DOM yet
    if (!picker) return;
    const p = picker; picker = null;
    if (p.end) p.end(); // never leave an edit (an After Effects undo group) open behind a closed picker
    p.el.remove(); document.removeEventListener('pointerdown', p.outside, true); document.removeEventListener('keydown', p.esc, true);
    // after this event finishes: an outside click must still reach the control it landed on before the owner rebuilds
    if (!silent && p.onClose) requestAnimationFrame(p.onClose);
  }
  // o = { get(): hex, set(hex), onStart, onEnd, title }
  function openPicker(anchor, o) {
    closePicker(true);
    const c = hexToHsv(o.get());
    const el = h('div', 'cpick', `<div class="cpick-head"><b>${esc(o.title || 'Color')}</b><span class="cpick-swatch"></span></div>
      <div class="cpick-main"><canvas class="cpick-wheel" width="336" height="336"></canvas><div class="cpick-val"><i></i></div></div>
      <div class="cpick-fields"></div>`);
    document.body.append(el);
    const wheel = el.querySelector('.cpick-wheel'), val = el.querySelector('.cpick-val'), knob = val.querySelector('i');
    const sw = el.querySelector('.cpick-swatch'), fieldsEl = el.querySelector('.cpick-fields');
    const R = wheel.width / 2, wg = wheel.getContext('2d');
    let drawnV = -1, editing = false;
    function paintWheel() { // hue around, saturation outward, shaded by the current brightness like a Blender color wheel
      if (drawnV === c.v) return; drawnV = c.v;
      const img = wg.createImageData(wheel.width, wheel.height), d = img.data;
      for (let y = 0; y < wheel.height; y++) for (let x = 0; x < wheel.width; x++) {
        const dx = x + 0.5 - R, dy = R - (y + 0.5), r = Math.hypot(dx, dy) / (R - 2);
        if (r > 1.004) continue;
        const rgb = hsvToRgb((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, Math.min(1, r), c.v), i = (y * wheel.width + x) * 4;
        d[i] = rgb[0] * 255; d[i + 1] = rgb[1] * 255; d[i + 2] = rgb[2] * 255; d[i + 3] = r > 1 ? (1.004 - r) / 0.004 * 255 : 255;
      }
      wg.putImageData(img, 0, 0);
    }
    function render() {
      paintWheel();
      const hex = hsvToHex(c), full = hsvToHex({ h: c.h, s: c.s, v: 1 });
      sw.style.background = hex;
      val.style.background = `linear-gradient(180deg, ${full}, #000)`;
      knob.style.top = ((1 - c.v) * 100) + '%';
      const mk = el.querySelector('.cpick-mark') || el.querySelector('.cpick-main').appendChild(h('i', 'cpick-mark'));
      const a = c.h * Math.PI / 180, rr = c.s * 50 * (R - 2) / R;
      mk.style.left = (50 + Math.cos(a) * rr) + '%'; mk.style.top = (50 - Math.sin(a) * rr) + '%'; mk.style.background = hex;
      if (document.activeElement !== hexIn) hexIn.value = hex.toUpperCase();
      fields.forEach(f => f.refresh());
    }
    function commit() { o.set(hsvToHex(c)); render(); }
    function start() { if (!editing) { editing = true; if (o.onStart) o.onStart(); } }
    function end() { if (editing) { editing = false; if (o.onEnd) o.onEnd(); } }
    function drag(target, fn) {
      target.addEventListener('pointerdown', e => { target.setPointerCapture(e.pointerId); start(); fn(e); });
      target.addEventListener('pointermove', e => { if (e.buttons & 1) fn(e); });
      target.addEventListener('pointerup', end);
      target.addEventListener('pointercancel', end);
      target.addEventListener('lostpointercapture', end);
    }
    drag(wheel, e => {
      const r = wheel.getBoundingClientRect(), dx = e.clientX - r.left - r.width / 2, dy = r.top + r.height / 2 - e.clientY;
      c.h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360; c.s = clamp(Math.hypot(dx, dy) / (r.width / 2 - 1), 0, 1);
      if (c.v < 0.02) c.v = 1; // picking a hue on a black wheel should show the hue
      commit();
    });
    drag(val, e => { const r = val.getBoundingClientRect(); c.v = clamp(1 - (e.clientY - r.top) / r.height, 0, 1); commit(); });
    const hexRow = h('div', 'cpick-hex', '<span>Hex</span>');
    const hexIn = h('input', 'sf-input'); hexIn.type = 'text'; hexIn.spellcheck = false; hexIn.setAttribute('aria-label', 'Hex color');
    hexIn.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') hexIn.blur(); });
    hexIn.addEventListener('change', () => {
      const m = hexIn.value.trim().replace(/^#/, '');
      const full = /^[0-9a-f]{3}$/i.test(m) ? m.split('').map(x => x + x).join('') : m;
      if (/^[0-9a-f]{6}$/i.test(full)) { start(); Object.assign(c, hexToHsv('#' + full)); commit(); end(); } else render();
    });
    hexRow.append(hexIn); fieldsEl.append(hexRow);
    const row = h('div', 'row3'), fields = [];
    [['H', 'h', 360, 0, '\u00b0'], ['S', 's', 1, 2, ''], ['V', 'v', 1, 2, '']].forEach(([lab, k, mx, dg, unit]) => {
      const f = ScrubField({ label: lab, min: 0, max: mx, digits: dg, unit, get: () => c[k], set: v => { c[k] = v; commit(); }, onStart: start, onEnd: end });
      fields.push(f); row.append(f.el);
    });
    fieldsEl.append(row);
    // place next to the anchor, inside the window
    const ar = anchor.getBoundingClientRect(), pr = el.getBoundingClientRect();
    let x = ar.left - pr.width - 10, y = ar.top - 20;
    if (x < 8) x = ar.left;
    if (x === ar.left) y = ar.bottom + 8;
    el.style.left = clamp(x, 8, innerWidth - pr.width - 8) + 'px';
    el.style.top = clamp(y, 8, innerHeight - pr.height - 8) + 'px';
    picker = { el, end, onClose: o.onClose, outside: e => { if (!el.contains(e.target) && !anchor.contains(e.target)) closePicker(); }, esc: e => { if (e.key === 'Escape') { e.stopPropagation(); closePicker(); } } };
    setTimeout(() => { document.addEventListener('pointerdown', picker.outside, true); document.addEventListener('keydown', picker.esc, true); });
    render();
  }

  // A labelled color row: swatch + hex. Click opens the wheel picker.
  function ColorField(o) {
    const row = h('div', 'color-row', `<span>${esc(o.label)}</span>`);
    const b = h('button', 'cfield', '<i></i><span class="mono"></span>');
    b.setAttribute('aria-label', o.label + ' color');
    b.dataset.tip = `${o.label}||Click to open the color wheel.`;
    const refresh = () => { const hex = o.get(); b.querySelector('i').style.background = hex; b.querySelector('span').textContent = hex.toUpperCase(); };
    b.onclick = () => { if (picker && picker.anchor === b) return closePicker(); openPicker(b, Object.assign({}, o, { title: o.label, set: v => { o.set(v); refresh(); } })); if (picker) picker.anchor = b; };
    refresh(); row.append(b);
    return { el: row, refresh };
  }

  // true while any mouse button is held down in the page (a drag in progress): callers must not rebuild the UI then
  let downs = 0;
  addEventListener("pointerdown", () => { downs++; }, true);
  ["pointerup", "pointercancel", "blur"].forEach(t => addEventListener(t, () => { downs = 0; }, true));
  const pressing = () => downs > 0;
  global.AsenaUI = { pressing, h, clamp, esc, kbd, ScrubField, ColorField, openPicker, closePicker, hexToHsv, hsvToHex, initTooltips, hideTip, contextMenu, closeMenu };
})(window);

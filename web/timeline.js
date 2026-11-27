/* Asena Relight timeline: property tree + dope sheet / graph editor. Chromium 74 syntax.
   The app supplies `api` (see viewer.js: timelineApi). Keys are AsenaAnim key objects, edited in place. */
/* global AsenaAnim, AsenaUI */
(function (global) {
  const ROW = 24, RULER = 26, PAD = 14;
  const AXIS_COL = { x: '#ff6b6b', y: '#5fd68a', z: '#6fa3ff', tx: '#ff9f9f', ty: '#9fe6b6', tz: '#a9c6ff' };
  const CYCLE = ['#f4f4f5', '#7fa8ff', '#c792ff', '#5fd6c9', '#ff8fc2', '#e6d36b'];

  function Timeline(treeEl, canvas, api) {
    const T = this;
    let mode = 'dope', sel = new Set(), graphSel = new Set(), drag = null, scrollY = 0;
    const g = canvas.getContext('2d');

    const rowsNow = () => api.rows().filter(r => r.visible);
    const W = () => canvas.clientWidth, H = () => canvas.clientHeight;
    const fx = f => PAD + (f - 1) / Math.max(1, api.frames() - 1) * (W() - PAD * 2);
    const xf = x => 1 + (x - PAD) / Math.max(1, W() - PAD * 2) * Math.max(1, api.frames() - 1);
    const colorOf = (r, i) => AXIS_COL[r.prop] || CYCLE[i % CYCLE.length];

    // ---------------------------------------------------------------- tree (DOM)
    function renderTree() {
      treeEl.innerHTML = '';
      rowsNow().forEach(r => {
        const row = AsenaUI.h('div', 'tl-row' + (r.group ? ' grp' : '') + (graphSel.has(r.path) ? ' gsel' : ''));
        row.style.paddingLeft = (8 + r.depth * 14) + 'px';
        if (r.group) {
          const tw = AsenaUI.h('button', 'tw' + (r.collapsed ? ' closed' : ''), '<svg><use href="#i-chev"/></svg>');
          tw.setAttribute('aria-label', (r.collapsed ? 'Expand ' : 'Collapse ') + r.label);
          tw.onclick = () => { api.toggleGroup(r.id); };
          row.append(tw);
          if (r.color) row.append(AsenaUI.h('i', 'swatch')), row.lastChild.style.background = r.color;
          row.append(AsenaUI.h('span', 'tl-name', AsenaUI.esc(r.label)));
        } else {
          const keys = api.keys(r.path);
          const sw = AsenaUI.h('button', 'stopwatch' + (keys && keys.length ? ' on' : ''), '<svg><use href="#i-stopwatch"/></svg>');
          sw.dataset.tip = `Stopwatch|Alt+Click value|${keys && keys.length ? 'Remove all keyframes from' : 'Start animating'} ${r.label}.`;
          sw.onclick = () => api.toggleStopwatch(r.path);
          const name = AsenaUI.h('span', 'tl-name', AsenaUI.esc(r.label));
          name.onclick = e => { // select curves for the graph editor
            if (!e.shiftKey) graphSel.clear();
            graphSel.has(r.path) ? graphSel.delete(r.path) : graphSel.add(r.path);
            renderTree(); draw();
          };
          const nav = AsenaUI.h('span', 'kfnav');
          const prev = AsenaUI.h('button', '', '<svg><use href="#i-prevkey"/></svg>'), add = AsenaUI.h('button', 'add', '<svg><use href="#i-diamond"/></svg>'), next = AsenaUI.h('button', '', '<svg><use href="#i-nextkey"/></svg>');
          prev.setAttribute('aria-label', 'Previous keyframe'); next.setAttribute('aria-label', 'Next keyframe'); add.setAttribute('aria-label', 'Add or remove keyframe');
          const onKey = keys && keys.some(k => k.f === api.frame());
          add.classList.toggle('on', !!onKey);
          prev.onclick = () => jump(keys, -1); next.onclick = () => jump(keys, 1);
          add.onclick = () => api.toggleKey(r.path);
          nav.append(prev, add, next);
          const val = AsenaUI.h('span', 'tl-val mono', api.format(r.path));
          val.dataset.path = r.path;
          val.dataset.tip = `${r.label}||Drag to change. Shift \u00d710, Ctrl \u00d70.1. Click to type. Sets a keyframe when the property is animated.`;
          scrubValue(val, r.path);
          row.append(sw, name, val, nav);
        }
        treeEl.append(row);
      });
      treeEl.scrollTop = scrollY;
    }
    treeEl.addEventListener('scroll', () => { scrollY = treeEl.scrollTop; draw(); });

    // After Effects-style value scrubbing. The tree DOM is not rebuilt while dragging (that would drop the pointer).
    let valueDrag = null;
    function scrubValue(el, path) {
      el.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        el.setPointerCapture(e.pointerId);
        valueDrag = { el, path, x: e.clientX, v: api.get(path), moved: false };
        e.stopPropagation();
      });
      el.addEventListener('pointermove', e => {
        const d = valueDrag; if (!d || d.el !== el) return;
        const dx = e.clientX - d.x;
        if (!d.moved && Math.abs(dx) < 3) return;
        if (!d.moved) { d.moved = true; api.beginEdit(); el.classList.add('drag'); }
        const r = api.range(path), per = (r[1] - r[0]) / 300 * (e.shiftKey ? 10 : e.ctrlKey ? 0.1 : 1);
        api.set(path, d.v + dx * per);
        el.textContent = api.format(path);
      });
      el.addEventListener('pointerup', () => {
        const d = valueDrag; valueDrag = null; if (!d) return;
        el.classList.remove('drag');
        if (d.moved) { api.endEdit(); T.render(); return; }
        const input = AsenaUI.h('input', 'tl-edit mono'); input.value = api.format(path);
        el.replaceWith(input); input.focus(); input.select();
        let done = false;
        const finish = commit => {
          if (done) return; done = true;
          const v = parseFloat(input.value);
          if (commit && !isNaN(v)) { api.beginEdit(); api.set(path, v); api.endEdit(); }
          T.render();
        };
        input.addEventListener('keydown', ev => { ev.stopPropagation(); if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); });
        input.addEventListener('blur', () => finish(true));
      });
    }
    function refreshValues() { treeEl.querySelectorAll('.tl-val').forEach(v => { v.textContent = api.format(v.dataset.path); }); }
    function jump(keys, dir) {
      if (!keys || !keys.length) return;
      const f = api.frame();
      const k = dir > 0 ? keys.find(x => x.f > f) : keys.slice().reverse().find(x => x.f < f);
      if (k) api.setFrame(k.f);
    }

    // ---------------------------------------------------------------- dope sheet geometry
    function keyHits() { // [{x, y, key, keys, row}] for every visible diamond
      const out = [];
      rowsNow().forEach((r, i) => {
        const y = RULER + i * ROW + ROW / 2 - scrollY;
        if (y < RULER - ROW || y > H() + ROW) return;
        if (r.group) {
          const byF = {};
          r.children.forEach(p => (api.keys(p) || []).forEach(k => { (byF[k.f] = byF[k.f] || []).push({ k, keys: api.keys(p) }); }));
          Object.keys(byF).forEach(f => out.push({ x: fx(+f), y, group: byF[f], row: r }));
        } else (api.keys(r.path) || []).forEach(k => out.push({ x: fx(k.f), y, key: k, keys: api.keys(r.path), row: r }));
      });
      return out;
    }
    const hitKeys = h => (h.group ? h.group.map(o => o.k) : [h.key]);
    const isSel = h => hitKeys(h).every(k => sel.has(k));

    // ---------------------------------------------------------------- graph geometry
    function graphPaths() {
      const chosen = Array.from(graphSel).filter(p => api.keys(p) && api.keys(p).length);
      return chosen.length ? chosen : api.defaultGraphPaths();
    }
    let frozen = null; // graph view locked while dragging, so the key stays under the cursor (AE does the same)
    function rangeOf(p) {
      if (frozen && frozen[p]) return frozen[p];
      const ks = api.keys(p) || [];
      let lo = Infinity, hi = -Infinity;
      for (let f = 1; f <= api.frames(); f += Math.max(1, api.frames() / 200)) { const v = AsenaAnim.evaluate(ks, f, 0); lo = Math.min(lo, v); hi = Math.max(hi, v); }
      ks.forEach((k, i) => { lo = Math.min(lo, k.v); hi = Math.max(hi, k.v);
        ['in', 'out'].forEach(s => { const hp = AsenaAnim.handlePos(ks, i, s); lo = Math.min(lo, hp.v); hi = Math.max(hi, hp.v); }); });
      // never zoom in tighter than a quarter of the property's normal range: a lone key must stay draggable
      const soft = api.range(p), minSpan = (soft[1] - soft[0]) * 0.25;
      if (hi - lo < minSpan) { const c = (hi + lo) / 2; lo = c - minSpan / 2; hi = c + minSpan / 2; }
      const pad = (hi - lo) * 0.12;
      return [lo - pad, hi + pad];
    }
    function graphMap(range) {
      const top = RULER + 12, bot = H() - 12;
      return { vy: v => bot - (v - range[0]) / (range[1] - range[0]) * (bot - top), yv: y => range[0] + (bot - y) / (bot - top) * (range[1] - range[0]) };
    }
    function graphHits() {
      const out = [];
      graphPaths().forEach(p => {
        const ks = api.keys(p), range = rangeOf(p), m = graphMap(range);
        ks.forEach((k, i) => {
          out.push({ x: fx(k.f), y: m.vy(k.v), key: k, keys: ks, path: p, range });
          if (sel.has(k)) ['in', 'out'].forEach(s => {
            if ((s === 'in' && i === 0) || (s === 'out' && i === ks.length - 1)) return;
            const hp = AsenaAnim.handlePos(ks, i, s);
            out.push({ x: fx(hp.f), y: m.vy(hp.v), handle: s, key: k, keys: ks, idx: i, path: p, range });
          });
        });
      });
      return out;
    }

    // ---------------------------------------------------------------- drawing
    function draw() {
      const d = devicePixelRatio, w = W(), hh = H();
      if (canvas.width !== Math.round(w * d) || canvas.height !== Math.round(hh * d)) { canvas.width = Math.round(w * d); canvas.height = Math.round(hh * d); }
      g.setTransform(d, 0, 0, d, 0, 0);
      g.clearRect(0, 0, w, hh);
      const n = api.frames();
      if (!n) return;
      // rows
      if (mode === 'dope') rowsNow().forEach((r, i) => {
        const y = RULER + i * ROW - scrollY;
        if (r.group) { g.fillStyle = 'rgba(255,255,255,.025)'; g.fillRect(0, y, w, ROW); }
        g.fillStyle = 'rgba(255,255,255,.04)'; g.fillRect(0, y + ROW - 1, w, 1);
      });
      // frame grid
      const step = niceStep(n, w);
      g.font = '500 10px "JetBrains Mono", monospace'; g.textBaseline = 'middle';
      for (let f = 1; f <= n; f += step) {
        const x = Math.round(fx(f)) + 0.5;
        g.fillStyle = 'rgba(255,255,255,.05)'; g.fillRect(x, RULER, 1, hh - RULER);
        g.fillStyle = '#7a8390'; g.fillText(String(f), x + 3, RULER / 2);
        g.fillStyle = 'rgba(255,255,255,.18)'; g.fillRect(x, RULER - 7, 1, 7);
      }
      g.fillStyle = 'rgba(255,255,255,.06)'; g.fillRect(0, RULER - 1, w, 1);
      if (mode === 'dope') drawDope(); else drawGraph();
      // marquee
      if (drag && drag.marquee) {
        const r = rect(drag.x0, drag.y0, drag.x1, drag.y1);
        g.fillStyle = 'rgba(127,168,255,.12)'; g.strokeStyle = 'rgba(127,168,255,.8)'; g.lineWidth = 1;
        g.fillRect(r.x, r.y, r.w, r.h); g.strokeRect(r.x + 0.5, r.y + 0.5, r.w, r.h);
      }
      // playhead
      const px = Math.round(fx(api.frame())) + 0.5;
      g.fillStyle = '#f4f4f5'; g.fillRect(px - 0.5, RULER - 4, 1.5, hh);
      g.beginPath(); g.moveTo(px - 6, 2); g.lineTo(px + 6, 2); g.lineTo(px + 6, 12); g.lineTo(px, RULER - 4); g.lineTo(px - 6, 12); g.closePath(); g.fill();
    }
    function diamond(x, y, r, fill, stroke) {
      g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath();
      g.fillStyle = fill; g.fill(); if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1.5; g.stroke(); }
    }
    function drawDope() {
      keyHits().forEach(hk => {
        const s = isSel(hk), hold = !hk.group && hk.key.out === 'hold', ease = !hk.group && (hk.key.in === 'bezier' || hk.key.out === 'bezier');
        const r = hk.group ? 4.5 : 5.5;
        const on = '#ffffff', off = hk.group ? '#6b6b70' : '#9a9aa0', ring = s ? 'rgba(255,255,255,.45)' : null;
        if (hold) { g.fillStyle = s ? on : off; g.fillRect(hk.x - r * 0.8, hk.y - r * 0.8, r * 1.6, r * 1.6); }
        else if (ease) { g.beginPath(); g.arc(hk.x, hk.y, r * 0.9, 0, Math.PI * 2); g.fillStyle = s ? on : off; g.fill(); }
        else diamond(hk.x, hk.y, r, s ? on : off, null);
        if (ring) { g.beginPath(); g.arc(hk.x, hk.y, r + 3, 0, Math.PI * 2); g.strokeStyle = ring; g.lineWidth = 1; g.stroke(); }
      });
    }
    function drawGraph() {
      const paths = graphPaths();
      if (!paths.length) {
        g.fillStyle = '#7a8390'; g.font = '500 12px Inter, sans-serif'; g.textAlign = 'center';
        g.fillText('No animated properties. Click a stopwatch to start animating.', W() / 2, (H() + RULER) / 2); g.textAlign = 'left';
        return;
      }
      { // value axis for the first curve
        const r0 = rangeOf(paths[0]), m0 = graphMap(r0), row0 = api.rows().find(r => r.path === paths[0]);
        g.font = '500 10px "JetBrains Mono", monospace'; g.textBaseline = 'middle';
        for (let i = 0; i <= 4; i++) {
          const v = r0[0] + (r0[1] - r0[0]) * i / 4, y = Math.round(m0.vy(v)) + 0.5;
          g.fillStyle = 'rgba(255,255,255,.05)'; g.fillRect(PAD, y, W() - PAD * 2, 1);
          g.fillStyle = '#7b7b80'; g.textAlign = 'right'; g.fillText(v.toFixed(Math.abs(r0[1] - r0[0]) < 5 ? 2 : 0), W() - PAD - 2, y - 7);
        }
        g.textAlign = 'left';
        if (row0) { g.fillStyle = '#7b7b80'; g.fillText('values: ' + row0.fullLabel, W() - PAD - 260, H() - 8); }
      }
      paths.forEach((p, i) => {
        const ks = api.keys(p), range = rangeOf(p), m = graphMap(range), row = api.rows().find(r => r.path === p);
        const col = colorOf(row || {}, i);
        g.strokeStyle = col; g.lineWidth = 1.6; g.beginPath();
        for (let x = PAD; x <= W() - PAD; x += 2) { const y = m.vy(AsenaAnim.evaluate(ks, xf(x), 0)); x === PAD ? g.moveTo(x, y) : g.lineTo(x, y); }
        g.stroke();
        g.fillStyle = col; g.font = '600 10.5px Inter, sans-serif';
        g.fillText((row ? row.fullLabel : p), PAD + 4, RULER + 14 + i * 14);
      });
      graphHits().forEach(hk => {
        if (hk.handle) {
          const kx = fx(hk.key.f), ky = graphMap(hk.range).vy(hk.key.v);
          g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 1; g.beginPath(); g.moveTo(kx, ky); g.lineTo(hk.x, hk.y); g.stroke();
          g.beginPath(); g.arc(hk.x, hk.y, 3.5, 0, Math.PI * 2); g.fillStyle = '#ffffff'; g.fill();
        } else {
          const s = sel.has(hk.key);
          g.fillStyle = s ? '#ffffff' : '#0b0b0c'; g.strokeStyle = s ? '#ffffff' : '#9a9aa0'; g.lineWidth = 1.5;
          g.fillRect(hk.x - 4, hk.y - 4, 8, 8); g.strokeRect(hk.x - 4, hk.y - 4, 8, 8);
        }
      });
    }
    function niceStep(n, w) { const target = n / Math.max(1, w / 64); return [1, 2, 5, 10, 12, 24, 25, 30, 48, 50, 60, 100, 120, 250, 500, 1000].find(s => s >= target) || 1000; }
    function rect(x0, y0, x1, y1) { return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }; }

    // ---------------------------------------------------------------- interaction
    function pos(e) { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    function hitAt(p) {
      const hits = mode === 'dope' ? keyHits() : graphHits();
      let best = null, bd = 9;
      hits.forEach(hk => { const d = Math.max(Math.abs(hk.x - p.x), Math.abs(hk.y - p.y)); if (d < bd) { bd = d; best = hk; } });
      return best;
    }
    canvas.addEventListener('pointerdown', e => {
      if (!api.frames() || e.button === 2) return;
      const p = pos(e);
      canvas.setPointerCapture(e.pointerId);
      if (p.y < RULER) { drag = { scrub: true }; api.setFrame(Math.round(AsenaUI.clamp(xf(p.x), 1, api.frames()))); return; }
      const hk = hitAt(p);
      if (!hk) { if (!e.shiftKey) sel.clear(); drag = { marquee: true, x0: p.x, y0: p.y, x1: p.x, y1: p.y, add: e.shiftKey }; draw(); api.selectionChanged(); return; }
      if (mode === 'graph') { frozen = {}; graphPaths().forEach(gp => { frozen[gp] = rangeOf(gp); }); }
      if (hk.handle) { api.beginEdit(); drag = { handle: hk, moved: false }; return; }
      const ks = hitKeys(hk);
      if (e.shiftKey) { const all = ks.every(k => sel.has(k)); ks.forEach(k => (all ? sel.delete(k) : sel.add(k))); }
      else if (!ks.every(k => sel.has(k))) { sel.clear(); ks.forEach(k => sel.add(k)); }
      api.selectionChanged();
      // each key moves in its own curve's value scale
      const spanOf = new Map();
      if (mode === 'graph') graphPaths().forEach(gp => { const r = rangeOf(gp); (api.keys(gp) || []).forEach(k => spanOf.set(k, r[1] - r[0])); });
      const start = []; sel.forEach(k => start.push({ k, f: k.f, v: k.v, span: spanOf.get(k) || 0 }));
      drag = { move: true, x0: p.x, y0: p.y, start, moved: false, path: hk.path };
      draw();
    });
    canvas.addEventListener('pointermove', e => {
      if (!drag) return;
      const p = pos(e);
      if (drag.scrub) { api.setFrame(Math.round(AsenaUI.clamp(xf(p.x), 1, api.frames()))); return; }
      if (drag.marquee) { drag.x1 = p.x; drag.y1 = p.y; draw(); return; }
      if (drag.handle) {
        if (!drag.moved) drag.moved = true;
        const hk = drag.handle, m = graphMap(hk.range);
        AsenaAnim.setHandle(hk.key, hk.handle, xf(p.x) - hk.key.f, m.yv(p.y) - hk.key.v, AsenaAnim.segLen(hk.keys, hk.idx, hk.handle));
        api.changed(); return;
      }
      if (drag.move) {
        const df = Math.round(xf(p.x) - xf(drag.x0));
        if (!drag.moved && Math.abs(p.x - drag.x0) < 3 && Math.abs(p.y - drag.y0) < 3) return;
        if (!drag.moved) { drag.moved = true; api.beginEdit(); }
        const minF = Math.min.apply(null, drag.start.map(s => s.f)), maxF = Math.max.apply(null, drag.start.map(s => s.f));
        const d = AsenaUI.clamp(df, 1 - minF, api.frames() - maxF);
        const top = RULER + 12, bot = H() - 12, frac = (drag.y0 - p.y) / Math.max(1, bot - top); // fraction of graph height moved
        drag.start.forEach(s => { s.k.f = s.f + d; if (mode === 'graph' && !e.shiftKey) s.k.v = s.v + frac * s.span; }); // Shift: time only
        api.changed();
      }
    });
    canvas.addEventListener('pointerup', () => {
      if (!drag) return;
      const d = drag; drag = null;
      if (d.marquee) {
        const r = rect(d.x0, d.y0, d.x1, d.y1);
        (mode === 'dope' ? keyHits() : graphHits().filter(x => !x.handle)).forEach(hk => {
          if (hk.x >= r.x && hk.x <= r.x + r.w && hk.y >= r.y && hk.y <= r.y + r.h) hitKeys(hk).forEach(k => sel.add(k));
        });
        api.selectionChanged();
      }
      if (d.move && d.moved) { api.resolveKeys(new Set(d.start.map(s => s.k))); api.endEdit(); }
      if (d.handle && d.moved) api.endEdit();
      frozen = null; // re-fit the view now that the edit is done
      draw();
    });
    // double-click: add a keyframe. Dope sheet: on that row. Graph: on the nearest curve, at its current value.
    canvas.addEventListener('dblclick', e => {
      const p = pos(e); if (p.y < RULER) return;
      const f = Math.round(AsenaUI.clamp(xf(p.x), 1, api.frames()));
      let path = null;
      if (mode === 'dope') { const r = rowsNow()[Math.floor((p.y - RULER + scrollY) / ROW)]; if (r && !r.group) path = r.path; }
      else {
        let bd = 30;
        graphPaths().forEach(gp => { const m = graphMap(rangeOf(gp)), y = m.vy(AsenaAnim.evaluate(api.keys(gp), f, 0)); if (Math.abs(y - p.y) < bd) { bd = Math.abs(y - p.y); path = gp; } });
      }
      if (path) api.addKeyAt(path, f);
    });
    canvas.addEventListener('contextmenu', e => {
      e.preventDefault();
      const hk = hitAt(pos(e));
      if (hk && !hk.handle) { const ks = hitKeys(hk); if (!ks.every(k => sel.has(k))) { sel.clear(); ks.forEach(k => sel.add(k)); } api.selectionChanged(); draw(); }
      const none = !sel.size;
      AsenaUI.contextMenu(e.clientX, e.clientY, [
        { label: 'Easy Ease', keys: 'F9', run: () => T.ease(), disabled: none },
        { label: 'Easy Ease In', keys: 'Shift+F9', run: () => T.ease('in'), disabled: none },
        { label: 'Easy Ease Out', keys: 'Ctrl+Shift+F9', run: () => T.ease('out'), disabled: none },
        { label: 'Linear', keys: 'Ctrl+Alt+L', run: () => T.linear(), disabled: none },
        { label: 'Toggle Hold', keys: 'Ctrl+Alt+H', run: () => T.hold(), disabled: none },
        '-',
        { label: 'Select All Keyframes', keys: 'Ctrl+A', run: () => T.selectAll() },
        { label: 'Delete Keyframes', keys: 'Del', run: () => T.deleteSelected(), disabled: none },
      ]);
    });
    canvas.addEventListener('wheel', e => { treeEl.scrollTop += e.deltaY; e.preventDefault(); }, { passive: false });

    // ---------------------------------------------------------------- commands
    function edit(fn) { if (!sel.size) return false; api.beginEdit(); sel.forEach(fn); api.endEdit(); api.changed(); return true; }
    T.ease = side => edit(k => AsenaAnim.easyEase(k, side));
    T.linear = () => edit(k => AsenaAnim.makeLinear(k));
    T.hold = () => edit(k => AsenaAnim.toggleHold(k));
    T.deleteSelected = () => {
      if (!sel.size) return false;
      api.beginEdit(); api.deleteKeys(sel); sel.clear(); api.endEdit(); api.changed(); api.selectionChanged(); return true;
    };
    T.selectAll = () => { sel.clear(); api.allPaths().forEach(p => (api.keys(p) || []).forEach(k => sel.add(k))); api.selectionChanged(); draw(); };
    T.clearSelection = () => { sel.clear(); draw(); };
    T.selection = () => sel;
    T.setMode = m => { mode = m; draw(); };
    T.mode = () => mode;
    T.render = () => { if (valueDrag) refreshValues(); else renderTree(); draw(); };
    T.draw = draw;
    T.hits = () => (mode === 'dope' ? keyHits() : graphHits()); // canvas-relative, for tests
    T.debug = () => (drag ? { move: !!drag.move, handle: drag.handle ? drag.handle.handle : null, marquee: !!drag.marquee, moved: !!drag.moved, n: drag.start ? drag.start.length : 0, spans: drag.start ? drag.start.map(s => s.span) : [] } : null);
    T.jumpKey = dir => {
      const f = api.frame(), all = [];
      api.allPaths().forEach(p => (api.keys(p) || []).forEach(k => all.push(k.f)));
      all.sort((a, b) => a - b);
      const t = dir > 0 ? all.find(x => x > f) : all.reverse().find(x => x < f);
      if (t) api.setFrame(t);
    };
    new ResizeObserver(draw).observe(canvas);
  }

  global.AsenaTimeline = Timeline;
})(window);

// ASENA Relight: drives the native "ASENA Relight" effect (native/ae) on the user's own footage layer. ExtendScript (ES3).
// Nothing is added to the timeline: the effect reads its passes from disk through a link file the panel writes.

var PG_FX = 'ASENA Relight';
// effect parameter ids (must match the enum in native/ae/AsenaRelight.cpp)
var PG_P = { LINK: 1, KEEPLOOK: 3, ORIGINAL: 4, AMBIENT: 5, AMBCOLOR: 6, EXPOSURE: 7, CONTRAST: 8, SATURATION: 9, DEPTHSCALE: 10,
  NORMALSTR: 11, RIM: 12, SHADOWS: 13, USEMATTE: 14, BACKGROUND: 15, FOG: 16, FOGSTART: 17, FOGCOLOR: 18, LIGHT0: 20, LCOUNT: 17 };
var PG_L = { ON: 1, TYPE: 2, POS: 3, Z: 4, TARGET: 5, AZ: 6, EL: 7, COLOR: 8, KELVIN: 9, INTENSITY: 10, RADIUS: 11, CONE: 12,
  SOFT: 13, GLOW: 14, SHADOWS: 15 };
var PG_READ = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]; // look values the panel shows

// Parameter id -> property, built with ONE walk of the effect and reused across calls (walking ~90 properties
// per value was what made every edit and poll slow). Rebuilt when the effect object is no longer valid.
var PG_IDX = null;
function pg_index(fx) {
  var key = fx.parentProperty.parentProperty.id + ':' + fx.propertyIndex; // layer id : effect slot (wrappers differ per call)
  try { if (PG_IDX && PG_IDX.key === key && PG_IDX.map[PG_P.LINK].matchName) return PG_IDX.map; } catch (e) {}
  var map = {}, pre = PG_FX + '-';
  (function walk(g) {
    for (var i = 1; i <= g.numProperties; i++) {
      var p = g.property(i);
      if (p.propertyType === PropertyType.PROPERTY) { if (p.matchName.indexOf(pre) === 0) map[parseInt(p.matchName.substr(pre.length), 10)] = p; }
      else walk(p);
    }
  })(fx);
  PG_IDX = { key: key, map: map };
  return map;
}
function pg_fxParam(fx, id) { return pg_index(fx)[id] || null; }
function pg_setParam(fx, id, v, t) {
  var p = pg_fxParam(fx, id); if (!p) throw new Error('ASENA Relight parameter ' + id + ' not found');
  if (p.numKeys > 0) p.setValueAtTime(t, v); else p.setValue(v);
}
function pg_layerById(comp, id) { for (var i = 1; i <= comp.numLayers; i++) if (comp.layer(i).id === id) return comp.layer(i); return null; }
function pg_effectOf(L) { var fx = L.property('ADBE Effect Parade'); for (var i = 1; i <= fx.numProperties; i++) if (fx.property(i).matchName === PG_FX) return fx.property(i); return null; }
// The relit layer: the given layer id if it carries the effect, else the first layer in the comp that does.
function pg_fxTarget(comp, layerId) {
  var L = layerId ? pg_layerById(comp, layerId) : null;
  if (L && pg_effectOf(L)) return L;
  for (var i = 1; i <= comp.numLayers; i++) if (comp.layer(i) instanceof AVLayer && pg_effectOf(comp.layer(i))) return comp.layer(i);
  return null;
}

// Render the selected layer in its OWN pixel space (masks, Roto Brush and effects included, transform and our
// effect excluded), so the passes line up with what the effect receives. Returns the layer-time offset of frame 1.
function pg_renderLayerSpace(outPath) {
  var sel = $.global.PG_SEL, tmp = null, rq = null, paused = [];
  try {
    if (!sel) return pg_err('Select a layer first');
    var comp = sel.comp, L = sel.layer, W = L.width, H = L.height;
    tmp = app.project.items.addComp('ASENA Render', W, H, L.source ? L.source.pixelAspect : 1, comp.duration, comp.frameRate);
    L.copyToComp(tmp);
    var c = tmp.layer(1);
    c.enabled = true; try { c.parent = null; } catch (e0) {}
    if (c.threeDLayer) c.threeDLayer = false;
    var fx = pg_effectOf(c); if (fx) fx.remove();
    var tr = c.property('ADBE Transform Group');
    for (var i = 1; i <= tr.numProperties; i++) {
      var p = tr.property(i);
      try { while (p.numKeys > 0) p.removeKey(1); if (p.expressionEnabled) p.expression = ''; } catch (e1) {}
    }
    var ap = c.transform.anchorPoint.value;
    try { c.transform.position.dimensionsSeparated = false; } catch (e5) {} // "Separate Dimensions" layers
    c.transform.position.setValue([ap[0], ap[1]]);
    c.transform.scale.setValue([100, 100]);
    c.transform.rotation.setValue(0);
    c.transform.opacity.setValue(100);
    rq = app.project.renderQueue.items.add(tmp);
    rq.timeSpanStart = L.inPoint;
    rq.timeSpanDuration = L.outPoint - L.inPoint;
    var om = rq.outputModule(1), want = ['High Quality with Alpha', 'Lossless with Alpha'], tpl = null;
    for (var a = 0; a < want.length && !tpl; a++) for (var b = 0; b < om.templates.length; b++) if (om.templates[b] === want[a]) { tpl = want[a]; break; }
    if (!tpl) return pg_err('No "High Quality with Alpha" or "Lossless with Alpha" output template found');
    om.applyTemplate(tpl);
    var prev = new File(outPath); if (prev.exists) prev.remove();
    om.file = new File(outPath);
    var q = app.project.renderQueue;
    for (var k = 1; k <= q.numItems; k++) { var it = q.item(k); if (it !== rq && it.status === RQItemStatus.QUEUED) { it.render = false; paused.push(it); } }
    q.render();
    return pg_str({ ok: true, file: om.file.fsName, offset: L.inPoint - L.startTime, width: W, height: H });
  } catch (e) {
    return pg_err(e);
  } finally {
    for (var r = 0; r < paused.length; r++) try { paused[r].render = true; } catch (e2) {}
    try { if (rq) rq.remove(); } catch (e3) {}
    try { if (tmp) tmp.remove(); } catch (e4) {}
  }
}

// Put the effect on the layer (or reuse the one there) and point it at a pass set. One undo step.
function pg_applyEffect(compId, layerId, linkId) {
  var undo = false;
  try {
    var comp = pg_comp(compId), L = comp ? pg_layerById(comp, layerId) : null;
    if (!L) return pg_err('The source layer is gone. Select it and relight again.');
    var parade = L.property('ADBE Effect Parade');
    if (!pg_effectOf(L) && !parade.canAddProperty(PG_FX)) return pg_err('The ASENA Relight effect is not installed. Run install-ae.ps1, then restart After Effects.');
    app.beginUndoGroup('ASENA: Apply Relight'); undo = true;
    // clean up the layer-based setup of earlier versions
    for (var i = comp.numLayers; i >= 1; i--) {
      var o = comp.layer(i);
      if (o.comment === 'asena-pass' || o.comment === 'asena-relight') { o.locked = false; o.remove(); }
    }
    var fx = pg_effectOf(L) || parade.addProperty(PG_FX);
    pg_setParam(fx, PG_P.LINK, linkId, comp.time);
    app.endUndoGroup(); undo = false;
    pg_showHandles(L, fx);
    return pg_str({ ok: true });
  } catch (e) { if (undo) try { app.endUndoGroup(); } catch (e2) {} return pg_err(e); }
}
// Select the layer and its effect so the light Position / Aim At handles show in the Composition panel.
function pg_showHandles(L, fx) {
  try {
    var comp = L.containingComp;
    for (var i = 1; i <= comp.numLayers; i++) comp.layer(i).selected = false;
    L.selected = true; fx.selected = true;
  } catch (e) {}
}

// Everything the panel shows: look values and the four light slots at the current time.
function pg_fxState(compId, layerId) {
  try {
    var comp = pg_comp(compId); if (!comp) return pg_str({ ok: true, fx: false, noComp: true });
    var L = pg_fxTarget(comp, layerId);
    if (!L) return pg_str({ ok: true, fx: false });
    var fx = pg_effectOf(L), t = comp.time, out = { ok: true, fx: true, compId: comp.id, comp: comp.name, layerId: L.id, layer: L.name, width: L.width, height: L.height, look: {}, lights: [] };
    var val = function (id) { var p = pg_fxParam(fx, id); return p ? p.valueAtTime(t, false) : null; };
    var keyed = function (id) { var p = pg_fxParam(fx, id); return p ? p.numKeys > 0 : false; };
    for (var i = 0; i < PG_READ.length; i++) out.look[PG_READ[i]] = val(PG_READ[i]);
    out.link = val(PG_P.LINK);
    for (var s = 0; s < 4; s++) {
      var b = PG_P.LIGHT0 + s * PG_P.LCOUNT, l = {}, k = {};
      for (var n in PG_L) if (PG_L.hasOwnProperty(n)) { l[n] = val(b + PG_L[n]); k[n] = keyed(b + PG_L[n]); }
      l.keyed = k; out.lights.push(l);
    }
    out.time = t;
    return pg_str(out);
  } catch (e) { return pg_err(e); }
}

// Set many effect values. json: { values: [[id, value], ...], undo: 'name' }. One undo step, unless a drag
// group is open (pg_fxBegin ... pg_fxEnd), which makes a whole drag one undo step.
var PG_GROUP_OPEN = false;
function pg_fxSet(compId, layerId, json) {
  var own = false;
  try {
    var comp = pg_comp(compId), L = comp ? pg_fxTarget(comp, layerId) : null;
    if (!L) return pg_err('No ASENA Relight effect in this composition. Use Relight Selected Layer first.');
    var o = eval('(' + json + ')'), fx = pg_effectOf(L), t = comp.time;
    if (!PG_GROUP_OPEN) { app.beginUndoGroup(o.undo || 'ASENA: Edit'); own = true; }
    var failed = []; // one value that cannot be set (locked by an expression, ...) must not stop the rest of a look
    for (var i = 0; i < o.values.length; i++) { try { pg_setParam(fx, o.values[i][0], o.values[i][1], t); } catch (e3) { failed.push(o.values[i][0]); } }
    if (own) app.endUndoGroup();
    return pg_str(failed.length ? { ok: false, error: failed.length + " value(s) could not be set (they may have expressions). The rest were applied." } : { ok: true });
  } catch (e) { if (own) try { app.endUndoGroup(); } catch (e2) {} return pg_err(e); }
}
function pg_fxBegin(name) { if (PG_GROUP_OPEN) app.endUndoGroup(); app.beginUndoGroup(name); PG_GROUP_OPEN = true; return pg_str({ ok: true }); }
function pg_fxEnd() { if (PG_GROUP_OPEN) { PG_GROUP_OPEN = false; app.endUndoGroup(); } return pg_str({ ok: true }); }
// Edit > Undo / Redo, exactly as if the user pressed Ctrl+Z in After Effects (the panel has the keyboard focus).
var PG_CMD_UNDO = 16, PG_CMD_REDO = 2035;
function pg_aeUndo(redo) {
  try { pg_fxEnd(); app.executeCommand(redo ? PG_CMD_REDO : PG_CMD_UNDO); return pg_str({ ok: true }); }
  catch (e) { return pg_err(e); }
}

// Add a keyframe (or remove the one at the current time) on a light value.
function pg_fxKey(compId, layerId, id) {
  try {
    var comp = pg_comp(compId), L = pg_fxTarget(comp, layerId), p = pg_fxParam(pg_effectOf(L), id), t = comp.time;
    app.beginUndoGroup('ASENA: Keyframe');
    var at = p.numKeys > 0 ? p.nearestKeyIndex(t) : 0;
    if (at && Math.abs(p.keyTime(at) - t) < comp.frameDuration / 2) p.removeKey(at); else p.setValueAtTime(t, p.valueAtTime(t, false));
    app.endUndoGroup();
    return pg_str({ ok: true });
  } catch (e) { try { app.endUndoGroup(); } catch (e2) {} return pg_err(e); }
}
function pg_fxSelect(compId, layerId) {
  try { var comp = pg_comp(compId), L = pg_fxTarget(comp, layerId); if (L) { comp.openInViewer(); pg_showHandles(L, pg_effectOf(L)); } return pg_str({ ok: true }); }
  catch (e) { return pg_err(e); }
}

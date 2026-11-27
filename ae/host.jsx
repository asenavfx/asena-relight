// Asena Relight - After Effects side (ExtendScript, ES3). Called from the panel via evalScript.

function pg_str(v) { // JSON writer (ExtendScript has no reliable JSON object)
  if (v === null || v === undefined) return 'null';
  var t = typeof v;
  if (t === 'number') return isFinite(v) ? String(v) : '0';
  if (t === 'boolean') return v ? 'true' : 'false';
  if (t === 'string') return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n') + '"';
  var parts = [], i;
  if (v instanceof Array) { for (i = 0; i < v.length; i++) parts.push(pg_str(v[i])); return '[' + parts.join(',') + ']'; }
  for (var k in v) if (v.hasOwnProperty(k)) parts.push('"' + k + '":' + pg_str(v[k]));
  return '{' + parts.join(',') + '}';
}
function pg_err(e) { return pg_str({ ok: false, error: String(e) }); }

function pg_selectedLayer() {
  try {
    var comp = app.project.activeItem;
    if (!(comp instanceof CompItem)) return pg_err('Open a composition and select one layer');
    if (comp.selectedLayers.length !== 1) return pg_err('Select exactly one layer');
    var L = comp.selectedLayers[0];
    if (!(L instanceof AVLayer)) return pg_err('Select a footage or precomp layer');
    if (!app.project.file) return pg_err('Save the project first: passes are stored in an "Asena Relight" folder next to it');
    $.global.PG_SEL = { comp: comp, layer: L };
    return pg_str({
      ok: true, compName: comp.name, compId: comp.id, layerIndex: L.index, layerId: L.id, layerName: L.name, inPoint: L.inPoint,
      projectDir: app.project.file.parent.fsName,
      safeName: ('ASENA_' + L.name.replace(/\.[A-Za-z0-9]{2,4}$/, '')).replace(/[^A-Za-z0-9_\-]+/g, '_').substr(0, 60),
      width: comp.width, height: comp.height, fps: comp.frameRate
    });
  } catch (e) { return pg_err(e); }
}

// Render the selected layer exactly as seen (Roto Brush, masks, effects) at comp size/fps, with alpha.
function pg_renderLayer(outPath) {
  var sel = $.global.PG_SEL, tmp = null, rq = null, paused = [];
  try {
    if (!sel) return pg_err('Select a layer first');
    var comp = sel.comp, L = sel.layer;
    tmp = app.project.items.addComp('ASENA Render', comp.width, comp.height, comp.pixelAspect, comp.duration, comp.frameRate);
    L.copyToComp(tmp);
    tmp.layer(1).enabled = true;
    rq = app.project.renderQueue.items.add(tmp);
    rq.timeSpanStart = L.inPoint;
    rq.timeSpanDuration = L.outPoint - L.inPoint;
    var om = rq.outputModule(1), want = ['High Quality with Alpha', 'Lossless with Alpha'], tpl = null;
    for (var i = 0; i < want.length && !tpl; i++)
      for (var j = 0; j < om.templates.length; j++) if (om.templates[j] === want[i]) { tpl = want[i]; break; }
    if (!tpl) return pg_err('No "High Quality with Alpha" or "Lossless with Alpha" output template found');
    om.applyTemplate(tpl);
    var prev = new File(outPath); if (prev.exists) prev.remove(); // re-running must not stop on an overwrite dialog
    om.file = new File(outPath);
    var q = app.project.renderQueue;
    for (var k = 1; k <= q.numItems; k++) { // only render ours
      var it = q.item(k);
      if (it !== rq && it.status === RQItemStatus.QUEUED) { it.render = false; paused.push(it); }
    }
    q.render();
    var file = om.file.fsName;
    return pg_str({ ok: true, file: file, inPoint: L.inPoint });
  } catch (e) {
    return pg_err(e);
  } finally {
    for (var p = 0; p < paused.length; p++) try { paused[p].render = true; } catch (e2) {}
    try { if (rq) rq.remove(); } catch (e3) {}
    try { if (tmp) tmp.remove(); } catch (e4) {}
  }
}

// Import the relit video above the original layer, plus a "Passes" precomp holding every pass.
function pg_importResult(json) {
  try {
    var o = eval('(' + json + ')'); // produced by our own panel via JSON.stringify
    var sel = $.global.PG_SEL;
    if (!sel) return pg_err('Select a layer first');
    var comp = sel.comp, L = sel.layer;
    app.beginUndoGroup('Asena Relight: add relit layer');
    var folder = app.project.items.addFolder('Asena - ' + L.name);

    var relit = app.project.importFile(new ImportOptions(new File(o.file)));
    relit.parentFolder = folder;
    relit.mainSource.conformFrameRate = comp.frameRate;

    var pc = app.project.items.addComp('Passes - ' + L.name, comp.width, comp.height, comp.pixelAspect,
      o.frames / comp.frameRate, comp.frameRate);
    pc.parentFolder = folder;
    for (var name in o.passes) {
      if (!o.passes.hasOwnProperty(name)) continue;
      var io = new ImportOptions(new File(o.passesDir + '/' + o.passes[name].replace('%05d', '00001')));
      io.sequence = true;
      io.forceAlphabetical = true;
      var item = app.project.importFile(io);
      item.mainSource.conformFrameRate = comp.frameRate;
      item.parentFolder = folder;
      item.name = name;
      var pl = pc.layers.add(item);
      pl.name = name;
      pl.enabled = name === 'source';
    }

    var rl = comp.layers.add(relit);
    rl.name = L.name + ' (relit)';
    rl.startTime = L.inPoint;
    rl.moveBefore(L);
    var passLayer = comp.layers.add(pc);
    passLayer.startTime = L.inPoint;
    passLayer.enabled = false;
    passLayer.moveAfter(L);
    L.enabled = false; // original stays underneath, switched off
    app.endUndoGroup();
    return pg_str({ ok: true, layer: rl.name });
  } catch (e) {
    try { app.endUndoGroup(); } catch (e2) {}
    return pg_err(e);
  }
}
// ---------------------------------------------------------------- helpers
// Lookups shared by the panel scripts.

function pg_comp(id) { // id 0: the active composition
  if (!id) { var a = app.project.activeItem; return a instanceof CompItem ? a : null; }
  for (var i = 1; i <= app.project.numItems; i++) { var it = app.project.item(i); if (it instanceof CompItem && it.id === id) return it; }
  return null;
}
function pg_item(id) {
  for (var i = 1; i <= app.project.numItems; i++) if (app.project.item(i).id === id) return app.project.item(i);
  return null;
}
function pg_prop(group, names) { // first matching match-name (they differ slightly across AE versions)
  for (var i = 0; i < names.length; i++) { try { var p = group.property(names[i]); if (p) return p; } catch (e) {} }
  return null;
}

try { $.evalFile(new File($.fileName).parent.fsName + '/effect.jsx'); } catch (e) { /* the panel loads effect.jsx itself */ }

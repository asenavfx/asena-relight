// Automated check of the native effect inside a FRESH After Effects (no user project open):
// puts the kitsune source on a layer, links the kitsune passes and applies the effect with the panel's own
// pg_applyEffect, applies each look with pg_fxSet, renders frame 1 of each to PNG, writes fx_test.log, quits.
// Run by tools/ae-fx-test.ps1.
(function () {
  var ROOT = File($.fileName).parent.parent.parent.fsName, // this file lives in ROOT/ae/test
      OUT = ROOT + '/test/ae_fx', PASSES = ROOT + '/test/kitsune_passes';
  new Folder(OUT).create();
  var log = new File(OUT + '/fx_test.log'); log.open('w');
  function w(s) { log.writeln(s); }
  function readText(p) { var f = new File(p); f.encoding = 'UTF-8'; f.open('r'); var s = f.read(); f.close(); return s; }
  try {
    app.beginSuppressDialogs();
    $.evalFile(ROOT + '/ae/host.jsx'); $.evalFile(ROOT + '/ae/effect.jsx');
    app.newProject();
    var man = eval('(' + readText(PASSES + '/manifest.json') + ')');
    var comp = app.project.items.addComp('FX Test', man.width, man.height, 1, 2, man.fps);
    var io = new ImportOptions(new File(PASSES + '/source/source_00001.png')); io.sequence = true; io.forceAlphabetical = true;
    var src = app.project.importFile(io); src.mainSource.conformFrameRate = man.fps;
    var layer = comp.layers.add(src);

    // the link file the panel would write
    var id = 4242424, links = new Folder(Folder.userData.fsName + '/ASENA/links'); links.create();
    var lf = new File(links.fsName + '/' + id + '.txt'); lf.encoding = 'UTF-8'; lf.open('w');
    lf.writeln('dir=' + PASSES); lf.writeln('fps=' + man.fps); lf.writeln('frames=' + man.frames); lf.writeln('offset=0');
    for (var k in man.passes) if (man.passes.hasOwnProperty(k)) lf.writeln(k + '=' + man.passes[k]);
    lf.close();

    var r = eval('(' + pg_applyEffect(comp.id, layer.id, id) + ')');
    w('apply ' + pg_str(r));
    if (!r.ok) throw new Error(r.error);
    if (comp.numLayers !== 1) throw new Error('layers were added: ' + comp.numLayers);
    var fx = pg_effectOf(layer), missing = [];
    for (var pid = 1; pid < 20 + 4 * 17; pid++) if (pid !== 2 && pid !== 19 && (pid - 20) % 17 !== 0 && (pid - 20) % 17 !== 16 && !pg_fxParam(fx, pid)) missing.push(pid);
    w('params missing: ' + missing.length + (missing.length ? ' ' + missing.join(',') : ''));

    var looks = eval('(' + readText(OUT + '/looks.json') + ')');
    function render(name, half) {
      var rq = app.project.renderQueue.items.add(comp);
      rq.timeSpanStart = 0; rq.timeSpanDuration = 1 / man.fps;
      if (half) { try { rq.setSettings({ 'Resolution': 'Half' }); } catch (e0) { w('half setting: ' + e0); } }
      var om = rq.outputModule(1);
      om.applyTemplate('PNG Sequence');
      try { om.setSettings({ 'Video Output': { 'Channels': 'RGB + Alpha' } }); } catch (e1) { w('alpha setting: ' + e1); }
      om.file = new File(OUT + '/' + name + '_[#].png');
      var t0 = new Date().getTime();
      app.project.renderQueue.render();
      w('render ' + name + ' ' + (new Date().getTime() - t0) + ' ms');
      rq.remove();
    }
    for (var i = 0; i < looks.length; i++) {
      var s = eval('(' + pg_fxSet(comp.id, layer.id, pg_str({ undo: 'test', values: looks[i].values })) + ')');
      w('look ' + looks[i].name + ' set ' + pg_str(s));
      render(looks[i].name, false);
      if (i === 0) render('half_' + looks[i].name, true); // same look at Half resolution: lights must stay put
    }
    // the panel's default: original footage kept behind the subject (spill check)
    pg_fxSet(comp.id, layer.id, pg_str({ undo: 'test', values: looks[0].values.concat([[15, 1]]) }));
    render('keepbg_p0', false);
    lf.remove();
    w('DONE');
  } catch (e) { w('ERROR ' + e + (e.line ? ' line ' + e.line : '')); }
  log.close();
  try { app.project.close(CloseOptions.DO_NOT_SAVE_CHANGES); } catch (e2) {}
  app.quit();
})();

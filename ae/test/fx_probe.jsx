// Probe in a fresh AE: (1) can a hidden light control be set right after its light is switched on (same script)?
// (2) does rendering the effect work? Writes fx_probe.log, flushing every line.
(function () {
  var ROOT = File($.fileName).parent.parent.parent.fsName, // this file lives in ROOT/ae/test
      OUT = ROOT + '/test/ae_fx';
  new Folder(OUT).create();
  var logPath = OUT + '/fx_probe.log'; var lf0 = new File(logPath); lf0.open('w'); lf0.close();
  function w(s) { var f = new File(logPath); f.open('a'); f.writeln(s); f.close(); }
  try {
    app.beginSuppressDialogs();
    $.evalFile(ROOT + '/ae/host.jsx'); $.evalFile(ROOT + '/ae/effect.jsx');
    app.newProject();
    var comp = app.project.items.addComp('Probe', 540, 540, 1, 1, 24);
    var L = comp.layers.addSolid([0.5, 0.5, 0.5], 'S', 540, 540, 1, 1);
    var fx = L.property('ADBE Effect Parade').addProperty(PG_FX);
    w('applied');
    var b = PG_P.LIGHT0 + 1 * PG_P.LCOUNT; // light 2 (off by default)
    try { pg_fxParam(fx, b + PG_L.POS).setValue([10, 10]); w('set POS while off: OK'); } catch (e) { w('set POS while off: ' + e); }
    pg_fxParam(fx, b + PG_L.ON).setValue(1); w('ON=1');
    try { pg_fxParam(fx, b + PG_L.POS).setValue([20, 20]); w('set POS right after ON: OK'); } catch (e) { w('set POS right after ON: ' + e); }
    try { pg_fxParam(fx, b + PG_L.CONE).setValue(40); w('set CONE on point light: OK'); } catch (e) { w('set CONE on point light: ' + e); }
    var rq = app.project.renderQueue.items.add(comp);
    rq.timeSpanStart = 0; rq.timeSpanDuration = 1 / 24;
    rq.outputModule(1).applyTemplate('PNG Sequence'); rq.outputModule(1).file = new File(OUT + '/probe_[#].png');
    w('rendering');
    app.project.renderQueue.render();
    w('rendered');
  } catch (e) { w('ERROR ' + e + (e.line ? ' line ' + e.line : '')); }
  try { app.project.close(CloseOptions.DO_NOT_SAVE_CHANGES); } catch (e2) {}
  w('quitting');
  app.quit();
})();

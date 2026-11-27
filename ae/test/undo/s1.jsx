var ROOT = File($.fileName).parent.parent.parent.parent.fsName, LOG = ROOT + "/test/ae_fx/undo.log";
function w(s) { var f = new File(LOG); f.open("a"); f.writeln(s); f.close(); }
function iv() { var c = $.global.UT.comp, L = c.layer(1), fx = pg_effectOf(L); return pg_fxParam(fx, PG_P.LIGHT0 + PG_L.INTENSITY).value; }
function set(v) { return pg_fxSet($.global.UT.comp.id, $.global.UT.comp.layer(1).id, pg_str({ undo: "ASENA: test", values: [[PG_P.LIGHT0 + PG_L.INTENSITY, v]] })); }
(function () { try {
  new Folder(ROOT + "/test/ae_fx").create(); var f0 = new File(LOG); f0.open("w"); f0.close();
  app.beginSuppressDialogs();
  $.evalFile(ROOT + "/ae/host.jsx"); $.evalFile(ROOT + "/ae/effect.jsx");
  app.newProject();
  var comp = app.project.items.addComp("Undo", 540, 540, 1, 1, 24);
  var L = comp.layers.addSolid([0.5, 0.5, 0.5], "S", 540, 540, 1, 1);
  L.property("ADBE Effect Parade").addProperty(PG_FX);
  $.global.UT = { comp: comp };
  w("s1 start intensity=" + iv());
  w("ids: Undo=" + app.findMenuCommandId("Undo") + " Redo=" + app.findMenuCommandId("Redo"));
} catch (e) { w("s1 ERROR " + e + " line " + e.line); } })();

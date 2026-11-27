var ROOT = File($.fileName).parent.parent.parent.parent.fsName, LOG = ROOT + "/test/ae_fx/undo.log";
function w(s) { var f = new File(LOG); f.open("a"); f.writeln(s); f.close(); }
function iv() { var c = $.global.UT.comp, L = c.layer(1), fx = pg_effectOf(L); return pg_fxParam(fx, PG_P.LIGHT0 + PG_L.INTENSITY).value; }
function set(v) { return pg_fxSet($.global.UT.comp.id, $.global.UT.comp.layer(1).id, pg_str({ undo: "ASENA: test", values: [[PG_P.LIGHT0 + PG_L.INTENSITY, v]] })); }
(function () { try {
  app.executeCommand(2035); w("s6 after redo (cmd 2035): intensity=" + iv() + " (7 expected)");
  w("s6 set9 " + set(9)); app.executeCommand(16); w("s6 single set then undo: intensity=" + iv() + " (7 expected)");
} catch (e) { w("s6 ERROR " + e); } })();

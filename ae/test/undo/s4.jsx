var ROOT = File($.fileName).parent.parent.parent.parent.fsName, LOG = ROOT + "/test/ae_fx/undo.log";
function w(s) { var f = new File(LOG); f.open("a"); f.writeln(s); f.close(); }
function iv() { var c = $.global.UT.comp, L = c.layer(1), fx = pg_effectOf(L); return pg_fxParam(fx, PG_P.LIGHT0 + PG_L.INTENSITY).value; }
function set(v) { return pg_fxSet($.global.UT.comp.id, $.global.UT.comp.layer(1).id, pg_str({ undo: "ASENA: test", values: [[PG_P.LIGHT0 + PG_L.INTENSITY, v]] })); }
(function () { try { w("s4 set7 " + set(7) + " intensity=" + iv()); w("s4 end " + pg_fxEnd()); } catch (e) { w("s4 ERROR " + e); } })();

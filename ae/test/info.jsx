// Read-only: write the active comp and its layers to info.log
(function () {
  var ROOT = File($.fileName).parent.parent.parent.fsName; // this file lives in ROOT/ae/test
  var f = new File(ROOT + '/test/ae_rig/info.log');
  new Folder(ROOT + '/test/ae_rig').create();
  f.open('w');
  try {
    var c = app.project.activeItem;
    if (!(c instanceof CompItem)) { for (var i = 1; i <= app.project.numItems; i++) if (app.project.item(i) instanceof CompItem) { c = app.project.item(i); break; } }
    f.writeln('project ' + (app.project.file ? app.project.file.fsName : 'unsaved'));
    f.writeln('comp ' + c.name + ' id=' + c.id + ' ' + c.width + 'x' + c.height + ' fps=' + c.frameRate + ' dur=' + c.duration);
    for (var j = 1; j <= c.numLayers; j++) {
      var L = c.layer(j);
      f.writeln('layer ' + j + ' ' + L.name + ' in=' + L.inPoint + ' out=' + L.outPoint + (L.source && L.source.file ? ' file=' + L.source.file.fsName : '') + (L instanceof LightLayer ? ' LIGHT' : ''));
    }
  } catch (e) { f.writeln('ERR ' + e); }
  f.close();
})();

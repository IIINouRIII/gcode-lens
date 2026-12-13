/* G-code Lens interface. */
(function () {
  'use strict';

  var L = globalThis.GcodeLens;
  var FEATURES = L.FEATURES;
  var COLORS = L.FEATURE_COLORS;
  var LABELS = L.FEATURE_LABELS;
  var TRAVEL_COLOR = '#7d8da6';

  var state = {
    report: null,
    fileName: '',
    fileSize: 0,
    layer: 0,
    playing: false,
    timer: 0,
    showTravel: false,
    single: false,
    view: { zoom: 1, panX: 0, panY: 0 },
    tableRows: 0,
    chartBins: [],
    drag: null
  };

  var el = {};
  ['drop', 'file', 'sampleBtn', 'sampleBtn2', 'openBtn', 'work', 'empty',
    'fileName', 'fileMeta', 'layerNow', 'layerTotal', 'layerSlider', 'playBtn',
    'travelToggle', 'singleToggle', 'travelToggle', 'view', 'canvasWrap', 'legend',
    'timeValue', 'timeNote', 'filValue', 'filNote', 'layerValue', 'layerNote',
    'sizeValue', 'sizeNote', 'nozzle', 'bed', 'generator', 'flavor',
    'featureBars', 'chart', 'layerRows', 'detailMeta', 'copyBtn', 'jsonBtn',
    'csvBtn', 'warnings', 'toast'].forEach(function (id) {
    el[id] = document.getElementById(id);
  });

  function $(id) { return document.getElementById(id); }

  function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }

  function fmt(n, digits) {
    if (!isFinite(n)) return '0';
    return n.toLocaleString('en-US', {
      minimumFractionDigits: digits == null ? 0 : digits,
      maximumFractionDigits: digits == null ? 1 : digits
    });
  }

  function pct(part, whole) {
    if (!(whole > 0)) return 0;
    return (part / whole) * 100;
  }

  function shortTime(s) {
    if (!(s > 0)) return '0 s';
    if (s < 60) return (Math.round(s * 10) / 10).toFixed(1) + ' s';
    return L.formatDuration(s);
  }

  function toast(text) {
    el.toast.textContent = text;
    el.toast.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.toast.classList.remove('show'); }, 2200);
  }

  function setBusy(text) {
    el.sampleBtn.disabled = true;
    el.sampleBtn2.disabled = true;
    el.sampleBtn.textContent = text;
  }

  function clearBusy() {
    el.sampleBtn.disabled = false;
    el.sampleBtn2.disabled = false;
    el.sampleBtn.textContent = 'No file? Open the 50-layer sample →';
  }

  function showError(message) {
    toast(message);
    clearBusy();
  }

  function loadText(text, name, size, shouldScroll) {
    var report;
    try {
      report = L.parseGcode(text, { fileName: name });
    } catch (err) {
      showError('Could not read this file: ' + err.message);
      return false;
    }
    if (report.layerCount === 0 && report.filament.mm === 0) {
      showError('No toolpath found. Is this sliced G-code?');
      return false;
    }
    applyReport(report, name, size);
    if (shouldScroll) {
      el.work.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return true;
  }

  function applyReport(report, name, size) {
    state.report = report;
    state.fileName = name || 'toolpath.gcode';
    state.fileSize = size || 0;
    state.layer = report.layerCount > 0 ? report.layerCount - 1 : 0;
    state.view = { zoom: 1, panX: 0, panY: 0 };
    stopPlay();
    el.empty.classList.add('hidden');
    el.work.classList.remove('hidden');
    el.fileName.textContent = state.fileName;
    el.fileMeta.textContent = (size ? (size / 1048576).toFixed(2) + ' MB · ' : '') +
      fmt(report.lines) + ' lines · parsed in ' + report.parseSeconds.toFixed(2) + ' s';

    el.timeValue.textContent = L.formatDuration(report.time.estimate);
    if (report.time.slicer != null) {
      var delta = report.time.delta;
      var sign = delta >= 0 ? '+' : '−';
      var dp = report.time.slicer > 0 ? Math.abs(delta / report.time.slicer * 100) : 0;
      el.timeNote.textContent = 'Slicer: ' + L.formatDuration(report.time.slicer) +
        ' · estimate ' + sign + dp.toFixed(0) + '%';
    } else {
      el.timeNote.textContent = 'Feedrate + acceleration model. No slicer time in this file.';
    }

    el.filValue.textContent = fmt(report.filament.mm / 1000, 2) + ' m';
    var density = report.filament.density;
    el.filNote.textContent = fmt(report.filament.cm3, 2) + ' cm³ · ' +
      fmt(report.filament.g, 1) + ' g at ' + density + ' g/cm³ · Ø ' +
      report.filament.diameter + ' mm';

    el.layerValue.textContent = fmt(report.layerCount);
    if (report.layerCount > 1) {
      el.layerNote.textContent = fmt(report.layerHeight, 2) + ' mm layers · Z ' +
        fmt(report.zMin, 1) + '–' + fmt(report.zMax, 1) + ' mm';
    } else {
      el.layerNote.textContent = 'Z ' + fmt(report.zMin, 2) + ' mm';
    }

    el.sizeValue.textContent = fmt(report.bounds.size.x, 1) + ' × ' +
      fmt(report.bounds.size.y, 1) + ' × ' + fmt(report.bounds.size.z, 1) + ' mm';
    el.sizeNote.textContent = 'extent of the print moves, X × Y × Z';

    el.nozzle.textContent = report.temps.nozzle ? report.temps.nozzle + ' °C' : '—';
    el.bed.textContent = report.temps.bed ? report.temps.bed + ' °C' : '—';
    el.generator.textContent = report.generator || '—';
    el.generator.title = report.generator || '';
    el.flavor.textContent = report.flavor || '—';

    var totalPath = report.path.print;
    var wrap = document.createDocumentFragment();
    report.features.forEach(function (f) {
      if (f.path <= 0) return;
      var row = document.createElement('div');
      row.className = 'feature-row';
      var dot = document.createElement('i');
      dot.style.background = f.color;
      var nm = document.createElement('span');
      nm.className = 'name';
      nm.textContent = f.label;
      var val = document.createElement('span');
      val.className = 'val';
      val.textContent = pct(f.path, totalPath).toFixed(0) + '% · ' + fmt(f.path / 1000, 2) + ' m';
      var bar = document.createElement('div');
      bar.className = 'feature-bar';
      var fill = document.createElement('i');
      fill.style.background = f.color;
      fill.style.width = pct(f.path, totalPath).toFixed(1) + '%';
      bar.appendChild(fill);
      row.appendChild(dot);
      row.appendChild(nm);
      row.appendChild(val);
      row.appendChild(bar);
      wrap.appendChild(row);
    });
    el.featureBars.innerHTML = '';
    el.featureBars.appendChild(wrap);

    el.legend.innerHTML = '';
    FEATURES.forEach(function (key) {
      if (report.features.find(function (f) { return f.key === key && f.path > 0; })) {
        var s = document.createElement('span');
        var i = document.createElement('i');
        i.style.background = COLORS[key];
        s.appendChild(i);
        s.appendChild(document.createTextNode(LABELS[key]));
        el.legend.appendChild(s);
      }
    });
    if (report.path.travel > 0) {
      var st = document.createElement('span');
      var it = document.createElement('i');
      it.style.background = TRAVEL_COLOR;
      st.appendChild(it);
      st.appendChild(document.createTextNode('Travel'));
      el.legend.appendChild(st);
    }

    el.layerSlider.max = Math.max(0, report.layerCount - 1);
    el.layerSlider.value = state.layer;
    el.layerTotal.textContent = Math.max(1, report.layerCount);

    buildTable(report);
    setLayer(state.layer, { silentScroll: true });
    drawChart();
    drawViewer();
    renderWarnings(report);

    el.detailMeta.textContent = report.layerCount + ' layers' +
      (report.layerCount > 500 ? ' · table shows the first 500' : '');
  }

  function renderWarnings(report) {
    el.warnings.innerHTML = '';
    var list = report.warnings.slice();
    if (report.path.travel > report.path.print * 2 && report.path.print > 0) {
      list.push('Travel is more than twice the print path. Check the retraction and travel settings.');
    }
    list.forEach(function (text) {
      var d = document.createElement('div');
      d.className = 'warn';
      d.innerHTML = '<b>!</b><span></span>';
      d.lastChild.textContent = text;
      el.warnings.appendChild(d);
    });
  }

  function buildTable(report) {
    var body = el.layerRows;
    body.innerHTML = '';
    state.tableRows = 0;
    var max = Math.min(report.layerCount, 500);
    var frag = document.createDocumentFragment();
    for (var i = 0; i < max; i++) {
      var layer = report.layers[i];
      var tr = document.createElement('tr');
      tr.dataset.layer = String(i);
      var cells = [
        String(i + 1),
        fmt(layer.z, 2),
        fmt(layer.moves),
        fmt(layer.path / 1000, 2),
        fmt(layer.extrusion, 1),
        shortTime(layer.time)
      ];
      cells.forEach(function (text, index) {
        var td = document.createElement('td');
        td.textContent = text;
        if (index === 5) td.title = L.formatDuration(layer.time);
        tr.appendChild(td);
      });
      frag.appendChild(tr);
    }
    body.appendChild(frag);
    state.tableRows = max;
  }

  function setLayer(index, options) {
    options = options || {};
    var report = state.report;
    if (!report) return;
    var max = Math.max(0, report.layerCount - 1);
    index = clamp(Math.round(index), 0, max);
    state.layer = index;
    el.layerSlider.value = String(index);
    el.layerNow.textContent = String(index + 1);
    var layer = report.layers[index];
    el.view.setAttribute('aria-label', 'Layer ' + (index + 1) + ' of ' + report.layerCount +
      ', ' + (layer ? layer.moves : 0) + ' moves');
    if (state.tableRows > index) {
      var rows = el.layerRows.children;
      if (setLayer._row) setLayer._row.classList.remove('current');
      var row = rows[index];
      if (row) {
        row.classList.add('current');
        setLayer._row = row;
      }
    }
    if (!options.silent) {
      drawViewer();
      drawChart();
    }
  }

  function resizeCanvas(canvas) {
    var dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth;
    var h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, w: w, h: h };
  }

  function niceStep(raw) {
    if (!(raw > 0)) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(raw)));
    var f = raw / p;
    return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
  }

  function drawViewer() {
    var res = resizeCanvas(el.view);
    var ctx = res.ctx;
    var w = res.w;
    var h = res.h;
    ctx.clearRect(0, 0, w, h);
    var report = state.report;
    if (!report || report.layerCount === 0) return;

    var b = report.bounds;
    var pad = 30;
    var spanX = Math.max(b.size.x, 1e-6);
    var spanY = Math.max(b.size.y, 1e-6);
    var base = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
    if (!(base > 0) || !isFinite(base)) base = 1;
    var scale = base * state.view.zoom;
    var ox = w / 2 + state.view.panX;
    var oy = h / 2 + state.view.panY;
    var cx = (b.min.x + b.max.x) / 2;
    var cy = (b.min.y + b.max.y) / 2;

    function sx(x) { return ox + (x - cx) * scale; }
    function sy(y) { return oy - (y - cy) * scale; }

    // Grid.
    var step = niceStep(110 / scale);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(140,160,185,0.13)';
    ctx.beginPath();
    var gx = Math.floor(b.min.x / step) * step;
    for (; gx <= b.max.x + step * 0.5; gx += step) {
      ctx.moveTo(sx(gx), 0);
      ctx.lineTo(sx(gx), h);
    }
    var gy = Math.floor(b.min.y / step) * step;
    for (; gy <= b.max.y + step * 0.5; gy += step) {
      ctx.moveTo(0, sy(gy));
      ctx.lineTo(w, sy(gy));
    }
    ctx.stroke();

    var start = state.single ? state.layer : 0;
    var end = state.single ? state.layer : state.layer;
    var totalSegments = 0;
    for (var i = start; i <= end; i++) {
      var ly = report.layers[i];
      if (ly) totalSegments += ly.segments.length / 6;
    }
    var cap = 140000;
    var stride = totalSegments > cap ? Math.ceil(totalSegments / cap) : 1;

    var paths = {};
    var travelPath = new Path2D();
    var hasTravel = false;

    function addLayer(layer, layerStride, featurePaths, travelTarget) {
      var seg = layer.segments;
      var stepBy = 6 * layerStride;
      for (var s = 0; s < seg.length; s += stepBy) {
        var isTravel = seg[s + 5] === 1;
        if (isTravel) {
          if (!state.showTravel) continue;
          travelTarget.moveTo(sx(seg[s]), sy(seg[s + 1]));
          travelTarget.lineTo(sx(seg[s + 2]), sy(seg[s + 3]));
          hasTravel = true;
          continue;
        }
        var key = FEATURES[seg[s + 4]] || 'other';
        var p = featurePaths[key];
        if (!p) {
          p = new Path2D();
          featurePaths[key] = p;
        }
        p.moveTo(sx(seg[s]), sy(seg[s + 1]));
        p.lineTo(sx(seg[s + 2]), sy(seg[s + 3]));
      }
    }

    for (var l = start; l <= end; l++) {
      if (report.layers[l]) addLayer(report.layers[l], stride, paths, travelPath);
    }

    if (hasTravel) {
      ctx.globalAlpha = 0.22;
      ctx.strokeStyle = TRAVEL_COLOR;
      ctx.lineWidth = 0.7;
      ctx.stroke(travelPath);
    }

    ctx.globalAlpha = state.single ? 0.95 : 0.52;
    ctx.lineWidth = state.single ? 1.15 : 0.85;
    FEATURES.forEach(function (key) {
      if (!paths[key]) return;
      ctx.strokeStyle = COLORS[key];
      ctx.stroke(paths[key]);
    });

    if (!state.single) {
      var currentPaths = {};
      var currentTravel = new Path2D();
      addLayer(report.layers[state.layer], 1, currentPaths, currentTravel);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.35;
      if (state.showTravel) {
        ctx.globalAlpha = 0.35;
        ctx.strokeStyle = TRAVEL_COLOR;
        ctx.lineWidth = 0.8;
        ctx.stroke(currentTravel);
        ctx.globalAlpha = 1;
      }
      FEATURES.forEach(function (key) {
        if (!currentPaths[key]) return;
        ctx.strokeStyle = COLORS[key];
        ctx.stroke(currentPaths[key]);
      });
    }

    ctx.globalAlpha = 1;
    // Scale bar.
    var barMm = niceStep(90 / scale);
    var barPx = barMm * scale;
    var bx = 16;
    var by = h - 18;
    ctx.strokeStyle = 'rgba(160,180,205,0.7)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + barPx, by);
    ctx.moveTo(bx, by - 3);
    ctx.lineTo(bx, by + 3);
    ctx.moveTo(bx + barPx, by - 3);
    ctx.lineTo(bx + barPx, by + 3);
    ctx.stroke();
    ctx.fillStyle = 'rgba(160,180,205,0.8)';
    ctx.font = '11px ui-monospace, monospace';
    ctx.fillText(barMm + ' mm', bx, by - 7);
  }

  function drawChart() {
    var canvas = el.chart;
    var res = resizeCanvas(canvas);
    var ctx = res.ctx;
    var w = res.w;
    var h = res.h;
    ctx.clearRect(0, 0, w, h);
    var report = state.report;
    if (!report || report.layerCount === 0) return;

    var n = report.layerCount;
    var maxBars = Math.max(1, Math.min(n, 220));
    var group = Math.ceil(n / maxBars);
    var bins = [];
    for (var i = 0; i < n; i += group) {
      var bin = { start: i, end: Math.min(n - 1, i + group - 1), total: 0, parts: new Array(FEATURES.length).fill(0), travel: 0 };
      for (var j = i; j <= bin.end; j++) {
        var layer = report.layers[j];
        bin.total += layer.time;
        bin.travel += layer.travelTime;
        for (var f = 0; f < FEATURES.length; f++) bin.parts[f] += layer.featureTime[f];
      }
      bins.push(bin);
    }
    state.chartBins = { bins: bins, group: group };
    var max = 0;
    bins.forEach(function (b) { if (b.total > max) max = b.total; });
    if (!(max > 0)) max = 1;

    var padL = 4;
    var padB = 18;
    var padT = 16;
    var plotW = w - padL * 2;
    var plotH = h - padB - padT;
    var bw = plotW / bins.length;
    var gap = Math.min(2, bw * 0.15);
    var currentBin = Math.floor(state.layer / group);

    bins.forEach(function (bin, index) {
      var x = padL + index * bw + gap / 2;
      var width = Math.max(1, bw - gap);
      var y = padT + plotH;
      for (var f = FEATURES.length - 1; f >= 0; f--) {
        var part = bin.parts[f];
        if (part <= 0) continue;
        var ph = (part / max) * plotH;
        y -= ph;
        ctx.fillStyle = COLORS[FEATURES[f]];
        ctx.globalAlpha = index === currentBin ? 1 : 0.75;
        ctx.fillRect(x, y, width, Math.max(ph, part > 0 ? 0.5 : 0));
      }
      if (bin.travel > 0) {
        var th = (bin.travel / max) * plotH;
        y -= th;
        ctx.fillStyle = TRAVEL_COLOR;
        ctx.globalAlpha = index === currentBin ? 0.65 : 0.35;
        ctx.fillRect(x, y, width, Math.max(th, 0.5));
      }
      if (index === currentBin) {
        ctx.globalAlpha = 0.16;
        ctx.fillStyle = '#f5a524';
        ctx.fillRect(padL + index * bw, padT, bw, plotH);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#f5a524';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(padL + index * bw + bw / 2, padT);
        ctx.lineTo(padL + index * bw + bw / 2, padT + plotH);
        ctx.stroke();
      }
    });
    ctx.globalAlpha = 1;

    ctx.fillStyle = 'rgba(150,170,195,0.8)';
    ctx.font = '10.5px ui-monospace, monospace';
    ctx.fillText('0', padL, h - 4);
    ctx.textAlign = 'right';
    ctx.fillText(L.formatDuration(max), padL + plotW, h - 4);
    ctx.textAlign = 'center';
    ctx.fillText('layer 1', padL + Math.min(40, plotW / 4), h - 4);
    ctx.fillText('layer ' + n, padL + plotW - Math.min(48, plotW / 4), h - 4);
    ctx.textAlign = 'left';
  }

  // File input and drag and drop.
  function openFile(file) {
    if (!file) return;
    var name = file.name || 'toolpath.gcode';
    if (!/\.(gcode|gco|g|nc|txt)$/i.test(name)) {
      showError('Use a .gcode, .gco, .g, .nc or .txt file.');
      return;
    }
    if (file.size > 80 * 1024 * 1024) {
      showError('This file is over 80 MB. Split it or use a smaller export.');
      return;
    }
    setBusy('Reading…');
    file.text().then(function (text) {
      clearBusy();
      loadText(text, name, file.size, true);
    }).catch(function (err) {
      showError('Could not read the file: ' + err.message);
    });
  }

  function loadSample(auto) {
    setBusy('Loading sample…');
    fetch('sample-cube.gcode', { cache: 'no-cache' })
      .then(function (res) {
        if (!res.ok) throw new Error('the sample did not load');
        return res.text();
      })
      .then(function (text) {
        clearBusy();
        loadText(text, 'sample-cube.gcode', text.length, !auto);
      })
      .catch(function (err) {
        showError('Sample unavailable: ' + err.message + '. Serve the folder over http to use it.');
      });
  }

  el.drop.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('#sampleBtn')) return;
    el.file.click();
  });
  el.drop.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el.file.click();
    }
  });
  el.file.addEventListener('change', function () {
    if (el.file.files && el.file.files[0]) openFile(el.file.files[0]);
    el.file.value = '';
  });
  el.sampleBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    loadSample();
  });
  el.sampleBtn2.addEventListener('click', loadSample);
  el.openBtn.addEventListener('click', function () { el.file.click(); });

  var dragDepth = 0;
  window.addEventListener('dragenter', function (e) {
    if (!e.dataTransfer || Array.from(e.dataTransfer.types || []).indexOf('Files') < 0) return;
    dragDepth += 1;
    el.drop.classList.add('hot');
  });
  window.addEventListener('dragleave', function () {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) el.drop.classList.remove('hot');
  });
  window.addEventListener('dragover', function (e) {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  window.addEventListener('drop', function (e) {
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    dragDepth = 0;
    el.drop.classList.remove('hot');
    openFile(e.dataTransfer.files[0]);
  });

  // Layer controls.
  el.layerSlider.addEventListener('input', function () {
    stopPlay();
    setLayer(Number(el.layerSlider.value));
  });
  el.travelToggle.addEventListener('change', function () {
    state.showTravel = el.travelToggle.checked;
    drawViewer();
  });
  el.singleToggle.addEventListener('change', function () {
    state.single = el.singleToggle.checked;
    drawViewer();
  });

  function togglePlay() {
    if (state.playing) stopPlay(); else startPlay();
  }
  function startPlay() {
    if (!state.report) return;
    if (state.layer >= state.report.layerCount - 1) setLayer(0);
    state.playing = true;
    el.playBtn.textContent = 'Pause';
    el.playBtn.setAttribute('aria-pressed', 'true');
    state.timer = setInterval(function () {
      if (!state.report) return stopPlay();
      var next = state.layer + 1;
      if (next >= state.report.layerCount) {
        stopPlay();
        return;
      }
      setLayer(next);
    }, 110);
  }
  function stopPlay() {
    state.playing = false;
    clearInterval(state.timer);
    el.playBtn.textContent = 'Play';
    el.playBtn.setAttribute('aria-pressed', 'false');
  }
  el.playBtn.addEventListener('click', togglePlay);

  el.layerRows.addEventListener('click', function (e) {
    var tr = e.target.closest('tr');
    if (!tr || !tr.dataset.layer) return;
    stopPlay();
    setLayer(Number(tr.dataset.layer));
  });

  // Canvas pan and zoom.
  el.canvasWrap.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    state.drag = { x: e.clientX, y: e.clientY };
    el.canvasWrap.classList.add('dragging');
    el.canvasWrap.setPointerCapture(e.pointerId);
  });
  el.canvasWrap.addEventListener('pointermove', function (e) {
    if (!state.drag) return;
    var dx = e.clientX - state.drag.x;
    var dy = e.clientY - state.drag.y;
    state.drag.x = e.clientX;
    state.drag.y = e.clientY;
    state.view.panX += dx;
    state.view.panY += dy;
    drawViewer();
  });
  function endDrag(e) {
    if (!state.drag) return;
    state.drag = null;
    el.canvasWrap.classList.remove('dragging');
    if (el.canvasWrap.hasPointerCapture && el.canvasWrap.hasPointerCapture(e.pointerId)) {
      el.canvasWrap.releasePointerCapture(e.pointerId);
    }
  }
  el.canvasWrap.addEventListener('pointerup', endDrag);
  el.canvasWrap.addEventListener('pointercancel', endDrag);
  el.canvasWrap.addEventListener('dblclick', function () {
    state.view = { zoom: 1, panX: 0, panY: 0 };
    drawViewer();
  });
  el.canvasWrap.addEventListener('wheel', function (e) {
    e.preventDefault();
    var rect = el.view.getBoundingClientRect();
    var mx = e.clientX - rect.left - rect.width / 2;
    var my = e.clientY - rect.top - rect.height / 2;
    var old = state.view.zoom;
    var next = clamp(old * Math.exp(-e.deltaY * 0.0015), 0.35, 8);
    var ratio = next / old;
    state.view.panX = mx - (mx - state.view.panX) * ratio;
    state.view.panY = my - (my - state.view.panY) * ratio;
    state.view.zoom = next;
    drawViewer();
  }, { passive: false });

  function jumpFromChart(clientX) {
    var rect = el.chart.getBoundingClientRect();
    var x = clientX - rect.left;
    var w = rect.width;
    var n = state.report ? state.report.layerCount : 0;
    if (!n) return 0;
    var index = Math.floor((x / Math.max(1, w)) * n);
    return clamp(index, 0, n - 1);
  }
  el.chart.addEventListener('click', function (e) {
    if (!state.report) return;
    stopPlay();
    setLayer(jumpFromChart(e.clientX));
  });

  // Exports.
  function baseName() {
    return (state.fileName || 'toolpath').replace(/\.[^.]+$/, '');
  }
  function download(name, text, type) {
    var blob = new Blob([text], { type: type });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }
  el.copyBtn.addEventListener('click', function () {
    if (!state.report) return;
    var text = L.summaryText(state.report);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('Summary copied'); }, function () { toast('Copy failed'); });
    } else {
      var ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('Summary copied'); } catch (err) { toast('Copy failed'); }
      ta.remove();
    }
  });
  el.jsonBtn.addEventListener('click', function () {
    if (!state.report) return;
    var report = L.publicReport(state.report);
    report.file = state.fileName;
    download(baseName() + '.lens.json', JSON.stringify(report, null, 2), 'application/json');
    toast('JSON downloaded');
  });
  el.csvBtn.addEventListener('click', function () {
    if (!state.report) return;
    download(baseName() + '.layers.csv', L.toCSV(state.report), 'text/csv');
    toast('CSV downloaded');
  });

  // Resize.
  var resizeTimer = 0;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      drawViewer();
      drawChart();
    }, 120);
  });

  // Keyboard shortcuts.
  document.addEventListener('keydown', function (e) {
    if (!state.report) return;
    if (e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); stopPlay(); setLayer(state.layer - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); stopPlay(); setLayer(state.layer + 1); }
    else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  });

  // Deep link for the sample.
  var params = new URLSearchParams(location.search);
  if (params.get('sample') === '1' || location.hash === '#sample') {
    loadSample(true);
  }

  // Draw the empty canvas grid once, so the viewer area is never blank.
  drawViewer();
})();

/* G-code Lens — a dependency-free G-code reader.
 * Parses toolpaths, layers and slicer comments, and estimates print time
 * from the feedrate with a forward acceleration model.
 */
(function (root) {
  'use strict';

  var VERSION = '1.0.0';
  var FEATURES = ['outer', 'inner', 'infill', 'solid', 'support', 'skirt', 'bridge', 'other'];
  var FEATURE_LABELS = {
    outer: 'Outer wall',
    inner: 'Inner wall',
    infill: 'Infill',
    solid: 'Solid infill',
    support: 'Support',
    skirt: 'Skirt / brim',
    bridge: 'Bridge',
    other: 'Other'
  };
  var FEATURE_COLORS = {
    outer: '#f5a524',
    inner: '#ffd166',
    infill: '#4cc9f0',
    solid: '#8b7cf6',
    support: '#ef476f',
    skirt: '#7d8da6',
    bridge: '#22d3a6',
    other: '#94a3b8'
  };

  function classifyFeature(value) {
    var s = String(value == null ? '' : value).toLowerCase();
    if (!s) return 'other';
    if (s.indexOf('bridge') >= 0) return 'bridge';
    if (s.indexOf('support') >= 0) return 'support';
    if (s.indexOf('skirt') >= 0 || s.indexOf('brim') >= 0 || s.indexOf('prime') >= 0) return 'skirt';
    if (s.indexOf('ironing') >= 0) return 'solid';
    if (s.indexOf('external') >= 0 || s.indexOf('outer') >= 0 || s.indexOf('wall-out') >= 0 || s.indexOf('wall_out') >= 0) return 'outer';
    if (s.indexOf('perimeter') >= 0 || s.indexOf('inner') >= 0 || s.indexOf('wall-inner') >= 0 || s.indexOf('wall_inner') >= 0) return 'inner';
    if (s.indexOf('solid') >= 0 || s.indexOf('skin') >= 0 || s.indexOf('top') >= 0 || s.indexOf('bottom') >= 0) return 'solid';
    if (s.indexOf('infill') >= 0 || s.indexOf('fill') >= 0 || s.indexOf('sparse') >= 0) return 'infill';
    return 'other';
  }

  function parseDurationText(value) {
    if (value == null || value === '') return null;
    var s = String(value).toLowerCase().trim();
    var total = 0;
    var found = false;
    var re = /(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/g;
    var m;
    while ((m = re.exec(s)) !== null) {
      var n = parseFloat(m[1]);
      var unit = m[2][0];
      if (unit === 'd') total += n * 86400;
      else if (unit === 'h') total += n * 3600;
      else if (unit === 'm') total += n * 60;
      else total += n;
      found = true;
    }
    if (!found && /^\d+(?:\.\d+)?$/.test(s)) {
      total = parseFloat(s);
      found = true;
    }
    return found ? total : null;
  }

  function moveTime(distance, feed, accel, speedIn) {
    if (!(distance > 0)) return { time: 0, speed: Math.min(speedIn || 0, feed / 60) };
    var vmax = feed > 0 ? feed / 60 : 50;
    if (!isFinite(vmax) || vmax <= 0) vmax = 50;
    if (vmax > 500) vmax = 500;
    var a = accel > 0 ? accel : 1000;
    var v0 = Math.min(speedIn > 0 ? speedIn : 0, vmax);
    var v1 = Math.min(vmax, Math.sqrt(v0 * v0 + 2 * a * distance));
    var time;
    if (v1 >= vmax - 1e-9) {
      time = (vmax - v0) / a + (distance - (vmax * vmax - v0 * v0) / (2 * a)) / vmax;
    } else {
      time = (v1 - v0) / a;
    }
    if (!(time > 0)) time = distance / vmax;
    return { time: time, speed: v1 };
  }

  function formatDuration(seconds) {
    if (!isFinite(seconds) || seconds <= 0) return '0s';
    var s = Math.round(seconds);
    var d = Math.floor(s / 86400);
    var h = Math.floor((s % 86400) / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    if (d) return d + 'd ' + h + 'h';
    if (h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
    if (m) return m + 'm ' + String(sec).padStart(2, '0') + 's';
    return sec + 's';
  }

  function round(n, digits) {
    var p = Math.pow(10, digits == null ? 2 : digits);
    return Math.round(n * p) / p;
  }

  function makeLayer(index, z) {
    return {
      index: index,
      z: z,
      segments: [],
      moves: 0,
      path: 0,
      extrusion: 0,
      time: 0,
      travelTime: 0,
      travelPath: 0,
      featurePath: [0, 0, 0, 0, 0, 0, 0, 0],
      featureTime: [0, 0, 0, 0, 0, 0, 0, 0],
      featureMoves: [0, 0, 0, 0, 0, 0, 0, 0]
    };
  }

  function parseGcode(text, options) {
    options = options || {};
    if (typeof text !== 'string') throw new Error('The G-code must be text.');
    var t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());

    var lines = 0;
    var commands = 0;
    var moves = 0;
    var printMoves = 0;
    var travelMoves = 0;
    var retractions = 0;
    var unknownCommands = 0;

    var x = 0, y = 0, z = 0, e = 0;
    var absoluteXYZ = true;
    var absoluteE = true;
    var feed = 0;
    var accel = 1000;
    var speed = 0;
    var sawInches = false;

    var currentFeature = 'other';
    var layers = [];
    var layer = null;
    var pendingLayer = false;
    var awaitZ = false;
    var layerZHint = null;
    var hasLayerMarkers = false;
    var maxFeed = 0;

    var filamentMm = 0;
    var retractionDebt = 0;
    var pathMm = 0;
    var travelMm = 0;
    var totalTime = 0;
    var totalTravelTime = 0;

    var minX = Infinity, minY = Infinity, minZ = Infinity;
    var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    var havePoint = false;
    var pMinX = Infinity, pMinY = Infinity, pMinZ = Infinity;
    var pMaxX = -Infinity, pMaxY = -Infinity, pMaxZ = -Infinity;
    var havePrint = false;

    var meta = {
      generator: null,
      flavor: null,
      slicerTime: null,
      slicerTimeText: null,
      filamentCommentMm: null,
      filamentCommentCm3: null,
      filamentCommentG: null,
      filamentDiameter: 1.75,
      filamentDensity: 1.24,
      layerHeight: null,
      nozzleTemp: null,
      bedTemp: null,
      nozzleTempComment: null,
      bedTempComment: null
    };
    var warnings = [];

    function touchPoint(px, py, pz) {
      if (!havePoint) {
        minX = maxX = px;
        minY = maxY = py;
        minZ = maxZ = pz;
        havePoint = true;
        return;
      }
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;
    }

    function touchPrint(px, py, pz) {
      if (!havePrint) {
        pMinX = pMaxX = px;
        pMinY = pMaxY = py;
        pMinZ = pMaxZ = pz;
        havePrint = true;
        return;
      }
      if (px < pMinX) pMinX = px;
      if (px > pMaxX) pMaxX = px;
      if (py < pMinY) pMinY = py;
      if (py > pMaxY) pMaxY = py;
      if (pz < pMinZ) pMinZ = pz;
      if (pz > pMaxZ) pMaxZ = pz;
    }

    function beginLayer(zValue) {
      if (layer && layer.segments.length === 0) {
        layer.z = zValue;
        return;
      }
      if (layer && layer.segments.length > 0) layers.push(layer);
      layer = makeLayer(layers.length, zValue);
    }

    function ensureLayer(zValue) {
      if (!layer) beginLayer(zValue);
    }

    function addSegment(x1, y1, x2, y2, featureIndex, isTravel) {
      layer.segments.push(
        round(x1, 4), round(y1, 4), round(x2, 4), round(y2, 4),
        featureIndex, isTravel ? 1 : 0
      );
    }

    function doMove(nx, ny, nz, de, isTravelOverride) {
      var dx = nx - x;
      var dy = ny - y;
      var dz = nz - z;
      var distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (distance < 1e-9 && Math.abs(de) < 1e-12) {
        x = nx; y = ny; z = nz;
        return;
      }
      var printing = !isTravelOverride && de > 0;
      var movedXY = Math.abs(dx) + Math.abs(dy) > 1e-9;

      if (pendingLayer && movedXY) {
        beginLayer(layerZHint == null ? nz : layerZHint);
        pendingLayer = false;
        layerZHint = null;
      }
      if (printing) {
        ensureLayer(z);
        if (!hasLayerMarkers && layer.segments.length > 0 && Math.abs(nz - layer.z) > 0.0005 && movedXY) {
          beginLayer(nz);
        }
      }

      if (!layer) {
        if (distance > 1e-9) {
          var orphanStep = moveTime(distance, feed, accel, speed);
          speed = orphanStep.speed;
          totalTime += orphanStep.time;
          if (!printing) {
            travelMoves += 1;
            totalTravelTime += orphanStep.time;
            travelMm += distance;
          }
          moves += 1;
        }
        touchPoint(nx, ny, nz);
        x = nx; y = ny; z = nz;
        if (de > 0) filamentMm += de;
        return;
      }

      var fi = FEATURES.indexOf(currentFeature);
      if (fi < 0) fi = FEATURES.length - 1;
      var step = moveTime(distance, feed, accel, speed);
      speed = step.speed;

      touchPoint(x, y, z);
      touchPoint(nx, ny, nz);
      if (printing) {
        touchPrint(x, y, z);
        touchPrint(nx, ny, nz);
      }

      if (distance > 1e-9) {
        if (movedXY) addSegment(x, y, nx, ny, fi, !printing);
        layer.moves += 1;
        layer.time += step.time;
        totalTime += step.time;
        if (printing) {
          printMoves += 1;
          layer.path += distance;
          layer.featurePath[fi] += distance;
          layer.featureTime[fi] += step.time;
          layer.featureMoves[fi] += 1;
          pathMm += distance;
        } else {
          travelMoves += 1;
          layer.travelPath += distance;
          layer.travelTime += step.time;
          totalTravelTime += step.time;
          travelMm += distance;
        }
        moves += 1;
      }

      x = nx; y = ny; z = nz;
      if (de > 0) {
        filamentMm += de;
        layer.extrusion += de;
      }
    }

    function applyMove(words, isArc, clockwise) {
      var nx = words.X == null ? x : (absoluteXYZ ? words.X : x + words.X);
      var ny = words.Y == null ? y : (absoluteXYZ ? words.Y : y + words.Y);
      var nz = words.Z == null ? z : (absoluteXYZ ? words.Z : z + words.Z);
      var eNew = words.E == null ? e : (absoluteE ? words.E : e + words.E);
      var de = words.E == null ? 0 : (absoluteE ? eNew - e : words.E);
      var movingXY = Math.abs(nx - x) + Math.abs(ny - y) > 1e-9;
      if (words.F != null && words.F > 0) {
        feed = words.F;
        if (feed > maxFeed) maxFeed = feed;
      }
      if (de < -1e-9) {
        retractions += 1;
        retractionDebt += -de;
        de = 0;
      } else if (de > 0 && retractionDebt > 1e-9) {
        var payBack = Math.min(de, retractionDebt);
        retractionDebt -= payBack;
        de -= payBack;
      }

      if (!isArc) {
        doMove(nx, ny, nz, de);
        e = eNew;
        return;
      }

      var cx, cy;
      if (words.I != null || words.J != null) {
        cx = x + (words.I || 0);
        cy = y + (words.J || 0);
      } else if (words.R != null) {
        warnings.push('An arc with R instead of I/J was drawn as a straight line.');
        doMove(nx, ny, nz, de);
        e = eNew;
        return;
      } else {
        doMove(nx, ny, nz, de);
        e = eNew;
        return;
      }

      var r0 = Math.hypot(x - cx, y - cy);
      var r1 = Math.hypot(nx - cx, ny - cy);
      if (r0 < 1e-6) {
        doMove(nx, ny, nz, de);
        e = eNew;
        return;
      }
      var a0 = Math.atan2(y - cy, x - cx);
      var a1 = Math.atan2(ny - cy, nx - cx);
      var sweep = a1 - a0;
      var same = Math.abs(nx - x) < 1e-9 && Math.abs(ny - y) < 1e-9;
      if (same && words.E != null) {
        sweep = clockwise ? -Math.PI * 2 : Math.PI * 2;
      } else if (clockwise) {
        while (sweep >= -1e-12) sweep -= Math.PI * 2;
      } else {
        while (sweep <= 1e-12) sweep += Math.PI * 2;
      }
      var steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 36)));
      steps = Math.min(steps, 720);
      var startZ = z;
      for (var k = 1; k <= steps; k++) {
        var f = k / steps;
        var ang = a0 + sweep * f;
        var rad = r0 + (r1 - r0) * f;
        var px = k === steps ? nx : cx + Math.cos(ang) * rad;
        var py = k === steps ? ny : cy + Math.sin(ang) * rad;
        var pz = k === steps ? nz : startZ + (nz - startZ) * f;
        doMove(px, py, pz, de / steps);
      }
      x = nx; y = ny; z = nz;
      e = eNew;
    }

    var length = text.length;
    var pos = 0;
    while (pos <= length) {
      var nl = text.indexOf('\n', pos);
      if (nl < 0) nl = length;
      var raw = text.slice(pos, nl);
      pos = nl + 1;
      lines += 1;

      var semi = raw.indexOf(';');
      var code = (semi >= 0 ? raw.slice(0, semi) : raw).trim();
      var comment = semi >= 0 ? raw.slice(semi + 1).trim() : null;

      if (comment) {
        var cm = comment.match(/^LAYER:\s*(-?\d+)/i);
        if (cm) {
          pendingLayer = true;
          hasLayerMarkers = true;
        } else if (/^LAYER_CHANGE/i.test(comment)) {
          pendingLayer = true;
          awaitZ = true;
          hasLayerMarkers = true;
        } else if (/^Z:\s*(-?\d+(?:\.\d+)?)/i.test(comment)) {
          layerZHint = parseFloat(comment.replace(/^Z:\s*/i, ''));
          if (awaitZ) {
            pendingLayer = true;
            awaitZ = false;
          }
        } else if (/^(TYPE|FEATURE):\s*/i.test(comment)) {
          currentFeature = classifyFeature(comment.replace(/^(TYPE|FEATURE):\s*/i, ''));
        } else if (/^generated by\s+/i.test(comment)) {
          meta.generator = comment.replace(/^generated by\s+/i, '').trim();
        } else if (/^FLAVOR:/i.test(comment)) {
          meta.flavor = comment.replace(/^FLAVOR:/i, '').trim();
        } else if (/^TIME:/i.test(comment)) {
          var tv = parseDurationText(comment.replace(/^TIME:\s*/i, ''));
          if (tv != null) { meta.slicerTime = tv; meta.slicerTimeText = comment; }
        } else if (/estimated printing time/i.test(comment)) {
          var eq = comment.indexOf('=');
          if (eq >= 0) {
            var ev = parseDurationText(comment.slice(eq + 1));
            if (ev != null) { meta.slicerTime = ev; meta.slicerTimeText = comment; }
          }
        } else if (/total estimated time/i.test(comment)) {
          var colon = comment.indexOf(':');
          if (colon >= 0) {
            var ov = parseDurationText(comment.slice(colon + 1));
            if (ov != null) { meta.slicerTime = ov; meta.slicerTimeText = comment; }
          }
        } else if (/filament used:\s*/i.test(comment)) {
          var fm = comment.match(/filament used:\s*([\d.]+)\s*m\b/i);
          if (fm) meta.filamentCommentMm = parseFloat(fm[1]) * 1000;
        } else if (/filament used \[mm\]/i.test(comment)) {
          var fm2 = comment.match(/=\s*([\d.]+)/);
          if (fm2) meta.filamentCommentMm = parseFloat(fm2[1]);
        } else if (/filament used \[cm3\]/i.test(comment)) {
          var fm3 = comment.match(/=\s*([\d.]+)/);
          if (fm3) meta.filamentCommentCm3 = parseFloat(fm3[1]);
        } else if (/filament used \[g\]/i.test(comment)) {
          var fm4 = comment.match(/=\s*([\d.]+)/);
          if (fm4) meta.filamentCommentG = parseFloat(fm4[1]);
        } else if (/filament_diameter/i.test(comment)) {
          var fd = comment.match(/=\s*([\d.]+)/);
          if (fd) meta.filamentDiameter = parseFloat(fd[1]);
        } else if (/filament_density/i.test(comment)) {
          var fde = comment.match(/=\s*([\d.]+)/);
          if (fde) meta.filamentDensity = parseFloat(fde[1]);
        } else if (/layer_height/i.test(comment)) {
          var lh = comment.match(/=\s*([\d.]+)/);
          if (lh) meta.layerHeight = parseFloat(lh[1]);
        } else if (/nozzle_temperature\s*=/i.test(comment)) {
          var nt = comment.match(/=\s*([\d.]+)/);
          if (nt) meta.nozzleTempComment = parseFloat(nt[1]);
        } else if (/bed_temperature\s*=/i.test(comment)) {
          var bt = comment.match(/=\s*([\d.]+)/);
          if (bt) meta.bedTempComment = parseFloat(bt[1]);
        }
      }

      if (!code) continue;
      commands += 1;

      var words = {};
      var parts = code.split(/\s+/);
      var command = parts[0].toUpperCase();
      var i;
      for (i = 1; i < parts.length; i++) {
        var p = parts[i];
        if (!p) continue;
        var letter = p[0].toUpperCase();
        if ('XYZEFIJRSP'.indexOf(letter) < 0) continue;
        var value = parseFloat(p.slice(1));
        if (!isNaN(value)) words[letter] = value;
      }

      if (command === 'G90') { absoluteXYZ = true; continue; }
      if (command === 'G91') { absoluteXYZ = false; continue; }
      if (command === 'M82') { absoluteE = true; continue; }
      if (command === 'M83') { absoluteE = false; continue; }
      if (command === 'G20') { sawInches = true; warnings.push('G20 (inches) was found; the numbers were read as millimetres.'); continue; }
      if (command === 'G28') {
        if (words.X != null || parts.length === 1) x = 0;
        if (words.Y != null || parts.length === 1) y = 0;
        if (words.Z != null || parts.length === 1) z = 0;
        continue;
      }
      if (command === 'G92') {
        if (words.X != null) x = words.X;
        if (words.Y != null) y = words.Y;
        if (words.Z != null) z = words.Z;
        if (words.E != null) e = words.E;
        continue;
      }
      if (command === 'M201') {
        var ax = words.X != null ? words.X : null;
        if (ax != null && ax > 0) accel = ax;
        continue;
      }
      if (command === 'M104' || command === 'M109') {
        if (words.S != null && words.S > 0) meta.nozzleTemp = Math.max(meta.nozzleTemp || 0, words.S);
        continue;
      }
      if (command === 'M140' || command === 'M190') {
        if (words.S != null && words.S > 0) meta.bedTemp = Math.max(meta.bedTemp || 0, words.S);
        continue;
      }
      if (command.charAt(0) === 'G' && /^G[0-3]$/.test(command)) {
        if (command === 'G0' || command === 'G1') {
          applyMove(words, false, false);
        } else {
          applyMove(words, true, command === 'G2');
        }
        continue;
      }
      if (command.charAt(0) === 'M' || command.charAt(0) === 'G' || command.charAt(0) === 'T') {
        continue;
      }
      unknownCommands += 1;
    }

    if (layer && layer.segments.length > 0) layers.push(layer);
    else if (layer && layers.length === 0) layers.push(layer);

    var nozzle = meta.nozzleTemp || meta.nozzleTempComment || null;
    var bed = meta.bedTemp || meta.bedTempComment || null;
    var filamentArea = Math.PI * (meta.filamentDiameter / 2) * (meta.filamentDiameter / 2);
    var filamentCm3 = (filamentMm * filamentArea) / 1000;
    var filamentG = filamentCm3 * meta.filamentDensity;
    var layerHeights = [];
    for (var li = 1; li < layers.length; li++) {
      var dh = layers[li].z - layers[li - 1].z;
      if (dh > 0.0001) layerHeights.push(dh);
    }
    layerHeights.sort(function (a, b) { return a - b; });
    var medianLayerHeight = layerHeights.length ? layerHeights[Math.floor(layerHeights.length / 2)] : (meta.layerHeight || 0);

    var featureTotals = FEATURES.map(function (key) {
      return { key: key, label: FEATURE_LABELS[key], color: FEATURE_COLORS[key], path: 0, time: 0, moves: 0 };
    });
    layers.forEach(function (l) {
      for (var fi = 0; fi < FEATURES.length; fi++) {
        featureTotals[fi].path += l.featurePath[fi];
        featureTotals[fi].time += l.featureTime[fi];
        featureTotals[fi].moves += l.featureMoves[fi];
      }
    });

    if (filamentMm <= 0) warnings.push('No extrusion was found. Is this a G-code file?');
    if (layers.length === 0) warnings.push('No layers were found. The file may be empty or not sliced G-code.');
    if (sawInches) warnings.push('The file switches to inches; use a millimetre export for exact numbers.');

    var usePrint = havePrint;
    var bMinX = usePrint ? pMinX : (havePoint ? minX : 0);
    var bMinY = usePrint ? pMinY : (havePoint ? minY : 0);
    var bMinZ = usePrint ? pMinZ : (havePoint ? minZ : 0);
    var bMaxX = usePrint ? pMaxX : (havePoint ? maxX : 0);
    var bMaxY = usePrint ? pMaxY : (havePoint ? maxY : 0);
    var bMaxZ = usePrint ? pMaxZ : (havePoint ? maxZ : 0);
    var bounds = {
      min: { x: bMinX, y: bMinY, z: bMinZ },
      max: { x: bMaxX, y: bMaxY, z: bMaxZ },
      size: {
        x: bMaxX - bMinX,
        y: bMaxY - bMinY,
        z: bMaxZ - bMinZ
      }
    };

    var elapsed = ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0) / 1000;

    return {
      version: VERSION,
      fileName: options.fileName || null,
      parseSeconds: elapsed,
      lines: lines,
      commands: commands,
      moves: moves,
      printMoves: printMoves,
      travelMoves: travelMoves,
      retractions: retractions,
      layers: layers,
      layerCount: layers.length,
      layerHeight: medianLayerHeight,
      zMin: bounds.min.z,
      zMax: bounds.max.z,
      bounds: bounds,
      filament: {
        mm: filamentMm,
        cm3: filamentCm3,
        g: filamentG,
        diameter: meta.filamentDiameter,
        density: meta.filamentDensity,
        commentMm: meta.filamentCommentMm,
        commentCm3: meta.filamentCommentCm3,
        commentG: meta.filamentCommentG
      },
      time: {
        estimate: totalTime,
        travel: totalTravelTime,
        slicer: meta.slicerTime,
        slicerText: meta.slicerTimeText,
        delta: meta.slicerTime != null ? totalTime - meta.slicerTime : null
      },
      path: { print: pathMm, travel: travelMm },
      feed: { max: maxFeed / 60 },
      accel: accel,
      temps: { nozzle: nozzle, bed: bed },
      features: featureTotals,
      generator: meta.generator,
      flavor: meta.flavor,
      meta: {
        filamentDiameter: meta.filamentDiameter,
        filamentDensity: meta.filamentDensity,
        layerHeight: meta.layerHeight,
        nozzleTemp: nozzle,
        bedTemp: bed
      },
      warnings: warnings,
      unknownCommands: unknownCommands,
      explicitLayers: hasLayerMarkers
    };
  }

  function publicReport(report) {
    return {
      version: report.version,
      file: report.fileName,
      parseSeconds: round(report.parseSeconds, 3),
      lines: report.lines,
      commands: report.commands,
      moves: report.moves,
      printMoves: report.printMoves,
      travelMoves: report.travelMoves,
      retractions: report.retractions,
      layers: report.layerCount,
      layerHeight: round(report.layerHeight, 3),
      zMin: round(report.zMin, 3),
      zMax: round(report.zMax, 3),
      bounds: {
        min: { x: round(report.bounds.min.x, 3), y: round(report.bounds.min.y, 3), z: round(report.bounds.min.z, 3) },
        max: { x: round(report.bounds.max.x, 3), y: round(report.bounds.max.y, 3), z: round(report.bounds.max.z, 3) },
        size: { x: round(report.bounds.size.x, 3), y: round(report.bounds.size.y, 3), z: round(report.bounds.size.z, 3) }
      },
      filament: {
        mm: round(report.filament.mm, 1),
        cm3: round(report.filament.cm3, 2),
        g: round(report.filament.g, 2),
        diameter: report.filament.diameter,
        density: report.filament.density
      },
      time: {
        estimate: round(report.time.estimate, 1),
        travel: round(report.time.travel, 1),
        slicer: report.time.slicer != null ? round(report.time.slicer, 1) : null,
        delta: report.time.delta != null ? round(report.time.delta, 1) : null,
        label: formatDuration(report.time.estimate)
      },
      path: { print: round(report.path.print, 1), travel: round(report.path.travel, 1) },
      speeds: { accel: report.accel },
      temps: report.temps,
      features: report.features.map(function (f) {
        return { key: f.key, path: round(f.path, 1), time: round(f.time, 1), moves: f.moves };
      }),
      generator: report.generator,
      flavor: report.flavor,
      warnings: report.warnings,
      layersDetail: report.layers.map(function (l) {
        return {
          index: l.index,
          z: round(l.z, 3),
          moves: l.moves,
          path: round(l.path, 1),
          extrusion: round(l.extrusion, 2),
          time: round(l.time, 1),
          travel: round(l.travelTime, 1),
          features: FEATURES.map(function (key, fi) { return round(l.featurePath[fi], 1); })
        };
      })
    };
  }

  function toCSV(report) {
    var head = ['layer', 'z_mm', 'moves', 'path_mm', 'extrusion_mm', 'time_s', 'travel_time_s']
      .concat(FEATURES.map(function (f) { return f + '_mm'; }));
    var rows = [head.join(',')];
    report.layers.forEach(function (l) {
      var row = [
        l.index,
        round(l.z, 3),
        l.moves,
        round(l.path, 1),
        round(l.extrusion, 2),
        round(l.time, 1),
        round(l.travelTime, 1)
      ];
      FEATURES.forEach(function (_, fi) { row.push(round(l.featurePath[fi], 1)); });
      rows.push(row.join(','));
    });
    return rows.join('\n') + '\n';
  }

  function summaryText(report) {
    var c = report;
    var linesOut = [];
    linesOut.push('G-code Lens report');
    if (c.fileName) linesOut.push('File: ' + c.fileName);
    if (c.generator) linesOut.push('Generator: ' + c.generator);
    if (c.flavor) linesOut.push('Flavor: ' + c.flavor);
    linesOut.push('Layers: ' + c.layerCount + ' at ' + round(c.layerHeight, 2) + ' mm');
    linesOut.push('Height range: ' + round(c.zMin, 2) + ' to ' + round(c.zMax, 2) + ' mm');
    linesOut.push('Size: ' + round(c.bounds.size.x, 1) + ' x ' + round(c.bounds.size.y, 1) + ' x ' + round(c.bounds.size.z, 1) + ' mm');
    linesOut.push('Print time estimate: ' + formatDuration(c.time.estimate));
    if (c.time.slicer != null) linesOut.push('Slicer time: ' + formatDuration(c.time.slicer));
    linesOut.push('Filament: ' + round(c.filament.mm / 1000, 2) + ' m, ' + round(c.filament.cm3, 2) + ' cm3, ' + round(c.filament.g, 1) + ' g');
    linesOut.push('Path: ' + round(c.path.print / 1000, 2) + ' m, travel ' + round(c.path.travel / 1000, 2) + ' m');
    linesOut.push('Moves: ' + c.printMoves + ' print, ' + c.travelMoves + ' travel, ' + c.retractions + ' retractions');
    if (c.temps.nozzle || c.temps.bed) linesOut.push('Temps: nozzle ' + (c.temps.nozzle || '?') + ' C, bed ' + (c.temps.bed || '?') + ' C');
    return linesOut.join('\n');
  }

  root.GcodeLens = {
    version: VERSION,
    FEATURES: FEATURES,
    FEATURE_LABELS: FEATURE_LABELS,
    FEATURE_COLORS: FEATURE_COLORS,
    classifyFeature: classifyFeature,
    parseDurationText: parseDurationText,
    moveTime: moveTime,
    formatDuration: formatDuration,
    parseGcode: parseGcode,
    publicReport: publicReport,
    toCSV: toCSV,
    summaryText: summaryText
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);

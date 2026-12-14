// ── 斑驳叶影（Dappled Light）：零卡顿预烘焙模糊位图 + 错相枝根风动引擎 ──
// 1. 页面加载时将每组独立枝簇/垂柳/云朵单次烘焙到低分辨率模糊位图（运行期 0 Canvas 重绘、0 实时滤镜重算）
// 2. 五大主题各自拥有独立植物形态：
//    default 卵形阔叶 / warm 双瓣银杏扇叶 / sky 蓬松积云 / night 寒梅五瓣花 / spring 垂丝细柳
// 3. 每条枝簇拥有独立的枝根 transform-origin 与按 x 坐标空间错开的阵风相位，纯 GPU transform 60fps 合成
(function () {
  if (document.body.dataset.dappled === 'off') return;
  var layer = document.getElementById('dappled-layer');
  var pFar = document.getElementById('dappled-far');
  var pMid = document.getElementById('dappled-mid');
  var pNear = document.getElementById('dappled-near');
  var pBokeh = document.getElementById('dappled-bokeh');
  if (!layer || !pFar || !pMid || !pNear || !pBokeh) return;

  var mobile = window.matchMedia('(max-width: 768px)').matches;
  // 逻辑画幅 960×600；烘焙位图采用轻量化尺寸，加载总耗时 < 15ms，GPU 显存占用极低
  var LW = 960;
  var LH = 600;
  var CW = mobile ? 360 : 540;
  var CH = mobile ? 225 : 338;
  var SX = CW / LW;
  var SY = CH / LH;
  var GOLDEN_ANGLE = 2.399963229728653;

  // 确定性伪随机（Park-Miller LCG）
  var seed = 42;
  function R() {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  }
  function rr(a, b) {
    return a + R() * (b - a);
  }

  var cs = getComputedStyle(document.body);
  function cssVar(name, fallback) {
    var v = cs.getPropertyValue(name);
    return v ? v.trim() : fallback;
  }

  var shadowColor = cssVar('--dappled-shadow-color', 'rgba(40, 50, 65, 0.56)');
  var fringeColor = cssVar('--dappled-fringe-color', 'rgba(248, 210, 132, 0.42)');
  var bokehColor = cssVar('--dappled-bokeh-color', 'rgba(255, 248, 230, 0.85)');
  var style = document.body.dataset.style || 'default';

  // 检测 Canvas 2D 原生 filter 烘焙支持（Chrome / Firefox / Safari 18+）
  var probeCtx = document.createElement('canvas').getContext('2d');
  var hasCanvasFilter = !!(probeCtx && typeof probeCtx.filter === 'string');

  // ── 静态烘焙单个独立风动精灵（单次绘制 + 单次光学半影模糊） ──
  function bakeSprite(container, opts, drawFn) {
    var raw = document.createElement('canvas');
    raw.width = CW;
    raw.height = CH;
    var rctx = raw.getContext('2d');
    if (!rctx) return;

    rctx.setTransform(SX, 0, 0, SY, 0, 0);
    rctx.lineCap = 'round';
    rctx.lineJoin = 'round';
    drawFn(rctx);

    // 可选：单次离屏投影烘焙柔和暖色边缘光晕（仅在加载时执行 1 次）
    if (opts.fringe) {
      var halo = document.createElement('canvas');
      halo.width = CW;
      halo.height = CH;
      var hctx = halo.getContext('2d');
      if (hctx) {
        var off = CW + 80;
        hctx.save();
        hctx.shadowColor = fringeColor;
        hctx.shadowBlur = opts.fringeBlur || 5;
        hctx.shadowOffsetX = off - 1.5;
        hctx.shadowOffsetY = 1.5;
        hctx.drawImage(raw, -off, 0);
        hctx.restore();

        hctx.globalCompositeOperation = 'destination-out';
        for (var k = 0; k < 3; k++) hctx.drawImage(raw, 0, 0);

        rctx.save();
        rctx.setTransform(1, 0, 0, 1, 0, 0);
        rctx.globalCompositeOperation = 'destination-over';
        rctx.globalAlpha = opts.fringeAlpha || 0.7;
        rctx.drawImage(halo, 0, 0);
        rctx.restore();
      }
    }

    // 输出到最终静态显示画布并一次性烘焙光学半影模糊
    var out = document.createElement('canvas');
    out.width = CW;
    out.height = CH;
    out.className = 'dappled-sprite' + (opts.motionClass ? ' ' + opts.motionClass : '');
    var octx = out.getContext('2d');
    if (!octx) return;

    var blurPx = opts.blur || 0;
    if (blurPx > 0 && hasCanvasFilter) {
      octx.filter = 'blur(' + blurPx + 'px)';
      octx.drawImage(raw, 0, 0);
      octx.filter = 'none';
    } else {
      octx.drawImage(raw, 0, 0);
      if (blurPx > 0) {
        out.style.filter = 'blur(' + (blurPx / SX).toFixed(1) + 'px)';
      }
    }

    // 锚定枝干根部，按水平坐标错开阵风相位（风从右向左吹过时依次响应）
    if (opts.originX !== undefined && opts.originY !== undefined) {
      out.style.transformOrigin =
        ((opts.originX / LW) * 100).toFixed(1) + '% ' +
        ((opts.originY / LH) * 100).toFixed(1) + '%';
    }
    if (opts.dur) {
      out.style.setProperty('--sway-dur', opts.dur.toFixed(1) + 's');
    }
    if (opts.delay !== undefined) {
      out.style.setProperty('--sway-delay', opts.delay.toFixed(2) + 's');
    }

    container.appendChild(out);
  }

  // ═══ 五种独立植物叶形 / 元素绘制器 ═══

  // 1. default：饱满卵形阔叶（桂叶 / 玉兰感，带细短叶柄）
  function drawBroadLeaf(ctx, x, y, ang, len, wid) {
    var petiole = len * 0.16;
    var sx = x + Math.cos(ang) * petiole;
    var sy = y + Math.sin(ang) * petiole;
    var tx = x + Math.cos(ang) * len;
    var ty = y + Math.sin(ang) * len;
    var ux = -Math.sin(ang);
    var uy = Math.cos(ang);
    var c1x = sx + Math.cos(ang) * (len * 0.34);
    var c1y = sy + Math.sin(ang) * (len * 0.34);
    var c2x = sx + Math.cos(ang) * (len * 0.72);
    var c2y = sy + Math.sin(ang) * (len * 0.72);

    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(sx, sy);
    ctx.bezierCurveTo(c1x + ux * wid * 0.95, c1y + uy * wid * 0.95, c2x + ux * wid * 0.65, c2y + uy * wid * 0.65, tx, ty);
    ctx.bezierCurveTo(c2x - ux * wid * 0.62, c2y - uy * wid * 0.62, c1x - ux * wid * 0.92, c1y - uy * wid * 0.92, sx, sy);
    ctx.closePath();
    ctx.fill();
  }

  // 2. warm：银杏扇叶（细长叶柄 + 双瓣展开扇面 + 中央 V 形浅裂）
  function drawGinkgoLeaf(ctx, x, y, ang, size) {
    var cos = Math.cos(ang);
    var sin = Math.sin(ang);
    var ux = -sin;
    var uy = cos;
    var stem = size * 0.32;
    var bx = x + cos * stem;
    var by = y + sin * stem;
    var fanR = size * 0.78;
    var spread = size * 0.68;

    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(bx, by);
    ctx.stroke();

    var lx = bx + cos * fanR + ux * spread;
    var ly = by + sin * fanR + uy * spread;
    var rx = bx + cos * fanR - ux * spread;
    var ry = by + sin * fanR - uy * spread;
    var notchX = bx + cos * (fanR * 0.74);
    var notchY = by + sin * (fanR * 0.74);
    var lTipX = bx + cos * (fanR * 1.12) + ux * (spread * 0.42);
    var lTipY = by + sin * (fanR * 1.12) + uy * (spread * 0.42);
    var rTipX = bx + cos * (fanR * 1.12) - ux * (spread * 0.42);
    var rTipY = by + sin * (fanR * 1.12) - uy * (spread * 0.42);

    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.quadraticCurveTo(bx + cos * (fanR * 0.45) + ux * (spread * 0.85), by + sin * (fanR * 0.45) + uy * (spread * 0.85), lx, ly);
    ctx.quadraticCurveTo(lTipX, lTipY, notchX, notchY);
    ctx.quadraticCurveTo(rTipX, rTipY, rx, ry);
    ctx.quadraticCurveTo(bx + cos * (fanR * 0.45) - ux * (spread * 0.85), by + sin * (fanR * 0.45) - uy * (spread * 0.85), bx, by);
    ctx.closePath();
    ctx.fill();
  }

  // 3. spring：狭长披针形柳叶
  function drawWillowLeaf(ctx, x, y, ang, len, wid) {
    var tx = x + Math.cos(ang) * len;
    var ty = y + Math.sin(ang) * len;
    var mx = x + Math.cos(ang) * (len * 0.42);
    var my = y + Math.sin(ang) * (len * 0.42);
    var ux = -Math.sin(ang);
    var uy = Math.cos(ang);

    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(mx + ux * wid, my + uy * wid, tx, ty);
    ctx.quadraticCurveTo(mx - ux * wid, my - uy * wid, x, y);
    ctx.closePath();
    ctx.fill();
  }

  // 4. night：五瓣寒梅花簇
  function drawPlumBlossom(ctx, x, y, baseAng, r) {
    for (var p = 0; p < 5; p++) {
      var pa = baseAng + (p * Math.PI * 2) / 5;
      ctx.beginPath();
      ctx.arc(x + Math.cos(pa) * (r * 1.45), y + Math.sin(pa) * (r * 1.45), r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 5. sky：蓬松积云
  function drawCloud(ctx, cx, cy, size, alpha) {
    ctx.save();
    ctx.globalAlpha = alpha * 0.22;
    ctx.fillStyle = shadowColor;
    ctx.beginPath();
    ctx.ellipse(cx + size * 0.1, cy + size * 0.22, size * 0.88, size * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.globalAlpha = alpha;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.beginPath();
    var baseRy = size * rr(0.28, 0.36);
    ctx.ellipse(cx, cy, size, baseRy, 0, 0, Math.PI * 2);
    var domes = 3 + Math.floor(R() * 3);
    for (var i = 0; i < domes; i++) {
      var u = domes === 1 ? 0 : i / (domes - 1) - 0.5;
      var r = size * (0.5 - Math.abs(u) * 0.42) * rr(0.86, 1.12);
      var dx = cx + u * size * rr(1.18, 1.48);
      var dy = cy - baseRy * 0.46 - r * rr(0.32, 0.56);
      ctx.moveTo(dx + r, dy);
      ctx.arc(dx, dy, r, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.restore();
  }

  // ── 概率 L-System 枝干绘制（支持阔叶 / 银杏 / 寒梅） ──
  function drawLSystemBranch(ctx, x, y, ang, len, width, depth, maxDepth, opts) {
    var nx = x + Math.cos(ang) * len;
    var ny = y + Math.sin(ang) * len;
    var curv = (R() - 0.5) * len * (opts.kink ? 0.06 : 0.32);
    var mx = (x + nx) * 0.5 - Math.sin(ang) * curv;
    var my = (y + ny) * 0.5 + Math.cos(ang) * curv;

    ctx.lineWidth = Math.max(0.9, width);
    ctx.beginPath();
    ctx.moveTo(x, y);
    if (opts.kink) {
      ctx.lineTo(nx, ny);
    } else {
      ctx.quadraticCurveTo(mx, my, nx, ny);
    }
    ctx.stroke();

    if (opts.leafKind === 'plum') {
      if (depth >= maxDepth || (depth >= 2 && R() < 0.3)) {
        ctx.save();
        ctx.globalAlpha = opts.alpha * 0.52;
        drawPlumBlossom(ctx, nx, ny, rr(0, Math.PI * 2), rr(3.0, 4.6) * opts.leafScale);
        ctx.restore();
      }
    } else if (depth >= (opts.sparse ? 0 : 1)) {
      var count = opts.sparse ? (2 + Math.floor(R() * 2)) : (3 + Math.floor(R() * 3));
      for (var i = 0; i < count; i++) {
        opts.phyllo += GOLDEN_ANGLE;
        var side = Math.cos(opts.phyllo) >= 0 ? 1 : -1;
        var t = rr(0.22, 1.0);
        var lx = x + (nx - x) * t + rr(-8, 8) * opts.leafScale;
        var ly = y + (ny - y) * t + rr(-8, 8) * opts.leafScale;
        var la = ang + side * rr(0.42, 1.12) + rr(-0.2, 0.2);
        var ll = rr(opts.sparse ? 30 : 20, opts.sparse ? 46 : 35) * opts.leafScale;
        if (opts.leafKind === 'ginkgo') {
          drawGinkgoLeaf(ctx, lx, ly, la, ll);
        } else {
          drawBroadLeaf(ctx, lx, ly, la, ll, ll * rr(0.42, 0.54));
        }
      }
    }

    if (depth >= maxDepth || len < 16) {
      if (opts.leafKind !== 'plum') {
        var tips = opts.sparse ? 2 : 3;
        for (var k = 0; k < tips; k++) {
          var ta = ang + rr(-0.65, 0.65);
          var tl = rr(22, 34) * opts.leafScale;
          if (opts.leafKind === 'ginkgo') {
            drawGinkgoLeaf(ctx, nx, ny, ta, tl);
          } else {
            drawBroadLeaf(ctx, nx, ny, ta, tl, tl * rr(0.42, 0.54));
          }
        }
      }
      return;
    }

    var nextLen = len * rr(0.68, 0.84);
    var nextW = width * rr(0.65, 0.76);
    if (opts.leafKind === 'plum') {
      var kids = R() < 0.58 ? 2 : 1;
      for (var m = 0; m < kids; m++) {
        var kink = (m % 2 === 0 ? 1 : -1) * rr(0.36, 0.82);
        drawLSystemBranch(ctx, nx, ny, ang + kink, nextLen, nextW, depth + 1, maxDepth, opts);
      }
    } else {
      var roll = R();
      opts.phyllo += GOLDEN_ANGLE;
      var pSide = Math.cos(opts.phyllo) >= 0 ? 1 : -1;
      if (roll < 0.30) {
        drawLSystemBranch(ctx, nx, ny, ang + rr(-0.16, 0.16), nextLen, nextW, depth + 1, maxDepth, opts);
      } else if (roll < 0.79) {
        drawLSystemBranch(ctx, nx, ny, ang + rr(-0.14, 0.14), nextLen, nextW, depth + 1, maxDepth, opts);
        drawLSystemBranch(ctx, nx, ny, ang + pSide * rr(0.38, 0.72), nextLen * 0.8, nextW * 0.8, depth + 1, maxDepth, opts);
      } else {
        drawLSystemBranch(ctx, nx, ny, ang + rr(-0.12, 0.12), nextLen * 0.92, nextW * 0.88, depth + 1, maxDepth, opts);
        drawLSystemBranch(ctx, nx, ny, ang + rr(0.36, 0.66), nextLen * 0.76, nextW * 0.76, depth + 1, maxDepth, opts);
        drawLSystemBranch(ctx, nx, ny, ang - rr(0.36, 0.66), nextLen * 0.76, nextW * 0.76, depth + 1, maxDepth, opts);
      }
    }
  }

  // ── 垂柳绘制 ──
  function drawWillowBundle(ctx, ax, ay, strands, scale, alpha) {
    ctx.strokeStyle = shadowColor;
    ctx.fillStyle = shadowColor;
    ctx.globalAlpha = alpha;
    for (var s = 0; s < strands; s++) {
      var ang = Math.PI * 0.5 + rr(-0.22, 0.22);
      var px = ax + rr(-24, 24);
      var py = ay;
      var w = rr(2.2, 3.2) * scale;
      var segs = mobile ? 6 : 8;
      var side = R() < 0.5 ? 1 : -1;
      for (var i = 0; i < segs; i++) {
        var len = rr(46, 62) * scale;
        ang += (Math.PI * 0.5 - ang) * 0.28 + rr(-0.06, 0.1);
        var nx = px + Math.cos(ang) * len;
        var ny = py + Math.sin(ang) * len;
        var mx = (px + nx) * 0.5 - Math.sin(ang) * rr(-5, 5);
        var my = (py + ny) * 0.5 + Math.cos(ang) * rr(-5, 5);

        ctx.lineWidth = Math.max(0.8, w);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.quadraticCurveTo(mx, my, nx, ny);
        ctx.stroke();

        var ll = rr(18, 28) * scale;
        drawWillowLeaf(ctx, nx, ny, ang + side * rr(0.42, 0.85), ll, ll * 0.16);
        if (R() < 0.5) {
          drawWillowLeaf(ctx, nx, ny, ang - side * rr(0.42, 0.85), ll * 0.86, ll * 0.15);
        }
        side = -side;
        px = nx;
        py = ny;
        w *= 0.9;
      }
    }
  }

  // ── 静态光斑（一次性烘焙到 bokeh 层） ──
  var bokehSpots = [];
  function queueBokeh(cx, cy, radius, alpha) {
    bokehSpots.push({ cx: cx, cy: cy, r: radius, a: alpha });
  }
  function queueGlowNear(cx, cy, minOp, maxOp, scale) {
    var count = 2 + Math.floor(R() * 2);
    for (var i = 0; i < count; i++) {
      queueBokeh(cx + rr(-85, 85), cy + rr(-35, 95), rr(28, 66) * (scale || 1), rr(minOp, maxOp));
    }
  }

  // 根据枝根 x 坐标计算行进阵风相位（风从右向左吹，右侧先动、左侧滞后）
  function gustDelay(anchorX, extra) {
    return -((1 - Math.max(0, Math.min(1, anchorX / LW))) * 3.2 + (extra || 0));
  }

  function bakeTreeSprite(container, cfg) {
    bakeSprite(container, {
      blur: cfg.blur,
      fringe: cfg.fringe,
      fringeBlur: cfg.fringeBlur,
      fringeAlpha: cfg.fringeAlpha,
      originX: cfg.x,
      originY: cfg.y,
      motionClass: cfg.motionClass,
      dur: cfg.dur,
      delay: gustDelay(cfg.x, rr(0, 1.4))
    }, function (ctx) {
      if (cfg.washAlpha) {
        ctx.save();
        ctx.globalAlpha = cfg.washAlpha;
        ctx.fillStyle = shadowColor;
        ctx.fillRect(0, 0, LW, LH);
        ctx.restore();
      }
      ctx.strokeStyle = cfg.color;
      ctx.fillStyle = cfg.color;
      ctx.globalAlpha = cfg.alpha;
      drawLSystemBranch(ctx, cfg.x, cfg.y, cfg.ang, cfg.len, cfg.width, 0, cfg.depth, {
        leafKind: cfg.leafKind,
        leafScale: cfg.leafScale,
        sparse: cfg.sparse,
        kink: cfg.kink,
        alpha: cfg.alpha,
        phyllo: R() * 6
      });
    });
  }

  // ── 夕照门窗投影（warm 主题专用）：斜射透视木窗格阴影 + 窗格暖阳 ──
  function drawWindowQuad(ctx, pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    ctx.lineTo(pts[1][0], pts[1][1]);
    ctx.lineTo(pts[2][0], pts[2][1]);
    ctx.lineTo(pts[3][0], pts[3][1]);
    ctx.closePath();
    ctx.fill();
  }

  // 双线性插值：将百叶窗归一化坐标 (u, v) ∈ [0,1]² 映射到斜射透视四边形光带
  function windowBlinds() {
    // 夕阳自右上斜射向左下，投下带轻微透视的百叶窗平行光带
    var tl = [250, 14];
    var tr = [955, -36];
    var br = [815, 562];
    var bl = [45, 598];

    function pt(u, v) {
      var tx = tl[0] + (tr[0] - tl[0]) * u;
      var ty = tl[1] + (tr[1] - tl[1]) * u;
      var bx = bl[0] + (br[0] - bl[0]) * u;
      var by = bl[1] + (br[1] - bl[1]) * u;
      return [tx + (bx - tx) * v, ty + (by - ty) * v];
    }

    var slats = mobile ? 8 : 11;
    var step = 1 / slats;
    var litRatio = 0.56; // 亮光带占 56%，百叶暗条占 44%
    var bands = [];
    for (var i = 0; i < slats; i++) {
      var v0 = i * step;
      var v1 = v0 + step * litRatio;
      bands.push([pt(0, v0), pt(1, v0), pt(1, v1), pt(0, v1)]);
    }
    return bands;
  }

  // ═══ 五大主题场景静态烘焙 ═══
  if (style === 'default') {
    var dMid = mobile ? 3 : 4;
    var dNear = mobile ? 2 : 3;

    // 远焦（far）：柔和重糊铺底 + 慢阵风
    bakeTreeSprite(pFar, {
      x: -24, y: rr(-10, 36), ang: rr(0.35, 0.65), len: rr(98, 122), width: 10, depth: 3,
      color: shadowColor, alpha: 0.24, leafKind: 'broad', leafScale: 1.32, sparse: true,
      blur: 8.5, washAlpha: 0.045, motionClass: 'dappled-sprite--bough', dur: 14.5
    });
    bakeTreeSprite(pFar, {
      x: LW * rr(0.74, 0.88), y: -20, ang: rr(2.15, 2.55), len: rr(102, 128), width: 11, depth: 3,
      color: shadowColor, alpha: 0.22, leafKind: 'broad', leafScale: 1.32, sparse: true,
      blur: 8.5, motionClass: 'dappled-sprite--bough', dur: 13.8
    });

    // 中焦（mid）：三分法主枝群，各自独立锚定枝根 + 错相阵风
    var rAnchor = LW * rr(0.68, 0.80);
    bakeTreeSprite(pMid, {
      x: rAnchor, y: -18, ang: rr(2.15, 2.5), len: rr(88, 108), width: 8, depth: dMid,
      color: shadowColor, alpha: 0.34, leafKind: 'broad', leafScale: 1.0, sparse: false,
      blur: 3.8, fringe: true, fringeBlur: 5, fringeAlpha: 0.52,
      motionClass: 'dappled-sprite--bough', dur: 10.5
    });
    bakeTreeSprite(pMid, {
      x: -22, y: LH * rr(0.18, 0.34), ang: rr(-0.22, 0.28), len: rr(84, 102), width: 7.5, depth: dMid,
      color: shadowColor, alpha: 0.31, leafKind: 'broad', leafScale: 0.96, sparse: false,
      blur: 3.8, fringe: true, fringeBlur: 5, fringeAlpha: 0.48,
      motionClass: 'dappled-sprite--bough', dur: 11.4
    });
    if (!mobile) {
      bakeTreeSprite(pMid, {
        x: LW + 18, y: LH * rr(0.28, 0.48), ang: rr(2.65, 3.05), len: rr(82, 98), width: 7, depth: dMid - 1,
        color: shadowColor, alpha: 0.29, leafKind: 'broad', leafScale: 0.92, sparse: false,
        blur: 3.8, fringe: true, fringeBlur: 4.5, fringeAlpha: 0.45,
        motionClass: 'dappled-sprite--twig', dur: 9.2
      });
    }

    // 近焦（near）：前景微糊叶影，较轻盈高频轻颤
    bakeTreeSprite(pNear, {
      x: LW * rr(0.32, 0.46), y: -20, ang: rr(1.85, 2.25), len: rr(68, 84), width: 5.2, depth: dNear,
      color: shadowColor, alpha: 0.36, leafKind: 'broad', leafScale: 0.88, sparse: false,
      blur: 1.4, fringe: true, fringeBlur: 4, fringeAlpha: 0.48,
      motionClass: 'dappled-sprite--twig', dur: 8.0
    });
    if (!mobile) {
      bakeTreeSprite(pNear, {
        x: LW * rr(0.86, 0.98), y: -14, ang: rr(2.25, 2.55), len: rr(64, 78), width: 4.8, depth: dNear,
        color: shadowColor, alpha: 0.32, leafKind: 'broad', leafScale: 0.85, sparse: false,
        blur: 1.4, fringe: true, fringeBlur: 4, fringeAlpha: 0.45,
        motionClass: 'dappled-sprite--twig', dur: 7.4
      });
    }

    queueGlowNear(rAnchor - 60, LH * 0.24, 0.14, 0.24, 0.9);
    queueGlowNear(LW * 0.2, LH * 0.32, 0.14, 0.24, 0.85);
  } else if (style === 'warm') {
    // warm：黄昏斜阳透过百叶窗，投下静止斜射百叶光带 + 窗外摇曳的疏朗枝叶
    var bands = windowBlinds();

    // 1. 远层（静态）：室内黄昏底影，挖出斜射百叶窗光带（百叶叶片自然成影）
    bakeSprite(pFar, { blur: 5.5 }, function (ctx) {
      ctx.fillStyle = shadowColor;
      ctx.globalAlpha = 0.30;
      ctx.fillRect(0, 0, LW, LH);

      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 1;
      for (var i = 0; i < bands.length; i++) {
        drawWindowQuad(ctx, bands[i]);
      }
    });

    // 2. 百叶暖阳（bokeh 层，静态微光）：让每一道光带透出柔和夕阳暖意
    bakeSprite(pBokeh, { blur: 10 }, function (ctx) {
      var sunGrad = ctx.createLinearGradient(LW * 0.88, 0, LW * 0.16, LH);
      sunGrad.addColorStop(0, bokehColor);
      sunGrad.addColorStop(0.65, bokehColor);
      sunGrad.addColorStop(1, 'rgba(255, 238, 200, 0.18)');
      ctx.fillStyle = sunGrad;
      ctx.globalAlpha = 0.48;
      for (var i = 0; i < bands.length; i++) {
        drawWindowQuad(ctx, bands[i]);
      }
    });

    // 3. 中层（动态）：窗外斜斜探过窗格的疏朗银杏枝影（与静态窗格形成动静对比）
    var wDepth = mobile ? 3 : 4;
    bakeTreeSprite(pMid, {
      x: LW * 0.86, y: -16, ang: 2.32, len: 92, width: 7.2, depth: wDepth,
      color: shadowColor, alpha: 0.34, leafKind: 'ginkgo', leafScale: 0.92, sparse: false,
      blur: 4.2, fringe: true, fringeBlur: 5, fringeAlpha: 0.65,
      motionClass: 'dappled-sprite--bough', dur: 11.8
    });
    if (!mobile) {
      bakeTreeSprite(pMid, {
        x: LW + 14, y: LH * 0.34, ang: 2.82, len: 82, width: 6.2, depth: wDepth - 1,
        color: shadowColor, alpha: 0.28, leafKind: 'ginkgo', leafScale: 0.88, sparse: false,
        blur: 4.6, fringe: true, fringeBlur: 4.5, fringeAlpha: 0.58,
        motionClass: 'dappled-sprite--twig', dur: 9.8
      });
    }

    // 4. 近层（动态）：右上窗沿一小簇轻盈疏影
    bakeTreeSprite(pNear, {
      x: LW * 0.54, y: -20, ang: 2.08, len: 64, width: 4.6, depth: mobile ? 2 : 3,
      color: shadowColor, alpha: 0.30, leafKind: 'ginkgo', leafScale: 0.82, sparse: false,
      blur: 2.0, fringe: true, fringeBlur: 4, fringeAlpha: 0.6,
      motionClass: 'dappled-sprite--twig', dur: 8.6
    });
  } else if (style === 'sky') {
    bakeSprite(pFar, { blur: 7.5, motionClass: 'dappled-sprite--cloud', dur: 64, delay: -12 }, function (ctx) {
      drawCloud(ctx, LW * 0.22, LH * 0.18, 124, 0.78);
      drawCloud(ctx, LW * 0.76, LH * 0.26, 110, 0.72);
    });
    bakeSprite(pMid, { blur: 4.5, motionClass: 'dappled-sprite--cloud', dur: 46, delay: -22 }, function (ctx) {
      drawCloud(ctx, LW * 0.48, LH * 0.44, 78, 0.64);
      if (!mobile) {
        drawCloud(ctx, LW * 0.14, LH * 0.64, 68, 0.56);
        drawCloud(ctx, LW * 0.84, LH * 0.66, 66, 0.54);
      }
    });
    bakeSprite(pNear, { blur: 2.5, motionClass: 'dappled-sprite--cloud', dur: 34, delay: -6 }, function (ctx) {
      drawCloud(ctx, LW * 0.56, LH * 0.12, 52, 0.52);
    });
  } else if (style === 'night') {
    var pDepth = mobile ? 3 : 4;
    bakeTreeSprite(pFar, {
      x: LW * rr(0.78, 0.92), y: -12, ang: rr(2.0, 2.3), len: rr(74, 92), width: 7.5, depth: pDepth - 1,
      color: bokehColor, alpha: 0.24, leafKind: 'plum', leafScale: 1.1, kink: true,
      blur: 7, motionClass: 'dappled-sprite--bough', dur: 15.5
    });
    if (!mobile) {
      bakeTreeSprite(pMid, {
        x: -16, y: LH * rr(0.26, 0.44), ang: rr(-0.18, 0.18), len: rr(68, 86), width: 6, depth: pDepth - 1,
        color: bokehColor, alpha: 0.46, leafKind: 'plum', leafScale: 1.0, kink: true,
        blur: 3, fringe: true, fringeBlur: 4, fringeAlpha: 0.48,
        motionClass: 'dappled-sprite--bough', dur: 12.2
      });
    }
    bakeTreeSprite(pNear, {
      x: LW * rr(0.76, 0.92), y: -18, ang: rr(1.96, 2.28), len: rr(78, 96), width: 6.8, depth: pDepth,
      color: bokehColor, alpha: 0.74, leafKind: 'plum', leafScale: 1.0, kink: true,
      blur: 1.1, fringe: true, fringeBlur: 4, fringeAlpha: 0.52,
      motionClass: 'dappled-sprite--twig', dur: 10.2
    });
    queueBokeh(LW * rr(0.68, 0.82), LH * rr(0.14, 0.28), rr(95, 145), 0.34);
    queueGlowNear(LW * 0.72, LH * 0.28, 0.2, 0.34, 0.9);
  } else if (style === 'spring') {
    var wBundles = [
      { plane: pFar,  x: LW * 0.20, strands: mobile ? 3 : 4, scale: 1.15, alpha: 0.23, blur: 8,   dur: 10.5, wash: true },
      { plane: pFar,  x: LW * 0.80, strands: mobile ? 3 : 4, scale: 1.15, alpha: 0.23, blur: 8,   dur: 9.8 },
      { plane: pMid,  x: LW * 0.32, strands: mobile ? 4 : 5, scale: 0.98, alpha: 0.33, blur: 3.5, dur: 8.2, fringe: true },
      { plane: pMid,  x: LW * 0.68, strands: mobile ? 4 : 5, scale: 0.98, alpha: 0.33, blur: 3.5, dur: 7.6, fringe: true },
      { plane: pNear, x: LW * 0.86, strands: mobile ? 3 : 4, scale: 0.88, alpha: 0.38, blur: 1.3, dur: 6.8, fringe: true }
    ];
    if (!mobile) {
      wBundles.push({ plane: pNear, x: LW * 0.12, strands: 3, scale: 0.88, alpha: 0.36, blur: 1.3, dur: 7.2, fringe: true });
    }
    for (var wi = 0; wi < wBundles.length; wi++) {
      (function (b) {
        bakeSprite(b.plane, {
          blur: b.blur,
          fringe: b.fringe,
          fringeBlur: 4,
          fringeAlpha: 0.5,
          originX: b.x,
          originY: -18,
          motionClass: 'dappled-sprite--willow',
          dur: b.dur,
          delay: gustDelay(b.x, rr(0, 1.2))
        }, function (ctx) {
          if (b.wash) {
            ctx.save();
            ctx.globalAlpha = 0.04;
            ctx.fillStyle = shadowColor;
            ctx.fillRect(0, 0, LW, LH);
            ctx.restore();
          }
          drawWillowBundle(ctx, b.x, -18, b.strands, b.scale, b.alpha);
        });
      })(wBundles[wi]);
    }
    queueGlowNear(LW * 0.32, LH * 0.22, 0.18, 0.3, 0.95);
    queueGlowNear(LW * 0.7, LH * 0.26, 0.18, 0.3, 0.95);
  }

  // 一次性烘焙光斑层
  if (bokehSpots.length > 0) {
    bakeSprite(pBokeh, { blur: 11 }, function (ctx) {
      for (var bi = 0; bi < bokehSpots.length; bi++) {
        var sp = bokehSpots[bi];
        var grad = ctx.createRadialGradient(sp.cx, sp.cy, 0, sp.cx, sp.cy, sp.r);
        grad.addColorStop(0, bokehColor);
        grad.addColorStop(0.45, bokehColor);
        grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.save();
        ctx.globalAlpha = sp.a;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(sp.cx, sp.cy, sp.r, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    });
  }
})();

// ── 侧边栏：信笺索引 ──
const toggle = document.getElementById('sidebar-toggle');
const sidebar = document.getElementById('sidebar');
const overlay = document.getElementById('sidebar-overlay');

function openSidebar() {
  sidebar.classList.add('is-open');
  overlay.classList.add('is-visible');
  toggle.classList.add('is-active');
  toggle.setAttribute('aria-expanded', 'true');
  document.body.style.overflow = 'hidden';
}

function closeSidebar() {
  sidebar.classList.remove('is-open');
  overlay.classList.remove('is-visible');
  toggle.classList.remove('is-active');
  toggle.setAttribute('aria-expanded', 'false');
  document.body.style.overflow = '';
}

if (toggle && sidebar && overlay) {
  toggle.addEventListener('click', () => {
    sidebar.classList.contains('is-open') ? closeSidebar() : openSidebar();
  });
  overlay.addEventListener('click', closeSidebar);
}

// ── 侧边栏：年份折叠 ──
document.querySelectorAll('.year-toggle').forEach(btn => {
  btn.addEventListener('click', () => {
    const list = btn.nextElementSibling;
    const expanded = btn.getAttribute('aria-expanded') === 'true';
    btn.setAttribute('aria-expanded', String(!expanded));
    list.hidden = expanded;
  });
});

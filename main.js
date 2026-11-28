/* ============================================================
 * 粒子圣诞树 · 交互版
 * 原生 Canvas 2D 实现，无任何外部依赖，可直接静态部署。
 *
 * 结构：
 *   1. 参数配置      CONFIG / PALETTE
 *   2. 基础工具      颜色、随机、光点精灵缓存
 *   3. 场景构建      树体粒子 / 雪花 / 照片粒子
 *   4. 交互          指针拖动旋转、点击爆发
 *   5. 渲染循环      投影 → 叠加发光粒子
 *   6. UI            祝福语、照片上传、音乐
 * ============================================================ */
(() => {
  'use strict';

  /* -------------------- 1. 参数配置 -------------------- */

  const CONFIG = {
    tree: {
      height: 560,            // 树高（世界坐标单位）
      baseRadius: 205,        // 底部半径
      particlesDesktop: 2600, // 桌面端树体粒子数（性能主要开关）
      particlesMobile: 1400,  // 移动端树体粒子数
      spiralTurns: 7,         // 彩灯螺旋缠绕圈数
      lightRatio: 0.11,       // 彩灯粒子占比
      spin: 0.14,             // 自动旋转角速度（弧度/秒）
    },
    camera: {
      fov: 900,               // 透视强度，越大越接近正交投影
      pitch: 0.1,             // 轻微俯视角，让锥体层次更明显
    },
    snow: { desktop: 130, mobile: 60 },
    burst: { count: 80 },     // 单次点击爆发粒子数
  };

  // 颜色集中管理：修改这里即可换整棵树的配色
  const PALETTE = {
    greens: [[24, 104, 76], [38, 142, 100], [62, 182, 128], [96, 226, 164]],
    lights: [[255, 86, 86], [255, 208, 120], [255, 248, 235], [150, 214, 255]],
    white: [236, 245, 255],
    warmGlow: [255, 210, 150],
  };

  /* -------------------- 2. 基础工具 -------------------- */

  const canvas = document.getElementById('scene');
  const ctx = canvas.getContext('2d');

  let W = 0;
  let H = 0;
  let dpr = 1;
  let cx = 0;          // 场景中心（CSS 像素）
  let cy = 0;
  let sceneScale = 1;  // 世界坐标 → 屏幕像素
  let isMobile = false;

  const FOV = CONFIG.camera.fov;
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  const rand = (min, max) => min + Math.random() * (max - min);
  const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);

  /**
   * 光点贴图缓存。
   * 每帧绘制上千个粒子时，如果每个都用 createRadialGradient 会很卡，
   * 这里按颜色预生成一张 64×64 的柔光贴图，之后只做 drawImage。
   */
  const spriteCache = new Map();
  function getSprite(color) {
    const key = color[0] + ',' + color[1] + ',' + color[2];
    let sprite = spriteCache.get(key);
    if (sprite) return sprite;

    const size = 64;
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g = cv.getContext('2d');
    const half = size / 2;
    const grd = g.createRadialGradient(half, half, 0, half, half, half);
    grd.addColorStop(0, rgba(color, 1));
    grd.addColorStop(0.14, rgba(color, 0.92));
    grd.addColorStop(0.34, rgba(color, 0.3));
    grd.addColorStop(0.62, rgba(color, 0.06));
    grd.addColorStop(1, rgba(color, 0));
    g.fillStyle = grd;
    g.fillRect(0, 0, size, size);

    spriteCache.set(key, cv);
    return cv;
  }

  /** 树顶星星：光晕 + 四角星芒，一次性预渲染 */
  const STAR_SPRITE = (() => {
    const size = 256;
    const cv = document.createElement('canvas');
    cv.width = cv.height = size;
    const g = cv.getContext('2d');
    const c = size / 2;

    const grd = g.createRadialGradient(c, c, 0, c, c, c);
    grd.addColorStop(0, 'rgba(255, 248, 220, 0.95)');
    grd.addColorStop(0.12, 'rgba(255, 226, 160, 0.55)');
    grd.addColorStop(0.4, 'rgba(255, 194, 110, 0.14)');
    grd.addColorStop(1, 'rgba(255, 170, 80, 0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, size, size);

    const R = 116;
    const w = 13;
    g.beginPath();
    g.moveTo(c, c - R);
    g.quadraticCurveTo(c + w, c - w, c + R, c);
    g.quadraticCurveTo(c + w, c + w, c, c + R);
    g.quadraticCurveTo(c - w, c + w, c - R, c);
    g.quadraticCurveTo(c - w, c - w, c, c - R);
    g.closePath();
    const starGrd = g.createRadialGradient(c, c, 0, c, c, R);
    starGrd.addColorStop(0, 'rgba(255, 255, 250, 1)');
    starGrd.addColorStop(0.5, 'rgba(255, 238, 196, 0.9)');
    starGrd.addColorStop(1, 'rgba(255, 208, 130, 0)');
    g.fillStyle = starGrd;
    g.fill();

    return cv;
  })();

  /* -------------------- 3. 场景状态 -------------------- */

  let treeParticles = [];
  let snow = [];
  let bursts = [];
  let photo = null;        // { pts, gw, gh, aspect, x, y, w, h, fade, alphaTarget }

  let rot = 0;             // 树的旋转角
  let rotVel = 0;          // 拖动惯性
  let time = 0;
  let lastTime = 0;

  let pointerNX = 0;       // 指针横向位置（-1 ~ 1）
  let swayX = 0;           // 平滑后的倾斜量
  let gustTarget = 0;      // 指针速度产生的“风”
  let gust = 0;
  let burstPower = 0;      // 点击爆发后的全场增亮

  let dragging = false;
  let lastPX = 0;
  let lastPY = 0;
  let movedDist = 0;

  // 帧率自适应降级
  let stride = 1;
  let fpsAccum = 0;
  let fpsFrames = 0;
  let lowStreak = 0;

  /**
   * 生成树体粒子。
   * t = 0 在树顶、1 在树底；用 sqrt 采样让底部（面积更大）粒子更密。
   * 装饰灯沿螺旋线排布，普通粒子在锥面内外随机抖动，形成体积感。
   */
  function buildTree(count) {
    const { height, baseRadius, spiralTurns, lightRatio } = CONFIG.tree;
    const half = height / 2;
    const list = new Array(count);

    for (let i = 0; i < count; i++) {
      const t = Math.sqrt(Math.random());
      const y = -half + t * height;
      const maxR = baseRadius * Math.pow(t, 0.92);
      const isLight = Math.random() < lightRatio;

      let angle;
      let radius;
      let color;
      let size;

      if (isLight) {
        // 螺旋灯带
        angle = t * spiralTurns * Math.PI * 2 + rand(-0.04, 0.04);
        radius = maxR * rand(1.0, 1.05);
        color = PALETTE.lights[(Math.random() * PALETTE.lights.length) | 0];
        size = rand(1.8, 3.4);
      } else {
        angle = Math.random() * Math.PI * 2;
        radius = maxR * rand(0.78, 1.04);
        const gi = clamp((Math.random() * 2 + t * 2.2) | 0, 0, 3);
        color = PALETTE.greens[gi];
        size = rand(1.0, 2.2);
      }

      list[i] = {
        a: angle,
        r: radius,
        y,
        color,
        size,
        light: isLight,
        alpha: isLight ? rand(0.7, 1) : rand(0.3, 0.68),
        phase: Math.random() * Math.PI * 2,
        tw: rand(0.6, 2.2),
        sprite: getSprite(color),
      };
    }
    return list;
  }

  function buildSnow() {
    const count = isMobile ? CONFIG.snow.mobile : CONFIG.snow.desktop;
    snow = new Array(count);
    for (let i = 0; i < count; i++) {
      snow[i] = {
        x: Math.random() * W,
        y: Math.random() * H,
        r: rand(0.7, 2.2),
        vy: rand(10, 34),
        vx: rand(-6, 6),
        w: rand(0.6, 1.8),
        phase: Math.random() * Math.PI * 2,
        a: rand(0.18, 0.6),
      };
    }
  }

  /* -------------------- 4. 布局与自适应 -------------------- */

  function resize() {
    W = window.innerWidth;
    H = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';

    isMobile =
      Math.min(W, H) < 700 ||
      (window.matchMedia && window.matchMedia('(pointer: coarse)').matches);

    const { baseRadius, height, particlesDesktop, particlesMobile } = CONFIG.tree;

    // 保证树宽、树高都落在视口内（桌面额外预留照片的空间）
    // 垂直方向只占 72%，把底部留给祝福语和操作面板
    const sceneHalfW = baseRadius + (isMobile ? 40 : 300);
    const sceneH = height + 220;
    sceneScale = clamp(
      Math.min((H * 0.72) / sceneH, (W * 0.94) / (sceneHalfW * 2)),
      0.28,
      1.6
    );

    cx = W / 2;
    cy = H * 0.42;

    const want = isMobile ? particlesMobile : particlesDesktop;
    if (treeParticles.length !== want) treeParticles = buildTree(want);

    buildSnow();
    layoutPhoto();
  }

  /* -------------------- 5. 交互 -------------------- */

  function spawnBurst(x, y, count) {
    const n = count || CONFIG.burst.count;
    // 限制总数，避免连续点击后粒子爆炸
    if (bursts.length > 700) bursts.splice(0, bursts.length - 700);

    for (let i = 0; i < n; i++) {
      const ang = Math.random() * Math.PI * 2;
      const speed = rand(40, 340);
      const color =
        Math.random() < 0.45
          ? PALETTE.white
          : PALETTE.lights[(Math.random() * 3) | 0];
      const life = rand(0.6, 1.5);
      bursts.push({
        x,
        y,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed - 40,
        life,
        maxLife: life,
        size: rand(0.9, 2.2),
        sprite: getSprite(color),
      });
    }
    burstPower = 1;
  }

  function bindPointer() {
    canvas.addEventListener('pointerdown', (e) => {
      dragging = true;
      movedDist = 0;
      lastPX = e.clientX;
      lastPY = e.clientY;
      if (canvas.setPointerCapture) {
        try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      }
    });

    window.addEventListener('pointermove', (e) => {
      pointerNX = (e.clientX / W) * 2 - 1;

      const dx = e.clientX - lastPX;
      const dy = e.clientY - lastPY;

      if (dragging) {
        rot += dx * 0.008;
        rotVel = clamp(dx * 0.18, -5, 5);
        movedDist += Math.abs(dx) + Math.abs(dy);
        gustTarget = Math.min(1, gustTarget + (Math.abs(dx) + Math.abs(dy)) * 0.012);
      }

      lastPX = e.clientX;
      lastPY = e.clientY;
    });

    window.addEventListener('pointerup', (e) => {
      if (!dragging) return;
      dragging = false;
      if (movedDist < 10) {
        spawnBurst(e.clientX, e.clientY);
      }
      if (e.pointerType !== 'mouse') pointerNX = 0;
    });

    window.addEventListener('pointercancel', () => {
      dragging = false;
    });
  }

  /* -------------------- 6. 照片粒子 -------------------- */

  function loadPhoto(file) {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      buildPhoto(img);
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }

  /** 把图片降采样成一组彩色光点 */
  function buildPhoto(img) {
    const maxSide = isMobile ? 46 : 68;
    const ratio = img.width / img.height;
    let gw = maxSide;
    let gh = Math.round(maxSide / ratio);
    if (gh > maxSide) {
      gh = maxSide;
      gw = Math.round(maxSide * ratio);
    }
    gw = clamp(gw, 8, maxSide);
    gh = clamp(gh, 8, maxSide);

    const off = document.createElement('canvas');
    off.width = gw;
    off.height = gh;
    const g = off.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, gw, gh);

    let data;
    try {
      data = g.getImageData(0, 0, gw, gh).data;
    } catch (err) {
      return; // 跨域图片等异常，静默失败
    }

    const pts = [];
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const i = (y * gw + x) * 4;
        const a = data[i + 3] / 255;
        if (a < 0.25) continue;

        const r = data[i];
        const gg = data[i + 1];
        const b = data[i + 2];
        const lum = (0.299 * r + 0.587 * gg + 0.114 * b) / 255;
        if (lum < 0.12) continue;
        if (Math.random() < 0.1) continue; // 随机镂空，避免成为一块实心马赛克

        pts.push({
          u: x / Math.max(1, gw - 1) - 0.5,
          v: y / Math.max(1, gh - 1) - 0.5,
          css: `rgb(${Math.min(255, r * 1.05) | 0},${Math.min(255, gg * 1.05) | 0},${Math.min(255, b * 1.05) | 0})`,
          alpha: 0.35 + lum * 0.65,
          jx: rand(-0.28, 0.28),
          jy: rand(-0.28, 0.28),
        });
      }
    }
    if (!pts.length) return;

    photo = {
      pts,
      gw,
      gh,
      aspect: gh / gw,
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      fade: 0,
      alphaTarget: 1,
    };
    layoutPhoto();
  }

  /** 照片位置用“屏幕比例”定义，再换算成世界坐标，任何屏幕尺寸都稳定 */
  function layoutPhoto() {
    if (!photo) return;

    let screenW;
    let screenX;
    let screenY;
    let maxScreenH;

    if (isMobile) {
      // 手机端屏幕窄，放到右上角，避免遮住树顶星星
      screenW = Math.min(120, W * 0.3);
      screenX = W * 0.84;
      screenY = H * 0.1;
      maxScreenH = H * 0.17;
      photo.alphaTarget = 0.85;
    } else {
      screenW = Math.min(230, W * 0.2);
      screenX = W * 0.19;
      screenY = H * 0.5;
      maxScreenH = H * 0.6;
      photo.alphaTarget = 1;
    }

    photo.w = screenW / sceneScale;
    photo.h = photo.w * photo.aspect;
    if (photo.h * sceneScale > maxScreenH) {
      photo.h = maxScreenH / sceneScale;
      photo.w = photo.h / photo.aspect;
    }
    photo.x = (screenX - cx) / sceneScale;
    photo.y = (screenY - cy) / sceneScale;
  }

  /* -------------------- 7. 更新 -------------------- */

  function update(dt) {
    time += dt;

    if (!dragging) rot += CONFIG.tree.spin * dt;
    rot += rotVel * dt;
    rotVel *= Math.exp(-3.2 * dt);

    swayX += (pointerNX * 30 - swayX) * Math.min(1, dt * 4);
    gustTarget *= Math.exp(-2.4 * dt);
    gust += (gustTarget - gust) * Math.min(1, dt * 9);
    burstPower *= Math.exp(-2.6 * dt);

    for (let i = 0; i < snow.length; i++) {
      const s = snow[i];
      s.y += s.vy * dt;
      s.x += (s.vx + Math.sin(time * s.w + s.phase) * 8) * dt;
      if (s.y - s.r > H) {
        s.y = -s.r * 2;
        s.x = Math.random() * W;
      }
      if (s.x < -s.r * 2) s.x = W + s.r;
      else if (s.x > W + s.r * 2) s.x = -s.r;
    }

    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      b.life -= dt;
      if (b.life <= 0) {
        bursts.splice(i, 1);
        continue;
      }
      b.vy += 220 * dt;
      b.vx *= Math.exp(-1.4 * dt);
      b.vy *= Math.exp(-1.0 * dt);
      b.x += b.vx * dt;
      b.y += b.vy * dt;
    }

    if (photo && photo.fade < 1) {
      photo.fade = Math.min(1, photo.fade + dt * 1.6);
    }
  }

  /* -------------------- 8. 渲染 -------------------- */

  function drawTree() {
    const { height, baseRadius } = CONFIG.tree;
    const half = height / 2;
    const cp = Math.cos(CONFIG.camera.pitch);
    const sp = Math.sin(CONFIG.camera.pitch);
    const expand = 1 + gust * 0.14 + burstPower * 0.1;
    const n = treeParticles.length;

    for (let i = 0; i < n; i += stride) {
      const p = treeParticles[i];
      const ang = p.a + rot;
      const r = p.r * expand;
      const wx = Math.cos(ang) * r;
      const wz = Math.sin(ang) * r;
      const wy = p.y + Math.sin(time * 1.1 + p.phase) * 1.6;

      // 绕 X 轴轻微俯仰，再透视投影
      const ry = wy * cp - wz * sp;
      const rz = wy * sp + wz * cp;
      const persp = FOV / (FOV + rz);

      const hNorm = (wy + half) / height; // 0 顶部 · 1 底部
      const sx = cx + (wx + swayX * (1 - hNorm)) * persp * sceneScale;
      const sy = cy + ry * persp * sceneScale;

      const twinkle = p.light
        ? 0.55 + 0.45 * Math.sin(time * p.tw * 2.4 + p.phase)
        : 0.8 + 0.2 * Math.sin(time * p.tw + p.phase);

      const depthFade = 1 - 0.45 * clamp(rz / baseRadius, 0, 1);
      let alpha = p.alpha * twinkle * depthFade * (1 + burstPower * 0.8);
      if (alpha <= 0.012) continue;
      if (alpha > 1) alpha = 1;

      const d = p.size * 5.2 * persp * sceneScale * (1 + burstPower * 0.3);
      if (d < 0.5) continue;

      ctx.globalAlpha = alpha;
      ctx.drawImage(p.sprite, sx - d * 0.5, sy - d * 0.5, d, d);
    }
  }

  function drawStar() {
    const half = CONFIG.tree.height / 2;
    const cp = Math.cos(CONFIG.camera.pitch);
    const sp = Math.sin(CONFIG.camera.pitch);

    const wy = -half - 26;
    const ry = wy * cp;
    const rz = wy * sp;
    const persp = FOV / (FOV + rz);
    const sx = cx + swayX * persp * sceneScale;
    const sy = cy + ry * persp * sceneScale;

    const pulse = 0.86 + 0.14 * Math.sin(time * 3.1);
    const flash = 1 + burstPower * 0.8;
    const d = 120 * sceneScale * persp * pulse * flash;

    ctx.globalAlpha = Math.min(1, 0.85 * pulse + burstPower * 0.6);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(time * 0.12);
    ctx.drawImage(STAR_SPRITE, -d * 0.5, -d * 0.5, d, d);
    ctx.restore();

    // 反向的小星芒叠加，形成八芒闪烁
    ctx.globalAlpha = 0.32 + 0.22 * Math.sin(time * 2.3);
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(-time * 0.2 + 0.78);
    ctx.drawImage(STAR_SPRITE, -d * 0.35, -d * 0.35, d * 0.7, d * 0.7);
    ctx.restore();
  }

  function drawPhotoPlane() {
    if (!photo || !photo.pts.length) return;

    const yaw = Math.sin(time * 0.5) * 0.55;
    const cyaw = Math.cos(yaw);
    const syaw = Math.sin(yaw);
    const bob = Math.sin(time * 0.8) * 5;
    const cp = Math.cos(CONFIG.camera.pitch);
    const sp = Math.sin(CONFIG.camera.pitch);
    const fade = photo.fade * photo.alphaTarget;
    if (fade <= 0.01) return;

    // 背后的一团暖光，让相片从夜空中浮出来
    const glowD = Math.max(photo.w, photo.h) * 2.4 * sceneScale;
    ctx.globalAlpha = 0.1 * fade;
    ctx.drawImage(
      getSprite(PALETTE.warmGlow),
      cx + photo.x * sceneScale - glowD * 0.5,
      cy + (photo.y + bob) * sceneScale - glowD * 0.5,
      glowD,
      glowD
    );

    const pts = photo.pts;
    // 光点尺寸略大于采样步长，避免出现网格缝隙
    const dotW = Math.max(1, ((photo.w * sceneScale) / photo.gw) * 1.15);

    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const ux = p.u * photo.w;

      // 左右轻微摆动，产生“全息相片”的三维感
      const wx = photo.x + ux * cyaw + p.jx * (photo.w / photo.gw);
      const wz = ux * syaw;
      const wy = photo.y + p.v * photo.h + p.jy * (photo.h / photo.gh) + bob;

      const ry = wy * cp - wz * sp;
      const rz = wy * sp + wz * cp;
      const persp = FOV / (FOV + rz);

      const sx = cx + wx * persp * sceneScale;
      const sy = cy + ry * persp * sceneScale;
      const d = Math.max(0.9, dotW * persp);

      ctx.globalAlpha = Math.min(1, p.alpha * fade);
      ctx.fillStyle = p.css;
      ctx.fillRect(sx - d * 0.5, sy - d * 0.5, d, d);
    }
  }

  function drawSnow() {
    const sprite = getSprite(PALETTE.white);
    for (let i = 0; i < snow.length; i++) {
      const s = snow[i];
      const d = s.r * 6;
      ctx.globalAlpha = s.a * (0.6 + 0.4 * Math.sin(time * 2 + s.phase));
      ctx.drawImage(sprite, s.x - d * 0.5, s.y - d * 0.5, d, d);
    }
  }

  function drawBursts() {
    for (let i = 0; i < bursts.length; i++) {
      const b = bursts[i];
      const t = b.life / b.maxLife;
      const d = b.size * (0.6 + t * 1.6) * 5;
      ctx.globalAlpha = Math.min(1, t * 1.2);
      ctx.drawImage(b.sprite, b.x - d * 0.5, b.y - d * 0.5, d, d);
    }
  }

  function render() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // 叠加混合：所有光点相互累积，形成发光效果
    ctx.globalCompositeOperation = 'lighter';

    drawTree();
    drawStar();
    drawPhotoPlane();
    drawSnow();
    drawBursts();

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /* -------------------- 9. 主循环 -------------------- */

  function trackFps(dt) {
    fpsAccum += dt;
    fpsFrames++;
    if (fpsAccum < 1) return;

    const fps = fpsFrames / fpsAccum;
    fpsAccum = 0;
    fpsFrames = 0;

    // 连续 2 秒低于 42fps → 降低绘制密度（自动降级）
    if (fps < 42) lowStreak++;
    else lowStreak = 0;

    if (lowStreak >= 2 && stride < 3) {
      stride++;
      lowStreak = 0;
    }
  }

  function loop(now) {
    const dt = lastTime ? Math.min(0.05, (now - lastTime) / 1000) : 0.016;
    lastTime = now;

    update(dt);
    render();
    trackFps(dt);

    requestAnimationFrame(loop);
  }

  /* -------------------- 10. 音乐（Web Audio 合成，无音频文件） -------------------- */

  const Music = (() => {
    let ac = null;
    let master = null;
    let timer = null;
    let step = 0;
    let nextTime = 0;
    let playing = false;

    // 四段和弦铺底，缓慢琶音，氛围感而非具体旋律
    const CHORDS = [
      [261.63, 329.63, 392.0, 493.88], // Cmaj7
      [220.0, 261.63, 329.63, 392.0],  // Am7
      [174.61, 220.0, 261.63, 329.63], // Fmaj7
      [196.0, 246.94, 293.66, 392.0],  // G7
    ];

    function ensure() {
      if (ac) return;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;

      ac = new AC();
      master = ac.createGain();
      master.gain.value = 0.7;

      const filter = ac.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 2200;

      // 简易反馈延迟，制造空间回声
      const delay = ac.createDelay(1);
      delay.delayTime.value = 0.36;
      const fb = ac.createGain();
      fb.gain.value = 0.3;

      master.connect(filter);
      filter.connect(ac.destination);
      filter.connect(delay);
      delay.connect(fb);
      fb.connect(delay);
      delay.connect(ac.destination);
    }

    function playNote(freq, at, dur, vol) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.linearRampToValueAtTime(vol, at + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(gain);
      gain.connect(master);
      osc.start(at);
      osc.stop(at + dur + 0.1);
    }

    function tick() {
      if (!ac) return;
      while (nextTime < ac.currentTime + 0.4) {
        const chord = CHORDS[((step / 8) | 0) % CHORDS.length];
        if (step % 8 === 0) playNote(chord[0] / 2, nextTime, 3.2, 0.06); // 低音
        playNote(chord[step % 4], nextTime, 2.0, 0.045);
        if (step % 8 === 4) playNote(chord[2] * 2, nextTime, 1.6, 0.025); // 高音点缀
        nextTime += 0.46;
        step++;
      }
    }

    function start() {
      ensure();
      if (!ac) return false;
      if (ac.state === 'suspended') ac.resume();
      playing = true;
      step = 0;
      nextTime = ac.currentTime + 0.1;
      tick();
      timer = setInterval(tick, 120);
      return true;
    }

    function stop() {
      playing = false;
      if (timer) clearInterval(timer);
      timer = null;
      if (ac) ac.suspend();
      return false;
    }

    return {
      toggle() {
        return playing ? stop() : start();
      },
    };
  })();

  /* -------------------- 11. UI 绑定 -------------------- */

  const DEFAULT_BLESSING = '我爱你吴芷妍';

  function bindUI() {
    const blessingEl = document.getElementById('blessing');
    const input = document.getElementById('blessingInput');
    const photoBtn = document.getElementById('photoBtn');
    const fileInput = document.getElementById('fileInput');
    const musicBtn = document.getElementById('musicBtn');

    // 实时修改祝福语
    input.addEventListener('input', () => {
      const value = input.value.trim();
      blessingEl.textContent = value || DEFAULT_BLESSING;
    });

    photoBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) loadPhoto(file);
      fileInput.value = '';
    });

    musicBtn.addEventListener('click', () => {
      const on = Music.toggle();
      musicBtn.textContent = on ? '音乐 · 开' : '音乐 · 关';
      musicBtn.setAttribute('aria-pressed', String(on));
    });
  }

  /* -------------------- 12. 启动 -------------------- */

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 150);
  });

  // 横竖屏切换时重新布局
  window.addEventListener('orientationchange', () => {
    setTimeout(resize, 200);
  });

  resize();
  bindPointer();
  bindUI();
  requestAnimationFrame(loop);
})();

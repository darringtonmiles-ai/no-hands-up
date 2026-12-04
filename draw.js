// Handwriting pad tuned for iPad + Apple Pencil (also works with finger and mouse).
// Strokes are stored in logical coordinates so the pad can resize without losing work.
(function () {
  const COLORS = [
    { name: 'Navy ink', value: '#1B2A4A' },
    { name: 'Blue', value: '#2563EB' },
    { name: 'Red', value: '#D94848' },
    { name: 'Green', value: '#1F7A4D' },
  ];
  const SIZES = [{ name: 'Fine', value: 3 }, { name: 'Medium', value: 6 }, { name: 'Thick', value: 12 }];

  class DrawPad {
    constructor(root, opts = {}) {
      this.root = root;
      this.onChange = opts.onChange || (() => {});
      this.W = 1200; this.H = 800;
      this.strokes = []; this.redoStack = [];
      this.color = COLORS[0].value; this.size = SIZES[1].value; this.tool = 'pen';
      this.penSeen = false; this.active = null;
      this.bgImage = null; this.baseImage = null;
      this.build();
    }

    build() {
      this.root.classList.add('pad');
      this.root.innerHTML = '';
      const bar = el('div', 'pad-bar');
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', 'Drawing tools');

      const colors = el('div', 'pad-group');
      this.colorBtns = COLORS.map((c) => {
        const b = el('button', 'pad-swatch');
        b.type = 'button'; b.style.setProperty('--c', c.value); b.title = c.name; b.setAttribute('aria-label', c.name);
        b.onclick = () => { this.color = c.value; this.tool = 'pen'; this.syncBar(); };
        colors.append(b); return { b, c };
      });
      const sizes = el('div', 'pad-group');
      this.sizeBtns = SIZES.map((s) => {
        const b = el('button', 'pad-size');
        b.type = 'button'; b.title = s.name; b.setAttribute('aria-label', s.name + ' pen');
        const d = el('span'); d.style.width = d.style.height = (s.value + 4) + 'px'; b.append(d);
        b.onclick = () => { this.size = s.value; if (this.tool === 'eraser') this.tool = 'pen'; this.syncBar(); };
        sizes.append(b); return { b, s };
      });
      const tools = el('div', 'pad-group');
      this.eraserBtn = iconBtn('Eraser', 'M16 3l5 5-11 11H5v-5L16 3zM4 21h16', () => { this.tool = this.tool === 'eraser' ? 'pen' : 'eraser'; this.syncBar(); });
      this.undoBtn = iconBtn('Undo', 'M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3', () => this.undo());
      this.redoBtn = iconBtn('Redo', 'M15 14l5-5-5-5M20 9H9a5 5 0 000 10h3', () => this.redo());
      this.clearBtn = el('button', 'btn quiet small'); this.clearBtn.type = 'button'; this.clearBtn.textContent = 'Clear';
      this.clearBtn.onclick = () => { if (!this.isEmpty() && confirmClear()) this.clear(); };
      tools.append(this.eraserBtn, this.undoBtn, this.redoBtn, this.clearBtn);
      bar.append(colors, sizes, tools);

      this.stage = el('div', 'pad-stage');
      this.bgCanvas = el('canvas', 'pad-bg');
      this.inkCanvas = el('canvas', 'pad-layer');           // finished strokes
      this.liveCanvas = el('canvas', 'pad-ink');            // the stroke being written right now
      this.liveCanvas.setAttribute('aria-label', 'Writing area');
      this.stage.append(this.bgCanvas, this.inkCanvas, this.liveCanvas);
      this.root.append(bar, this.stage);

      const c = this.liveCanvas;
      c.addEventListener('pointerdown', (e) => this.down(e));
      c.addEventListener('pointermove', (e) => this.move(e));
      c.addEventListener('pointerup', (e) => this.up(e));
      c.addEventListener('pointercancel', (e) => this.up(e));
      c.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false }); // stop iOS scroll / magnifier
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(this.root);
      window.addEventListener("resize", () => this.resize());
      this.syncBar();
    }

    syncBar() {
      this.colorBtns.forEach(({ b, c }) => b.setAttribute('aria-pressed', String(this.tool === 'pen' && this.color === c.value)));
      this.sizeBtns.forEach(({ b, s }) => b.setAttribute('aria-pressed', String(this.size === s.value)));
      this.eraserBtn.setAttribute('aria-pressed', String(this.tool === 'eraser'));
      this.undoBtn.disabled = !this.strokes.length;
      this.redoBtn.disabled = !this.redoStack.length;
    }

    setBackground(url) {
      this.bgImage = null;
      if (!url) { this.W = 1200; this.H = 800; this.lastH = null; this.resize(); return Promise.resolve(); }
      return loadImage(url).then((img) => {
        this.bgImage = img;
        const ratio = img.naturalWidth / img.naturalHeight;
        this.W = 1200; this.H = Math.round(Math.max(600, Math.min(1600, 1200 / ratio)));
        this.resize();
      }).catch(() => this.resize());
    }
    setBase(url) {
      if (!url) { this.baseImage = null; this.render(); return Promise.resolve(); }
      return loadImage(url).then((img) => { this.baseImage = img; this.lastH = null; this.resize(); this.render(); }).catch(() => {});
    }

    resize() {
      // Fill the screen: full width, and tall enough to reach from under the tools to the Send button.
      // On a plain page the writing area grows or shrinks to fit the screen (never cutting off writing);
      // with a picture it keeps the picture's shape.
      const avail = this.root.clientWidth;
      if (!avail) return;
      const sendBar = document.querySelector('.send-row');
      const above = this.root.getBoundingClientRect().height - this.stage.offsetHeight;
      const reserved = (above > 0 ? above : 60) + (sendBar ? sendBar.offsetHeight : 80) + 16;
      const maxH = Math.max(300, window.innerHeight - reserved);
      if (!this.bgImage) {
        const wanted = Math.round(this.W * maxH / avail);
        this.H = Math.max(Math.min(wanted, 2400), this.contentBottom(), 400);
      }
      const w = Math.round(Math.min(avail, maxH * this.W / this.H));
      const h = Math.round(w * this.H / this.W);
      if (this.stage.style.width !== w + 'px') this.stage.style.width = w + 'px';
      this.stage.style.height = h + 'px';
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.round(w * dpr), ch = Math.round(h * dpr);
      if (this.inkCanvas.width === cw && this.inkCanvas.height === ch && this.lastH === this.H) return; // nothing changed
      this.lastH = this.H;
      for (const cv of [this.bgCanvas, this.inkCanvas, this.liveCanvas]) { cv.width = cw; cv.height = ch; }
      this.scale = cw / this.W;
      this.drawBg(this.bgCanvas.getContext('2d'), this.scale);
      this.render();
    }

    drawBg(ctx, scale) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      if (this.bgImage) {
        const img = this.bgImage, r = Math.min(this.W / img.naturalWidth, this.H / img.naturalHeight);
        const w = img.naturalWidth * r, h = img.naturalHeight * r;
        ctx.drawImage(img, (this.W - w) / 2, (this.H - h) / 2, w, h);
      } else {
        // faint squared paper, like a maths book
        ctx.strokeStyle = '#E4EBF5'; ctx.lineWidth = 1 / scale * Math.min(2, window.devicePixelRatio || 1);
        ctx.beginPath();
        for (let x = 50; x < this.W; x += 50) { ctx.moveTo(x, 0); ctx.lineTo(x, this.H); }
        for (let y = 50; y < this.H; y += 50) { ctx.moveTo(0, y); ctx.lineTo(this.W, y); }
        ctx.stroke();
      }
    }

    // Full redraw of finished strokes. Only needed after resize, undo, redo, clear or loading.
    render(ctx = this.inkCanvas.getContext('2d'), scale = this.scale) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      if (this.baseImage) ctx.drawImage(this.baseImage, 0, 0, this.W, this.W * this.baseImage.naturalHeight / this.baseImage.naturalWidth);
      for (const s of this.strokes) drawStroke(ctx, s);
    }

    liveCtx() {
      const ctx = this.liveCanvas.getContext('2d');
      ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
      return ctx;
    }
    inkCtx() {
      const ctx = this.inkCanvas.getContext('2d');
      ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
      return ctx;
    }
    clearLive() {
      const ctx = this.liveCanvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    }

    raw(e) {
      const r = this.rect || this.liveCanvas.getBoundingClientRect();
      const p = e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5;
      return [(e.clientX - r.left) * this.W / r.width, (e.clientY - r.top) * this.H / r.height, p];
    }
    // Smoothing: each new point moves part of the way towards the pen (removes jitter),
    // and pressure changes gradually, so line thickness does not jump.
    addPoint(raw, final) {
      const s = this.active, pts = s.pts;
      const last = pts[pts.length - 1];
      const k = final ? 1 : 0.55;
      const x = last[0] + (raw[0] - last[0]) * k;
      const y = last[1] + (raw[1] - last[1]) * k;
      const p = last[2] + (raw[2] - last[2]) * 0.35;
      if (!final && Math.hypot(x - last[0], y - last[1]) < 0.5) return false;
      pts.push([round1(x), round1(y), Math.round(p * 100) / 100]);
      return true;
    }
    // Draw only the newest piece of the stroke: instant, however much is already on the page.
    drawLatest() {
      const s = this.active, n = s.pts.length;
      if (n < 2) return;
      const ctx = s.tool === 'eraser' ? this.inkCtx() : this.liveCtx();
      drawSegment(ctx, s, n - 1);
    }

    down(e) {
      if (e.pointerType === 'pen') this.penSeen = true;
      if (this.penSeen && e.pointerType === 'touch') return; // palm rejection once a Pencil is used
      if (this.active) return;
      e.preventDefault();
      this.liveCanvas.setPointerCapture(e.pointerId);
      this.pid = e.pointerId;
      this.rect = this.liveCanvas.getBoundingClientRect();
      const first = this.raw(e);
      first[0] = round1(first[0]); first[1] = round1(first[1]);
      this.active = { tool: this.tool, color: this.color, size: this.tool === 'eraser' ? this.size * 4 : this.size,
        pressure: e.pointerType === 'pen', pts: [first] };
      const ctx = this.tool === 'eraser' ? this.inkCtx() : this.liveCtx();
      drawDot(ctx, this.active);
    }
    move(e) {
      if (!this.active || e.pointerId !== this.pid) return;
      e.preventDefault();
      const evs = (e.getCoalescedEvents && e.getCoalescedEvents()) || [];
      for (const ce of (evs.length ? evs : [e])) {
        if (this.addPoint(this.raw(ce))) this.drawLatest();
      }
    }
    up(e) {
      if (!this.active || e.pointerId !== this.pid) return;
      // finish exactly where the pen lifted
      if (this.addPoint(this.raw(e), true)) this.drawLatest();
      const s = this.active;
      this.active = null; this.rect = null;
      this.strokes.push(s); this.redoStack = [];
      if (s.tool !== 'eraser') drawStroke(this.inkCtx(), s); // move the finished stroke onto the page
      else drawTail(this.inkCtx(), s);
      this.clearLive();
      this.syncBar(); this.onChange();
    }
    undo() { if (this.strokes.length) { this.redoStack.push(this.strokes.pop()); this.render(); this.syncBar(); this.onChange(); } }
    redo() { if (this.redoStack.length) { this.strokes.push(this.redoStack.pop()); this.render(); this.syncBar(); this.onChange(); } }
    clear() { this.strokes = []; this.redoStack = []; this.baseImage = null; this.render(); this.syncBar(); this.onChange(); }
    // Lowest point of anything written, so resizing never cuts writing off.
    contentBottom() {
      let b = this.baseImage ? this.W * this.baseImage.naturalHeight / this.baseImage.naturalWidth : 0;
      for (const st of this.strokes) for (const p of st.pts) if (p[1] + st.size > b) b = p[1] + st.size;
      return Math.ceil(b + 20);
    }
    isEmpty() { return !this.strokes.some((s) => s.tool === 'pen') && !this.baseImage; }

    getStrokes() { return this.strokes; }
    setStrokes(s) { this.strokes = Array.isArray(s) ? s : []; this.redoStack = []; this.lastH = null; this.resize(); this.render(); this.syncBar(); }

    // Small JPEG of the page for the teacher's live view.
    toThumb(maxW = 520) {
      const w = Math.min(maxW, this.W), h = Math.round(w * this.H / this.W), sc = w / this.W;
      const out = document.createElement('canvas'); out.width = w; out.height = h;
      const ink = document.createElement('canvas'); ink.width = w; ink.height = h;
      this.drawBg(out.getContext('2d'), sc);
      this.render(ink.getContext('2d'), sc);
      out.getContext('2d').drawImage(ink, 0, 0);
      return out.toDataURL('image/jpeg', 0.6);
    }

    toDataURL() {
      const out = document.createElement('canvas');
      out.width = this.W; out.height = this.H;
      const ink = document.createElement('canvas');
      ink.width = this.W; ink.height = this.H;
      this.drawBg(out.getContext('2d'), 1);
      this.render(ink.getContext('2d'), 1);
      out.getContext('2d').drawImage(ink, 0, 0);
      return out.toDataURL('image/png');
    }
  }

  const round1 = (v) => Math.round(v * 10) / 10;
  const widthAt = (s, p) => (s.pressure ? s.size * (0.3 + p * 1.15) : s.size);

  function setStyle(ctx, s) {
    ctx.globalCompositeOperation = s.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.strokeStyle = ctx.fillStyle = s.color;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  }
  function drawDot(ctx, s) {
    const p = s.pts[0];
    ctx.save(); setStyle(ctx, s);
    ctx.beginPath(); ctx.arc(p[0], p[1], widthAt(s, p[2]) / 2, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  // One smooth piece of a stroke: a curve from the midpoint before point i-1 to the midpoint after it.
  // The last piece runs to the final point. Drawing piece by piece gives the same result as drawing
  // the whole stroke at once, which is what makes live drawing fast.
  function drawSegment(ctx, s, i) {
    const pts = s.pts, a = pts[i - 1], b = pts[i];
    const start = i >= 2 ? [(pts[i - 2][0] + a[0]) / 2, (pts[i - 2][1] + a[1]) / 2] : [a[0], a[1]];
    const end = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    ctx.save(); setStyle(ctx, s);
    ctx.lineWidth = widthAt(s, (a[2] + b[2]) / 2);
    ctx.beginPath(); ctx.moveTo(start[0], start[1]); ctx.quadraticCurveTo(a[0], a[1], end[0], end[1]); ctx.stroke();
    ctx.restore();
  }
  function drawTail(ctx, s) {
    const pts = s.pts, n = pts.length;
    if (n < 2) return;
    const a = pts[n - 2], b = pts[n - 1];
    ctx.save(); setStyle(ctx, s);
    ctx.lineWidth = widthAt(s, b[2]);
    ctx.beginPath(); ctx.moveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); ctx.lineTo(b[0], b[1]); ctx.stroke();
    ctx.restore();
  }
  function drawStroke(ctx, s) {
    if (!s.pts || !s.pts.length) return;
    drawDot(ctx, s);
    for (let i = 1; i < s.pts.length; i++) drawSegment(ctx, s, i);
    drawTail(ctx, s);
  }

  function el(tag, cls) { const e = document.createElement(tag); if (cls) e.className = cls; return e; }
  function iconBtn(label, d, fn) {
    const b = el('button', 'pad-icon'); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label);
    b.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
    b.onclick = fn; return b;
  }
  function loadImage(url) {
    return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  }
  function confirmClear() { return window.confirm('Clear everything you have written?'); }

  window.DrawPad = DrawPad;
})();

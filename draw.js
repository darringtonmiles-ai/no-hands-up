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
      this.W = 1200; this.H = 900;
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
      this.inkCanvas = el('canvas', 'pad-ink');
      this.inkCanvas.setAttribute('aria-label', 'Writing area');
      this.stage.append(this.bgCanvas, this.inkCanvas);
      this.root.append(bar, this.stage);

      const c = this.inkCanvas;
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
      if (!url) { this.W = 1200; this.H = 900; this.resize(); return Promise.resolve(); }
      return loadImage(url).then((img) => {
        this.bgImage = img;
        const ratio = img.naturalWidth / img.naturalHeight;
        this.W = 1200; this.H = Math.round(Math.max(600, Math.min(1600, 1200 / ratio)));
        this.resize();
      }).catch(() => this.resize());
    }
    setBase(url) {
      if (!url) { this.baseImage = null; this.render(); return Promise.resolve(); }
      return loadImage(url).then((img) => { this.baseImage = img; this.render(); }).catch(() => {});
    }

    resize() {
      // Fit the pad to the width, but keep it short enough that the Send button stays on screen.
      const avail = this.root.clientWidth;
      if (!avail) return;
      const maxH = Math.max(300, window.innerHeight * 0.56);
      const w = Math.round(Math.min(avail, maxH * this.W / this.H));
      const h = Math.round(w * this.H / this.W);
      if (this.stage.style.width !== w + 'px') this.stage.style.width = w + 'px';
      this.stage.style.height = h + 'px';
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      for (const cv of [this.bgCanvas, this.inkCanvas]) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      this.scale = (w * dpr) / this.W;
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

    render(ctx = this.inkCanvas.getContext('2d'), scale = this.scale) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      if (this.baseImage) ctx.drawImage(this.baseImage, 0, 0, this.W, this.H);
      for (const s of this.strokes) drawStroke(ctx, s);
      if (this.active) drawStroke(ctx, this.active);
    }

    point(e) {
      const r = this.inkCanvas.getBoundingClientRect();
      const p = e.pointerType === 'pen' ? (e.pressure || 0.5) : e.pointerType === 'touch' ? 0.55 : 0.5;
      return [(e.clientX - r.left) * this.W / r.width, (e.clientY - r.top) * this.H / r.height, p];
    }
    down(e) {
      if (e.pointerType === 'pen') this.penSeen = true;
      if (this.penSeen && e.pointerType === 'touch') return; // palm rejection once a Pencil is used
      if (this.active) return;
      e.preventDefault();
      this.inkCanvas.setPointerCapture(e.pointerId);
      this.pid = e.pointerId;
      this.active = { tool: this.tool, color: this.color, size: this.tool === 'eraser' ? this.size * 4 : this.size,
        pressure: e.pointerType === 'pen', pts: [this.point(e)] };
      this.render();
    }
    move(e) {
      if (!this.active || e.pointerId !== this.pid) return;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ce of (evs.length ? evs : [e])) this.active.pts.push(this.point(ce));
      if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = null; this.render(); });
    }
    up(e) {
      if (!this.active || e.pointerId !== this.pid) return;
      this.strokes.push(this.active); this.active = null; this.redoStack = [];
      this.render(); this.syncBar(); this.onChange();
    }
    undo() { if (this.strokes.length) { this.redoStack.push(this.strokes.pop()); this.render(); this.syncBar(); this.onChange(); } }
    redo() { if (this.redoStack.length) { this.strokes.push(this.redoStack.pop()); this.render(); this.syncBar(); this.onChange(); } }
    clear() { this.strokes = []; this.redoStack = []; this.baseImage = null; this.render(); this.syncBar(); this.onChange(); }
    isEmpty() { return !this.strokes.some((s) => s.tool === 'pen') && !this.baseImage; }

    getStrokes() { return this.strokes; }
    setStrokes(s) { this.strokes = Array.isArray(s) ? s : []; this.redoStack = []; this.render(); this.syncBar(); }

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

  function drawStroke(ctx, s) {
    const pts = s.pts;
    ctx.save();
    ctx.globalCompositeOperation = s.tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.strokeStyle = ctx.fillStyle = s.color;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const width = (p) => s.pressure ? s.size * (0.35 + p * 1.1) : s.size;
    if (pts.length === 1) {
      ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], width(pts[0][2]) / 2, 0, Math.PI * 2); ctx.fill();
    } else if (!s.pressure) {
      ctx.lineWidth = s.size;
      ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
        ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
      }
      const l = pts[pts.length - 1]; ctx.lineTo(l[0], l[1]);
      ctx.stroke();
    } else {
      // pressure: vary width segment by segment
      let px = pts[0][0], py = pts[0][1];
      for (let i = 1; i < pts.length; i++) {
        const mx = (pts[i - 1][0] + pts[i][0]) / 2, my = (pts[i - 1][1] + pts[i][1]) / 2;
        ctx.lineWidth = width(pts[i][2]);
        ctx.beginPath(); ctx.moveTo(px, py); ctx.quadraticCurveTo(pts[i - 1][0], pts[i - 1][1], mx, my); ctx.stroke();
        px = mx; py = my;
      }
    }
    ctx.restore();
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

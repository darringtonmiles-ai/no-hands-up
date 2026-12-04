(function () {
  'use strict';
  const app = document.getElementById('app');
  const LETTERS = 'ABCDEF';
  const MODES = [
    { v: 'either', label: 'Type or write' },
    { v: 'text', label: 'Typed' },
    { v: 'draw', label: 'Handwritten' },
    { v: 'choice', label: 'Multiple choice' },
  ];
  const PRESET_COMMENTS = ['Great explanation', 'Show your working', 'Check your units', 'Nearly. Look again at the last step', 'Come and see me'];
  const RANGES = [
    { v: 'today', label: 'Today' }, { v: '7', label: 'Last 7 days' }, { v: '30', label: 'Last 30 days' }, { v: 'all', label: 'All time' },
  ];

  // ---------- tiny DOM helper (always textContent, never innerHTML for data) ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  }
  const svg = (d, size = 20) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', size); s.setAttribute('height', size);
    s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor'); s.setAttribute('stroke-width', '2');
    s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    for (const part of d.split('|')) { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', part); s.append(p); }
    return s;
  };
  const ICON = {
    star: 'M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z',
    board: 'M3 4h18v12H3z|M8 20h8|M12 16v4',
    comment: 'M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z',
    hand: 'M18 11V6a2 2 0 00-4 0|M14 10V4a2 2 0 00-4 0v2|M10 10.5V6a2 2 0 00-4 0v8a8 8 0 008 8h2a6 6 0 006-6v-3a2 2 0 00-4 0',
    back: 'M15 18l-6-6 6-6',
    image: 'M3 5h18v14H3z|M3 16l5-5 4 4 3-3 6 6|M15.5 9.5h.01',
  };
  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && url !== '/api/login') { route(); throw new Error(j.error || 'Sign in again'); }
    if (!r.ok) throw new Error(j.error || 'Something went wrong');
    return j;
  }
  function toast(text) {
    const t = h('div', { class: 'toast', role: 'status', text });
    document.body.append(t);
    setTimeout(() => t.remove(), 3000);
  }
  const fmtDate = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  function sinceFor(range) {
    if (range === 'all') return 0;
    if (range === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
    return Date.now() - Number(range) * 86400e3;
  }
  // Shrink an image on the device before uploading (also turns iPad HEIC photos into JPEG).
  function imageToDataUrl(file, max = 1600) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
        const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        res(c.toDataURL('image/jpeg', 0.86));
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('That image could not be opened')); };
      img.src = url;
    });
  }
  async function uploadImage(file) {
    const dataUrl = await imageToDataUrl(file);
    return (await api('POST', '/api/upload', { dataUrl })).file;
  }
  const media = (f) => '/media/' + encodeURIComponent(f);

  // ---------- routing ----------
  let socket = null;
  const S = { snap: null, classId: null, tab: 'lesson', selected: new Set(), sets: [], activeSetId: null, range: 'today' };

  window.addEventListener('hashchange', route);
  async function route() {
    closePopover();
    const auth = await fetch('/api/auth').then((r) => r.json()).catch(() => ({}));
    if (!auth.authed) { disconnect(); return renderAuth(auth.setup); }
    const parts = location.hash.replace(/^#\/?/, '').split('/');
    if (parts[0] === 'class' && parts[1]) return openClass(parts[1]);
    disconnect();
    if (parts[0] === 'set' && parts[1]) return renderSetEditor(parts[1]);
    if (parts[0] === 'settings') return renderSettings();
    if (parts[0] === 'feedback' && parts[1]) return renderFeedback(parts[1]);
    if (parts[0] === 'homework' && parts[1]) return renderHomework(parts[1]);
    return renderHome();
  }
  function disconnect() { if (socket) { socket.disconnect(); socket = null; } S.classId = null; S.snap = null; }

  // ---------- sign in ----------
  function renderAuth(hasPassword) {
    const err = h('p', { class: 'error', role: 'alert' });
    const pw = h('input', { class: 'input', type: 'password', id: 'pw', autocomplete: hasPassword ? 'current-password' : 'new-password', required: true, minlength: hasPassword ? null : 8 });
    const form = h('form', { class: 'auth-card', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      try { await api('POST', hasPassword ? '/api/login' : '/api/setup', { password: pw.value }); location.hash = '#/'; route(); }
      catch (x) { err.textContent = x.message; }
    } },
      h('p', { class: 'brand' }, 'Hands Up'),
      h('h1', { text: hasPassword ? 'Teacher sign in' : 'Set your teacher password' }),
      h('p', { class: 'muted', text: hasPassword ? 'Pupils never need this. They join with a class code.'
        : 'This keeps pupils out of the teacher screens. Use at least 8 characters.' }),
      h('div', { class: 'field' }, h('label', { for: 'pw', text: 'Password' }), pw),
      err,
      h('button', { class: 'btn big', type: 'submit', text: hasPassword ? 'Sign in' : 'Save password and continue' }));
    app.replaceChildren(h('main', { class: 'auth' }, form));
    pw.focus();
  }

  function topbar(...right) {
    return h('header', { class: 'tbar' },
      h('a', { class: 'brand', href: '#/' }, 'Hands Up'),
      h('div', { class: 'tbar-right' }, ...right));
  }

  // ---------- home: classes + question sets ----------
  async function renderHome() {
    const [classes, sets, fbSets, hwList] = await Promise.all([api('GET', '/api/classes'), api('GET', '/api/sets'), api('GET', '/api/feedback').catch(() => []), api('GET', '/api/homework').catch(() => [])]);
    const active = classes.filter((c) => !c.archived);
    const archived = classes.filter((c) => c.archived);
    const nameIn = h('input', { class: 'input', placeholder: 'e.g. 12B Physics', maxlength: 60, 'aria-label': 'New class name' });
    const addForm = h('form', { class: 'inline-form', onsubmit: async (e) => {
      e.preventDefault();
      if (!nameIn.value.trim()) return nameIn.focus();
      try { const c = await api('POST', '/api/classes', { name: nameIn.value }); location.hash = '#/class/' + c.id; }
      catch (x) { toast(x.message); }
    } }, nameIn, h('button', { class: 'btn', type: 'submit', text: 'Add class' }));

    const classRow = (c) => h('li', { class: 'class-row' },
      h('a', { class: 'class-link', href: '#/class/' + c.id },
        h('span', { class: 'class-name', text: c.name }),
        h('span', { class: 'muted small-print', text: `${c.pupils} ${c.pupils === 1 ? 'pupil' : 'pupils'}, ${c.lessons} ${c.lessons === 1 ? 'lesson' : 'lessons'}` })),
      h('span', { class: 'code-chip', title: 'Join code', text: c.code }),
      h('button', { class: 'btn quiet small', type: 'button', text: c.archived ? 'Restore' : 'Archive', onclick: async () => {
        await api('PATCH', '/api/classes/' + c.id, { archived: !c.archived }); renderHome();
      } }));

    const newSet = async () => { const s = await api('POST', '/api/sets', { title: 'New question set', items: [] }); location.hash = '#/set/' + s.id; };

    app.replaceChildren(
      topbar(h('a', { class: 'btn quiet small', href: '#/settings', text: 'Settings and backup' }),
        h('button', { class: 'btn quiet small', type: 'button', text: 'Sign out', onclick: async () => { await api('POST', '/api/logout'); route(); } })),
      h('main', { class: 'home' },
        h('section', { class: 'home-col' },
          h('h1', { text: 'Your classes' }),
          active.length ? h('ul', { class: 'class-list' }, active.map(classRow))
            : h('p', { class: 'muted', text: 'Add your first class. Each class gets its own join code and leaderboard.' }),
          addForm,
          archived.length ? h('details', { class: 'archived' }, h('summary', { text: `Archived classes (${archived.length})` }), h('ul', { class: 'class-list' }, archived.map(classRow))) : null),
        h('section', { class: 'home-col' },
          h('h2', { text: 'Question sets' }),
          h('p', { class: 'muted', text: 'Prepare questions before the lesson, or import them from a PowerPoint. Any class can use a set.' }),
          sets.length ? h('ul', { class: 'set-list' }, sets.map((s) => h('li', null,
            h('a', { href: '#/set/' + s.id, text: s.title }),
            h('span', { class: 'muted small-print', text: `${s.items.length} ${s.items.length === 1 ? 'question' : 'questions'}` })))) : null,
          h('button', { class: 'btn quiet', type: 'button', text: 'New question set', onclick: newSet }),
          homeworkPanel(hwList),
          feedbackPanel(fbSets))));
  }

  // ---------- homework answered on Hands Up ----------
  // Upload a homework file, tick the classes, watch the marks come in, check the answer key, then release feedback.
  const pickJsonFile = (onFile) => {
    const input = h('input', { type: 'file', accept: 'application/json,.json', class: 'sr-only' });
    input.addEventListener('change', async () => {
      const f = input.files[0]; input.value = '';
      if (!f) return;
      try { await onFile(JSON.parse(await f.text())); } catch (x) { toast(x instanceof SyntaxError ? 'That file couldn’t be read' : x.message); }
    });
    return input;
  };
  function homeworkPanel(list) {
    const file = pickJsonFile(async (j) => {
      const r = await api('POST', '/api/homework', j);
      toast(r.classes ? `Homework set for ${r.classes} ${r.classes === 1 ? 'class' : 'classes'}` : 'Homework added. Tick the classes it is for');
      location.hash = '#/homework/' + r.id;
    });
    file.id = 'hwFile';
    return h('section', { class: 'fb-panel' },
      h('h2', { text: 'Homework' }),
      h('p', { class: 'muted', text: 'Pupils answer on their Homework tab: A–D and a reason for each question. You see their marks, then release the feedback when you are ready.' }),
      list.length ? h('ul', { class: 'set-list' }, list.map((x) => h('li', null,
        h('a', { href: '#/homework/' + x.id, text: x.title }),
        h('span', { class: 'muted small-print', text: `${x.classes.join(', ') || 'Not set yet'} · ${x.submitted} of ${x.pupils} submitted${x.released ? ' · feedback released' : ''}` })))) : null,
      h('label', { class: 'btn quiet', for: 'hwFile', text: 'Upload homework file' }), file);
  }

  const hwOpenReasons = new Set();
  let hwTimer = null;
  async function renderHomework(id) {
    let d;
    try { d = await api('GET', '/api/homework/' + id); } catch (x) { toast(x.message); location.hash = '#/'; return; }
    const reload = () => renderHomework(id);
    const released = !!d.releasedAt;
    const setCount = d.pupils.length;
    const marks = d.pupils.filter((p) => p.mark != null).map((p) => p.mark);
    const avg = marks.length ? (marks.reduce((a, b) => a + b, 0) / marks.length).toFixed(1) : null;
    const total = d.questions.length;
    const status = (p) => p.stage === 'todo' ? (p.answered ? `Answering (${p.answered}/${p.total})` : 'Not started')
      : p.stage === 'submitted' ? 'Submitted'
      : p.stage === 'redo' ? (p.redone ? `Redoing (${p.redone}/${p.toRedo})` : 'Feedback released')
      : 'Finished';

    const classBoxes = h('div', { class: 'hw-classes' }, d.classes.map((c) => h('label', { class: 'hw-class' },
      h('input', { type: 'checkbox', checked: c.set, onchange: async (e) => {
        const ids = d.classes.filter((x) => (x.id === c.id ? e.target.checked : x.set)).map((x) => x.id);
        await api('PATCH', '/api/homework/' + id, { classIds: ids }); toast(e.target.checked ? `Set for ${c.name}` : `Removed from ${c.name}`); reload();
      } }), ' ' + c.name)));

    const notesFile = pickJsonFile(async (j) => {
      const r = await api('POST', `/api/homework/${id}/notes`, j);
      toast(`${r.notes} personal notes added`); reload();
    });
    notesFile.id = 'hwNotes';
    const notesCount = d.pupils.reduce((a, p) => a + (p.notes || 0), 0);

    const pupilRows = d.pupils.map((p) => h('tr', null,
      h('td', { text: p.className }),
      h('td', null, h('strong', { text: p.name })),
      h('td', null, h('span', { class: 'fb-status' + (p.stage === 'finished' ? ' done' : ''), text: status(p) }), p.late ? h('div', { class: 'muted small-print', text: 'submitted after release' }) : null),
      h('td', { text: p.mark != null ? `${p.mark}/${p.total}` : '–' }),
      h('td', { text: p.stage === 'finished' && p.toRedo ? `${p.retryRight} of ${p.toRedo}` : p.stage === 'finished' ? 'Full marks' : '–' }),
      h('td', { class: 'actions' }, p.stage !== 'todo' ? h('button', { class: 'btn quiet small', type: 'button', text: 'Reopen', title: 'Lets them change their answers and submit again', onclick: async () => {
        if (!confirm(`Reopen ${p.name}'s homework so they can change their answers and submit again?`)) return;
        await api('POST', `/api/homework/${id}/pupils/${p.id}/reopen`); toast(`${p.name} can edit their answers again`); reload();
      } }) : null)));

    const qRows = d.questions.map((q) => {
      const keySel = h('select', { class: 'input hw-key', 'aria-label': `Correct answer for question ${q.n}`, onchange: async () => {
        await api('PATCH', '/api/homework/' + id, { key: { [q.qid]: keySel.value } }); toast(`Question ${q.n}: answer set to ${keySel.value}`); reload();
      } }, ['A', 'B', 'C', 'D'].map((l) => h('option', { value: l, text: l, selected: q.key === l })));
      const byOpt = ['A', 'B', 'C', 'D'].map((l) => {
        const rs = q.reasons.filter((r) => r.choice === l);
        return rs.length ? h('div', { class: 'hw-reasons-opt' + (l === q.key ? ' right' : '') },
          h('h4', { text: `${l}${l === q.key ? ' (correct)' : ''}: ${rs.length}` }),
          h('ul', null, rs.map((r) => h('li', null, h('b', { text: r.name + ': ' }), r.reason)))) : null;
      });
      const det = h('details', { class: 'hw-reasons', open: hwOpenReasons.has(q.qid), ontoggle: (e) => { e.target.open ? hwOpenReasons.add(q.qid) : hwOpenReasons.delete(q.qid); } },
        h('summary', { text: q.reasons.length ? `Reasons (${q.reasons.length})` : 'No answers yet' }),
        h('img', { class: 'hw-thumb', src: '/media/' + encodeURIComponent(q.img), alt: `Question ${q.n}`, loading: 'lazy' }), byOpt);
      return h('tr', null,
        h('td', null, h('strong', { text: `Q${q.n}` })),
        h('td', null, keySel),
        h('td', { text: q.correct != null ? `${q.correct}%` : '–' }),
        h('td', { class: 'hw-counts' }, ['A', 'B', 'C', 'D'].map((l) => h('span', { class: l === q.key ? 'right' : '', text: `${l} ${q.counts[l] || 0}` }))),
        h('td', null, det));
    });

    app.replaceChildren(topbar(h('a', { class: 'btn quiet small', href: '#/', text: 'Back to classes' })),
      h('main', { class: 'narrow-page wide' },
        h('div', { class: 'row-between' },
          h('div', null, h('h1', { text: d.title }),
            h('p', { class: 'muted', text: `${d.submitted} of ${setCount} pupils submitted` + (avg ? `, average ${avg}/${total}` : '') + '. ' + (released ? `Feedback released ${fmtDate(d.releasedAt)}.` : 'Feedback not released yet.') })),
          h('div', { class: 'btn-row' },
            released
              ? h('button', { class: 'btn quiet', type: 'button', text: 'Hide feedback again', onclick: async () => {
                  if (!confirm('Hide the marks and feedback from pupils again? Pupils who have already finished keep what they have seen.')) return;
                  await api('POST', `/api/homework/${id}/release`, { undo: true }); toast('Feedback hidden'); reload();
                } })
              : h('button', { class: 'btn', type: 'button', text: 'Release feedback', onclick: async () => {
                  const notIn = setCount - d.submitted;
                  if (!confirm(`Release marks and feedback to pupils who have submitted?${notIn ? `\n\n${notIn} pupils haven’t submitted yet. If they submit later they will get their mark straight away.` : ''}\n\nCheck the answer key below first.`)) return;
                  await api('POST', `/api/homework/${id}/release`); toast('Feedback released'); reload();
                } }),
            h('button', { class: 'btn quiet small', type: 'button', text: 'Rename', onclick: async () => {
              const n = prompt('Name pupils see for this homework', d.title); if (!n) return;
              await api('PATCH', '/api/homework/' + id, { title: n }); reload();
            } }),
            h('button', { class: 'btn danger small', type: 'button', text: 'Delete', onclick: async () => {
              if (!confirm(`Delete "${d.title}" and every pupil's answers? This cannot be undone.`)) return;
              await api('DELETE', '/api/homework/' + id); toast('Homework deleted'); location.hash = '#/';
            } }))),
        h('section', { class: 'hw-section' }, h('h2', { text: 'Classes' }),
          d.classes.length ? classBoxes : h('p', { class: 'muted', text: 'Add a class first.' }),
          setCount ? null : h('p', { class: 'muted small-print', text: 'Tick a class to set the homework. Pupils see it on their Homework tab straight away.' })),
        h('section', { class: 'hw-section' }, h('h2', { text: 'Personal feedback (optional)' }),
          h('p', { class: 'muted', text: 'Every wrong answer already gets a general explanation of why that option is wrong. For a personal note on each pupil’s reason, download their answers, have the notes written, then upload the notes file before you release.' + (notesCount ? ` ${notesCount} personal notes added so far.` : '') }),
          h('div', { class: 'btn-row' },
            h('a', { class: 'btn quiet small', href: `/api/homework/${id}/export`, download: '', text: 'Download pupils’ answers' }),
            h('label', { class: 'btn quiet small', for: 'hwNotes', text: 'Upload personal notes' }), notesFile)),
        h('section', { class: 'hw-section' }, h('h2', { text: 'Pupils' }),
          setCount ? h('table', { class: 'pupil-table fb-table' },
            h('thead', null, h('tr', null, ['Class', 'Pupil', 'Status', 'Mark', 'Retries right', ''].map((t) => h('th', { text: t })))),
            h('tbody', null, pupilRows)) : h('p', { class: 'muted', text: 'No pupils yet.' })),
        h('section', { class: 'hw-section' }, h('h2', { text: 'Questions and answer key' }),
          h('p', { class: 'muted small-print', text: 'Change an answer here if the key is wrong: marks update straight away. Open "Reasons" to read what pupils wrote.' }),
          h('table', { class: 'pupil-table hw-qtable' },
            h('thead', null, h('tr', null, ['', 'Answer', 'Right', 'Chosen', ''].map((t) => h('th', { text: t })))),
            h('tbody', null, qRows))),
        h('p', { class: 'muted small-print', text: 'This page updates itself every 20 seconds. Pupils never see the answer key: their marks and the explanations are only sent after you release feedback and they have redone their wrong answers.' })));
    clearTimeout(hwTimer);
    hwTimer = setTimeout(() => {
      const a = document.activeElement;
      if (location.hash !== '#/homework/' + id) return;
      if (a && (a.tagName === 'SELECT' || a.tagName === 'INPUT')) { hwTimer = setTimeout(() => location.hash === '#/homework/' + id && renderHomework(id), 20000); return; }
      const y = window.scrollY; renderHomework(id).then(() => window.scrollTo(0, y));
    }, 20000);
  }

  // ---------- homework feedback ----------
  // The teacher uploads a feedback file (made outside the app). Pupils see it on their Feedback tab.
  function feedbackPanel(fbSets) {
    const file = h('input', { type: 'file', accept: 'application/json,.json', class: 'sr-only', id: 'fbFile' });
    const msg = h('p', { class: 'muted small-print', role: 'status' });
    file.addEventListener('change', async () => {
      const f = file.files[0]; if (!f) return;
      msg.textContent = 'Uploading…';
      try {
        const r = await api('POST', '/api/feedback', JSON.parse(await f.text()));
        toast(`Feedback added for ${r.pupils} pupils (${r.matched} matched to your class lists)`);
        location.hash = '#/feedback/' + r.id;
      } catch (x) { msg.textContent = x instanceof SyntaxError ? 'That file is not a Hands Up feedback file' : x.message; }
      file.value = '';
    });
    return h('section', { class: 'fb-panel' },
      h('h2', { text: 'Homework feedback' }),
      h('p', { class: 'muted', text: 'Upload a feedback file. Each pupil sees their scores and the questions to redo on their Feedback tab, then the answers and feedback after they press Done.' }),
      fbSets.length ? h('ul', { class: 'set-list' }, fbSets.map((f) => h('li', null,
        h('a', { href: '#/feedback/' + f.id, text: f.title }),
        h('span', { class: 'muted small-print', text: `${f.done} of ${f.pupils} finished${f.matched < f.pupils ? `, ${f.pupils - f.matched} not matched` : ''}` })))) : null,
      h('label', { class: 'btn quiet', for: 'fbFile', text: 'Upload feedback file' }), file, msg);
  }

  async function renderFeedback(id) {
    let d;
    try { d = await api('GET', '/api/feedback/' + id); } catch (x) { toast(x.message); location.hash = '#/'; return; }
    const pupilSelect = (e) => {
      const sel = h('select', { class: 'input fb-select', 'aria-label': `Hands Up pupil for ${e.name}`, onchange: async () => {
        await api('POST', `/api/feedback/${id}/entries/${e.id}/assign`, { studentId: sel.value || null });
        toast(sel.value ? `${e.name} linked` : `${e.name} unlinked`); renderFeedback(id);
      } }, h('option', { value: '', text: 'Not matched. Pick a pupil…' }));
      let group = null, last = null;
      for (const p of d.pupils) {
        if (p.className !== last) { group = h('optgroup', { label: p.className }); sel.append(group); last = p.className; }
        group.append(h('option', { value: p.id, text: p.name, selected: e.student && e.student.id === p.id }));
      }
      return sel;
    };
    const status = (e) => !e.student ? h('span', { class: 'muted', text: 'Can’t see it yet' })
      : e.done ? h('span', { class: 'fb-status done', text: `Finished ${fmtDate(e.doneAt)}` })
      : e.answered ? h('span', { class: 'fb-status', text: `Redoing: ${e.answered} of ${e.total}` })
      : h('span', { class: 'muted', text: e.openedAt ? 'Opened, not started' : 'Not opened yet' });
    const unmatched = d.entries.filter((e) => !e.student).length;
    const done = d.entries.filter((e) => e.done);
    const avgRetry = done.length ? Math.round(done.reduce((a, e) => a + e.retryRight / e.total, 0) / done.length * 100) : null;
    app.replaceChildren(topbar(h('a', { class: 'btn quiet small', href: '#/', text: 'Back to classes' })),
      h('main', { class: 'narrow-page wide' },
        h('div', { class: 'row-between' },
          h('div', null, h('h1', { text: d.title }),
            h('p', { class: 'muted', text: `Added ${fmtDate(d.createdAt)}. ${done.length} of ${d.entries.length} pupils finished` + (avgRetry != null ? `; on average they got ${avgRetry}% of their retries right.` : '.') })),
          h('div', { class: 'btn-row' },
            h('button', { class: 'btn quiet small', type: 'button', text: 'Rename', onclick: async () => {
              const n = prompt('Name pupils see for this feedback', d.title); if (!n) return;
              await api('PATCH', '/api/feedback/' + id, { title: n }); renderFeedback(id);
            } }),
            h('button', { class: 'btn danger small', type: 'button', text: 'Delete feedback', onclick: async () => {
              if (!confirm(`Delete "${d.title}" for every pupil, including their retry answers? This cannot be undone.`)) return;
              await api('DELETE', '/api/feedback/' + id); toast('Feedback deleted'); location.hash = '#/';
            } }))),
        unmatched ? h('p', { class: 'fb-warn', text: `${unmatched} ${unmatched === 1 ? 'name' : 'names'} in the file didn’t match anyone on your class lists. Pick the right pupil for each one below, or add them on the class’s Pupils tab. Matching is tried again whenever you open this page.` }) : null,
        h('table', { class: 'pupil-table fb-table' },
          h('thead', null, h('tr', null, h('th', { text: 'Name in the file' }), h('th', { text: 'Hands Up pupil' }),
            ...d.papers.map((p) => h('th', { text: p.title })), h('th', { text: 'Status' }), h('th', { text: 'Retries right' }), h('th', { text: '' }))),
          h('tbody', null, d.entries.map((e) => h('tr', null,
            h('td', null, h('strong', { text: e.name }), e.classHint ? h('div', { class: 'muted small-print', text: e.classHint }) : null),
            h('td', null, pupilSelect(e)),
            ...e.scores.map((sc) => h('td', { text: `${sc.score}/${sc.total}` })),
            h('td', null, status(e)),
            h('td', { text: e.done ? `${e.retryRight} of ${e.total}` : `– (${e.total} to redo)` }),
            h('td', { class: 'actions' }, e.answered || e.done ? h('button', { class: 'btn quiet small', type: 'button', text: 'Let them redo it', title: 'Clears their retry answers and hides the answers again', onclick: async () => {
              if (!confirm(`Clear ${e.name}'s retry answers so they can do them again? The answers and feedback are hidden until they press Done again.`)) return;
              await api('POST', `/api/feedback/${id}/entries/${e.id}/reset`); toast(`${e.name} can redo it`); renderFeedback(id);
            } }) : null))))),
        h('p', { class: 'muted small-print', text: 'Pupils open this on the Feedback tab of their iPad, signed in with their name and PIN. The correct answers are only sent to a pupil’s iPad after they press Done. This page updates itself every 20 seconds.' })));
    // Keep the progress up to date while the page is open (not while a pupil menu is open).
    clearTimeout(fbTimer);
    fbTimer = setTimeout(() => {
      if (location.hash === '#/feedback/' + id && !(document.activeElement && document.activeElement.tagName === 'SELECT')) renderFeedback(id);
    }, 20000);
  }
  let fbTimer = null;

  // ---------- settings ----------
  function renderSettings() {
    const cur = h('input', { class: 'input', type: 'password', autocomplete: 'current-password' });
    const nw = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', minlength: 8 });
    const msg = h('p', { role: 'status' });
    const file = h('input', { type: 'file', accept: 'application/json,.json', class: 'input' });
    const rmsg = h('p', { role: 'status' });
    app.replaceChildren(topbar(h('a', { class: 'btn quiet small', href: '#/', text: 'Back to classes' })),
      h('main', { class: 'narrow-page' },
        h('h1', { text: 'Settings and backup' }),
        h('section', { class: 'panel' },
          h('h2', { text: 'Back up everything' }),
          h('p', { class: 'muted', text: 'Downloads one file with every class, pupil, answer, drawing and star. Keep it somewhere safe, for example once a half term.' }),
          h('a', { class: 'btn', href: '/api/backup', download: '', text: 'Download backup' })),
        h('section', { class: 'panel' },
          h('h2', { text: 'Restore from a backup' }),
          h('p', { class: 'muted', text: 'Replaces what is here now with the backup. Your password stays the same.' }),
          file, h('button', { class: 'btn quiet', type: 'button', text: 'Restore backup', onclick: async () => {
            if (!file.files[0]) return (rmsg.textContent = 'Choose a backup file first');
            if (!confirm('Replace everything here with this backup?')) return;
            rmsg.textContent = 'Restoring…';
            const r = await fetch('/api/restore', { method: 'POST', body: await file.files[0].text() });
            const j = await r.json().catch(() => ({}));
            rmsg.textContent = r.ok ? 'Restored.' : (j.error || 'Restore failed');
          } }), rmsg),
        h('section', { class: 'panel' },
          h('h2', { text: 'Change password' }),
          h('div', { class: 'field' }, h('label', { text: 'Current password' }), cur),
          h('div', { class: 'field' }, h('label', { text: 'New password' }), nw),
          h('button', { class: 'btn quiet', type: 'button', text: 'Change password', onclick: async () => {
            try { await api('POST', '/api/password', { current: cur.value, password: nw.value }); msg.textContent = 'Password changed.'; cur.value = nw.value = ''; }
            catch (x) { msg.textContent = x.message; }
          } }), msg)));
  }

  // ---------- question set editor (+ PowerPoint import) ----------
  async function renderSetEditor(id) {
    const sets = await api('GET', '/api/sets');
    const set = sets.find((s) => s.id === id);
    if (!set) { location.hash = '#/'; return; }
    let saveT = null;
    const status = h('span', { class: 'muted small-print', role: 'status' });
    const save = () => {
      clearTimeout(saveT); status.textContent = 'Saving…';
      saveT = setTimeout(async () => {
        try {
          const r = await api('PUT', '/api/sets/' + set.id, { title: set.title, items: set.items });
          r.items.forEach((x, i) => { if (set.items[i]) set.items[i].id = x.id; });
          status.textContent = 'Saved';
        }
        catch (x) { status.textContent = x.message; }
      }, 500);
    };
    const title = h('input', { class: 'input title-input', value: set.title, maxlength: 100, 'aria-label': 'Set title',
      oninput: () => { set.title = title.value; save(); } });
    const list = h('ol', { class: 'item-list' });
    const draw = () => list.replaceChildren(...set.items.map((it, i) => itemEditor(it, i)));

    function itemEditor(it, i) {
      const row = h('li', { class: 'item' });
      const text = h('textarea', { class: 'input', rows: 2, maxlength: 1000, placeholder: 'Question text (leave blank to use the question on your slide)',
        oninput: () => { it.text = text.value; save(); } });
      text.value = it.text || '';
      const mode = modeSelect(it.mode, (v) => { it.mode = v; if (v === 'choice' && (!it.options || it.options.length < 2)) it.options = ['', '']; save(); draw(); });
      const tools = h('div', { class: 'item-tools' },
        h('button', { class: 'btn quiet small', type: 'button', text: 'Up', disabled: i === 0, onclick: () => { set.items.splice(i - 1, 0, set.items.splice(i, 1)[0]); save(); draw(); } }),
        h('button', { class: 'btn quiet small', type: 'button', text: 'Down', disabled: i === set.items.length - 1, onclick: () => { set.items.splice(i + 1, 0, set.items.splice(i, 1)[0]); save(); draw(); } }),
        h('button', { class: 'btn danger small', type: 'button', text: 'Delete', onclick: () => { set.items.splice(i, 1); save(); draw(); } }));
      row.append(h('div', { class: 'item-main' }, text,
        h('div', { class: 'item-row' }, mode, imagePicker(it.image, (f) => { it.image = f; save(); draw(); })),
        it.mode === 'choice' ? optionsEditor(it, save, draw) : null,
        it.mode === 'choice' ? reasonSwitch(it, save) : null), tools);
      return row;
    }

    const pptInput = h('input', { type: 'file', accept: '.pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation', hidden: true,
      onchange: async () => { const f = pptInput.files[0]; pptInput.value = ''; if (f) importPptx(f, set, () => { save(); draw(); }); } });
    const paste = () => {
      const ta = h('textarea', { class: 'input', rows: 12, placeholder: 'What is the unit of force?\nWhich gas turns limewater milky?\nA) Oxygen\nB) Carbon dioxide *\nC) Hydrogen' });
      modal('Paste a list of questions', h('div', { class: 'stack' },
        h('p', { class: 'muted', text: 'One question per line. For multiple choice, put each option on the next lines starting A) B) C). Put a * after the correct option. Add [reason] to the end of a multiple-choice question to make pupils explain their choice.' }), ta),
        'Add questions', () => {
          const items = parsePastedQuestions(ta.value);
          set.items.push(...items);
          toast(`Added ${items.length} ${items.length === 1 ? 'question' : 'questions'}`);
          save(); draw(); return true;
        }, true);
      ta.focus();
    };
    draw();
    app.replaceChildren(topbar(status, h('a', { class: 'btn quiet small', href: '#/', text: 'Done' })),
      h('main', { class: 'narrow-page wide' },
        title,
        h('div', { class: 'set-actions' },
          h('button', { class: 'btn', type: 'button', text: 'Add a question', onclick: () => { set.items.push({ text: '', mode: 'either', options: [], correct: null, image: null }); save(); draw(); list.lastChild.querySelector('textarea').focus(); } }),
          h('button', { class: 'btn quiet', type: 'button', text: 'Import from PowerPoint', onclick: () => pptInput.click() }),
          h('button', { class: 'btn quiet', type: 'button', text: 'Paste a list', onclick: paste }),
          h('button', { class: 'btn danger small push-right', type: 'button', text: 'Delete set', onclick: async () => {
            if (!confirm(`Delete "${set.title}"? Lessons that used it keep their questions.`)) return;
            await api('DELETE', '/api/sets/' + set.id); location.hash = '#/';
          } }), pptInput),
        list,
        set.items.length ? null : h('p', { class: 'muted', text: 'No questions yet. Add one, paste a list, or import a PowerPoint.' })));
  }

  // Reads a pasted list: one question per line; following lines "A) ..." are multiple-choice options
  // ("*" after the right one); "[reason]" on the question asks pupils to explain. Numbering like "1." is removed.
  function parsePastedQuestions(text) {
    const items = [];
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim().replace(/^[-•]\s+/, '');
      if (!line) continue;
      const opt = /^\(?([A-Fa-f])[).:]\s+(.+)$/.exec(line);
      const last = items[items.length - 1];
      if (opt && last && (last.options.length || /\?\s*(\[reason\])?$/i.test(last.text) || last.mode === 'choice') && last.options.length < 6) {
        let o = opt[2].trim();
        const star = /\s*\*\s*$/.test(o) || /\(correct\)\s*$/i.test(o);
        o = o.replace(/\s*\*\s*$/, '').replace(/\s*\(correct\)\s*$/i, '');
        if (star) last.correct = last.options.length;
        last.options.push(o);
        last.mode = 'choice';
        continue;
      }
      let q = line.replace(/^(Q(uestion)?\s*)?\d+[).:]\s+/i, '');
      const reason = /\[reason\]\s*$/i.test(q);
      q = q.replace(/\s*\[reason\]\s*$/i, '');
      items.push({ text: q, mode: 'either', options: [], correct: null, reason, image: null });
    }
    for (const it of items) {
      if (it.mode === 'choice' && it.options.length < 2) { it.mode = 'either'; it.options = []; it.correct = null; }
      if (it.mode !== 'choice') it.reason = false;
    }
    return items;
  }

  function modeSelect(value, onChange) {
    const sel = h('select', { class: 'input mode-select', 'aria-label': 'Answer type', onchange: () => onChange(sel.value) },
      MODES.map((m) => h('option', { value: m.v, selected: m.v === value, text: m.label })));
    return sel;
  }
  // Multiple choice + reason: pupils must also type or write why they chose their answer.
  function reasonSwitch(it, save) {
    const box = h('input', { type: 'checkbox', role: 'switch', checked: !!it.reason, onchange: () => { it.reason = box.checked; save(); } });
    return h('label', { class: 'switch-row reason-switch' }, box, h('span', null, h('strong', { text: 'Pupils must give a reason' }), h('br'),
      h('span', { class: 'muted small-print', text: 'They pick an answer, then type or write why.' })));
  }

  function imagePicker(file, onChange) {
    const input = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
      const f = input.files[0]; if (!f) return;
      try { onChange(await uploadImage(f)); } catch (x) { toast(x.message); }
    } });
    if (file) {
      return h('div', { class: 'img-pick' }, h('img', { src: media(file), alt: 'Question image' }),
        h('button', { class: 'btn quiet small', type: 'button', text: 'Remove image', onclick: () => onChange(null) }));
    }
    return h('div', { class: 'img-pick' }, input,
      h('button', { class: 'btn quiet small', type: 'button', onclick: () => input.click() }, svg(ICON.image, 18), 'Add image'));
  }
  function optionsEditor(it, save, redraw) {
    if (!Array.isArray(it.options)) it.options = ['', ''];
    const name = 'c' + Math.random().toString(36).slice(2);
    const wrap = h('div', { class: 'options' },
      it.options.map((o, k) => {
        const inp = h('input', { class: 'input', value: o, maxlength: 200, placeholder: 'Option ' + LETTERS[k] + ' (optional)', oninput: () => { it.options[k] = inp.value; save(); } });
        return h('div', { class: 'option-row' },
          h('span', { class: 'letter', text: LETTERS[k] }), inp,
          h('label', { class: 'correct-pick' }, h('input', { type: 'radio', name, checked: it.correct === k, onchange: () => { it.correct = k; save(); } }), 'Correct'),
          it.options.length > 2 ? h('button', { class: 'btn quiet small', type: 'button', 'aria-label': 'Remove option ' + LETTERS[k], text: 'Remove', onclick: () => {
            it.options.splice(k, 1); if (it.correct === k) it.correct = null; else if (it.correct > k) it.correct--; save(); redraw();
          } }) : null);
      }),
      it.options.length < 6 ? h('button', { class: 'btn quiet small', type: 'button', text: 'Add option', onclick: () => { it.options.push(''); save(); redraw(); } }) : null);
    return wrap;
  }

  async function importPptx(file, set, done) {
    const busy = modal('Reading your PowerPoint…', h('p', { class: 'muted', text: file.name }));
    let data;
    try {
      const r = await fetch('/api/import-pptx', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
      data = await r.json();
      if (!r.ok) throw new Error(data.error || 'Could not read that PowerPoint');
    } catch (x) { busy.close(); toast(x.message); return; }
    busy.close();
    const slides = data.slides.filter((s) => s.allText || s.image);
    if (!slides.length) { toast('No slides with text or pictures were found'); return; }
    const picks = slides.map((s) => ({ ...s, use: s.looksLikeQuestion, withImage: !!s.image && s.looksLikeQuestion }));
    const rows = picks.map((p) => {
      const ta = h('textarea', { class: 'input', rows: 2, oninput: () => { p.text = ta.value; } });
      ta.value = p.text;
      const optText = p.mode === 'choice' ? h('p', { class: 'muted small-print', text: 'Options found: ' + p.options.map((o, i) => LETTERS[i] + '. ' + o).join('   ') }) : null;
      return h('li', { class: 'slide-pick' },
        h('label', { class: 'slide-use' }, h('input', { type: 'checkbox', checked: p.use, onchange: (e) => { p.use = e.target.checked; } }), `Slide ${p.slide}`),
        h('div', { class: 'slide-body' }, ta, optText,
          h('div', { class: 'item-row' }, modeSelect(p.mode, (v) => { p.mode = v; }),
            p.image ? h('label', { class: 'slide-img' }, h('input', { type: 'checkbox', checked: p.withImage, onchange: (e) => { p.withImage = e.target.checked; } }),
              h('img', { src: media(p.image), alt: '' }), 'Use slide picture') : null)));
    });
    modal(`Choose questions from ${data.title || file.name}`,
      h('div', { class: 'stack' },
        h('p', { class: 'muted', text: 'Slides with a question mark are ticked for you. Edit the wording, pick the answer type, and untick anything you do not want.' }),
        h('ol', { class: 'slide-list' }, rows)),
      'Add ticked questions', () => {
        const chosen = picks.filter((p) => p.use);
        for (const p of chosen) {
          set.items.push({ text: p.text, mode: p.mode, options: p.mode === 'choice' ? (p.options.length >= 2 ? p.options : ['', '']) : [],
            correct: null, image: p.withImage ? p.image : null });
        }
        if (data.title && set.title === 'New question set') set.title = data.title;
        toast(`Added ${chosen.length} ${chosen.length === 1 ? 'question' : 'questions'}`);
        done();
        return true;
      }, true);
  }

  function modal(title, body, actionLabel, onAction, wide) {
    const close = () => { wrap.remove(); document.removeEventListener('keydown', esc); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    const wrap = h('div', { class: 'modal-wrap', onclick: (e) => { if (e.target === wrap) close(); } },
      h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('h2', { text: title }), h('div', { class: 'modal-body' }, body),
        actionLabel ? h('div', { class: 'modal-actions' },
          h('button', { class: 'btn quiet', type: 'button', text: 'Cancel', onclick: close }),
          h('button', { class: 'btn', type: 'button', text: actionLabel, onclick: () => { if (onAction()) close(); } })) : null));
    document.body.append(wrap);
    document.addEventListener('keydown', esc);
    return { close };
  }

  // Reload when the app has been updated (the server sends a new version after a restart).
  let appVersion = null;
  const watchVersion = (sock) => sock.on('version', (v) => { if (appVersion && v !== appVersion) location.reload(); appVersion = v; });

  // ---------- live class ----------
  function openClass(id) {
    if (S.classId !== id || !socket) {
      disconnect();
      S.classId = id; S.selected = new Set(); S.tab = 'lesson';
      socket = io({ auth: { role: 'teacher' } });
      watchVersion(socket);
      socket.on('connect', () => socket.emit('watch', id, (r) => {
        if (r.error) { toast(r.error); location.hash = '#/'; return; }
        S.snap = r.snapshot;
        S.drafts = new Map((r.drafts || []).map((d) => [d.studentId, d]));
        renderClass();
      }));
      socket.on('snapshot', (snap) => {
        if (!snap || snap.class.id !== S.classId) return;
        const qid = snap.question && snap.question.id;
        if (!S.snap || !S.snap.question || S.snap.question.id !== qid) S.drafts = new Map(); // new question: start fresh
        S.snap = snap; refresh();
      });
      // Answers as they are being written (teacher only, never saved)
      socket.on('draft', (d) => {
        if (!S.drafts) S.drafts = new Map();
        if (d.cleared) S.drafts.delete(d.studentId); else S.drafts.set(d.studentId, d);
        scheduleDrafts();
      });
      socket.on('drafts', (list) => { S.drafts = new Map((list || []).map((d) => [d.studentId, d])); scheduleDrafts(); });
      socket.on('auth-required', () => route());
      socket.on('quizzes', () => { if (S.tab === 'quizzes') { clearTimeout(S.quizT); S.quizT = setTimeout(buildQuizzesTab, 300); } });
      api('GET', '/api/sets').then((s) => { S.sets = s; if (S.snap) refreshComposerSets(); }).catch(() => {});
    } else if (S.snap) renderClass();
  }
  const emit = (ev, data) => new Promise((res) => socket.emit(ev, data, (r) => { if (r && r.error) toast(r.error); res(r || {}); }));

  let els = {};
  function renderClass() {
    const snap = S.snap;
    els = {};
    const tabs = [['lesson', 'Lesson'], ['quizzes', 'Quizzes'], ['leaderboard', 'Leaderboard'], ['pupils', 'Pupils'], ['history', 'Past lessons']];
    els.onlineChip = h('span', { class: 'pill' });
    els.tabPanel = h('div', { class: 'tab-panel' });
    els.boardStatus = h('span', { class: 'board-status' });
    els.endTop = h('button', { class: 'btn end-btn small', type: 'button', text: 'End lesson', title: 'Ends the lesson. Pupils can then download their lesson notes (PDF).', onclick: endLesson });
    app.replaceChildren(h('div', { class: 'live-head' },
      h('header', { class: 'tbar live' },
        h('a', { class: 'back', href: '#/', 'aria-label': 'Back to classes' }, svg(ICON.back), h('span', { text: 'Classes' })),
        h('div', { class: 'tbar-class' },
          h('h1', { text: snap.class.name }),
          h('span', { class: 'code-chip big', title: 'Pupils join with this code', text: snap.class.code }),
          els.onlineChip),
        h('div', { class: 'tbar-right' }, els.boardStatus, els.endTop,
          h('button', { class: 'btn quiet small', type: 'button', text: 'Open board window', title: 'For a second screen or projector', onclick: () =>
            window.open('/board?class=' + encodeURIComponent(S.classId), 'hu-board-' + S.classId, 'width=1280,height=760') }),
          h('button', { class: 'btn quiet small', type: 'button', title: 'If this computer is on the projector', onclick: present }, svg(ICON.board, 18), 'Present'))),
      h('nav', { class: 'tabs-bar', role: 'tablist' }, tabs.map(([k, label]) =>
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(S.tab === k), onclick: () => { S.tab = k; renderClass(); }, text: label })))),
      els.tabPanel);
    if (S.tab === 'lesson') buildLessonTab();
    else if (S.tab === 'leaderboard') buildLeaderboardTab();
    else if (S.tab === 'pupils') buildPupilsTab();
    else if (S.tab === 'quizzes') buildQuizzesTab();
    else buildHistoryTab();
    refresh();
  }

  function refresh() {
    const snap = S.snap;
    if (!snap || !els.onlineChip) return;
    const on = snap.students.filter((s) => s.online).length;
    els.onlineChip.replaceChildren(h('span', { class: 'dot' + (on ? ' on' : '') }), `${on} of ${snap.students.length} online`);
    const viewNames = { join: 'the join screen', question: 'the question', results: 'the results', spotlight: 'highlighted answers', leaderboard: 'the leaderboard', blank: 'nothing' };
    const live = snap.lesson && !snap.lesson.endedAt;
    els.endTop.hidden = !live;
    els.boardStatus.textContent = live && ['spotlight', 'leaderboard', 'results'].includes(snap.board.view)
      ? 'Pupils\u2019 iPads show ' + viewNames[snap.board.view]
      : live && snap.question ? 'Pupils\u2019 iPads show the question' : 'Pupils\u2019 iPads show the waiting screen';
    if (S.tab === 'lesson') refreshLesson();
  }

  // ----- lesson tab -----
  const C = { text: '', mode: 'either', options: ['', '', '', ''], correct: null, reason: false, image: null, timer: 0 };
  const TIMERS = [[0, 'No timer'], [30, '30 s'], [60, '1 min'], [120, '2 min'], [180, '3 min'], [300, '5 min']];
  function buildLessonTab() {
    // Composer (left)
    const ta = h('textarea', { class: 'input', rows: 3, maxlength: 1000, placeholder: 'Type a question, or leave blank to use the one on your slide',
      oninput: () => { C.text = ta.value; } });
    ta.value = C.text;
    const modeBar = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Answer type' });
    const optWrap = h('div');
    const imgWrap = h('div');
    const timerSel = h('select', { class: 'input timer-select', 'aria-label': 'Timer', onchange: () => { C.timer = Number(timerSel.value); } },
      TIMERS.map(([v, l]) => h('option', { value: v, selected: C.timer === v, text: l })));
    const drawComposer = () => {
      modeBar.replaceChildren(...MODES.map((m) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(C.mode === m.v), text: m.label,
        onclick: () => { C.mode = m.v; drawComposer(); } })));
      optWrap.replaceChildren(...(C.mode === 'choice' ? [
        h('p', { class: 'muted small-print', text: 'Options on your slide? Leave them blank and pupils just tap the letters.' }),
        optionsEditor(C, () => {}, drawComposer), reasonSwitch(C, () => {})] : []));
      imgWrap.replaceChildren(imagePicker(C.image, (f) => { C.image = f; drawComposer(); }));
    };
    drawComposer();
    const ask = async () => {
      const r = await emit('question:post', { text: C.text, mode: C.mode, options: C.options, correct: C.correct, reason: C.reason, image: C.image, timer: C.timer });
      if (r.ok) { C.text = ''; C.image = null; C.options = ['', '', '', '']; C.correct = null; ta.value = ''; drawComposer(); S.selected.clear(); }
    };
    els.setSelect = h('select', { class: 'input', 'aria-label': 'Question set', onchange: () => { S.activeSetId = els.setSelect.value || null; refreshQueue(); } });
    els.queue = h('ol', { class: 'queue' });
    els.lessonTitle = h('input', { class: 'input', maxlength: 100, placeholder: 'Lesson title (optional), e.g. Circular motion',
      onchange: () => emit('lesson:title', els.lessonTitle.value) });
    els.pensBtn = h('button', { class: 'btn quiet', type: 'button', onclick: () => emit('pens', !S.snap.locked) });
    els.helpSwitch = h('input', { type: 'checkbox', role: 'switch', onchange: () => emit('settings', { helpHand: els.helpSwitch.checked }) });
    els.lbSwitch = h('input', { type: 'checkbox', role: 'switch', onchange: () => emit('settings', { autoLeaderboard: els.lbSwitch.checked }) });
    els.ygSwitch = h('input', { type: 'checkbox', role: 'switch', onchange: () => emit('settings', { showYearGroup: els.ygSwitch.checked }) });
    els.draftSwitch = h('input', { type: 'checkbox', role: 'switch', onchange: () => emit('settings', { liveDrafts: els.draftSwitch.checked }) });
    els.pasteSwitch = h('input', { type: 'checkbox', role: 'switch', onchange: () => emit('settings', { blockPaste: els.pasteSwitch.checked }) });
    els.ygHelp = h('span', { class: 'muted small-print' });
    els.ygTitle = h('strong');
    els.endBtn = h('button', { class: 'btn danger', type: 'button', text: 'End lesson', onclick: endLesson });

    const left = h('aside', { class: 'side' },
      h('section', { class: 'panel' },
        h('h2', { text: 'Ask a question' }), ta,
        h('div', { class: 'field' }, h('span', { class: 'label', text: 'Pupils answer by' }), modeBar),
        optWrap, imgWrap,
        h('label', { class: 'timer-row' }, h('span', { class: 'label', text: 'Timer' }), timerSel,
          h('span', { class: 'muted small-print', text: 'Answers close when it ends. Used for every question you ask until you change it.' })),
        h('button', { class: 'btn big full', type: 'button', text: 'Ask the class', onclick: ask })),
      h('section', { class: 'panel' },
        h('h2', { text: 'Prepared questions' }), els.setSelect, els.queue),
      h('section', { class: 'panel' },
        h('h2', { text: 'Lesson' }), els.lessonTitle,
        els.pensBtn,
        h('label', { class: 'switch-row' }, els.helpSwitch, h('span', null, h('strong', { text: '"I\'m stuck" hand' }), h('br'),
          h('span', { class: 'muted small-print', text: 'Pupils can privately raise a hand. Only you see it.' }))),
        h('label', { class: 'switch-row' }, els.lbSwitch, h('span', null, h('strong', { text: 'Leaderboard after each question' }), h('br'),
          h('span', { class: 'muted small-print', text: 'When you close answers, pupils\u2019 iPads show the leaderboard.' }))),
        h('label', { class: 'switch-row' }, els.ygSwitch, h('span', null, els.ygTitle, h('br'), els.ygHelp)),
        h('label', { class: 'switch-row' }, els.draftSwitch, h('span', null, h('strong', { text: 'See answers as they\u2019re written' }), h('br'),
          h('span', { class: 'muted small-print', text: 'Shows pupils\u2019 work in progress to you only. Pupils are told you can see it.' }))),
        h('label', { class: 'switch-row' }, els.pasteSwitch, h('span', null, h('strong', { text: 'Block pasting' }), h('br'),
          h('span', { class: 'muted small-print', text: 'Pupils can\u2019t paste text into typed answers. You\u2019ll see if anyone tries.' }))),
        els.endBtn));
    // Main (right)
    els.qHead = h('div', { class: 'q-head' });
    els.hands = h('div', { class: 'hands' });
    els.boardBar = h('div', { class: 'board-bar' });
    els.grid = h('div', { class: 'answer-grid' });
    els.waiting = h('div', { class: 'waiting-for' });
    els.drafts = h('section', { class: 'drafts', 'aria-live': 'off' });
    const main = h('section', { class: 'live-main' }, els.hands, els.qHead, els.boardBar, els.grid, els.drafts, els.waiting);
    els.tabPanel.replaceChildren(h('div', { class: 'lesson-layout' }, left, main));
    refreshComposerSets();
  }

  function refreshComposerSets() {
    if (!els.setSelect) return;
    if (!S.activeSetId && S.sets[0]) S.activeSetId = null;
    els.setSelect.replaceChildren(h('option', { value: '', text: S.sets.length ? 'Choose a question set' : 'No question sets yet' }),
      ...S.sets.map((s) => h('option', { value: s.id, selected: s.id === S.activeSetId, text: `${s.title} (${s.items.length})` })));
    refreshQueue();
  }
  function refreshQueue() {
    if (!els.queue) return;
    const set = S.sets.find((s) => s.id === S.activeSetId);
    if (!set) { els.queue.replaceChildren(h('li', { class: 'queue-empty muted small-print' }, 'Pick a set to ask its questions one by one. ', h('a', { href: '#/', text: 'Make sets on the classes page.' }))); return; }
    const asked = new Set(S.snap ? S.snap.askedItemIds : []);
    els.queue.replaceChildren(...set.items.map((it, i) => h('li', { class: asked.has(it.id) ? 'asked' : '' },
      h('span', { class: 'q-num', text: String(i + 1) }),
      h('span', { class: 'q-preview', text: (it.text || 'Question on your slide') + (it.mode === 'choice' ? (it.options.every((o) => !o) ? ` (letters A\u2013${LETTERS[Math.max(1, it.options.length - 1)]})` : ' (multiple choice)') + (it.reason ? ' + reason' : '') : '') + (it.image ? ' (with image)' : '') }),
      h('button', { class: 'btn small' + (asked.has(it.id) ? ' quiet' : ''), type: 'button', text: asked.has(it.id) ? 'Ask again' : 'Ask',
        onclick: async () => { await emit('question:post', { ...it, sourceItemId: it.id, timer: C.timer }); } }))));
  }

  // "Next question": the next unasked question in the selected set, otherwise a new question on the slide
  // with the same answer type as the current one (letters-only for multiple choice).
  function nextPlan(q) {
    const set = S.sets.find((x) => x.id === S.activeSetId);
    const asked = new Set(S.snap ? S.snap.askedItemIds : []);
    const idx = set ? set.items.findIndex((it) => !asked.has(it.id)) : -1;
    if (idx >= 0) {
      const it = set.items[idx];
      return { item: it, hint: `Asks question ${idx + 1} from "${set.title}": ${it.text || 'question on your slide'}` };
    }
    if (!q) return { item: null, hint: '' };
    const label = MODES.find((m) => m.v === q.mode).label.toLowerCase();
    const letters = q.mode === 'choice' ? ` (letters A\u2013${LETTERS[q.options.length - 1]}${q.reason ? ' + reason' : ''})` : '';
    return { item: null, hint: `Asks a new question on your slide, answered by ${label}${letters}` };
  }
  async function askNext(q) {
    const plan = nextPlan(q);
    let r;
    if (plan.item) r = await emit('question:post', { ...plan.item, sourceItemId: plan.item.id, timer: C.timer });
    else if (q) r = await emit('question:post', { text: '', mode: q.mode, options: q.mode === 'choice' ? q.options.map(() => '') : [], correct: null, reason: !!q.reason, timer: C.timer });
    if (r && r.ok) { S.selected.clear(); toast('Next question sent to pupils'); }
  }

  let tOffset = 0;
  setInterval(() => {
    if (S.snap && S.snap.serverNow && S.snap._t !== S.snap.serverNow) { tOffset = S.snap.serverNow - Date.now(); S.snap._t = S.snap.serverNow; }
    for (const el of document.querySelectorAll('.tcount')) {
      const left = Number(el.dataset.ends) - (Date.now() + tOffset);
      const secs = Math.max(0, Math.ceil(left / 1000));
      el.textContent = left > 0 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left` : "Time's up";
      el.classList.toggle('urgent', left > 0 && left <= 10000);
    }
  }, 250);

  async function endLesson() {
    if (!S.snap.lesson || S.snap.lesson.endedAt) return toast('No lesson is running');
    if (!confirm('End the lesson now?\n\nAnswers close and every pupil\u2019s iPad shows a "Download my lesson notes" button (PDF).')) return;
    const r = await emit('lesson:end');
    if (r.ok) toast('Lesson ended. Pupils can now download their notes');
  }

  function refreshLesson() {
    const snap = S.snap;
    const q = snap.question;
    const lessonLive = snap.lesson && !snap.lesson.endedAt;
    if (document.activeElement !== els.lessonTitle) els.lessonTitle.value = (lessonLive && snap.lesson.title) || '';
    els.lessonTitle.disabled = !lessonLive;
    els.pensBtn.textContent = snap.locked ? 'Pens up (unlock iPads)' : 'Pens down (lock iPads)';
    els.pensBtn.className = snap.locked ? 'btn' : 'btn quiet';
    els.pensBtn.disabled = !lessonLive;
    els.helpSwitch.checked = !!snap.settings.helpHand;
    els.lbSwitch.checked = snap.settings.autoLeaderboard !== false;
    els.draftSwitch.checked = snap.settings.liveDrafts !== false;
    els.pasteSwitch.checked = snap.settings.blockPaste !== false;
    const yg = snap.class.yearGroup;
    els.ygSwitch.checked = !!snap.settings.showYearGroup && !!yg;
    els.ygSwitch.disabled = !yg;
    els.ygTitle.textContent = yg ? `${yg} year group top 10` : 'Year group top 10';
    els.ygHelp.textContent = yg ? `Pupils\u2019 leaderboard also shows the top 10 across all ${yg} classes.`
      : 'Set this class\u2019s year group on the Pupils tab first.';
    els.endBtn.disabled = !lessonLive;
    refreshQueue();

    // Raised hands
    const hands = Object.entries(snap.hands || {}).sort((a, b) => a[1] - b[1]);
    els.hands.hidden = !hands.length;
    els.hands.replaceChildren(...[
      h('span', { class: 'hands-label' }, svg(ICON.hand, 18), `${hands.length} stuck`),
      ...hands.map(([sid]) => {
        const st = snap.students.find((s) => s.id === sid);
        return h('button', { class: 'hand-chip', type: 'button', title: 'Lower hand', onclick: () => emit('hand:lower', sid) },
          st ? st.name : 'Pupil', h('span', { class: 'x', 'aria-hidden': 'true', text: '×' }));
      }),
      hands.length > 1 ? h('button', { class: 'btn quiet small', type: 'button', text: 'Lower all', onclick: () => emit('hand:lower', '*') }) : null,
    ].filter(Boolean));

    if (!q) {
      const firstUp = nextPlan(null);
      els.qHead.replaceChildren(h('div', { class: 'empty' },
        h('h2', { text: lessonLive ? 'Ask your next question' : 'Ready when you are' }),
        firstUp.item ? h('div', null, h('button', { class: 'btn', type: 'button', title: firstUp.hint, onclick: () => askNext(null) }, 'Ask next prepared question'),
          h('p', { class: 'muted small-print', text: firstUp.hint })) : null,
        h('p', { class: 'muted', text: snap.lesson && snap.lesson.endedAt
          ? 'The last lesson has ended and pupils can download their notes. Asking a question starts a new lesson.'
          : 'Pupils join at this website with the code ' + snap.class.code + '. Ask a question on the left and their answers appear here.' })));
      els.boardBar.replaceChildren(); els.grid.replaceChildren(); els.waiting.replaceChildren(); els.drafts.replaceChildren();
      return;
    }

    // Question header
    const answeredIds = new Set(snap.answers.map((a) => a.studentId));
    const modeLabel = MODES.find((m) => m.v === q.mode).label;
    const showing = ['spotlight', 'leaderboard', 'results'].includes(snap.board.view);
    const nx = nextPlan(q);
    const headActions = h('div', { class: 'q-actions' },
      h('button', { class: 'btn small', type: 'button', title: nx.hint, onclick: () => askNext(q) }, 'Next question'),
      h('button', { class: 'btn quiet small', type: 'button', text: q.closed ? 'Reopen answers' : 'Close answers',
        title: snap.settings.autoLeaderboard && !q.closed ? 'Pupils then see the leaderboard' : null, onclick: () => emit('question:close', !q.closed) }),
      h('button', { class: 'btn quiet small', type: 'button', text: 'Show leaderboard to class', disabled: snap.board.view === 'leaderboard',
        onclick: () => emit('board:set', { view: 'leaderboard' }) }),
      showing && !snap.board.hold ? h('button', { class: 'btn quiet small', type: 'button', text: 'Back to the question', title: 'Takes pupils back to answering',
        onclick: () => emit('board:set', { view: 'question', hold: true }) }) : null);
    const running = q.endsAt && !q.closed;
    const timerBar = h('div', { class: 'timer-bar' },
      h('span', { class: 'label', text: 'Timer' }),
      running ? h('span', { class: 'pill tcount', 'data-ends': q.endsAt }) : null,
      ...(running
        ? [h('button', { class: 'btn quiet small', type: 'button', text: '+30 s', onclick: () => emit('timer', { add: 30 }) }),
          h('button', { class: 'btn quiet small', type: 'button', text: 'Stop timer', onclick: () => emit('timer', { stop: true }) })]
        : [[30, '30 s'], [60, '1 min'], [120, '2 min']].map(([v, l]) => h('button', { class: 'btn quiet small', type: 'button', text: l,
          title: q.closed ? 'Reopens answers with a timer' : 'Start a timer', onclick: () => emit('timer', { seconds: v }) }))));
    els.qHead.replaceChildren(h('div', { class: 'q-card-t' },
      h('div', { class: 'q-meta' },
        h('span', { class: 'pill', text: modeLabel }),
        h('span', { class: 'pill', text: `${answeredIds.size} of ${snap.students.length} answered` }),
        q.closed ? h('span', { class: 'pill closed', text: q.endsAt ? "Time's up" : 'Answers closed' }) : null),
      h('p', { class: 'q-text-t' + (q.text ? '' : ' muted'), text: q.text || 'Question on your slide' }),
      q.image ? h('img', { class: 'q-thumb', src: media(q.image), alt: 'Question image' }) : null,
      headActions, timerBar));

    els.grid.className = q.mode === 'choice' ? 'mc-area' : 'answer-grid';
    // Multiple choice: tally + reveal
    if (q.mode === 'choice') {
      const total = snap.tally.reduce((a, b) => a + b, 0) || 1;
      const bars = h('div', { class: 'tally' }, q.options.map((o, i) => h('div', { class: 'tally-row' + (q.correct === i ? ' correct' : '') },
        h('button', { class: 'letter-btn', type: 'button', title: 'Mark as the correct answer', 'aria-label': `Mark ${LETTERS[i]} as correct`, 'aria-pressed': String(q.correct === i),
          text: LETTERS[i], onclick: () => emit('choice:correct', i) }),
        h('span', { class: 'tally-label' + (o ? '' : ' muted'), text: o || 'Option ' + LETTERS[i] }),
        h('span', { class: 'tally-bar' }, h('span', { style: `width:${(snap.tally[i] / total) * 100}%` })),
        h('span', { class: 'tally-n', text: String(snap.tally[i]) }))));
      const mcActions = h('div', { class: 'mc-actions' },
        h('p', { class: 'muted small-print', text: q.correct == null ? 'Tap a letter to mark the correct answer.' : `Correct answer: ${LETTERS[q.correct]}` }),
        h('button', { class: 'btn quiet small', type: 'button', text: 'Show results to class', onclick: () => emit('board:set', { view: 'results' }) }),
        h('button', { class: 'btn small', type: 'button', text: q.revealed ? 'Hide answer' : 'Reveal answer', disabled: q.correct == null,
          onclick: () => emit('choice:reveal', !q.revealed) }));
      const byOpt = q.options.map((_, i) => snap.answers.filter((a) => a.choice === i).map((a) => a.name));
      const whoChose = h('details', { class: 'who-chose' }, h('summary', { text: 'Who chose what' }),
        h('ul', null, byOpt.map((names, i) => h('li', null, h('strong', { text: LETTERS[i] + ': ' }), names.join(', ') || 'Nobody'))));
      if (q.reason) {
        // Multiple choice + reason: the reasons are answer cards you can star, pick and comment on.
        els.boardBar.replaceChildren(mcActions, h('div', { class: 'board-bar' }, ...pickControls(snap)));
        els.grid.replaceChildren(bars, whoChose, h('h3', { class: 'reasons-head', text: 'Reasons' }),
          h('div', { class: 'answer-grid' }, ...(snap.answers.length ? snap.answers.map(answerCard)
            : [h('p', { class: 'muted empty-grid', text: 'Reasons appear here as pupils send them.' })])));
      } else {
        els.boardBar.replaceChildren(mcActions);
        els.grid.replaceChildren(bars, whoChose);
      }
    } else {
      els.boardBar.replaceChildren(...pickControls(snap));
      els.grid.replaceChildren(...(snap.answers.length ? snap.answers.map(answerCard)
        : [h('p', { class: 'muted empty-grid', text: 'Answers appear here as pupils send them.' })]));
    }

    // Not answered yet
    const missing = snap.students.filter((s) => !answeredIds.has(s.id));
    els.waiting.replaceChildren(missing.length ? h('div', null,
      h('h3', { text: `Still to answer (${missing.length})` }),
      h('ul', { class: 'chips' }, missing.map((s) => h('li', { 'data-sid': s.id, class: 'chip' + (s.online ? '' : ' offline'), title: s.online ? 'Online' : 'Not connected' },
        h('span', { class: 'dot' + (s.online ? ' on' : '') }), s.name, h('span', { class: 'writing-tag' }))))) : '');
    renderDrafts();
    updateChipTags();
  }

  // "Writing now": pupils' work in progress, updated live.
  let draftsQueued = false;
  function scheduleDrafts() {
    if (draftsQueued) return;
    draftsQueued = true;
    setTimeout(() => { draftsQueued = false; if (S.tab === 'lesson' && els.drafts) { renderDrafts(); updateChipTags(); } }, 200);
  }
  function updateChipTags() {
    for (const chip of document.querySelectorAll('.waiting-for .chip')) {
      const tag = chip.querySelector('.writing-tag');
      if (tag) tag.textContent = S.drafts && S.drafts.has(chip.dataset.sid) ? 'writing' : '';
    }
  }
  function renderDrafts() {
    if (!els.drafts) return;
    const snap = S.snap, q = snap && snap.question;
    const list = q && !q.closed && S.drafts ? [...S.drafts.values()].filter((d) => d.questionId === q.id) : [];
    if (!list.length) { els.drafts.replaceChildren(); return; }
    const answered = new Set(snap.answers.map((a) => a.studentId));
    list.sort((a, b) => a.name.localeCompare(b.name));
    els.drafts.replaceChildren(
      h('div', { class: 'drafts-head' }, h('h3', { text: `Writing now (${list.length})` }),
        h('span', { class: 'muted small-print', text: 'Updates as they write. Only you can see this.' })),
      h('div', { class: 'answer-grid' }, list.map((d) => h('article', { class: 'a-card draft' },
        h('header', null, h('span', { class: 'a-name', text: d.name }),
          h('span', { class: 'draft-tag', text: answered.has(d.studentId) ? 'Changing their answer' : 'Writing\u2026' })),
        d.pasteTries ? h('p', { class: 'paste-tag', text: 'Tried to paste' }) : null,
        h('div', { class: 'a-body' },
          d.choice != null && q.options ? h('p', { class: 'a-choice' }, h('span', { class: 'letter', text: LETTERS[d.choice] }), q.options[d.choice] || '') : null,
          d.text ? h('p', { class: 'a-text', text: d.text }) : null,
          d.sketch ? h('img', { class: 'a-img', src: d.sketch, alt: `${d.name}'s handwriting so far` }) : null)))));
  }

  // Board controls for written answers: show picked answers, names on/off.
  // Highlighted answers go straight to pupils' iPads; these controls set names and re-show them.
  function pickControls(snap) {
    const namesSwitch = h('input', { type: 'checkbox', role: 'switch', checked: !!snap.board.showNames, onchange: (e) => emit('board:set', { showNames: e.target.checked }) });
    const n = snap.answers.filter((a) => a.starred).length;
    const onIpads = n && !snap.board.hold && ['spotlight', 'leaderboard', 'results'].includes(snap.board.view);
    return [
      h('p', { class: 'muted small-print hl-note', text: n
        ? (onIpads ? `${n} highlighted ${n === 1 ? 'answer is' : 'answers are'} showing on pupils\u2019 iPads.` : `${n} highlighted ${n === 1 ? 'answer' : 'answers'} (not showing right now).`)
        : 'Press Highlight on an answer to show it on every pupil\u2019s iPad. It also gives that pupil a star.' }),
      n && !onIpads ? h('button', { class: 'btn small', type: 'button', text: 'Show highlights to class', onclick: () => emit('board:set', { view: 'spotlight' }) }) : null,
      h('label', { class: 'switch-row inline' }, namesSwitch, 'Show names'),
    ].filter(Boolean);
  }

  function answerCard(a) {
    const q = S.snap && S.snap.question;
    const body = h('div', { class: 'a-body' },
      a.choice != null && q && q.options ? h('p', { class: 'a-choice' + (q.correct === a.choice ? ' right' : '') },
        h('span', { class: 'letter', text: LETTERS[a.choice] }), q.options[a.choice] || '') : null,
      a.text ? h('p', { class: 'a-text', text: a.text }) : null,
      a.drawing ? h('img', { class: 'a-img', src: media(a.drawing) + '?v=' + a.submittedAt, alt: `${a.name}'s handwritten answer`, loading: 'lazy',
        onclick: () => zoom(a) }) : null);
    return h('article', { class: 'a-card' + (a.starred ? ' starred' : '') + '' },
      h('header', null,
        h('span', { class: 'a-name' + (a.starred ? ' hl' : ''), text: a.name }),
        h('span', { class: 'muted small-print', text: fmtTime(a.submittedAt) + (a.edits ? ', edited' : '') })),
      a.pasteTries ? h('p', { class: 'paste-tag', text: 'Tried to paste' }) : null,
      body,
      a.feedback ? h('p', { class: 'a-feedback', text: a.feedback }) : null,
      h('footer', null,
        h('button', { class: 'icon-btn star', type: 'button', 'aria-pressed': String(a.starred),
          title: a.starred ? 'Remove the highlight (and the star)' : 'Show this answer on every pupil\u2019s iPad and give a star',
          onclick: () => emit('answer:star', { answerId: a.id, starred: !a.starred }) }, svg(ICON.star), a.starred ? 'Highlighted' : 'Highlight'),
        h('button', { class: 'icon-btn', type: 'button', title: 'Private comment to this pupil', onclick: (e) => feedbackPopover(e.currentTarget, a) },
          svg(ICON.comment), a.feedback ? 'Edit comment' : 'Comment')));
  }

  function zoom(a) {
    modal(a.name, h('img', { class: 'zoom-img', src: media(a.drawing) + '?v=' + a.submittedAt, alt: `${a.name}'s handwritten answer` }), null, null, true);
  }

  let pop = null;
  function closePopover() { if (pop) { pop.remove(); pop = null; } }
  function feedbackPopover(anchor, a) {
    closePopover();
    const input = h('textarea', { class: 'input', rows: 2, maxlength: 300, placeholder: 'Write a comment' });
    input.value = a.feedback || '';
    const send = async (text) => { const r = await emit('answer:feedback', { answerId: a.id, text }); if (r.ok) { closePopover(); toast(text ? `Comment sent to ${a.name}` : 'Comment removed'); } };
    pop = h('div', { class: 'popover', role: 'dialog', 'aria-label': `Comment for ${a.name}` },
      h('p', { class: 'small-print muted', text: `Only ${a.name} sees this. It also goes in their lesson notes.` }),
      h('div', { class: 'presets' }, PRESET_COMMENTS.map((c) => h('button', { class: 'btn quiet small', type: 'button', text: c, onclick: () => send(c) }))),
      input,
      h('div', { class: 'modal-actions' },
        a.feedback ? h('button', { class: 'btn danger small', type: 'button', text: 'Remove', onclick: () => send('') }) : null,
        h('button', { class: 'btn quiet small', type: 'button', text: 'Cancel', onclick: closePopover }),
        h('button', { class: 'btn small', type: 'button', text: 'Send comment', onclick: () => send(input.value.trim()) })));
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    const w = Math.min(360, window.innerWidth - 24);
    pop.style.width = w + 'px';
    pop.style.left = Math.max(12, Math.min(window.innerWidth - w - 12, r.left)) + 'px';
    const top = r.bottom + 8 + window.scrollY;
    pop.style.top = top + 'px';
    input.focus();
  }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePopover(); closePresent(); } });
  document.addEventListener('pointerdown', (e) => { if (pop && !pop.contains(e.target) && !e.target.closest('.icon-btn')) closePopover(); });

  // ----- leaderboard tab -----
  async function buildLeaderboardTab() {
    const table = h('div', { class: 'lb' });
    const yg = S.snap.class.yearGroup;
    if (!yg) S.scope = 'class';
    const draw = async () => {
      const year = S.scope === 'year';
      const r = await emit('leaderboard', { since: sinceFor(S.range), scope: S.scope });
      const rows = year ? (r.rows || []).slice(0, 10) : (r.rows || []);
      const max = Math.max(1, ...rows.map((x) => x.stars));
      table.replaceChildren(rows.length ? h('table', null,
        h('thead', null, h('tr', null, h('th', { text: 'Rank' }), h('th', { text: 'Pupil' }), year ? h('th', { text: 'Class' }) : null, h('th', { text: 'Stars' }), h('th', { text: 'Answers' }))),
        h('tbody', null, rows.map((x, i) => {
          const rank = i > 0 && rows[i - 1].stars === x.stars && x.stars > 0 ? '=' : String(i + 1);
          return h('tr', null, h('td', { class: 'rank', text: x.stars ? rank : '' }), h('td', { text: x.name }), year ? h('td', { class: 'muted', text: x.className }) : null,
            h('td', { class: 'stars-cell' }, h('span', { class: 'star-bar', style: `width:${(x.stars / max) * 100}%` }), h('span', { text: String(x.stars) })),
            h('td', { class: 'muted', text: String(x.answers) }));
        }))) : h('p', { class: 'muted', text: 'No pupils yet.' }));
    };
    const rangeBar = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Time range' });
    const drawRange = () => rangeBar.replaceChildren(...RANGES.map((r) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(S.range === r.v), text: r.label,
      onclick: () => { S.range = r.v; drawRange(); draw(); } })));
    drawRange();
    const scopeBar = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Whose leaderboard' });
    const drawScope = () => scopeBar.replaceChildren(...[['class', 'This class'], ['year', yg ? `${yg} year group (top 10)` : 'Year group']].map(([v, label]) =>
      h('button', { type: 'button', role: 'radio', 'aria-checked': String((S.scope || 'class') === v), text: label, disabled: v === 'year' && !yg,
        onclick: () => { S.scope = v; drawScope(); draw(); } })));
    drawScope();
    els.tabPanel.replaceChildren(h('div', { class: 'narrow-page wide' },
      h('div', { class: 'row-between' }, h('div', null, h('h2', { text: 'Leaderboard' }),
        h('p', { class: 'muted', text: 'One star each time you star an answer. Pupils see the leaderboard (this lesson and all time) when you close answers or press Show to class.' })),
        h('button', { class: 'btn', type: 'button', text: 'Show to class', onclick: () => emit('board:set', { view: 'leaderboard', range: S.range, since: sinceFor(S.range) }) })),
      h('div', { class: 'btn-row' }, scopeBar, rangeBar), table));
    draw();
  }

  // ----- pupils tab -----
  async function buildPupilsTab() {
    const rows = await api('GET', `/api/classes/${S.classId}/pupils`);
    const codeBtn = h('button', { class: 'btn quiet small', type: 'button', text: 'Make a new join code', onclick: async () => {
      if (!confirm('Make a new join code? The old code stops working. Pupils already joined stay joined.')) return;
      await api('PATCH', '/api/classes/' + S.classId, { newCode: true }); toast('New code made');
    } });
    const ygInput = h('input', { class: 'input yg-input', value: S.snap.class.yearGroup || '', maxlength: 12, placeholder: 'e.g. L6', 'aria-label': 'Year group' });
    const ygForm = h('form', { class: 'yg-form', onsubmit: async (e) => {
      e.preventDefault();
      await api('PATCH', '/api/classes/' + S.classId, { yearGroup: ygInput.value });
      toast(ygInput.value.trim() ? `Year group set to ${ygInput.value.trim().toUpperCase()}` : 'Year group removed');
    } }, h('label', { text: 'Year group' }), ygInput, h('button', { class: 'btn quiet small', type: 'submit', text: 'Save' }));
    const renameClass = h('button', { class: 'btn quiet small', type: 'button', text: 'Rename class', onclick: async () => {
      const n = prompt('Class name', S.snap.class.name); if (!n) return;
      await api('PATCH', '/api/classes/' + S.classId, { name: n }); renderClass();
    } });
    const namesBox = h('textarea', { class: 'input', rows: 5, placeholder: 'One name per line, for example\nAmara O\nBen T\nChloe W' });
    const addNames = h('details', { class: 'panel add-names', open: rows.length === 0 },
      h('summary', null, h('strong', { text: 'Add pupils to the list' })),
      h('p', { class: 'muted small-print', text: 'Pupils tap their name when they join, then choose a 4-digit PIN the first time. Paste names from your register, one per line. Names already on the list are skipped.' }),
      namesBox,
      h('button', { class: 'btn', type: 'button', text: 'Add to list', onclick: async () => {
        const r = await api('POST', `/api/classes/${S.classId}/pupils`, { names: namesBox.value });
        toast(`Added ${r.added} ${r.added === 1 ? 'pupil' : 'pupils'}${r.skipped ? `, ${r.skipped} already on the list` : ''}`);
        buildPupilsTab();
      } }));
    const sorted = rows.sort((a, b) => a.name.localeCompare(b.name));
    const mergeSelect = (p) => {
      const sel = h('select', { class: 'input merge-select', 'aria-label': `Merge ${p.name} into another pupil`, onchange: async () => {
        const into = sorted.find((x) => x.id === sel.value);
        if (!into) return;
        if (!confirm(`Merge ${p.name} into ${into.name}? ${p.name}'s answers and stars move to ${into.name}, and "${p.name}" disappears from the list.`)) { sel.value = ''; return; }
        await api('POST', `/api/pupils/${p.id}/merge`, { intoId: into.id });
        toast(`${p.name} merged into ${into.name}`); buildPupilsTab();
      } }, h('option', { value: '', text: 'Merge into…' }), sorted.filter((x) => x.id !== p.id).map((x) => h('option', { value: x.id, text: x.name })));
      return sel;
    };
    els.tabPanel.replaceChildren(h('div', { class: 'narrow-page wide' },
      h('div', { class: 'row-between' }, h('h2', { text: `Pupils (${rows.length})` }), h('div', { class: 'btn-row' }, ygForm, renameClass, codeBtn)),
      addNames,
      rows.length ? h('table', { class: 'pupil-table' },
        h('thead', null, h('tr', null, h('th', { text: 'Name' }), h('th', { text: 'PIN' }), h('th', { text: 'Stars' }), h('th', { text: 'Answers' }), h('th', { text: '' }))),
        h('tbody', null, sorted.map((p) => h('tr', null,
          h('td', null, h('span', { class: 'dot' + (p.online ? ' on' : '') }), ' ', p.name),
          h('td', { class: p.hasPin ? '' : 'muted', text: p.hasPin ? 'Set' : 'Not yet' }),
          h('td', { text: String(p.stars) }), h('td', { text: String(p.answers) }),
          h('td', { class: 'actions' },
            h('button', { class: 'btn quiet small', type: 'button', text: 'Sign out', title: 'Signs this pupil out of their iPad. Answers, stars and PIN are kept.', onclick: async () => {
              if (!confirm(`Sign ${p.name} out of their iPad? They join again with the class code and their PIN.`)) return;
              await api('POST', `/api/pupils/${p.id}/sign-out`); toast(`${p.name} signed out`); buildPupilsTab();
            } }),
            p.hasPin ? h('button', { class: 'btn quiet small', type: 'button', text: 'Reset PIN', onclick: async () => {
              if (!confirm(`Reset ${p.name}'s PIN? They will be signed out and choose a new PIN next time they join.`)) return;
              await api('POST', `/api/pupils/${p.id}/reset-pin`); toast(`${p.name}'s PIN reset`); buildPupilsTab();
            } }) : null,
            sorted.length > 1 ? mergeSelect(p) : null,
            h('button', { class: 'btn quiet small', type: 'button', text: 'Rename', onclick: async () => {
              const n = prompt('Pupil name', p.name); if (!n) return;
              await api('PATCH', '/api/pupils/' + p.id, { name: n }); buildPupilsTab();
            } }),
            h('button', { class: 'btn danger small', type: 'button', text: 'Remove and delete data', onclick: async () => {
              if (!confirm(`Remove ${p.name} and permanently delete their ${p.answers} answers, drawings and ${p.stars} stars? This cannot be undone.`)) return;
              await api('DELETE', '/api/pupils/' + p.id); toast(`${p.name} removed and their data deleted`); buildPupilsTab();
            } })))))) : h('p', { class: 'muted', text: 'No pupils yet. Add their names above, or pupils can type their name when they join with the code ' + S.snap.class.code + '.' })));
  }

  // ----- blitz quizzes tab -----
  // Reads a list pasted from ChatGPT, Claude or anywhere: "Question | answer", "Question? Answer: x",
  // a question line followed by "Answer: x", or a two-column table. Other accepted answers go after ";".
  function parseQuizPaste(text) {
    const items = [];
    const strip = (x) => x.replace(/\*\*|__|`/g, '').trim();
    // "a / b" means either answer, except in formulas and numbers (e.g. %ΔQd / %ΔP).
    const splitAnswers = (a) => {
      const t = strip(a).replace(/^[("']+|[)"'.]+$/g, '');
      return t.split(/[\d%Δ]/.test(t) ? /\s*(?:;|\s\|\s)\s*/ : /\s*(?:;|\s\/\s|\s\|\s)\s*/).map((x) => x.trim()).filter(Boolean);
    };
    const cleanQ = (q) => strip(q).replace(/^(?:[-*•]\s+)?(?:(?:Q(?:uestion)?\s*)?\d+\s*[.):-]\s*|Q(?:uestion)?\s*[:.]\s*)/i, '').trim();
    for (let raw of String(text).split(/\r?\n/)) {
      let line = strip(raw.replace(/^\s*[-*•]\s+/, ''));
      if (!line) continue;
      // Table rows: | question | answer |
      if (/^\|.*\|$/.test(line)) {
        const cells = line.slice(1, -1).split('|').map((c) => strip(c));
        if (cells.every((c) => /^:?-{2,}:?$/.test(c) || !c)) continue;
        if (/^(questions?|q|prompt|#)$/i.test(cells[0]) || (cells[0] === '#' || /^(no\.?|number)$/i.test(cells[0]))) continue;
        const qc = /^\d+$/.test(cells[0]) ? cells.slice(1) : cells;
        if (qc[0]) items.push({ text: cleanQ(qc[0]), accept: qc[1] ? splitAnswers(qc[1]) : [] });
        continue;
      }
      // "Answer: x" on its own line belongs to the question above.
      const ans = /^(?:a|ans|answer|model answer|correct answer)\s*[:\-–—=]\s*(.+)$/i.exec(line);
      if (ans && items.length && !items[items.length - 1].accept.length) { items[items.length - 1].accept = splitAnswers(ans[1]); continue; }
      // Headings like "Here are 30 questions:" or "Section 2" are skipped.
      if (/:$/.test(line) && !/\?/.test(line)) continue;
      let q = line, a = '';
      let m;
      if ((m = /^(.*?)\s*[([]?\b(?:answer|ans)\s*[:=\-–—]\s*(.+?)[)\]]?$/i.exec(line)) && m[1]) { q = m[1]; a = m[2]; }
      else if (line.includes(' | ')) { const k = line.indexOf(' | '); q = line.slice(0, k); a = line.slice(k + 3); }
      else if (line.includes('\t')) { const k = line.indexOf('\t'); q = line.slice(0, k); a = line.slice(k + 1); }
      else if ((m = /^(.*?\S)\s+[–—→]\s+(.+)$/.exec(line)) || (m = /^(.*\?)\s+-\s+(.+)$/.exec(line))) { q = m[1]; a = m[2]; }
      else if ((m = /^(.*?\?)\s+(\S.*)$/.exec(line))) { q = m[1]; a = m[2]; }
      q = cleanQ(q);
      if (q) items.push({ text: q, accept: a ? splitAnswers(a) : [] });
    }
    return items.filter((it) => it.text.length > 1);
  }
  const fmtDur = (ms) => { const t = Math.round(ms / 1000); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
  const fmtWhen = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  function nextFriday5pm() {
    const d = new Date();
    let days = (5 - d.getDay() + 7) % 7;
    if (days === 0 && d.getHours() >= 17) days = 7;
    d.setDate(d.getDate() + days); d.setHours(17, 0, 0, 0);
    return d;
  }
  const toLocalInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

  function newQuizModal() {
    const title = h('input', { class: 'input', maxlength: 100, placeholder: 'Title, e.g. Elasticity blitz' });
    const paste = h('textarea', { class: 'input quiz-paste', rows: 10, placeholder: 'What does PED stand for? | Price elasticity of demand\nWhat is the cost of the next best alternative forgone? | Opportunity cost\nA good whose demand falls as income rises? | Inferior good; inferior' });
    const count = h('input', { class: 'input short', type: 'number', min: 1, max: 200, value: 20 });
    const minutes = h('select', { class: 'input short' }, [2, 3, 4, 5, 6, 8, 10, 15].map((m) => h('option', { value: m, selected: m === 5, text: `${m} minutes` })));
    const closes = h('input', { class: 'input', type: 'datetime-local', value: toLocalInput(nextFriday5pm()) });
    const preview = h('div', { class: 'quiz-preview', 'aria-live': 'polite' });
    let items = [];
    const update = () => {
      items = parseQuizPaste(paste.value);
      const noAns = items.filter((x) => !x.accept.length).length;
      const long = items.filter((x) => x.accept.length && x.accept.every((a) => a.split(/\s+/).length > 4)).length;
      if (items.length && Number(count.value) > items.length) count.value = items.length;
      if (items.length && count.dataset.touched !== '1') count.value = Math.min(20, items.length);
      preview.replaceChildren(
        h('p', { class: 'small-print' + (items.length ? '' : ' muted'), text: items.length
          ? `${items.length} ${items.length === 1 ? 'question' : 'questions'} found.` + (noAns ? ` ${noAns} without an answer: you’ll mark those yourself.` : '')
            + (long ? ` ${long} with long answers: pupils rarely type those word for word, so you’ll check more of them. One to three words works best.` : '')
          : 'Paste your questions to see them here.' }),
        items.length ? h('ol', { class: 'quiz-preview-list' }, items.slice(0, 60).map((it) => h('li', { class: it.accept.length ? '' : 'no-answer' },
          h('span', { text: it.text }), h('span', { class: 'qp-a', text: it.accept.length ? it.accept.join('  or  ') : 'No answer' })))) : null);
    };
    paste.addEventListener('input', update);
    count.addEventListener('input', () => { count.dataset.touched = '1'; });
    update();
    const m = modal('New blitz quiz', h('div', { class: 'stack' },
      h('label', { class: 'field' }, h('span', { text: 'Title' }), title),
      h('div', { class: 'field' },
        h('span', { text: 'Questions and answers' }),
        h('p', { class: 'muted small-print', text: 'Paste a list from ChatGPT, Claude or anywhere. One question per line, with the answer after a | (or on the next line starting Answer:). Put other answers you’ll accept after a ; Answers with small typos are marked right automatically.' }),
        paste),
      preview,
      h('div', { class: 'quiz-settings' },
        h('label', { class: 'field' }, h('span', { text: 'Questions per pupil' }), count),
        h('label', { class: 'field' }, h('span', { text: 'Time for the whole quiz' }), minutes),
        h('label', { class: 'field' }, h('span', { text: 'Closes' }), closes)),
      h('p', { class: 'muted small-print', text: 'Each pupil gets the questions in a different order. If you paste more questions than each pupil gets, each pupil gets a different random selection. Pupils see the answers once the quiz closes.' })),
      'Set the quiz', () => {
        if (!items.length) { toast('Paste some questions first'); return false; }
        const closesAt = closes.value ? new Date(closes.value).getTime() : null;
        if (closesAt && closesAt <= Date.now()) { toast('The closing time has already passed'); return false; }
        api('POST', `/api/classes/${S.classId}/quizzes`, { title: title.value, items, count: Number(count.value) || 20, seconds: Number(minutes.value) * 60, closesAt })
          .then(() => { m.close(); toast('Quiz set. Pupils will see it on their iPads'); buildQuizzesTab(); })
          .catch((x) => toast(x.message));
        return false;
      }, true);
    title.focus();
  }

  async function buildQuizzesTab() {
    if (S.tab !== 'quizzes' || !els.tabPanel) return;
    if (S.quizId) return buildQuizResults(S.quizId);
    let list;
    try { list = await api('GET', `/api/classes/${S.classId}/quizzes`); } catch (x) { toast(x.message); return; }
    if (S.tab !== 'quizzes' || S.quizId) return;
    els.tabPanel.replaceChildren(h('div', { class: 'narrow-page wide' },
      h('div', { class: 'quiz-head' },
        h('div', null, h('h2', { text: 'Blitz quizzes' }),
          h('p', { class: 'muted', text: 'Quick-fire typed answers against the clock, done any time before the quiz closes. One go each, no going back, and no copying or pasting. Pupils only see their own score. You choose who gets stars.' })),
        h('button', { class: 'btn', type: 'button', text: 'New quiz', onclick: newQuizModal })),
      list.length ? h('ul', { class: 'history quiz-list-t' }, list.map((z) => h('li', null,
        h('div', null,
          h('strong', { text: z.title }),
          h('div', { class: 'muted small-print', text: [
            `${z.count} questions in ${Math.round(z.seconds / 60)} min${z.bank > z.count ? ` (from ${z.bank})` : ''}`,
            z.closed ? 'Closed' : z.closesAt ? `Closes ${fmtWhen(z.closesAt)}` : 'No closing time',
            `${z.finished} of ${z.pupils} done${z.started > z.finished ? `, ${z.started - z.finished} doing it now` : ''}`,
            z.average != null ? `average ${z.average.toFixed(1)}` : null].filter(Boolean).join('. ') }),
          z.toCheck ? h('span', { class: 'check-tag', text: `${z.toCheck} ${z.toCheck === 1 ? 'answer' : 'answers'} to check` }) : null),
        h('div', { class: 'row-actions' },
          h('button', { class: 'btn small', type: 'button', text: 'Results', onclick: () => { S.quizId = z.id; buildQuizzesTab(); } }))))) :
        h('p', { class: 'muted', text: 'No quizzes yet. Set one with New quiz.' })));
  }

  async function buildQuizResults(id) {
    let r;
    try { r = await api('GET', `/api/quizzes/${id}/results`); } catch (x) { S.quizId = null; toast(x.message); return buildQuizzesTab(); }
    if (S.tab !== 'quizzes' || S.quizId !== id) return;
    const z = r.quiz;
    const scrollY = window.scrollY;
    const patch = (body) => api('PATCH', `/api/quizzes/${id}`, body).then(buildQuizzesTab).catch((x) => toast(x.message));
    const mark = (q, g, right) => api('POST', `/api/quizzes/${id}/mark`, { questionId: q.id, key: g.key, right })
      .then((x) => { toast(`Marked ${x.marked} ${x.marked === 1 ? 'answer' : 'answers'} ${right ? 'right' : 'wrong'}`); buildQuizzesTab(); }).catch((x) => toast(x.message));

    // Ranking: score, then speed.
    const done = r.pupils.filter((p) => p.status !== 'new');
    const notYet = r.pupils.filter((p) => p.status === 'new');
    let rank = 0;
    const rows = done.map((p) => {
      if (p.status === 'done') rank++;
      const flags = [];
      if (p.left) flags.push(`Left the quiz ${p.left === 1 ? 'once' : p.left + ' times'}`);
      if (p.pasteTries) flags.push('Tried to paste');
      return h('tr', { class: p.star ? 'starred' : '' },
        h('td', { class: 'rank', text: p.status === 'done' ? String(rank) : '' }),
        h('td', null, h('strong', { text: p.name })),
        h('td', null, p.status === 'running' ? h('span', { class: 'muted', text: 'Doing it now' }) :
          h('span', null, h('strong', { text: `${p.score} / ${p.max}` }), p.toCheck ? h('span', { class: 'muted small-print', text: ` (${p.toCheck} to check)` }) : null)),
        h('td', { text: p.timeTaken != null ? fmtDur(p.timeTaken) : '' }),
        h('td', null, flags.length ? h('span', { class: 'flag-tag', text: flags.join('. ') }) : null),
        h('td', { class: 'row-actions' },
          p.status === 'done' ? h('button', { class: 'icon-btn star', type: 'button', 'aria-pressed': String(p.star),
            title: p.star ? 'Take back the star' : 'Give a star (counts on the leaderboard)',
            onclick: () => api('POST', `/api/quizzes/${id}/star`, { studentId: p.id, starred: !p.star }).then(buildQuizzesTab).catch((x) => toast(x.message)) },
          svg(ICON.star), p.star ? 'Starred' : 'Star') : null,
          h('button', { class: 'btn quiet small', type: 'button', text: 'Let them redo it', onclick: async () => {
            if (!confirm(`Delete ${p.name}'s attempt so they can do the quiz again?`)) return;
            await api('DELETE', `/api/quizzes/${id}/attempts/${p.id}`).catch((x) => toast(x.message)); buildQuizzesTab();
          } })));
    });

    // Answers to check, grouped so one tap marks everyone who wrote the same thing.
    const checkQs = r.questions.filter((q) => q.toCheck);
    const groupRow = (q, g, opts = {}) => h('li', { class: 'group-row' },
      h('div', { class: 'group-main' },
        h('span', { class: 'group-text', text: g.text }),
        h('span', { class: 'muted small-print', text: `${g.count} ${g.count === 1 ? 'pupil' : 'pupils'}: ${g.names.join(', ')}` })),
      h('div', { class: 'row-actions' },
        opts.onlyRight ? null : h('button', { class: 'btn small ok-btn', type: 'button', text: 'Right', onclick: () => mark(q, g, true) }),
        opts.onlyWrong ? null : h('button', { class: 'btn quiet small', type: 'button', text: opts.onlyRight ? 'Mark right' : 'Wrong', onclick: () => mark(q, g, !!opts.onlyRight) })));

    // Questions, hardest first, with the most common wrong answers.
    const stats = r.questions.filter((q) => q.asked).sort((a, b) => a.right / a.asked - b.right / b.asked);

    els.tabPanel.replaceChildren(h('div', { class: 'narrow-page wide' },
      h('button', { class: 'linkish back-link', type: 'button', text: 'All quizzes', onclick: () => { S.quizId = null; buildQuizzesTab(); } }),
      h('div', { class: 'quiz-head' },
        h('div', null, h('h2', { text: z.title }),
          h('p', { class: 'muted', text: `${z.count} questions in ${Math.round(z.seconds / 60)} min. ${z.closed ? 'Closed: pupils can see the answers.' : z.closesAt ? `Closes ${fmtWhen(z.closesAt)}.` : 'No closing time.'} ${z.finished} of ${z.pupils} done.` })),
        h('div', { class: 'row-actions' },
          z.closed ? h('button', { class: 'btn quiet small', type: 'button', text: 'Reopen', onclick: () => patch({ closed: false }) })
            : h('button', { class: 'btn quiet small', type: 'button', text: 'Close now', title: 'Stops new attempts and shows pupils the answers', onclick: () => patch({ closed: true }) }),
          h('button', { class: 'btn danger small', type: 'button', text: 'Delete quiz', onclick: async () => {
            if (!confirm(`Delete "${z.title}" and every pupil's answers to it? Stars given for it are removed too.`)) return;
            await api('DELETE', `/api/quizzes/${id}`).catch((x) => toast(x.message)); S.quizId = null; buildQuizzesTab();
          } }))),
      checkQs.length ? h('section', { class: 'quiz-section' },
        h('h3', { text: `To check (${checkQs.reduce((t, q) => t + q.toCheck, 0)})` }),
        h('p', { class: 'muted small-print', text: 'These didn’t match your answer. Marking an answer right also accepts it for anyone who writes the same later.' }),
        checkQs.map((q) => h('div', { class: 'check-q' },
          h('p', null, h('strong', { text: q.text })),
          h('p', { class: 'muted small-print', text: q.accept.length ? `Your answer: ${q.accept.join('  or  ')}` : 'You didn’t give an answer for this one.' }),
          h('ul', { class: 'groups' }, q.groups.filter((g) => g.right == null).map((g) => groupRow(q, g)))))) : null,
      h('section', { class: 'quiz-section' },
        h('h3', { text: 'Ranking' }),
        h('p', { class: 'muted small-print', text: 'By score, then by time. Pupils don’t see this.' }),
        done.length ? h('table', { class: 'pupil-table quiz-table' },
          h('thead', null, h('tr', null, ['', 'Pupil', 'Score', 'Time', '', ''].map((t) => h('th', { text: t })))),
          h('tbody', null, rows)) : h('p', { class: 'muted', text: 'Nobody has done it yet.' }),
        notYet.length ? h('p', { class: 'muted small-print', text: `Not done yet: ${notYet.map((p) => p.name).join(', ')}` }) : null),
      stats.length ? h('section', { class: 'quiz-section' },
        h('h3', { text: 'Questions, hardest first' }),
        h('ol', { class: 'q-stats' }, stats.map((q) => {
          const wrong = q.groups.filter((g) => g.right === false);
          const pct = Math.round((q.right / q.asked) * 100);
          return h('li', null,
            h('div', { class: 'qs-head' },
              h('strong', { text: q.text }),
              h('span', { class: 'qs-pct' + (pct < 50 ? ' low' : ''), text: `${q.right} of ${q.asked} right` })),
            h('p', { class: 'muted small-print', text: (q.accept.length ? `Answer: ${q.accept.join('  or  ')}` : 'No answer given') + (q.skipped ? `. ${q.skipped} skipped` : '') }),
            wrong.length ? h('details', null, h('summary', { text: `Wrong answers (${wrong.reduce((t, g) => t + g.count, 0)})` }),
              h('ul', { class: 'groups' }, wrong.map((g) => groupRow(q, g, { onlyRight: true })))) : null);
        }))) : null));
    window.scrollTo(0, scrollY);
  }

  // ----- past lessons tab -----
  async function buildHistoryTab() {
    const rows = await api('GET', `/api/classes/${S.classId}/lessons`);
    els.tabPanel.replaceChildren(h('div', { class: 'narrow-page wide' },
      h('h2', { text: 'Past lessons' }),
      h('p', { class: 'muted', text: 'Each record has every pupil’s answers with stars and comments. Pupils download their own notes from their iPad.' }),
      rows.length ? h('ul', { class: 'history' }, rows.map((l) => h('li', null,
        h('div', null, h('strong', { text: l.title || fmtDate(l.startedAt) }),
          h('div', { class: 'muted small-print', text: `${l.title ? fmtDate(l.startedAt) + '. ' : ''}${l.questions} questions, ${l.answers} answers, ${l.stars} stars${l.endedAt ? '' : '. Still running'}` })),
        h('a', { class: 'btn quiet small', href: `/api/lessons/${l.id}/record.pdf`, download: '', text: 'Download class record' })))) :
        h('p', { class: 'muted', text: 'No lessons yet.' })));
  }

  // ----- present (board in this window) -----
  function present() {
    const p = document.getElementById('present');
    document.getElementById('presentFrame').src = '/board?class=' + encodeURIComponent(S.classId);
    p.hidden = false;
    if (p.requestFullscreen) p.requestFullscreen().catch(() => {});
  }
  function closePresent() {
    const p = document.getElementById('present');
    if (p.hidden) return;
    p.hidden = true;
    document.getElementById('presentFrame').src = 'about:blank';
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }
  document.getElementById('presentClose').addEventListener('click', closePresent);
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) closePresent(); });

  route();
})();

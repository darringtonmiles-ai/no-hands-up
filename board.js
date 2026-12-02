(function () {
  const stage = document.getElementById('stage');
  const joinLine = document.getElementById('joinLine');
  const classId = new URLSearchParams(location.search).get('class');
  const LETTERS = 'ABCDEF';
  const host = location.host;
  let snap = null;
  let lbKey = null;

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  }
  const media = (f) => '/media/' + encodeURIComponent(f);
  const sinceFor = (range) => {
    if (range === 'all') return 0;
    if (range === 'today') { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
    return Date.now() - Number(range) * 86400e3;
  };
  const RANGE_LABEL = { today: 'Today', 7: 'Last 7 days', 30: 'Last 30 days', all: 'All time' };

  const socket = io({ auth: { role: 'teacher' } });
  let appVersion = null;
  socket.on('version', (v) => { if (appVersion && v !== appVersion) location.reload(); appVersion = v; });
  socket.on('connect', () => socket.emit('watch', classId, (r) => {
    if (r.error) { stage.replaceChildren(h('p', { class: 'board-msg', text: 'This class could not be found.' })); return; }
    snap = r.snapshot; render();
  }));
  socket.on('snapshot', (s) => { if (s && s.class.id === classId) { snap = s; snap._rx = Date.now(); render(); } });
  socket.on('auth-required', () => stage.replaceChildren(h('p', { class: 'board-msg', text: 'Sign in on the teacher page first, then reopen the board.' })));

  function render() {
    const b = snap.board;
    const view = b.view;
    joinLine.textContent = view === 'join' ? '' : `Join at ${host} with code ${snap.class.code}`;
    document.body.dataset.view = view;
    if (view !== 'leaderboard') lbKey = null;
    if (view === 'join') return renderJoin();
    if (view === 'question') return renderQuestion();
    if (view === 'results') return renderResults();
    if (view === 'spotlight') return renderSpotlight();
    if (view === 'leaderboard') return renderLeaderboard();
    stage.replaceChildren();
  }

  function renderJoin() {
    stage.replaceChildren(h('div', { class: 'join' },
      h('p', { class: 'join-lead', text: 'Join the class' }),
      h('p', { class: 'join-url', text: host }),
      h('p', { class: 'join-code', text: snap.class.code }),
      h('p', { class: 'join-class muted', text: snap.class.name })));
  }

  function renderQuestion() {
    const q = snap.question;
    if (!q) return renderJoin();
    const answered = new Set(snap.answers.map((a) => a.studentId)).size;
    stage.replaceChildren(h('div', { class: 'bq' },
      q.text ? h('p', { class: 'bq-text', text: q.text }) : h('p', { class: 'bq-text quiet', text: 'Answer on your iPad' }),
      q.image ? h('img', { class: 'bq-img', src: media(q.image), alt: '' }) : null,
      q.mode === 'choice' ? h('ol', { class: 'bq-options' }, q.options.map((o, i) => h('li', null, h('span', { class: 'letter', text: LETTERS[i] }), h('span', { text: o })))) : null,
      q.mode === 'choice' && q.reason ? h('p', { class: 'bq-reason', text: 'Choose an answer, then explain why' }) : null,
      h('p', { class: 'bq-count' }, q.closed ? 'Answers closed' : `${answered} of ${snap.students.length} answered`,
        q.endsAt && !q.closed ? h('span', { class: 'bq-timer', 'data-ends': q.endsAt }) : null)));
  }

  function renderResults() {
    const q = snap.question;
    if (!q || q.mode !== 'choice') return renderQuestion();
    const total = snap.tally.reduce((a, b) => a + b, 0);
    const max = Math.max(1, ...snap.tally);
    stage.replaceChildren(h('div', { class: 'bq' },
      q.text ? h('p', { class: 'bq-text small', text: q.text }) : null,
      h('div', { class: 'bars' }, q.options.map((o, i) => {
        const right = q.revealed && q.correct === i;
        return h('div', { class: 'bar-row' + (right ? ' right' : '') + (q.revealed && !right ? ' dim' : '') },
          h('span', { class: 'letter', text: LETTERS[i] }),
          h('span', { class: 'bar-label', text: o }),
          h('span', { class: 'bar' }, h('span', { style: `width:${(snap.tally[i] / max) * 100}%` })),
          h('span', { class: 'bar-n', text: total ? Math.round((snap.tally[i] / total) * 100) + '%' : '0%' }));
      })),
      h('p', { class: 'bq-count', text: q.revealed ? `The answer is ${LETTERS[q.correct]}` : `${total} ${total === 1 ? 'answer' : 'answers'}` })));
  }

  function renderSpotlight() {
    const list = snap.spotlight;
    if (!list.length) return renderQuestion();
    const q = snap.question;
    const n = list.length;
    stage.replaceChildren(h('div', { class: 'spot' },
      q && q.text ? h('p', { class: 'spot-q', text: q.text }) : null,
      h('div', { class: 'spot-grid n' + Math.min(n, 6) }, list.map((a, i) => h('figure', { class: 'spot-card' + (a.choice != null ? ' has-choice' : '') },
        a.choice != null && q && q.options ? h('p', { class: 'spot-choice' }, h('span', { class: 'letter', text: LETTERS[a.choice] }), h('span', { text: q.options[a.choice] || '' })) : null,
        a.drawing ? h('img', { src: media(a.drawing) + '?v=' + a.submittedAt, alt: 'Handwritten answer' }) : null,
        a.text ? h('blockquote', { class: 'spot-text' + (a.text.length > 220 ? ' long' : ''), text: a.text }) : null,
        h('figcaption', null, snap.board.showNames
          ? h('span', { class: 'hl', text: a.name })
          : h('span', { class: 'muted', text: n > 1 ? `Answer ${i + 1}` : '' })))))));
  }

  function renderLeaderboard() {
    const range = snap.board.range || 'today';
    const key = range + ':' + (snap.board.since || '');
    if (key === lbKey) return;
    lbKey = key;
    socket.emit('leaderboard', snap.board.since != null ? snap.board.since : sinceFor(range), (r) => {
      const rows = (r.rows || []).filter((x) => x.stars > 0).slice(0, 10);
      const max = Math.max(1, ...rows.map((x) => x.stars));
      stage.replaceChildren(h('div', { class: 'lb-board' },
        h('h1', null, 'Most highlighted', h('span', { class: 'lb-range', text: RANGE_LABEL[range] })),
        rows.length ? h('ol', null, rows.map((x, i) => h('li', null,
          h('span', { class: 'lb-rank', text: String(rows.findIndex((y) => y.stars === x.stars) + 1) }),
          h('span', { class: 'lb-name', text: x.name }),
          h('span', { class: 'lb-bar' }, h('span', { style: `width:${(x.stars / max) * 100}%` })),
          h('span', { class: 'lb-stars', text: String(x.stars) }))))
          : h('p', { class: 'muted board-msg', text: 'No highlighted answers yet in this period.' })));
    });
  }
  // countdown
  setInterval(() => {
    const off = snap && snap.serverNow ? snap.serverNow - (snap._rx || Date.now()) : 0;
    for (const el of document.querySelectorAll('.bq-timer')) {
      const left = Number(el.dataset.ends) - (Date.now() + off);
      const secs = Math.max(0, Math.ceil(left / 1000));
      el.textContent = left > 0 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : "Time's up";
    }
  }, 250);
  // keep the leaderboard fresh while it is up
  setInterval(() => { if (snap && snap.board.view === 'leaderboard') { lbKey = null; renderLeaderboard(); } }, 15000);
})();

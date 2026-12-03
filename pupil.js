(function () {
  const $ = (id) => document.getElementById(id);
  const LETTERS = 'ABCDEF';
  let socket = null;
  let state = null;
  let qid = null;          // question currently rendered
  let pad = null;
  let tab = 'type';
  let sentOnce = false;
  let lastStarred = false;
  let lastFeedback = '';
  let saveTimer = null;
  let picked = null;
  let dirty = false;       // pupil has changed their answer since last sending it       // option chosen on a "multiple choice + reason" question, not yet sent
  // How the pupil writes for a question: 'text', 'draw', 'either', or null (plain multiple choice).
  const writeMode = (q) => (q.mode === 'choice' ? (q.reason ? 'either' : null) : q.mode);

  // ---------- screens ----------
  // The lesson screen that should show (join / waiting / question / classScreen), and the pupil's tab.
  let lessonScreen = 'join';
  let ptab = 'lesson';
  function show(id) {
    lessonScreen = id;
    applyTab();
  }
  function applyTab() {
    const joined = lessonScreen !== 'join';
    $('pupilTabs').hidden = !joined;
    const tab = joined ? ptab : 'lesson';
    for (const s of ['join', 'waiting', 'question', 'classScreen']) $(s).hidden = tab !== 'lesson' || s !== lessonScreen;
    $('feedbackTab').hidden = tab !== 'feedback';
    $('docsTab').hidden = tab !== 'docs';
    for (const b of $('pupilTabs').querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  }
  function setPupilTab(t) {
    if (t === ptab) { if (t === 'feedback') { fbOpen = null; loadFeedback(); } return; }
    ptab = t;
    applyTab();
    window.scrollTo(0, 0);
    if (t === 'feedback') loadFeedback();
    if (t === 'docs') loadDocs();
    if (t === 'lesson' && pad) requestAnimationFrame(() => pad.resize());
  }
  function toast(text, kind) {
    const t = document.createElement('div');
    t.className = 'toast' + (kind ? ' ' + kind : '');
    t.setAttribute('role', 'status');
    t.textContent = text;
    document.body.append(t);
    setTimeout(() => t.remove(), 3500);
  }
  const fmtDate = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  // ---------- join ----------
  async function start() {
    const params = new URLSearchParams(location.search);
    if (params.get('code')) $('code').value = params.get('code').toUpperCase().slice(0, 5);
    const me = await fetch('/api/me').then((r) => r.json()).catch(() => ({}));
    if (me.joined) connect(); else showJoin();
  }

  // Join flow: code -> tap your name -> PIN (choose one the first time)
  const J = { code: '', pupils: [], pick: null };
  const post = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again');
    return j;
  };
  function joinStep(step) {
    $('codeStep').hidden = step !== 'code';
    $('nameStep').hidden = step !== 'name';
    $('pinStep').hidden = step !== 'pin';
    for (const id of ['codeError', 'nameError', 'pinError']) $(id).textContent = '';
  }
  function showJoin(message) {
    if (socket) { socket.disconnect(); socket = null; }
    $('who').hidden = true; $('handBtn').hidden = true; $('pensDown').hidden = true;
    show('join');
    joinStep('code');
    $('codeError').textContent = message || '';
    $('code').focus();
  }
  $('code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
  $('codeStep').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const j = await post('/api/class-lookup', { code: $('code').value });
      J.code = $('code').value; J.pupils = j.pupils;
      showNames(j.className);
    } catch (x) { $('codeError').textContent = x.message.includes('fetch') ? 'No connection. Check the Wi-Fi and try again' : x.message; }
  });
  function showNames(className) {
    joinStep('name');
    $('nameTitle').textContent = J.pupils.length ? `${className}: tap your name` : `${className}: type your name`;
    const ul = $('nameList');
    ul.textContent = '';
    for (const p of J.pupils) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'name-btn'; b.textContent = p.name;
      b.onclick = () => showPin({ studentId: p.id, name: p.name, hasPin: p.hasPin });
      const li = document.createElement('li'); li.append(b); ul.append(li);
    }
    ul.hidden = !J.pupils.length;
    $('newNameForm').hidden = !!J.pupils.length;
    $('notListed').hidden = !J.pupils.length;
    if (!J.pupils.length) $('newName').focus();
  }
  $('notListed').addEventListener('click', () => { $('newNameForm').hidden = false; $('notListed').hidden = true; $('newName').focus(); });
  $('backToCode').addEventListener('click', () => { joinStep('code'); $('code').focus(); });
  $('newNameForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('newName').value.trim();
    if (name.length < 2) { $('nameError').textContent = 'Type your name (at least 2 letters)'; return; }
    const existing = J.pupils.find((p) => p.name.toLowerCase().replace(/\s+/g, ' ') === name.toLowerCase().replace(/\s+/g, ' '));
    showPin(existing ? { studentId: existing.id, name: existing.name, hasPin: existing.hasPin } : { name, hasPin: false });
  });
  function showPin(pick) {
    J.pick = pick;
    joinStep('pin');
    const first = pick.name.split(' ')[0];
    $('pinTitle').textContent = pick.hasPin ? `Hi ${first}, enter your PIN` : `Hi ${first}, choose a PIN`;
    $('pinHelp').textContent = pick.hasPin ? '' : 'Pick 4 numbers you will remember. Your name only opens with this PIN, so nobody else can answer as you.';
    $('pinHelp').hidden = !!pick.hasPin;
    $('pinLabel').textContent = pick.hasPin ? 'Your 4-digit PIN' : 'New 4-digit PIN';
    $('pin2Field').hidden = !!pick.hasPin;
    $('pin').value = ''; $('pin2').value = '';
    $('pin').focus();
  }
  for (const id of ['pin', 'pin2']) $(id).addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });
  $('backToNames').addEventListener('click', () => joinStep('name'));
  $('pinStep').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = $('pin').value;
    if (!/^\d{4}$/.test(pin)) { $('pinError').textContent = 'Your PIN is 4 numbers'; return; }
    if (!J.pick.hasPin && pin !== $('pin2').value) { $('pinError').textContent = 'The two PINs are different. Type them again'; $('pin2').value = ''; $('pin2').focus(); return; }
    $('pinBtn').disabled = true;
    try {
      const body = { code: J.code, pin };
      if (J.pick.studentId) body.studentId = J.pick.studentId; else body.name = J.pick.name;
      await post('/api/join', body);
      connect();
    } catch (x) {
      $('pinError').textContent = x.message.includes('fetch') ? 'No connection. Check the Wi-Fi and try again' : x.message;
      $('pin').value = ''; $('pin').focus();
    } finally { $('pinBtn').disabled = false; }
  });
  // No "join as someone else" button: pupils stay signed in on their iPad. The teacher can sign a pupil out.

  // Reload when the app has been updated (the server sends a new version after a restart).
  let appVersion = null;
  const watchVersion = (sock) => sock.on('version', (v) => { if (appVersion && v !== appVersion) location.reload(); appVersion = v; });

  // ---------- live connection ----------
  function connect() {
    if (socket) socket.disconnect();
    socket = io({ auth: { role: 'pupil' } });
    watchVersion(socket);
    socket.on('state', render);
    socket.on('auth-required', () => showJoin());
    socket.on('removed', () => showJoin('Your teacher removed you from this class.'));
    socket.on('signedOut', () => showJoin('Your teacher has signed you out. Join again with the code.'));
    socket.on('lessonEnded', () => toast('The lesson has finished. Your notes are ready'));
    socket.on('feedback', () => { refreshBadge(true); if (ptab === 'feedback' && !fbOpen) loadFeedback(); });
    refreshBadge(false);
    socket.on('disconnect', () => { $('sendStatus').textContent = 'Reconnecting…'; });
    socket.on('connect', () => { if (state) $('sendStatus').textContent = ''; });
  }

  function render(s) {
    state = s;
    if (s.serverNow) clockOffset = s.serverNow - Date.now();
    $('who').hidden = false;
    $('who').textContent = `${s.student.name}, ${s.class.name}`;

    // Pens down
    $('pensDown').hidden = !s.locked;
    if (s.locked && document.activeElement) document.activeElement.blur();

    // Private help hand
    $('handBtn').hidden = !s.helpHand;
    $('handBtn').setAttribute('aria-pressed', String(!!s.handUp));
    $('handLabel').textContent = s.handUp ? 'Hand up. Tap to lower' : "I'm stuck";

    // A new question from the teacher brings the pupil back to the Lesson tab.
    if (s.question && s.question.id !== lastAsked) {
      if (lastAsked !== undefined && ptab !== 'lesson') { ptab = 'lesson'; toast('Your teacher has asked a question'); }
      lastAsked = s.question.id;
    } else if (!s.question && lastAsked === undefined) lastAsked = null;
    if (!s.question) {
      qid = null; pad = null;
      renderWaiting(s);
    } else {
      if (s.question.id !== qid) buildQuestion(s.question, s.myAnswer);
      updateQuestion(s.question, s.myAnswer);
    }

    // Whatever the teacher is showing the class (highlighted answers, leaderboard, results) takes the screen,
    // unless this pupil has tapped "Back to my answer" for it.
    const scr = s.screen;
    if (scr && scr.key !== dismissedKey) {
      renderClassScreen(scr, s);
      show('classScreen');
    } else {
      show(s.question ? 'question' : 'waiting');
    }
  }

  let lastAsked;   // undefined until the first state arrives
  let dismissedKey = null;
  let shownKey = null;
  $('backToAnswer').addEventListener('click', () => {
    dismissedKey = state && state.screen ? state.screen.key : null;
    render(state);
  });

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function renderClassScreen(scr, s) {
    const body = $('csBody');
    const isNew = scr.key !== shownKey;
    shownKey = scr.key;
    body.textContent = '';
    const canAnswer = s.question && !s.question.closed && !s.locked;
    $('backToAnswer').hidden = !canAnswer;
    const types = scr.sections.map((x) => x.type);
    $('csTitle').textContent = types[0] === 'results' ? 'Results'
      : types[0] === 'highlights' ? (scr.sections[0].answers.length === 1 ? 'Highlighted answer' : 'Highlighted answers') : 'Leaderboard';
    const qText = (scr.sections.find((x) => x.questionText) || {}).questionText || '';
    $('csSub').textContent = qText;
    $('csSub').hidden = !qText;

    for (const sec of scr.sections) {
      const wrap = el('section', 'cs-section cs-' + sec.type);
      if (sec !== scr.sections[0]) {
        wrap.append(el('h2', 'cs-section-title', sec.type === 'leaderboard' ? 'Leaderboard'
          : sec.type === 'highlights' ? (sec.answers.length === 1 ? 'Highlighted answer' : 'Highlighted answers') : 'Results'));
      }
      if (sec.type === 'highlights') wrap.append(highlightsView(sec));
      if (sec.type === 'results') wrap.append(resultsView(sec));
      if (sec.type === 'leaderboard') wrap.append(leaderboardView(sec));
      body.append(wrap);
      if (sec.type === 'highlights' && isNew && sec.answers.some((a) => a.mine)) toast('Your answer is being shown to the class', 'star');
    }
  }

  function highlightsView(sec) {
    const grid = el('div', 'cs-grid n' + Math.min(sec.answers.length, 4));
    sec.answers.forEach((a, i) => {
      const card = el('figure', 'cs-card' + (a.mine ? ' mine' : ''));
      if (a.choice != null) {
        const c = el('p', 'cs-choice');
        c.append(el('span', 'letter', LETTERS[a.choice]), el('span', null, a.choiceText || ''));
        card.append(c);
      }
      if (a.text) card.append(el('blockquote', 'cs-text', a.text));
      if (a.drawing) {
        const img = el('img', 'cs-img');
        img.src = '/media/' + encodeURIComponent(a.drawing);
        img.alt = 'Handwritten answer';
        card.append(img);
      }
      const cap = el('figcaption');
      if (a.mine) cap.append(el('span', 'hl', 'Your answer'));
      else cap.textContent = a.name || (sec.answers.length > 1 ? `Answer ${i + 1}` : '');
      card.append(cap);
      grid.append(card);
    });
    return grid;
  }

  function leaderboardView(sec) {
    const frag = el('div', 'cs-lb');
    const cols = el('div', 'lb-cols' + (sec.year ? ' three' : ''));
    const columns = [['This lesson', sec.lesson], ['All time', sec.all]];
    if (sec.year) columns.push([`${sec.year.name} year group, all time`, sec.year.rows]);
    for (const [title, rows] of columns) {
      const col = el('section', 'lb-col');
      col.append(el('h3', null, title));
      if (!rows.length) col.append(el('p', 'muted', 'No stars yet.'));
      else {
        const max = Math.max(...rows.map((r) => r.stars));
        const ol = el('ol', 'lb-list');
        rows.forEach((r) => {
          const li = el('li', r.me ? 'me' : null);
          const rank = rows.findIndex((x) => x.stars === r.stars) + 1;
          const nm = el('span', 'lb-name', r.me ? `${r.name} (you)` : r.name);
          if (r.className) nm.append(el('span', 'lb-class', ' ' + r.className));
          li.append(el('span', 'lb-rank', String(rank)), nm);
          const bar = el('span', 'lb-bar'); const fill = el('span'); fill.style.width = (r.stars / max) * 100 + '%'; bar.append(fill);
          li.append(bar, el('span', 'lb-stars', String(r.stars)));
          ol.append(li);
        });
        col.append(ol);
      }
      cols.append(col);
    }
    frag.append(cols);
    frag.append(el('p', 'lb-me', `You have ${sec.me.lesson} ${sec.me.lesson === 1 ? 'star' : 'stars'} this lesson and ${sec.me.all} in total.`));
    return frag;
  }

  function resultsView(sec) {
    const frag = el('div');
    const total = sec.tally.reduce((a, b) => a + b, 0);
    const max = Math.max(1, ...sec.tally);
    const bars = el('div', 'cs-bars');
    sec.options.forEach((o, i) => {
      const right = sec.revealed && sec.correct === i;
      const row = el('div', 'cs-bar-row' + (right ? ' right' : '') + (sec.revealed && !right ? ' dim' : ''));
      row.append(el('span', 'letter', LETTERS[i]), el('span', 'cs-bar-label', (o || '') + (sec.myChoice === i ? (o ? ' (your answer)' : 'Your answer') : '')));
      const bar = el('span', 'cs-bar'); const fill = el('span'); fill.style.width = (sec.tally[i] / max) * 100 + '%'; bar.append(fill);
      row.append(bar, el('span', 'cs-bar-n', total ? Math.round((sec.tally[i] / total) * 100) + '%' : '0%'));
      bars.append(row);
    });
    frag.append(bars);
    if (sec.revealed && sec.myChoice != null) {
      frag.append(el('p', 'lb-me', sec.myChoice === sec.correct ? 'You got it right.' : `The answer was ${LETTERS[sec.correct]}.`));
    }
    return frag;
  }

  // ---------- timer ----------
  // The server sends its clock with every update, so the countdown is right even if the iPad's clock is off.
  let clockOffset = 0;
  let autoSentFor = null;
  setInterval(tickTimer, 250);
  function tickTimer() {
    const q = state && state.question;
    const box = $('qTimer');
    if (!q || !q.endsAt) { box.hidden = true; return; }
    const left = q.endsAt - (Date.now() + clockOffset);
    box.hidden = false;
    const secs = Math.max(0, Math.ceil(left / 1000));
    $('qTimerText').textContent = left <= 0 ? "Time's up" : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    box.classList.toggle('urgent', left > 0 && left <= 10000);
    box.classList.toggle('done', left <= 0);
    // Send unsent work just before time runs out.
    if (left <= 700 && left > -1000 && dirty && !q.closed && autoSentFor !== q.id) {
      autoSentFor = q.id;
      sendAnswer(true);
    }
  }

  $('handBtn').addEventListener('click', () => {
    if (!socket || !state) return;
    socket.emit('hand', !state.handUp, (r) => { if (r && r.error) toast(r.error); });
  });

  // ---------- waiting / lesson ended ----------
  function renderWaiting(s) {
    const ended = s.lesson && s.lesson.ended;
    $('waitTitle').textContent = ended ? 'Lesson finished' : `You're in, ${s.student.name.split(' ')[0]}`;
    $('waiting').classList.toggle('is-ended', !!ended);
    $('waitText').textContent = ended ? '' : 'Your teacher’s question will appear here.';
    $('waitText').hidden = !!ended;
    $('ended').hidden = !ended;
    if (ended) $('notesBtn').href = `/api/me/lessons/${encodeURIComponent(s.lesson.id)}/notes.pdf`;
    const key = (s.lesson ? s.lesson.id + ended : 'none');
    if (key !== pastKey) {
      pastKey = key;
      fetch('/api/me/lessons').then((r) => (r.ok ? r.json() : [])).catch(() => [])
        .then((list) => { $('toDocs').hidden = !list.some((l) => l.endedAt && (!ended || l.id !== s.lesson.id)); });
    }
  }
  let pastKey = null;
  $('toDocs').addEventListener('click', () => setPupilTab('docs'));
  $('pupilTabs').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) setPupilTab(b.dataset.tab); });

  // ---------- question ----------
  function draftKey(id) { return 'hu:draft:' + id; }
  function loadDraft(id) { try { return JSON.parse(localStorage.getItem(draftKey(id)) || 'null'); } catch { return null; } }
  function saveDraft() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!qid) return;
      try {
        localStorage.setItem(draftKey(qid), JSON.stringify({ text: $('answerText').value, strokes: pad ? pad.getStrokes() : [] }));
      } catch {}
    }, 400);
  }

  function buildQuestion(q, mine) {
    qid = q.id;
    sentOnce = !!mine;
    dirty = false;
    lastStarred = !!(mine && mine.starred);
    lastFeedback = (mine && mine.feedback) || '';

    const qt = $('qText');
    qt.textContent = q.text || 'Answer the question on the board';
    qt.classList.toggle('board', !q.text);

    const wm = writeMode(q);
    picked = mine && mine.choice != null ? mine.choice : null;
    $('qImage').hidden = !q.image || wm === 'draw';
    if (q.image) $('qImage').src = '/media/' + encodeURIComponent(q.image);

    $('typeArea').hidden = $('drawArea').hidden = $('choiceArea').hidden = true;
    $('modeTabs').hidden = wm !== 'either';
    $('reasonPrompt').hidden = !(q.mode === 'choice' && q.reason);
    $('answerText').value = '';
    pad = null;
    $('drawArea').textContent = '';

    const draft = loadDraft(q.id);

    if (q.mode === 'choice') {
      $('choiceArea').hidden = false;
      $('choiceArea').textContent = '';
      // Letters only (options are on the teacher's slide): big A / B / C / D buttons.
      $('choiceArea').classList.toggle('letters', q.options.every((o) => !o));
      q.options.forEach((opt, i) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'choice'; b.dataset.i = i;
        const l = document.createElement('span'); l.className = 'letter'; l.textContent = LETTERS[i];
        const t = document.createElement('span'); t.className = 'opt-text'; t.textContent = opt;
        if (!opt) b.setAttribute('aria-label', 'Option ' + LETTERS[i]);
        const m = document.createElement('span'); m.className = 'mark';
        b.append(l, t, m);
        b.onclick = () => (q.reason ? pickChoice(i) : sendChoice(i));
        $('choiceArea').append(b);
      });
    }
    if (!wm) { $('sendBtn').hidden = true; return; }
    $('sendBtn').hidden = false;

    if (wm !== 'draw') {
      $('answerText').value = (draft && draft.text) || (mine && mine.text) || '';
    }
    if (wm !== 'text') {
      pad = new DrawPad($('drawArea'), { onChange: () => { saveDraft(); markChanged(); } });
      pad.setBackground(q.image ? '/media/' + encodeURIComponent(q.image) : null).then(() => {
        if (draft && draft.strokes && draft.strokes.length) pad.setStrokes(draft.strokes);
        else if (mine && mine.drawing) pad.setBase('/media/' + encodeURIComponent(mine.drawing));
      });
    }
    tab = wm === 'draw' ? 'draw' : wm === 'text' ? 'type'
      : ((q.image && q.mode !== 'choice') || (mine && mine.drawing && !mine.text)) ? 'draw' : 'type';
    setTab(tab);
  }

  function setTab(t) {
    tab = t;
    const q = state && state.question;
    $('typeArea').hidden = t !== 'type';
    $('drawArea').hidden = t !== 'draw';
    if (q && q.image && q.mode === 'either') $('qImage').hidden = t === 'draw';
    for (const b of $('modeTabs').querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.mode === t));
    if (t === 'draw' && pad) requestAnimationFrame(() => pad.resize());
  }
  $('modeTabs').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    setTab(b.dataset.mode);
    bringIntoView(b.dataset.mode === 'draw' ? $('drawArea') : $('typeArea'));
  });
  // Scroll the writing area into view (on an iPad it can start below the screen when there are options above it).
  function bringIntoView(el) {
    requestAnimationFrame(() => {
      const r = el.getBoundingClientRect();
      const sendBar = document.querySelector('.send-row');
      const bottomLimit = window.innerHeight - (sendBar ? sendBar.offsetHeight : 0) - 8;
      if (r.top < 70 || r.bottom > bottomLimit) {
        const target = window.scrollY + r.top - Math.max(70, (bottomLimit - r.height) / 2);
        window.scrollTo({ top: Math.max(0, target), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
    });
  }
  $('answerText').addEventListener('input', () => { saveDraft(); markChanged(); });

  function markChanged() {
    dirty = true;
    if (sentOnce && state && state.question && !state.question.closed) {
      $('sendStatus').textContent = 'You have changed your answer. Send it again to update it.';
      $('sendBtn').textContent = 'Update answer';
    }
  }

  function updateQuestion(q, mine) {
    const closed = q.closed || state.locked;
    $('answerText').readOnly = !!q.closed;
    $('drawArea').style.pointerEvents = q.closed ? 'none' : '';
    $('sendBtn').disabled = !!closed;
    $('sendBtn').textContent = mine ? 'Update answer' : 'Send answer';

    // feedback (private to this pupil)
    const fb = (mine && mine.feedback) || '';
    $('feedback').hidden = !fb;
    $('feedbackText').textContent = fb;
    if (fb && fb !== lastFeedback) toast('Your teacher left you a comment');
    lastFeedback = fb;

    if (mine && mine.starred && !lastStarred) toast('Your teacher highlighted your answer', 'star');
    lastStarred = !!(mine && mine.starred);

    const status = $('sendStatus');
    status.textContent = '';
    if (q.mode === 'choice') {
      for (const b of $('choiceArea').querySelectorAll('.choice')) {
        const i = Number(b.dataset.i);
        b.setAttribute('aria-pressed', String(q.reason ? picked === i : !!(mine && mine.choice === i)));
        b.disabled = !!closed;
        b.classList.toggle('correct', q.revealed && q.correct === i);
        b.querySelector('.mark').textContent = q.revealed && q.correct === i ? 'Correct answer' : '';
      }
      if (q.revealed && mine) status.textContent = mine.choice === q.correct ? 'You got it right.' : `The answer was ${LETTERS[q.correct]}.`;
      else if (q.closed) status.textContent = 'Answers are closed.';
      else if (q.reason && mine && mine.starred) {
        const s = document.createElement('span'); s.className = 'hl'; s.textContent = 'Your teacher highlighted this answer';
        status.append(s);
      }
      else if (mine) status.textContent = q.reason ? 'Sent. You can change your answer or reason until answers close.' : 'Sent. You can change your choice until answers close.';
      else status.textContent = q.reason ? 'Tap an answer, then explain why and send it.' : 'Tap an answer to send it.';
      return;
    }
    if (mine && mine.starred) {
      const s = document.createElement('span'); s.className = 'hl'; s.textContent = 'Your teacher highlighted this answer';
      status.append(s);
    } else if (q.closed) status.textContent = mine ? 'Answers are closed. Your answer was sent.' : 'Answers are closed.';
    else if (mine) status.textContent = 'Sent. You can change it until your teacher closes answers.';
  }

  function pickChoice(i) {
    picked = i;
    for (const b of $('choiceArea').querySelectorAll('.choice')) b.setAttribute('aria-pressed', String(Number(b.dataset.i) === i));
    markChanged();
    bringIntoView(tab === 'draw' ? $('drawArea') : $('typeArea'));
    if (tab === 'type') $('answerText').focus({ preventScroll: true });
  }

  function sendChoice(i) {
    if (!socket || !state || !state.question) return;
    socket.emit('answer', { questionId: state.question.id, choice: i }, (r) => {
      if (r && r.error) toast(r.error);
    });
  }

  $('sendBtn').addEventListener('click', () => sendAnswer(false));
  // auto = sent by the timer just before time runs out (no "empty answer" messages).
  function sendAnswer(auto) {
    const q = state && state.question;
    if (!q || !socket) return;
    const payload = { questionId: q.id };
    if (q.mode === 'choice') {
      if (picked == null) { if (!auto) toast('Tap an answer first'); return; }
      payload.choice = picked;
    }
    if (q.mode !== 'draw') payload.text = $('answerText').value;
    if (pad && q.mode !== 'text') {
      if (!pad.isEmpty()) payload.drawing = pad.toDataURL();
      else if (state.myAnswer && state.myAnswer.drawing) payload.clearDrawing = true;
    }
    if (!payload.drawing && !(payload.text || '').trim()) {
      if (auto) return;
      toast(q.mode === 'draw' ? 'Write your answer first' : q.mode === 'choice' ? 'Now explain why you chose it' : 'Your answer is empty');
      return;
    }
    const btn = $('sendBtn');
    btn.disabled = true;
    btn.textContent = 'Sending…';
    socket.timeout(15000).emit('answer', payload, (err, r) => {
      btn.disabled = false;
      if (err) { btn.textContent = 'Send answer'; toast('Not sent. Check the Wi-Fi and try again'); return; }
      if (r && r.error) { btn.textContent = 'Send answer'; toast(r.error); return; }
      sentOnce = true;
      dirty = false;
      $('sendStatus').textContent = auto ? `Time's up. Your answer was sent automatically.`
        : `Sent at ${fmtTime(Date.now())}. You can change it until your teacher closes answers.`;
      btn.textContent = 'Update answer';
    });
  }


  // ---------- homework feedback (Feedback tab) ----------
  // Part 1: scores and the questions to redo. Each new answer is saved as soon as it is tapped,
  // so a pupil can stop and carry on later. Part 2 only arrives from the server after "Done".
  let fbOpen = null;      // id of the feedback being viewed, or null for the list
  const getJson = async (url) => {
    const r = await fetch(url);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Could not load this. Check the Wi-Fi and try again');
    return j;
  };
  const scoreCards = (scores, extra) => {
    const wrap = el('div', 'fb-scores');
    for (const sc of scores) {
      const c = el('div', 'fb-score');
      const n = el('div', 'n', String(sc.score));
      n.append(el('small', null, ` / ${sc.total}`));
      c.append(el('div', 't', sc.title), n, el('div', 'r', extra ? 'first attempt' : `${sc.total - sc.score} to redo`));
      wrap.append(c);
    }
    if (extra) wrap.append(extra);
    return wrap;
  };

  async function refreshBadge(announce) {
    const list = await getJson('/api/me/feedback').catch(() => null);
    if (!list) return;
    const todo = list.filter((f) => !f.done).length;
    $('fbBadge').hidden = !todo;
    $('fbBadge').textContent = String(todo);
    if (announce && todo) toast('You have homework feedback to look at', 'star');
  }

  async function loadFeedback() {
    if (fbOpen) return openFeedback(fbOpen);
    const box = $('feedbackTab');
    let list;
    try { list = await getJson('/api/me/feedback'); } catch (x) { box.replaceChildren(el('p', 'error', x.message)); return; }
    const head = el('div', 'fb-head');
    head.append(el('h1', null, 'Homework feedback'));
    box.replaceChildren(head);
    if (!list.length) { box.append(el('p', 'muted', 'Nothing here yet. When your teacher marks your homework, your feedback appears here.')); return; }
    const ul = el('ul', 'fb-list');
    for (const f of list) {
      const li = el('li');
      const info = el('div');
      info.append(el('strong', null, f.title));
      const status = f.done ? `Finished. ${f.retryRight} of ${f.total} right on your second try`
        : f.answered ? `In progress: ${f.answered} of ${f.total} questions redone`
        : `${f.total} ${f.total === 1 ? 'question' : 'questions'} to redo`;
      info.append(el('div', 'meta', `${f.scores.map((s) => `${s.title} ${s.score}/${s.total}`).join(' · ')}`), el('div', 'meta', status));
      const b = el('button', 'btn' + (f.done ? ' quiet' : ''), f.done ? 'Read feedback' : f.answered ? 'Carry on' : 'Start');
      b.type = 'button';
      b.onclick = () => { fbOpen = f.id; openFeedback(f.id); window.scrollTo(0, 0); };
      li.append(info, b);
      ul.append(li);
    }
    box.append(ul);
  }

  async function openFeedback(id) {
    const box = $('feedbackTab');
    let f;
    try { f = await getJson('/api/me/feedback/' + encodeURIComponent(id)); }
    catch (x) { fbOpen = null; box.replaceChildren(el('p', 'error', x.message)); return; }
    if (f.done) return renderFbPart2(f);
    renderFbPart1(f);
  }

  function backToList() {
    const b = el('button', 'linkish fb-back', '‹ All feedback');
    b.type = 'button';
    b.onclick = () => { fbOpen = null; loadFeedback(); window.scrollTo(0, 0); };
    return b;
  }

  function renderFbPart1(f) {
    const box = $('feedbackTab');
    const retry = Object.fromEntries(f.redo.filter((r) => r.retry).map((r) => [r.q, r.retry]));
    const total = f.redo.length;
    const head = el('div', 'fb-head');
    head.append(backToList(), el('h1', null, f.title));
    const lead = el('p', 'fb-lead');
    lead.append('Have another go at the ', el('b', null, `${total} ${total === 1 ? 'question' : 'questions'}`),
      ' you got wrong. Read each question again and tap a new answer. When you have done them all, press ', el('b', null, 'Done'),
      ' to see the correct answers and your feedback. Your answers are saved as you go.');
    box.replaceChildren(head, scoreCards(f.scores), lead);

    const count = el('span', 'left');
    const done = el('button', 'btn big', 'Done'); done.type = 'button';
    const update = () => {
      const n = Object.keys(retry).length;
      count.textContent = n === total ? 'All answered' : `${n} of ${total} answered`;
      done.disabled = n < total;
    };
    for (const it of f.redo) {
      const card = el('section', 'fb-card');
      const qh = el('div', 'fb-qhead');
      qh.append(el('h2', null, `Question ${it.n}`), el('span', 'tag', it.paperTitle));
      const img = el('img', 'fb-qimg'); img.src = '/media/' + encodeURIComponent(it.img); img.alt = `Question ${it.n} from the ${it.paperTitle} homework`;
      const ch = el('div', 'fb-choices');
      for (const l of ['A', 'B', 'C', 'D']) {
        const b = el('button', 'fb-choice', l); b.type = 'button';
        b.setAttribute('aria-pressed', String(retry[it.q] === l));
        b.setAttribute('aria-label', `Question ${it.n}: answer ${l}`);
        b.onclick = async () => {
          const before = retry[it.q];
          retry[it.q] = l;
          for (const x of ch.children) x.setAttribute('aria-pressed', String(x === b));
          update();
          try {
            const r = await fetch(`/api/me/feedback/${encodeURIComponent(f.id)}/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: it.q, choice: l }) });
            if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Not saved');
          } catch (x) {
            if (before) retry[it.q] = before; else delete retry[it.q];
            for (const y of ch.children) y.setAttribute('aria-pressed', String(y.textContent === retry[it.q]));
            update();
            toast(x.message.includes('fetch') ? 'Not saved. Check the Wi-Fi and try again' : x.message);
          }
        };
        ch.append(b);
      }
      card.append(qh, img, ch);
      box.append(card);
    }
    const bar = el('div', 'fb-done-bar');
    bar.append(count, done);
    const confirmBox = el('div', 'fb-confirm'); confirmBox.hidden = true;
    const yes = el('button', 'btn', 'Show my feedback'); yes.type = 'button';
    const no = el('button', 'btn quiet', 'Keep working'); no.type = 'button';
    const p = el('p'); p.append(el('b', null, 'Ready? '), 'Once you see the feedback you can’t change your answers.');
    const row = el('div', 'row'); row.append(yes, no);
    confirmBox.append(p, row);
    done.onclick = () => { confirmBox.hidden = false; confirmBox.scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    no.onclick = () => { confirmBox.hidden = true; };
    yes.onclick = async () => {
      yes.disabled = true;
      try {
        const r = await fetch(`/api/me/feedback/${encodeURIComponent(f.id)}/done`, { method: 'POST' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again');
        renderFbPart2(j); window.scrollTo(0, 0); refreshBadge(false);
      } catch (x) { yes.disabled = false; toast(x.message.includes('fetch') ? 'No connection. Check the Wi-Fi and try again' : x.message); }
    };
    box.append(confirmBox, bar);
    update();
  }

  function renderFbPart2(f) {
    const box = $('feedbackTab');
    const head = el('div', 'fb-head');
    head.append(backToList(), el('h1', null, f.title));
    const retryCard = el('div', 'fb-score');
    const n = el('div', 'n', String(f.retryRight)); n.append(el('small', null, ` / ${f.total}`));
    retryCard.append(el('div', 't', 'Your retries'), n, el('div', 'r', 'right second time'));
    box.replaceChildren(head, scoreCards(f.scores, retryCard),
      el('p', 'fb-lead', 'For each question you got wrong first time: what you said, why it was incorrect, and why the correct answer is right.'));
    for (const it of f.feedback) {
      const ok = it.retry === it.key;
      const card = el('section', 'fb-card');
      const qh = el('div', 'fb-qhead');
      qh.append(el('h2', null, `Question ${it.n}`), el('span', 'tag', (f.redo.find((r) => r.q === it.q) || {}).paperTitle || ''));
      const pills = el('div', 'fb-pills');
      pills.append(el('span', 'fb-pill first', `First answer: ${it.chose || '–'}`),
        el('span', 'fb-pill ' + (ok ? 'ok' : 'no'), `Retry: ${it.retry || '–'} ${ok ? '✓ right' : '✗ still wrong'}`));
      const det = el('details');
      det.append(el('summary', null, 'Show the question'));
      const img = el('img', 'fb-qimg'); img.src = '/media/' + encodeURIComponent(it.img); img.alt = `Question ${it.n}`; img.loading = 'lazy';
      det.append(img);
      const chose = el('div', 'fb-answer wrong');
      chose.append(el('b', null, `You chose ${it.chose || 'nothing'}:`), ' ' + (it.choseText || ''));
      const said = el('div', 'fb-block');
      const realReason = it.said && !/^[\s\-–.?]*$/.test(it.said);
      said.append(el('div', 'fb-label', 'You said'), el('div', 'fb-quote', realReason ? `“${it.said}”` : 'You didn’t give a reason for this one.'));
      const wrong = el('div', 'fb-block');
      wrong.append(el('div', 'fb-label bad', 'Why this is incorrect'), el('p', null, it.wrong));
      const key = el('div', 'fb-answer');
      key.append(el('b', null, `Correct answer: ${it.key}`), ' ' + (it.keyText || ''));
      const right = el('div', 'fb-block');
      right.append(el('div', 'fb-label good', `Why ${it.key} is correct`), el('p', null, it.right));
      card.append(qh, pills, det, chose, said, wrong, key, right);
      box.append(card);
    }
  }

  // ---------- documents (Documents tab) ----------
  async function loadDocs() {
    const box = $('docsTab');
    const [lessons, fb] = await Promise.all([
      getJson('/api/me/lessons').catch(() => []),
      getJson('/api/me/feedback').catch(() => []),
    ]);
    const head = el('div', 'fb-head');
    head.append(el('h1', null, 'Documents'));
    box.replaceChildren(head);

    const notes = lessons.filter((l) => l.endedAt);
    const s1 = el('section', 'docs-section');
    s1.append(el('h2', null, 'Lesson notes'));
    if (!notes.length) s1.append(el('p', 'muted', 'Your notes from each lesson appear here after your teacher ends the lesson.'));
    else {
      const ul = el('ul', 'docs-list');
      for (const l of notes) {
        const li = el('li');
        const info = el('div');
        info.append(el('strong', null, l.title || fmtDate(l.startedAt)),
          el('div', 'meta', `${l.title ? fmtDate(l.startedAt) + '. ' : ''}You answered ${l.answered} of ${l.questions}` + (l.stars ? `, ${l.stars} highlighted` : '')));
        const a = el('a', 'btn quiet small', 'Download notes (PDF)');
        a.href = `/api/me/lessons/${encodeURIComponent(l.id)}/notes.pdf`;
        a.setAttribute('download', '');
        li.append(info, a);
        ul.append(li);
      }
      s1.append(ul, el('p', 'muted small-print', 'On an iPad, open the PDF and use the share button to save it to Files or send it to Notability.'));
    }
    box.append(s1);

    if (fb.length) {
      const s2 = el('section', 'docs-section');
      s2.append(el('h2', null, 'Homework feedback'));
      const ul = el('ul', 'docs-list');
      for (const f of fb) {
        const li = el('li');
        const info = el('div');
        info.append(el('strong', null, f.title),
          el('div', 'meta', f.done ? `Finished ${fmtDate(f.doneAt)}. ${f.retryRight} of ${f.total} right on your second try` : 'Not finished yet'));
        const b = el('button', 'btn quiet small', f.done ? 'Read feedback' : 'Carry on'); b.type = 'button';
        b.onclick = () => { fbOpen = f.id; setPupilTab('feedback'); };
        li.append(info, b);
        ul.append(li);
      }
      s2.append(ul);
      box.append(s2);
    }
  }

  start();
})();

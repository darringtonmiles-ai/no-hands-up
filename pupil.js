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
    // During a blitz quiz the tabs are hidden, so pupils can't wander off mid-quiz.
    $('pupilTabs').hidden = !joined || lessonScreen === 'quiz';
    const tab = joined && lessonScreen !== 'quiz' ? ptab : 'lesson';
    for (const s of ['join', 'waiting', 'question', 'classScreen', 'quizzes', 'quiz']) $(s).hidden = tab !== 'lesson' || s !== lessonScreen;
    $('homeworkTab').hidden = tab !== 'homework';
    $('feedbackTab').hidden = tab !== 'feedback';
    $('docsTab').hidden = tab !== 'docs';
    for (const b of $('pupilTabs').querySelectorAll('button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
  }
  function setPupilTab(t) {
    if (t === ptab) { if (t === 'feedback') { fbOpen = null; loadFeedback(); } if (t === 'homework') { hwOpen = null; loadHomework(); } return; }
    ptab = t;
    applyTab();
    window.scrollTo(0, 0);
    if (t === 'feedback') loadFeedback();
    if (t === 'homework') loadHomework();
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
    socket.on('homework', () => { refreshHwBadge(true); if (ptab === 'homework') refreshOpenHomework(); });
    refreshHwBadge(false);
    socket.on('quizzes', quizzesChanged);
    loadQuizList();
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
    // A question from the teacher takes over from the quiz screens (a running quiz's clock keeps going).
    if (Q.view && s.question) {
      if (Q.st && Q.st.status === 'running') toast('Your teacher has asked a question. Your quiz clock is still running');
      Q.view = null;
    }
    const scr = s.screen;
    if (Q.view) show(Q.view);
    else if (scr && scr.key !== dismissedKey) {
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
    pasteTries = 0;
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
      pad = new DrawPad($('drawArea'), { onChange: () => { saveDraft(); markChanged(); queueLive('sketch'); } });
      // The question stays in view above the pen tools when the writing area fills the screen.
      const reminder = el('p', 'pad-q', q.text || 'Answer the question on the board');
      $('drawArea').prepend(reminder);
      pad.setBackground(q.image ? '/media/' + encodeURIComponent(q.image) : null).then(() => {
        if (draft && draft.strokes && draft.strokes.length) pad.setStrokes(draft.strokes);
        else if (mine && mine.drawing) pad.setBase('/media/' + encodeURIComponent(mine.drawing));
      });
    }
    tab = wm === 'draw' ? 'draw' : wm === 'text' ? 'type'
      : ((q.image && q.mode !== 'choice') || (mine && mine.drawing && !mine.text)) ? 'draw' : 'type';
    setTab(tab);
    // Handwriting-only questions: go straight to the writing area.
    if (wm === 'draw') setTimeout(() => { if (qid === q.id && !$('question').hidden) bringIntoView($('drawArea')); }, 350);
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
      // The writing area is sized to fill the screen: line its top up with the top of the screen.
      if (el.id === 'drawArea') {
        window.scrollTo({ top: Math.max(0, window.scrollY + r.top - 6), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        return;
      }
      const sendBar = document.querySelector('.send-row');
      const bottomLimit = window.innerHeight - (sendBar ? sendBar.offsetHeight : 0) - 8;
      if (r.top < 70 || r.bottom > bottomLimit) {
        const target = window.scrollY + r.top - Math.max(70, (bottomLimit - r.height) / 2);
        window.scrollTo({ top: Math.max(0, target), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
    });
  }
  $('answerText').addEventListener('input', () => { saveDraft(); markChanged(); queueLive('text'); });

  // Block pasting (and dragging text in) when the teacher has it switched on.
  let pasteTries = 0;
  function blockPaste(e) {
    if (!state || !state.blockPaste) return;
    e.preventDefault();
    pasteTries++;
    queueLive('text');
  }
  $('answerText').addEventListener('paste', blockPaste);
  $('answerText').addEventListener('drop', blockPaste);
  $('answerText').addEventListener('beforeinput', (e) => {
    if (/^insertFrom(Paste|Drop|PasteAsQuotation)$/.test(e.inputType || '')) blockPaste(e);
  });

  // Live view for the teacher: send work in progress (text straight away, handwriting at most every 2 s).
  // The server passes it to the teacher only and never saves it.
  let liveTimer = null, lastSketchAt = 0, sketchChanged = false;
  function queueLive(kind) {
    const q = state && state.question;
    if (!state || !state.liveDrafts || !q || q.closed || !socket) return;
    if (kind === 'sketch') sketchChanged = true;
    if (!liveTimer) liveTimer = setTimeout(sendLive, 500);
  }
  function sendLive() {
    liveTimer = null;
    const q = state && state.question;
    if (!q || q.closed || !socket || !state.liveDrafts) return;
    const msg = { questionId: q.id };
    if (q.mode !== 'draw') msg.text = $('answerText').value;
    if (q.mode === 'choice') msg.choice = picked;
    if (pasteTries) msg.pasteTries = pasteTries;
    if (pad && sketchChanged) {
      const wait = 2000 - (Date.now() - lastSketchAt);
      if (wait > 0) { liveTimer = setTimeout(sendLive, wait); return; }
      msg.sketch = pad.isEmpty() ? null : pad.toThumb();
      lastSketchAt = Date.now();
      sketchChanged = false;
    }
    socket.emit('draft', msg);
  }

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
    queueLive('choice');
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
    if (pasteTries) payload.pasteTries = pasteTries;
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


  // ---------- homework (Homework tab) ----------
  // todo      → answer every question (A–D + a reason), saved as you go, then Submit
  // submitted → wait for the teacher to release feedback
  // redo      → see your mark, redo the questions you got wrong, then Done
  // finished  → your reasons quoted back, why they were wrong, the correct answers and why
  let hwOpen = null;
  let hwStage = null;     // stage of the homework on screen, so a teacher's change only redraws it when the stage changes
  async function refreshOpenHomework() {
    if (!hwOpen) return loadHomework();
    const list = await getJson('/api/me/homework').catch(() => null);
    if (!list) return;
    const h = list.find((x) => x.id === hwOpen);
    if (!h) { hwOpen = null; return loadHomework(); }
    if (h.stage !== hwStage) { toast(h.stage === 'redo' ? 'Your homework feedback is ready' : 'Your homework has been updated', 'star'); openHomework(hwOpen); }
  }
  const postJson = async (url, body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again');
    return j;
  };
  const netMsg = (x) => (/fetch|network/i.test(x.message) ? 'Not saved. Check the Wi-Fi and try again' : x.message);
  const hwStatusText = (h) => h.stage === 'todo' ? (h.answered ? `In progress: ${h.answered} of ${h.total} answered` : `${h.total} questions to answer`)
    : h.stage === 'submitted' ? 'Submitted. Waiting for your teacher to release feedback'
    : h.stage === 'redo' ? `Feedback ready: ${h.mark}/${h.total}. Redo ${h.toRedo} ${h.toRedo === 1 ? 'question' : 'questions'}`
    : `Finished: ${h.mark}/${h.total}` + (h.toRedo ? `, ${h.retryRight} of ${h.toRedo} right on your second try` : '');

  async function refreshHwBadge(announce) {
    const list = await getJson('/api/me/homework').catch(() => null);
    if (!list) return;
    const todo = list.filter((h) => h.stage === 'todo' || h.stage === 'redo').length;
    $('hwBadge').hidden = !todo;
    $('hwBadge').textContent = String(todo);
    if (announce && todo) toast('You have homework to do on the Homework tab', 'star');
  }

  async function loadHomework() {
    if (hwOpen) return openHomework(hwOpen);
    const box = $('homeworkTab');
    let list;
    try { list = await getJson('/api/me/homework'); } catch (x) { box.replaceChildren(el('p', 'error', x.message)); return; }
    const head = el('div', 'fb-head');
    head.append(el('h1', null, 'Homework'));
    box.replaceChildren(head);
    if (!list.length) { box.append(el('p', 'muted', 'No homework here yet. When your teacher sets homework on Hands Up, it appears here.')); return; }
    const ul = el('ul', 'fb-list');
    for (const h of list) {
      const li = el('li');
      const info = el('div');
      info.append(el('strong', null, h.title), el('div', 'meta', hwStatusText(h)));
      const label = { todo: h.answered ? 'Carry on' : 'Start', submitted: 'View', redo: 'See my mark', finished: 'Read feedback' }[h.stage];
      const b = el('button', 'btn' + (h.stage === 'submitted' || h.stage === 'finished' ? ' quiet' : ''), label);
      b.type = 'button';
      b.onclick = () => { hwOpen = h.id; openHomework(h.id); window.scrollTo(0, 0); };
      li.append(info, b);
      ul.append(li);
    }
    box.append(ul);
  }

  async function openHomework(id) {
    const box = $('homeworkTab');
    let h;
    try { h = await getJson('/api/me/homework/' + encodeURIComponent(id)); }
    catch (x) { hwOpen = null; box.replaceChildren(el('p', 'error', x.message)); return; }
    hwStage = h.stage;
    if (h.stage === 'todo') return renderHwAnswer(h);
    if (h.stage === 'submitted') return renderHwSubmitted(h);
    if (h.stage === 'redo') return renderHwRedo(h);
    return renderHwFinished(h);
  }
  function hwHead(h) {
    const head = el('div', 'fb-head');
    const back = el('button', 'linkish fb-back', '‹ All homework'); back.type = 'button';
    back.onclick = () => { hwOpen = null; loadHomework(); window.scrollTo(0, 0); };
    head.append(back, el('h1', null, h.title));
    return head;
  }
  function hwQuestionCard(q) {
    const card = el('section', 'fb-card');
    const qh = el('div', 'fb-qhead'); qh.append(el('h2', null, `Question ${q.n}`));
    const img = el('img', 'fb-qimg'); img.src = '/media/' + encodeURIComponent(q.img); img.alt = `Question ${q.n}`;
    card.append(qh, img);
    return card;
  }

  function renderHwAnswer(h) {
    const box = $('homeworkTab');
    const state = Object.fromEntries(h.questions.map((q) => [q.qid, { choice: q.choice, reason: q.reason || '' }]));
    const total = h.questions.length;
    const lead = el('p', 'fb-lead');
    lead.append('Answer every question: pick ', el('b', null, 'A, B, C or D'), ' and write ', el('b', null, 'why'),
      ' you chose it. Your answers save as you go, so you can stop and come back later. When you have finished, press ', el('b', null, 'Submit'), '.');
    box.replaceChildren(hwHead(h), lead);
    const count = el('span', 'left');
    const submit = el('button', 'btn big', 'Submit'); submit.type = 'button';
    const ok = (s) => s.choice && s.reason.trim().length >= 2;
    const update = () => {
      const n = Object.values(state).filter(ok).length;
      count.textContent = n === total ? 'All answered' : `${n} of ${total} answered with a reason`;
      submit.disabled = n < total;
    };
    for (const q of h.questions) {
      const card = hwQuestionCard(q);
      const saved = el('span', 'hw-saved', '');
      const save = async (body) => {
        saved.textContent = 'Saving…';
        try { await postJson(`/api/me/homework/${encodeURIComponent(h.id)}/answer`, { qid: q.qid, ...body }); saved.textContent = 'Saved'; }
        catch (x) { saved.textContent = 'Not saved'; toast(netMsg(x)); }
      };
      const ch = el('div', 'fb-choices');
      for (const l of ['A', 'B', 'C', 'D']) {
        const b = el('button', 'fb-choice', l); b.type = 'button';
        b.setAttribute('aria-pressed', String(state[q.qid].choice === l));
        b.setAttribute('aria-label', `Question ${q.n}: answer ${l}`);
        b.onclick = () => {
          state[q.qid].choice = l;
          for (const x of ch.children) x.setAttribute('aria-pressed', String(x === b));
          update(); save({ choice: l });
        };
        ch.append(b);
      }
      const lab = el('label', 'hw-reason-label', 'Why did you choose this answer?');
      const ta = el('textarea', 'input hw-reason');
      ta.rows = 2; ta.maxLength = 1500; ta.value = state[q.qid].reason;
      ta.placeholder = 'Explain your reasoning, or show your working';
      const tid = 'r_' + q.qid; ta.id = tid; lab.htmlFor = tid;
      let timer = null;
      ta.addEventListener('input', () => {
        state[q.qid].reason = ta.value; update();
        clearTimeout(timer); timer = setTimeout(() => save({ reason: ta.value }), 800);
      });
      ta.addEventListener('blur', () => { if (timer) { clearTimeout(timer); timer = null; save({ reason: ta.value }); } });
      const foot = el('div', 'hw-foot'); foot.append(lab, saved);
      card.append(ch, foot, ta);
      box.append(card);
    }
    const bar = el('div', 'fb-done-bar'); bar.append(count, submit);
    const confirmBox = el('div', 'fb-confirm'); confirmBox.hidden = true;
    const yes = el('button', 'btn', 'Submit my homework'); yes.type = 'button';
    const no = el('button', 'btn quiet', 'Keep checking'); no.type = 'button';
    const p = el('p'); p.append(el('b', null, 'Ready to submit? '), 'You can’t change your answers after this. Your teacher will release your mark and feedback.');
    const row = el('div', 'row'); row.append(yes, no);
    confirmBox.append(p, row);
    submit.onclick = () => { confirmBox.hidden = false; confirmBox.scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    no.onclick = () => { confirmBox.hidden = true; };
    yes.onclick = async () => {
      yes.disabled = true;
      try {
        // Make sure the last reason typed is saved before submitting.
        await Promise.all(h.questions.map((q) => postJson(`/api/me/homework/${encodeURIComponent(h.id)}/answer`, { qid: q.qid, choice: state[q.qid].choice, reason: state[q.qid].reason })));
        const j = await postJson(`/api/me/homework/${encodeURIComponent(h.id)}/submit`);
        toast('Homework submitted', 'star'); refreshHwBadge(false);
        window.scrollTo(0, 0);
        hwStage = j.stage;
        if (j.stage === 'submitted') renderHwSubmitted(j); else openHomework(h.id);
      } catch (x) { yes.disabled = false; toast(netMsg(x)); }
    };
    box.append(confirmBox, bar);
    update();
  }

  function renderHwSubmitted(h) {
    const box = $('homeworkTab');
    const done = el('div', 'hw-submitted');
    done.append(el('h2', null, 'Submitted ✓'),
      el('p', null, `You submitted this on ${fmtDate(h.submittedAt)}. When your teacher releases the feedback, you’ll see your mark here and redo the questions you got wrong.`));
    const det = el('details', 'hw-mine');
    det.append(el('summary', null, 'Look back at your answers'));
    const ul = el('ul', 'hw-answers');
    for (const q of h.questions) {
      const li = el('li');
      li.append(el('b', null, `Q${q.n}: ${q.choice || '–'}`), ' ', el('span', 'muted', q.reason || ''));
      ul.append(li);
    }
    det.append(ul);
    box.replaceChildren(hwHead(h), done, det);
  }

  function renderHwRedo(h) {
    const box = $('homeworkTab');
    const retry = Object.fromEntries(h.redo.filter((r) => r.retry).map((r) => [r.qid, r.retry]));
    const total = h.redo.length;
    const score = el('div', 'fb-scores');
    const c = el('div', 'fb-score'); const n = el('div', 'n', String(h.mark)); n.append(el('small', null, ` / ${h.total}`));
    c.append(el('div', 't', 'Your mark'), n, el('div', 'r', `${total} to redo`));
    score.append(c);
    const lead = el('p', 'fb-lead');
    lead.append('Have another go at the ', el('b', null, `${total} ${total === 1 ? 'question' : 'questions'}`),
      ' you got wrong. Read each one again and tap a new answer. When you have done them all, press ', el('b', null, 'Done'),
      ' to see the correct answers and why your first answer was wrong.');
    box.replaceChildren(hwHead(h), score, lead);
    const count = el('span', 'left');
    const done = el('button', 'btn big', 'Done'); done.type = 'button';
    const update = () => { const k = Object.keys(retry).length; count.textContent = k === total ? 'All answered' : `${k} of ${total} answered`; done.disabled = k < total; };
    for (const q of h.redo) {
      const card = hwQuestionCard(q);
      const ch = el('div', 'fb-choices');
      for (const l of ['A', 'B', 'C', 'D']) {
        const b = el('button', 'fb-choice', l); b.type = 'button';
        b.setAttribute('aria-pressed', String(retry[q.qid] === l));
        b.setAttribute('aria-label', `Question ${q.n}: answer ${l}`);
        b.onclick = async () => {
          const before = retry[q.qid];
          retry[q.qid] = l;
          for (const x of ch.children) x.setAttribute('aria-pressed', String(x === b));
          update();
          try { await postJson(`/api/me/homework/${encodeURIComponent(h.id)}/retry`, { qid: q.qid, choice: l }); }
          catch (x) {
            if (before) retry[q.qid] = before; else delete retry[q.qid];
            for (const y of ch.children) y.setAttribute('aria-pressed', String(y.textContent === retry[q.qid]));
            update(); toast(netMsg(x));
          }
        };
        ch.append(b);
      }
      card.append(ch);
      box.append(card);
    }
    const bar = el('div', 'fb-done-bar'); bar.append(count, done);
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
      try { const j = await postJson(`/api/me/homework/${encodeURIComponent(h.id)}/done`); hwStage = j.stage; renderHwFinished(j); window.scrollTo(0, 0); refreshHwBadge(false); }
      catch (x) { yes.disabled = false; toast(netMsg(x)); }
    };
    box.append(confirmBox, bar);
    update();
  }

  function renderHwFinished(h) {
    const box = $('homeworkTab');
    const scores = el('div', 'fb-scores');
    const c = el('div', 'fb-score'); const n = el('div', 'n', String(h.mark)); n.append(el('small', null, ` / ${h.total}`));
    c.append(el('div', 't', 'Your mark'), n, el('div', 'r', 'first attempt'));
    scores.append(c);
    if (h.toRedo) {
      const r = el('div', 'fb-score'); const rn = el('div', 'n', String(h.retryRight)); rn.append(el('small', null, ` / ${h.toRedo}`));
      r.append(el('div', 't', 'Your retries'), rn, el('div', 'r', 'right second time'));
      scores.append(r);
    }
    box.replaceChildren(hwHead(h), scores);
    if (!h.toRedo) { box.append(el('p', 'fb-lead', 'Full marks. Every answer was right, so there is nothing to redo. Well done!')); return; }
    box.append(el('p', 'fb-lead', 'For each question you got wrong first time: what you said, why it was incorrect, and why the correct answer is right.'));
    for (const it of h.feedback) {
      const ok = it.retry === it.key;
      const card = el('section', 'fb-card');
      const qh = el('div', 'fb-qhead'); qh.append(el('h2', null, `Question ${it.n}`));
      const pills = el('div', 'fb-pills');
      pills.append(el('span', 'fb-pill first', `First answer: ${it.chose || '–'}`),
        el('span', 'fb-pill ' + (ok ? 'ok' : 'no'), `Retry: ${it.retry || '–'} ${ok ? '✓ right' : '✗ still wrong'}`));
      const det = el('details'); det.append(el('summary', null, 'Show the question'));
      const img = el('img', 'fb-qimg'); img.src = '/media/' + encodeURIComponent(it.img); img.alt = `Question ${it.n}`; img.loading = 'lazy';
      det.append(img);
      const chose = el('div', 'fb-answer wrong'); chose.append(el('b', null, `You chose ${it.chose}:`), ' ' + (it.choseText || ''));
      const said = el('div', 'fb-block');
      said.append(el('div', 'fb-label', 'You said'), el('div', 'fb-quote', it.said && it.said.trim() ? `“${it.said}”` : 'You didn’t give a reason for this one.'));
      const wrong = el('div', 'fb-block'); wrong.append(el('div', 'fb-label bad', 'Why this is incorrect'), el('p', null, it.wrong));
      const key = el('div', 'fb-answer'); key.append(el('b', null, `Correct answer: ${it.key}`), ' ' + (it.keyText || ''));
      const right = el('div', 'fb-block'); right.append(el('div', 'fb-label good', `Why ${it.key} is correct`), el('p', null, it.right));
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

  // ---------- blitz quizzes (any time, outside lessons) ----------
  // Short typed answers, one question at a time against one countdown for the whole quiz.
  // No going back, and copying and pasting are off.
  const Q = { view: null, list: [], st: null, qid: null, pasteTries: 0, offset: 0, sending: false,
    timeUp: false, away: false, stars: null, els: {} };
  const QUIZ_GRACE = 2800;
  const mins = (sec) => sec % 60 ? `${Math.floor(sec / 60)} min ${sec % 60} s` : `${sec / 60} ${sec === 60 ? 'minute' : 'minutes'}`;
  const clock = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
  const whenCloses = (ms) => new Date(ms).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  // (getJson is shared with the Feedback and Homework tabs above)

  async function loadQuizList() {
    let list;
    try { list = await getJson('/api/me/quizzes'); } catch { return; }
    const starred = new Set(list.filter((z) => z.star).map((z) => z.id));
    if (Q.stars) for (const id of starred) if (!Q.stars.has(id)) toast('Your teacher gave you a star for a quiz', 'star');
    Q.stars = starred;
    Q.list = list;
    const todo = list.filter((z) => z.status === 'new' && !z.closed).length;
    const running = list.some((z) => z.status === 'running');
    $('quizCard').hidden = !list.length;
    $('quizCardText').textContent = running ? 'You have a quiz in progress. The clock is running.'
      : todo ? `${todo} ${todo === 1 ? 'quiz' : 'quizzes'} to do` : 'You have done them all. See your scores.';
    $('quizOpen').textContent = running ? 'Carry on' : 'Open quizzes';
    if (Q.view === 'quizzes') renderQuizList();
  }
  function quizzesChanged() {
    loadQuizList();
    if (Q.view === 'quiz' && Q.st && Q.st.status !== 'running') openQuiz(Q.st.id, true);
  }
  $('quizOpen').addEventListener('click', () => {
    const running = Q.list.find((z) => z.status === 'running');
    if (running) openQuiz(running.id); else showQuizList();
  });
  $('quizzesBack').addEventListener('click', () => { Q.view = null; render(state); });
  function showQuizList() { Q.view = 'quizzes'; renderQuizList(); show('quizzes'); loadQuizList(); window.scrollTo(0, 0); }

  function renderQuizList() {
    const ul = $('quizList');
    ul.textContent = '';
    $('quizEmpty').hidden = !!Q.list.length;
    for (const z of Q.list) {
      const li = el('li', 'quiz-item' + (z.status === 'new' ? ' is-new' : ''));
      const info = el('div');
      info.append(el('strong', null, z.title));
      let meta = `${z.questions} ${z.questions === 1 ? 'question' : 'questions'} in ${mins(z.seconds)}`;
      if (z.closed) meta += '. Closed';
      else if (z.closesAt) meta += `. Closes ${whenCloses(z.closesAt)}`;
      info.append(el('div', 'meta', meta));
      const side = el('div', 'quiz-side');
      if (z.status === 'done') {
        const sc = el('span', 'quiz-mini-score', `${z.score} / ${z.max}`);
        if (z.star) sc.append(el('span', 'hl', ' Star'));
        side.append(sc);
        if (z.toCheck) side.append(el('span', 'meta', `${z.toCheck} being checked`));
      }
      const b = el('button', 'btn' + (z.status === 'done' ? ' quiet' : ''), z.status === 'new' ? 'Start' : z.status === 'running' ? 'Carry on' : 'See results');
      b.type = 'button';
      b.onclick = () => openQuiz(z.id);
      side.append(b);
      li.append(info, side);
      ul.append(li);
    }
  }

  async function openQuiz(id, quiet) {
    let st;
    try { st = await getJson('/api/me/quizzes/' + encodeURIComponent(id)); } catch { if (!quiet) toast('That quiz could not be opened. Try again'); return; }
    Q.view = 'quiz';
    renderQuiz(st);
    show('quiz');
  }

  function renderQuiz(st) {
    const prevStatus = Q.st && Q.st.id === st.id ? Q.st.status : null;
    Q.st = st;
    if (st.serverNow) Q.offset = st.serverNow - Date.now();
    const root = $('quiz');
    if (st.status === 'new') { Q.qid = null; quizIntro(root, st); return; }
    if (st.status === 'done') {
      Q.qid = null;
      quizResults(root, st);
      if (prevStatus === 'running') { window.scrollTo(0, 0); loadQuizList(); }
      return;
    }
    if (st.endsAt - (Date.now() + Q.offset) > 0) Q.timeUp = false;
    if (st.question.id !== Q.qid) buildQuizQuestion(root, st);
    tickQuiz();
  }

  function quizIntro(root, st) {
    root.textContent = '';
    const box = el('div', 'quiz-intro');
    box.append(el('h1', null, st.title));
    box.append(el('p', 'quiz-big', `${st.total} ${st.total === 1 ? 'question' : 'questions'}. ${mins(st.seconds)} for the whole quiz.`));
    const rules = el('ul', 'quiz-rules');
    for (const r of ['You get one go. Once you start, the clock keeps going, even if you leave this page.',
      'Type short answers. Press Return to go to the next question.',
      'You can’t go back. If you’re stuck, skip it.',
      'Copying and pasting are switched off, and your teacher can see if you leave the quiz while it’s running.']) rules.append(el('li', null, r));
    box.append(rules);
    if (st.closesAt && !st.closed) box.append(el('p', 'muted', `Closes ${whenCloses(st.closesAt)}.`));
    const row = el('div', 'quiz-actions');
    const back = el('button', 'btn quiet', 'Back'); back.type = 'button'; back.onclick = showQuizList;
    if (st.closed) {
      box.append(el('p', 'error', 'This quiz has closed.'));
      row.append(back);
    } else {
      const go = el('button', 'btn big', 'Start the quiz'); go.type = 'button';
      go.onclick = async () => {
        go.disabled = true;
        try {
          const r = await fetch(`/api/me/quizzes/${encodeURIComponent(st.id)}/start`, { method: 'POST' });
          const j = await r.json();
          if (!r.ok) throw new Error(j.error || 'The quiz could not start');
          renderQuiz(j);
          loadQuizList();
        } catch (x) { toast(x.message); go.disabled = false; }
      };
      row.append(back, go);
    }
    box.append(row);
    root.append(box);
  }

  function buildQuizQuestion(root, st) {
    const q = st.question;
    Q.qid = q.id;
    Q.pasteTries = 0;
    Q.sending = false;
    root.textContent = '';
    const E = Q.els = {};
    const top = el('div', 'quiz-top');
    top.append(el('span', 'quiz-count', `Question ${st.index + 1} of ${st.total}`));
    E.timer = el('span', 'quiz-timer');
    E.timer.setAttribute('role', 'timer');
    top.append(E.timer);
    const prog = el('div', 'quiz-progress'); const fill = el('span'); fill.style.width = (st.index / st.total) * 100 + '%'; prog.append(fill);
    const card = el('div', 'q-card');
    card.append(el('p', 'q-text', q.text));

    E.text = el('textarea', 'lined quiz-text');
    E.text.maxLength = 300; E.text.rows = 2;
    E.text.placeholder = 'Type your answer';
    E.text.setAttribute('aria-label', 'Your answer');
    E.text.setAttribute('autocomplete', 'off'); E.text.setAttribute('autocorrect', 'off'); E.text.setAttribute('autocapitalize', 'off');
    E.text.spellcheck = false;
    E.text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitQuiz(false); } });
    for (const ev of ['paste', 'drop']) E.text.addEventListener(ev, (e) => { e.preventDefault(); Q.pasteTries++; });
    E.text.addEventListener('beforeinput', (e) => { if (/^insertFrom(Paste|Drop|PasteAsQuotation)$/.test(e.inputType || '')) { e.preventDefault(); Q.pasteTries++; } });

    const send = el('div', 'send-row');
    E.status = el('p', 'muted', st.index === 0 ? 'Stuck? Skip it. You can’t come back.' : '');
    E.skip = el('button', 'btn quiet', 'Skip'); E.skip.type = 'button'; E.skip.onclick = () => submitQuiz(true);
    E.next = el('button', 'btn big', st.index + 1 === st.total ? 'Finish' : 'Next'); E.next.type = 'button'; E.next.onclick = () => submitQuiz(false);
    send.append(E.status, E.skip, E.next);
    root.append(top, prog, card, E.text, send);
    if (Q.timeUp) { E.next.disabled = E.skip.disabled = true; E.text.readOnly = true; }
    window.scrollTo(0, 0);
    E.text.focus({ preventScroll: true });
  }

  async function submitQuiz(skip) {
    const st = Q.st;
    if (!st || st.status !== 'running' || Q.sending) return;
    const E = Q.els;
    const text = skip ? '' : E.text.value.trim();
    if (!skip && !text) {
      if (!Q.timeUp) { toast('Type an answer, or tap Skip'); E.text.focus(); }
      return false;
    }
    Q.sending = true;
    for (const b of [E.next, E.skip]) b.disabled = true;
    try {
      const r = await fetch(`/api/me/quizzes/${encodeURIComponent(st.id)}/answer`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionId: st.question.id, text, skip: !!skip, pasteTries: Q.pasteTries }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Not sent');
      Q.sending = false;
      renderQuiz(j);
      return true;
    } catch (x) {
      Q.sending = false;
      if (!Q.timeUp) for (const b of [E.next, E.skip]) b.disabled = false;
      toast(x.message.includes('fetch') ? 'Not sent. Check the Wi-Fi and try again' : x.message);
      return false;
    }
  }

  setInterval(tickQuiz, 250);
  function tickQuiz() {
    const st = Q.st;
    if (Q.view !== 'quiz' || !st || st.status !== 'running' || !Q.els.timer) return;
    const left = st.endsAt - (Date.now() + Q.offset);
    Q.els.timer.textContent = left <= 0 ? 'Time’s up' : clock(left);
    Q.els.timer.classList.toggle('urgent', left > 0 && left <= 30000);
    if (left <= 0 && !Q.timeUp) {
      Q.timeUp = true;
      const E = Q.els;
      for (const b of [E.next, E.skip]) b.disabled = true;
      E.text.readOnly = true;
      E.status.textContent = 'Time’s up.';
      const id = st.id;
      // Send what's typed, then show the results once the server has closed the attempt.
      Promise.resolve(Q.sending ? null : submitQuiz(false)).finally(() => setTimeout(() => { if (Q.view === 'quiz') openQuiz(id, true); }, QUIZ_GRACE));
    }
  }

  // Leaving the quiz while it runs (another app, Slide Over, another tab) is reported to the teacher.
  function quizAway() {
    if (Q.away || Q.view !== 'quiz' || !Q.st || Q.st.status !== 'running' || Q.timeUp) return;
    Q.away = true;
    try { navigator.sendBeacon(`/api/me/quizzes/${encodeURIComponent(Q.st.id)}/left`); } catch {}
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) quizAway(); else Q.away = false; });
  window.addEventListener('blur', quizAway);
  window.addEventListener('focus', () => { Q.away = false; });

  // Nothing on the quiz screens can be copied, selected or long-pressed (typing your own answer still works).
  for (const ev of ['copy', 'cut', 'contextmenu', 'dragstart']) $('quiz').addEventListener(ev, (e) => e.preventDefault());
  $('quiz').addEventListener('selectstart', (e) => { if (!e.target.closest || !e.target.closest('textarea')) e.preventDefault(); });

  function quizResults(root, st) {
    root.textContent = '';
    const head = el('div', 'cs-head');
    const t = el('div');
    t.append(el('h1', null, st.title));
    t.append(el('p', 'muted', `Finished in ${clock(st.timeTaken)}${st.timeTaken >= st.seconds * 1000 ? ' (time ran out)' : ''}`));
    const back = el('button', 'btn quiet', 'All quizzes'); back.type = 'button'; back.onclick = showQuizList;
    head.append(t, back);
    const score = el('div', 'quiz-score');
    score.append(el('span', 'quiz-score-n', String(st.score)), el('span', null, `out of ${st.max}`));
    root.append(head, score);
    if (st.star) root.append(el('p', 'quiz-note star', 'Your teacher gave you a star for this quiz.'));
    if (st.toCheck) root.append(el('p', 'quiz-note', `${st.toCheck} ${st.toCheck === 1 ? 'answer is' : 'answers are'} waiting for your teacher to check. Your score may go up.`));
    if (!st.closed) root.append(el('p', 'muted', st.closesAt ? `The answers appear here when the quiz closes (${whenCloses(st.closesAt)}).` : 'The answers appear here when your teacher closes the quiz.'));
    const ol = el('ol', 'quiz-results');
    st.results.forEach((r, i) => {
      const li = el('li');
      const m = r.mine;
      const tag = !m ? ['none', 'Not reached'] : m.skipped ? ['none', 'Skipped'] : m.right === true ? ['right', 'Right'] : m.right === false ? ['wrong', 'Wrong'] : ['check', 'Being checked'];
      const hd = el('div', 'qr-head');
      hd.append(el('span', 'qr-n', String(i + 1)), el('p', 'qr-q', r.text), el('span', 'qr-tag ' + tag[0], tag[1]));
      li.append(hd);
      if (m && !m.skipped) {
        const yours = el('div', 'qr-yours');
        yours.append(el('span', 'qr-label', 'Your answer'), el('p', null, m.text));
        li.append(yours);
      }
      if (r.answer) li.append(el('p', 'qr-answer', `Answer: ${r.answer}`));
      ol.append(li);
    });
    root.append(ol);
  }

  start();
})();

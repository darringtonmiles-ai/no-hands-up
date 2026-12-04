// Blitz quizzes: short typed answers against one countdown (20 questions in 5 minutes by default).
// Pupils do them any time before the quiz closes, one go each, one question at a time with no going back.
// Each pupil gets the questions in their own random order, drawn from the teacher's pasted list.
// Answers that match the teacher's answer (allowing small typos) mark themselves. The rest are grouped
// by what was written, so the teacher marks every identical answer with one tap.
// Pupils only ever see their own score. The teacher chooses who gets stars.
//
// Stored in db.quizzes and db.attempts; answers go in db.answers (with quizId) so they are deleted,
// merged and backed up with the pupil's other answers.

const GRACE_MS = 2500; // answers sent just as the time runs out still count

// ---------- answer matching ----------
// Lower case, curly quotes and punctuation removed, single spaces. Keeps digits, %, £, $ and decimal points.
function norm(s) {
  return String(s || '').toLowerCase()
    .replace(/[‘’`']/g, '')
    .replace(/[^\p{L}\p{N}%£$.]+/gu, ' ')
    .replace(/(^|\s)\.+|\.+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ').trim()
    .replace(/^(the|a|an) /, '');
}
// Letters swapped, missing, extra or wrong (optimal string alignment distance).
function typoDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
// Small typing slips are forgiven, but not ones that change the meaning. Each word must start with the same
// two letters as the answer's word, so inflation/deflation, micro/macro, elastic/inelastic and
// price maker/price taker don't match. Exact for short answers (4 letters or fewer) and anything with numbers.
function matches(given, wanted) {
  const g = norm(given), w = norm(wanted);
  if (!g || !w) return false;
  if (g === w) return true;
  if (/\d/.test(g) || /\d/.test(w)) return false;
  const gw = g.split(' '), ww = w.split(' ');
  const sameStart = (x, y) => x.slice(0, 2) === y.slice(0, 2);
  if (gw.length === ww.length ? !gw.every((x, i) => sameStart(x, ww[i])) : !sameStart(g, w)) return false;
  const a = g.replace(/ /g, ''), b = w.replace(/ /g, '');
  const tol = b.length <= 4 ? 0 : b.length <= 9 ? 1 : 2;
  return tol > 0 && typoDistance(a, b) <= tol;
}

module.exports = function setupQuizzes({ app, io, store, requireTeacher, studentFrom, clean, now, broadcast }) {
  const db = () => store.db;
  const quizzes = () => (db().quizzes || (db().quizzes = {}));
  const attempts = () => (db().attempts || (db().attempts = {}));
  const attemptKey = (quizId, studentId) => quizId + ':' + studentId;
  const quizAnswers = (quizId, studentId) => Object.values(db().answers)
    .filter((a) => a.quizId === quizId && (!studentId || a.studentId === studentId));
  const classPupils = (classId) => Object.values(db().students).filter((s) => s.classId === classId && !s.removed);
  const isClosed = (z) => !!z.closed || (!!z.closesAt && now() >= z.closesAt);
  const qById = (z) => new Map(z.bank.map((q) => [q.id, q]));

  // ---------- notifications (throttled) ----------
  const pendingNote = new Map();
  function changed(classId, who = 'both') {
    const key = classId + who;
    if (pendingNote.has(key)) return;
    pendingNote.set(key, setTimeout(() => {
      pendingNote.delete(key);
      if (who !== 'pupils') io.to('t:' + classId).emit('quizzes');
      if (who !== 'teacher') io.to('p:' + classId).emit('quizzes');
    }, 400));
  }

  // ---------- marking ----------
  // true = right, false = wrong, null = for the teacher to check.
  function autoMark(q, text) {
    if (!norm(text)) return false;
    if ((q.accept || []).some((x) => matches(text, x))) return true;
    if ((q.reject || []).some((x) => norm(x) === norm(text))) return false;
    return null;
  }
  function scoreOf(at) {
    const answers = quizAnswers(at.quizId, at.studentId);
    return { score: answers.filter((a) => a.right === true).length, max: at.order.length,
      toCheck: answers.filter((a) => a.right == null).length };
  }
  function finish(at) {
    if (!at.finishedAt) at.finishedAt = Math.min(now(), at.endsAt);
  }
  // Ends attempts whose time has run out (checked whenever a quiz is looked at).
  function expire(at) {
    if (at && !at.finishedAt && now() > at.endsAt + GRACE_MS) { finish(at); store.save(); }
    return at;
  }
  function shuffle(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }

  // ---------- pupil ----------
  function pupilList(s) {
    return Object.values(quizzes()).filter((z) => z.classId === s.classId).sort((a, b) => b.createdAt - a.createdAt)
      .map((z) => {
        const at = expire(attempts()[attemptKey(z.id, s.id)]);
        const status = !at ? 'new' : at.finishedAt ? 'done' : 'running';
        return { id: z.id, title: z.title, questions: Math.min(z.count, z.bank.length), seconds: z.seconds, closesAt: z.closesAt || null,
          closed: isClosed(z), status, star: !!(at && at.star), ...(at && at.finishedAt ? scoreOf(at) : {}) };
      })
      .filter((z) => !(z.closed && z.status === 'new'));
  }
  function pupilState(z, s) {
    const at = expire(attempts()[attemptKey(z.id, s.id)]);
    const closed = isClosed(z);
    const base = { id: z.id, title: z.title, total: at ? at.order.length : Math.min(z.count, z.bank.length), seconds: z.seconds,
      closesAt: z.closesAt || null, closed, serverNow: now() };
    if (!at) return { ...base, status: 'new' };
    const byId = qById(z);
    if (!at.finishedAt) {
      const q = byId.get(at.order[at.index]);
      return { ...base, status: 'running', index: at.index, endsAt: at.endsAt, question: { id: q.id, text: q.text } };
    }
    const mine = new Map(quizAnswers(z.id, s.id).map((a) => [a.questionId, a]));
    return { ...base, status: 'done', star: !!at.star, timeTaken: at.finishedAt - at.startedAt, ...scoreOf(at),
      results: at.order.map((qid) => {
        const q = byId.get(qid) || { id: qid, text: '(question removed)', accept: [] };
        const a = mine.get(qid);
        // The teacher's answers are shown once the quiz has closed, so they can't be passed round first.
        return { id: q.id, text: q.text, answer: closed ? (q.accept[0] || '') : '',
          mine: a ? { text: a.text, skipped: !!a.skipped, right: a.right } : null };
      }) };
  }
  const pupilOr401 = (req, res) => {
    const s = studentFrom(req.headers.cookie);
    if (!s) res.status(401).json({ error: 'Join your class first' });
    return s;
  };
  const quizFor = (req, res, s) => {
    const z = quizzes()[req.params.id];
    if (!z || z.classId !== s.classId) { res.status(404).json({ error: 'Quiz not found' }); return null; }
    return z;
  };

  app.get('/api/me/quizzes', (req, res) => {
    const s = pupilOr401(req, res); if (!s) return;
    res.json(pupilList(s));
  });
  app.get('/api/me/quizzes/:id', (req, res) => {
    const s = pupilOr401(req, res); if (!s) return;
    const z = quizFor(req, res, s); if (!z) return;
    res.json(pupilState(z, s));
  });
  app.post('/api/me/quizzes/:id/start', (req, res) => {
    const s = pupilOr401(req, res); if (!s) return;
    const z = quizFor(req, res, s); if (!z) return;
    const key = attemptKey(z.id, s.id);
    if (!attempts()[key]) {
      if (isClosed(z)) return res.status(400).json({ error: 'This quiz has closed' });
      const t = now();
      attempts()[key] = { id: key, quizId: z.id, classId: z.classId, studentId: s.id, startedAt: t, endsAt: t + z.seconds * 1000,
        order: shuffle(z.bank.map((q) => q.id)).slice(0, z.count), index: 0, left: 0, leftNow: 0, pasteTries: 0, finishedAt: null, star: null };
      store.save();
      changed(z.classId, 'teacher');
    }
    res.json(pupilState(z, s));
  });
  app.post('/api/me/quizzes/:id/answer', (req, res) => {
    const s = pupilOr401(req, res); if (!s) return;
    const z = quizFor(req, res, s); if (!z) return;
    const at = expire(attempts()[attemptKey(z.id, s.id)]);
    if (!at || at.finishedAt) return res.json(pupilState(z, s));
    const q = qById(z).get(at.order[at.index]);
    const m = req.body || {};
    if (!q || m.questionId !== q.id) return res.json(pupilState(z, s)); // already moved on: just send where they are
    const text = m.skip ? '' : clean(m.text, 300);
    const tries = Math.min(99, Math.max(0, Number(m.pasteTries) || 0));
    const a = { id: store.id(), quizId: z.id, questionId: q.id, lessonId: null, classId: z.classId, studentId: s.id,
      text, submittedAt: now(), skipped: !text, right: autoMark(q, text), markedBy: 'auto', pasteTries: tries, left: at.leftNow || 0 };
    db().answers[a.id] = a;
    at.pasteTries = (at.pasteTries || 0) + tries;
    at.index++;
    at.leftNow = 0;
    if (at.index >= at.order.length) finish(at);
    store.save();
    changed(z.classId, 'teacher');
    res.json(pupilState(z, s));
  });
  // The pupil switched away from the quiz (another app, Slide Over or tab) while it was running.
  app.post('/api/me/quizzes/:id/left', (req, res) => {
    const s = studentFrom(req.headers.cookie);
    const at = s && expire(attempts()[attemptKey(req.params.id, s.id)]);
    if (at && !at.finishedAt) {
      at.left = (at.left || 0) + 1;
      at.leftNow = (at.leftNow || 0) + 1;
      store.save();
      changed(at.classId, 'teacher');
    }
    res.status(204).end();
  });

  // ---------- teacher ----------
  function quizSummary(z) {
    const pupils = classPupils(z.classId);
    const ats = Object.values(attempts()).filter((x) => x.quizId === z.id).map(expire);
    const done = ats.filter((x) => x.finishedAt).map(scoreOf);
    return { id: z.id, title: z.title, seconds: z.seconds, count: Math.min(z.count, z.bank.length), bank: z.bank.length,
      closesAt: z.closesAt || null, closed: isClosed(z), createdAt: z.createdAt,
      pupils: pupils.length, started: ats.length, finished: done.length,
      average: done.length ? done.reduce((t, x) => t + x.score, 0) / done.length : null,
      toCheck: quizAnswers(z.id).filter((a) => a.right == null).length };
  }
  const ownQuiz = (req, res) => {
    const z = quizzes()[req.params.id];
    if (!z) res.status(404).json({ error: 'Quiz not found' });
    return z;
  };
  function cleanBank(items) {
    return (Array.isArray(items) ? items : []).slice(0, 200).map((it) => ({
      id: store.id(),
      text: clean(it && it.text, 500),
      accept: (Array.isArray(it && it.accept) ? it.accept : []).map((x) => clean(x, 200)).filter(Boolean).slice(0, 10),
      reject: [],
    })).filter((q) => q.text);
  }

  app.get('/api/classes/:id/quizzes', requireTeacher, (req, res) => {
    res.json(Object.values(quizzes()).filter((z) => z.classId === req.params.id).sort((a, b) => b.createdAt - a.createdAt).map(quizSummary));
  });
  app.post('/api/classes/:id/quizzes', requireTeacher, (req, res) => {
    const cls = db().classes[req.params.id];
    if (!cls) return res.status(404).json({ error: 'Class not found' });
    const bank = cleanBank(req.body.items);
    if (!bank.length) return res.status(400).json({ error: 'Add at least one question' });
    const seconds = Math.round(Math.min(3600, Math.max(30, Number(req.body.seconds) || 300)));
    const count = Math.round(Math.min(bank.length, Math.max(1, Number(req.body.count) || 20)));
    const closesAt = Number(req.body.closesAt) > now() ? Number(req.body.closesAt) : null;
    const z = { id: store.id(), classId: cls.id, title: clean(req.body.title, 100) || 'Blitz quiz', seconds, count, bank, closesAt,
      closed: false, createdAt: now() };
    quizzes()[z.id] = z;
    store.save();
    changed(cls.id);
    res.json(quizSummary(z));
  });
  app.patch('/api/quizzes/:id', requireTeacher, (req, res) => {
    const z = ownQuiz(req, res); if (!z) return;
    const b = req.body || {};
    if (b.title != null) z.title = clean(b.title, 100) || z.title;
    if (b.closesAt !== undefined) z.closesAt = Number(b.closesAt) > 0 ? Number(b.closesAt) : null;
    if (b.closed != null) {
      z.closed = !!b.closed;
      if (!z.closed && z.closesAt && z.closesAt <= now()) z.closesAt = null; // reopening an expired quiz: no closing time
    }
    store.save();
    changed(z.classId);
    res.json(quizSummary(z));
  });
  app.delete('/api/quizzes/:id', requireTeacher, (req, res) => {
    const z = ownQuiz(req, res); if (!z) return;
    let stars = 0;
    for (const a of quizAnswers(z.id)) delete db().answers[a.id];
    for (const at of Object.values(attempts())) if (at.quizId === z.id) { if (at.star) stars++; delete attempts()[at.id]; }
    delete quizzes()[z.id];
    store.save();
    changed(z.classId);
    if (stars) broadcast(z.classId);
    res.json({ ok: true });
  });

  app.get('/api/quizzes/:id/results', requireTeacher, (req, res) => {
    const z = ownQuiz(req, res); if (!z) return;
    const answers = quizAnswers(z.id);
    // Ranked by score, then by how quickly they finished.
    const pupils = classPupils(z.classId).map((s) => {
      const at = expire(attempts()[attemptKey(z.id, s.id)]);
      return { id: s.id, name: s.name, status: !at ? 'new' : at.finishedAt ? 'done' : 'running',
        left: at ? at.left || 0 : 0, pasteTries: at ? at.pasteTries || 0 : 0, star: !!(at && at.star),
        startedAt: at ? at.startedAt : null, timeTaken: at && at.finishedAt ? at.finishedAt - at.startedAt : null,
        ...(at ? scoreOf(at) : {}) };
    }).sort((a, b) => (b.status === 'done') - (a.status === 'done') || (b.score ?? -1) - (a.score ?? -1)
      || (a.timeTaken ?? Infinity) - (b.timeTaken ?? Infinity) || a.name.localeCompare(b.name));
    // Per question: how many got it right, and every different answer grouped (most common first).
    const questions = z.bank.map((q) => {
      const mine = answers.filter((a) => a.questionId === q.id);
      const groups = new Map();
      for (const a of mine) {
        if (a.skipped) continue;
        const key = norm(a.text);
        const g = groups.get(key) || { key, text: a.text, right: a.right, count: 0, names: [], mixed: false };
        if (g.count && g.right !== a.right) g.mixed = true;
        if (a.right == null) g.right = null;
        g.count++;
        const st = db().students[a.studentId];
        g.names.push(st ? st.name : 'Removed pupil');
        groups.set(key, g);
      }
      const list = [...groups.values()].sort((x, y) => y.count - x.count);
      return { id: q.id, text: q.text, accept: q.accept, asked: mine.length, right: mine.filter((a) => a.right === true).length,
        skipped: mine.filter((a) => a.skipped).length, toCheck: mine.filter((a) => a.right == null).length,
        groups: list };
    });
    res.json({ quiz: { ...quizSummary(z), bank: undefined }, pupils, questions });
  });

  // Mark every answer to a question that says the same thing (e.g. all 9 pupils who wrote "demand").
  // Marking a group right also adds it to the accepted answers, so later pupils are marked automatically.
  app.post('/api/quizzes/:id/mark', requireTeacher, (req, res) => {
    const z = ownQuiz(req, res); if (!z) return;
    const q = qById(z).get(req.body.questionId);
    if (!q) return res.status(404).json({ error: 'Question not found' });
    const key = String(req.body.key || '');
    const right = req.body.right == null ? null : !!req.body.right;
    let n = 0, sample = '';
    for (const a of quizAnswers(z.id)) {
      if (a.questionId !== q.id || a.skipped || norm(a.text) !== key) continue;
      a.right = right; a.markedBy = 'teacher'; sample = sample || a.text; n++;
    }
    if (!n) return res.status(404).json({ error: 'No answers like that' });
    q.accept = (q.accept || []).filter((x) => norm(x) !== key);
    q.reject = (q.reject || []).filter((x) => norm(x) !== key);
    if (right === true) q.accept.push(sample);
    if (right === false) q.reject.push(sample);
    store.save();
    changed(z.classId);
    res.json({ ok: true, marked: n });
  });

  // The teacher gives (or takes back) a star for this quiz. Pupils don't see who else got one.
  app.post('/api/quizzes/:id/star', requireTeacher, (req, res) => {
    const z = ownQuiz(req, res); if (!z) return;
    const at = attempts()[attemptKey(z.id, req.body.studentId)];
    if (!at) return res.status(404).json({ error: 'That pupil has not done this quiz' });
    at.star = req.body.starred ? now() : null;
    store.save();
    broadcast(z.classId);
    changed(z.classId);
    res.json({ ok: true });
  });

  // Let a pupil take the quiz again (e.g. the Wi-Fi dropped). Deletes their attempt and answers.
  app.delete('/api/quizzes/:id/attempts/:studentId', requireTeacher, (req, res) => {
    const z = ownQuiz(req, res); if (!z) return;
    const key = attemptKey(z.id, req.params.studentId);
    const had = attempts()[key];
    for (const a of quizAnswers(z.id, req.params.studentId)) delete db().answers[a.id];
    delete attempts()[key];
    store.save();
    changed(z.classId);
    if (had && had.star) broadcast(z.classId);
    res.json({ ok: true });
  });

  // ---------- hooks used by the rest of the server ----------
  return {
    // Quiz stars the teacher has given, counted on the leaderboards alongside highlighted answers.
    starsFor(classId, since) {
      const out = new Map();
      for (const at of Object.values(attempts())) {
        if (at.classId === classId && at.star && at.star >= since) out.set(at.studentId, [...(out.get(at.studentId) || []), at.star]);
      }
      return out;
    },
    removePupil(studentId) {
      for (const at of Object.values(attempts())) if (at.studentId === studentId) delete attempts()[at.id];
    },
    // Merging two pupils' records: keep one attempt per quiz (the target's if both took it).
    // Call before the answers are moved across.
    mergePupil(fromId, intoId) {
      for (const at of Object.values(attempts())) {
        if (at.studentId !== fromId) continue;
        delete attempts()[at.id];
        const key = attemptKey(at.quizId, intoId);
        if (attempts()[key]) {
          for (const a of quizAnswers(at.quizId, fromId)) delete db().answers[a.id];
        } else attempts()[key] = { ...at, id: key, studentId: intoId };
      }
    },
  };
};

module.exports.matches = matches;
module.exports.norm = norm;

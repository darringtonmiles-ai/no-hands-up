// Homework: multiple-choice homework answered on Hands Up (Homework tab).
//   1. The teacher uploads a homework file (question pictures, answer key, explanations) and ticks the classes it is for.
//   2. Pupils see each question, pick A–D and give a reason, then press Submit. Answers save as they go.
//   3. The teacher sees marks straight away, can check the answer key and add personal notes, then presses Release feedback.
//   4. Pupils get their mark and redo the questions they got wrong. After pressing Done they see, for each one, their reason
//      quoted back, why it was wrong, the correct answer and why it is right. Nothing about the answers reaches a pupil's
//      device until they have submitted AND the teacher has released AND (for the explanations) they have done their redo.
//
// db.homework[id] = { id, title, createdAt, classIds: [], releasedAt,
//   questions: [{ qid, n, img, key, options: {A..D}, right, why: {A..D} }],
//   subs: { studentId: { answers: { qid: { choice, reason } }, submittedAt, retry: { qid: choice }, doneAt, notes: { qid: text } } } }

const LETTERS = ['A', 'B', 'C', 'D'];

module.exports = function homeworkRoutes(app, { store, db, requireTeacher, studentFrom, clean, now, io }) {
  const all = () => (db().homework || (db().homework = {}));
  const notifyClass = (classIds) => {
    for (const sock of io.sockets.sockets.values()) {
      const st = sock.data.studentId && db().students[sock.data.studentId];
      if (st && classIds.includes(st.classId)) sock.emit('homework');
    }
  };
  const notifyStudent = (sid) => { for (const sock of io.sockets.sockets.values()) if (sock.data.studentId === sid) sock.emit('homework'); };
  const sub = (hw, sid) => hw.subs[sid] || (hw.subs[sid] = { answers: {}, submittedAt: null, retry: {}, doneAt: null, notes: {} });
  const markOf = (hw, s) => hw.questions.filter((q) => s.answers[q.qid] && s.answers[q.qid].choice === q.key).length;
  const wrongOf = (hw, s) => hw.questions.filter((q) => !s.answers[q.qid] || s.answers[q.qid].choice !== q.key);
  const answeredCount = (hw, s) => hw.questions.filter((q) => s.answers[q.qid] && s.answers[q.qid].choice && (s.answers[q.qid].reason || '').trim().length >= 2).length;

  function pupilStatus(hw, s) {
    if (!s || !s.submittedAt) return { stage: 'todo', answered: s ? answeredCount(hw, s) : 0, total: hw.questions.length };
    if (!hw.releasedAt) return { stage: 'submitted', total: hw.questions.length, submittedAt: s.submittedAt };
    const wrong = wrongOf(hw, s);
    return { stage: s.doneAt || !wrong.length ? 'finished' : 'redo', total: hw.questions.length, mark: markOf(hw, s),
      toRedo: wrong.length, redone: wrong.filter((q) => s.retry[q.qid]).length,
      retryRight: wrong.filter((q) => s.retry[q.qid] === q.key).length, doneAt: s.doneAt, submittedAt: s.submittedAt };
  }

  // ---------- teacher ----------
  app.post('/api/homework', requireTeacher, (req, res) => {
    const f = req.body || {};
    if (f.app !== 'hands-up-homework' || !Array.isArray(f.questions) || !f.questions.length) {
      return res.status(400).json({ error: 'This is not a Hands Up homework file' });
    }
    try {
      const hw = { id: store.id(), title: clean(f.title, 120) || 'Homework', createdAt: now(), classIds: [], releasedAt: null, questions: [], subs: {} };
      for (const q of f.questions) {
        const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(q.img || '');
        if (!m) throw new Error(`Question ${q.n} has no picture`);
        hw.questions.push({ qid: 'q' + Number(q.n), n: Number(q.n), key: LETTERS.includes(q.key) ? q.key : 'A',
          img: store.saveMediaBuffer('q', Buffer.from(m[1], 'base64'), 'png'),
          options: Object.fromEntries(LETTERS.map((l) => [l, clean((q.options || {})[l], 400)])),
          right: clean(q.right, 3000), why: Object.fromEntries(LETTERS.map((l) => [l, clean((q.why || {})[l], 3000)])) });
      }
      // Tick the classes the file suggests, if a class with that name exists.
      const hints = (f.classHints || []).map((h) => String(h).toLowerCase().replace(/\s+/g, ''));
      hw.classIds = Object.values(db().classes).filter((c) => !c.archived && hints.includes(c.name.toLowerCase().replace(/\s+/g, ''))).map((c) => c.id);
      all()[hw.id] = hw;
      store.save();
      notifyClass(hw.classIds);
      res.json({ id: hw.id, classes: hw.classIds.length });
    } catch (e) { res.status(400).json({ error: e.message || 'Could not read that homework file' }); }
  });

  app.get('/api/homework', requireTeacher, (req, res) => {
    res.json(Object.values(all()).sort((a, b) => b.createdAt - a.createdAt).map((hw) => {
      const pupils = Object.values(db().students).filter((s) => !s.removed && hw.classIds.includes(s.classId));
      return { id: hw.id, title: hw.title, createdAt: hw.createdAt, released: !!hw.releasedAt,
        classes: hw.classIds.map((id) => db().classes[id] && db().classes[id].name).filter(Boolean),
        pupils: pupils.length, submitted: pupils.filter((s) => hw.subs[s.id] && hw.subs[s.id].submittedAt).length };
    }));
  });

  app.get('/api/homework/:id', requireTeacher, (req, res) => {
    const hw = all()[req.params.id];
    if (!hw) return res.status(404).json({ error: 'Homework not found' });
    const classes = Object.values(db().classes).filter((c) => !c.archived || hw.classIds.includes(c.id))
      .map((c) => ({ id: c.id, name: c.name, set: hw.classIds.includes(c.id) })).sort((a, b) => a.name.localeCompare(b.name));
    const pupils = Object.values(db().students).filter((s) => !s.removed && hw.classIds.includes(s.classId))
      .map((st) => {
        const s = hw.subs[st.id];
        return { id: st.id, name: st.name, className: db().classes[st.classId].name, ...pupilStatus(hw, s),
          mark: s && s.submittedAt ? markOf(hw, s) : null,
          late: !!(s && s.submittedAt && hw.releasedAt && s.submittedAt > hw.releasedAt),
          notes: s ? Object.keys(s.notes || {}).length : 0 };
      }).sort((a, b) => a.className.localeCompare(b.className) || a.name.localeCompare(b.name));
    const submitted = Object.entries(hw.subs).filter(([sid, s]) => s.submittedAt && db().students[sid]);
    const questions = hw.questions.map((q) => {
      const counts = { A: 0, B: 0, C: 0, D: 0 };
      const reasons = [];
      for (const [sid, s] of submitted) {
        const a = s.answers[q.qid]; if (!a) continue;
        counts[a.choice] = (counts[a.choice] || 0) + 1;
        reasons.push({ name: db().students[sid].name, choice: a.choice, reason: a.reason });
      }
      return { qid: q.qid, n: q.n, img: q.img, key: q.key, options: q.options, counts, reasons,
        correct: submitted.length ? Math.round(counts[q.key] / submitted.length * 100) : null };
    });
    res.json({ id: hw.id, title: hw.title, createdAt: hw.createdAt, releasedAt: hw.releasedAt, classes, pupils, questions, submitted: submitted.length });
  });

  app.patch('/api/homework/:id', requireTeacher, (req, res) => {
    const hw = all()[req.params.id];
    if (!hw) return res.status(404).json({ error: 'Homework not found' });
    if (req.body.title != null) hw.title = clean(req.body.title, 120) || hw.title;
    if (Array.isArray(req.body.classIds)) {
      const before = hw.classIds;
      hw.classIds = req.body.classIds.filter((id) => db().classes[id]);
      notifyClass([...new Set([...before, ...hw.classIds])]);
    }
    if (req.body.key && typeof req.body.key === 'object') {
      for (const q of hw.questions) if (LETTERS.includes(req.body.key[q.qid])) q.key = req.body.key[q.qid];
    }
    store.save();
    res.json({ ok: true });
  });

  app.post('/api/homework/:id/release', requireTeacher, (req, res) => {
    const hw = all()[req.params.id];
    if (!hw) return res.status(404).json({ error: 'Homework not found' });
    hw.releasedAt = req.body && req.body.undo ? null : (hw.releasedAt || now());
    store.save();
    notifyClass(hw.classIds);
    res.json({ ok: true, releasedAt: hw.releasedAt });
  });

  // Reopen one pupil's homework so they can change their answers (clears any redo too).
  app.post('/api/homework/:id/pupils/:sid/reopen', requireTeacher, (req, res) => {
    const hw = all()[req.params.id];
    const s = hw && hw.subs[req.params.sid];
    if (!s) return res.status(404).json({ error: 'Nothing to reopen' });
    s.submittedAt = null; s.retry = {}; s.doneAt = null;
    store.save();
    notifyStudent(req.params.sid);
    res.json({ ok: true });
  });

  // Everything needed to write personal notes on pupils' reasons (wrong answers only).
  app.get('/api/homework/:id/export', requireTeacher, (req, res) => {
    const hw = all()[req.params.id];
    if (!hw) return res.status(404).json({ error: 'Homework not found' });
    const pupils = [];
    for (const [sid, s] of Object.entries(hw.subs)) {
      const st = db().students[sid];
      if (!st || !s.submittedAt) continue;
      pupils.push({ studentId: sid, name: st.name, className: (db().classes[st.classId] || {}).name, mark: markOf(hw, s),
        wrong: wrongOf(hw, s).map((q) => ({ qid: q.qid, n: q.n, key: q.key, chose: (s.answers[q.qid] || {}).choice || '', reason: (s.answers[q.qid] || {}).reason || '' })) });
    }
    res.setHeader('Content-Disposition', `attachment; filename="${hw.title.replace(/[^\w -]/g, '').slice(0, 60) || 'homework'} - pupil answers.json"`);
    res.json({ app: 'hands-up-homework-answers', homeworkId: hw.id, title: hw.title, total: hw.questions.length,
      questions: hw.questions.map((q) => ({ qid: q.qid, n: q.n, key: q.key, options: q.options })), pupils });
  });

  // Personal notes written on pupils' reasons: { app: 'hands-up-homework-notes', notes: { studentId: { qid: text } } }
  app.post('/api/homework/:id/notes', requireTeacher, (req, res) => {
    const hw = all()[req.params.id];
    if (!hw) return res.status(404).json({ error: 'Homework not found' });
    const f = req.body || {};
    if (f.app !== 'hands-up-homework-notes' || typeof f.notes !== 'object') return res.status(400).json({ error: 'This is not a Hands Up notes file' });
    if (f.homeworkId && f.homeworkId !== hw.id) return res.status(400).json({ error: 'These notes are for a different homework' });
    let count = 0;
    for (const [sid, qs] of Object.entries(f.notes)) {
      if (!db().students[sid] || !hw.subs[sid]) continue;
      for (const [qid, text] of Object.entries(qs || {})) {
        if (!hw.questions.some((q) => q.qid === qid)) continue;
        hw.subs[sid].notes[qid] = clean(text, 3000); count++;
      }
    }
    store.save();
    res.json({ ok: true, notes: count });
  });

  app.delete('/api/homework/:id', requireTeacher, (req, res) => {
    const hw = all()[req.params.id];
    if (!hw) return res.status(404).json({ error: 'Homework not found' });
    for (const q of hw.questions) store.removeMedia(q.img);
    delete all()[hw.id];
    store.save();
    notifyClass(hw.classIds);
    res.json({ ok: true });
  });

  // ---------- pupils ----------
  function me(req, res) {
    const s = studentFrom(req.headers.cookie);
    if (!s) { res.status(401).json({ error: 'Join your class first' }); return null; }
    return s;
  }
  function mine(req, res) {
    const st = me(req, res); if (!st) return {};
    const hw = all()[req.params.id];
    if (!hw || !hw.classIds.includes(st.classId)) { res.status(404).json({ error: 'Homework not found' }); return {}; }
    return { st, hw };
  }
  function pupilView(hw, st) {
    const s = hw.subs[st.id];
    const status = pupilStatus(hw, s);
    const out = { id: hw.id, title: hw.title, createdAt: hw.createdAt, ...status };
    if (status.stage === 'todo' || status.stage === 'submitted') {
      // Questions only: no answer key, no explanations.
      out.questions = hw.questions.map((q) => ({ qid: q.qid, n: q.n, img: q.img,
        choice: s && s.answers[q.qid] ? s.answers[q.qid].choice : null, reason: s && s.answers[q.qid] ? s.answers[q.qid].reason : '' }));
      return out;
    }
    const wrong = wrongOf(hw, s);
    out.redo = wrong.map((q) => ({ qid: q.qid, n: q.n, img: q.img, retry: s.retry[q.qid] || null }));
    if (status.stage === 'finished') {
      out.feedback = wrong.map((q) => {
        const a = s.answers[q.qid] || {};
        return { qid: q.qid, n: q.n, img: q.img, chose: a.choice || '', choseText: q.options[a.choice] || '', said: a.reason || '',
          wrong: (s.notes && s.notes[q.qid]) || q.why[a.choice] || '', key: q.key, keyText: q.options[q.key], right: q.right,
          retry: s.retry[q.qid] || null };
      });
    }
    return out;
  }

  app.get('/api/me/homework', (req, res) => {
    const st = me(req, res); if (!st) return;
    res.json(Object.values(all()).filter((hw) => hw.classIds.includes(st.classId)).sort((a, b) => b.createdAt - a.createdAt)
      .map((hw) => ({ id: hw.id, title: hw.title, createdAt: hw.createdAt, ...pupilStatus(hw, hw.subs[st.id]) })));
  });

  app.get('/api/me/homework/:id', (req, res) => {
    const { st, hw } = mine(req, res); if (!hw) return;
    res.json(pupilView(hw, st));
  });

  app.post('/api/me/homework/:id/answer', (req, res) => {
    const { st, hw } = mine(req, res); if (!hw) return;
    const s = sub(hw, st.id);
    if (s.submittedAt) return res.status(400).json({ error: 'You have already submitted this homework' });
    const q = hw.questions.find((x) => x.qid === req.body.qid);
    if (!q) return res.status(400).json({ error: 'Question not found' });
    const prev = s.answers[q.qid] || { choice: null, reason: '' };
    s.answers[q.qid] = { choice: LETTERS.includes(req.body.choice) ? req.body.choice : prev.choice,
      reason: req.body.reason != null ? clean(req.body.reason, 1500) : prev.reason };
    store.save();
    res.json({ ok: true });
  });

  app.post('/api/me/homework/:id/submit', (req, res) => {
    const { st, hw } = mine(req, res); if (!hw) return;
    const s = sub(hw, st.id);
    if (!s.submittedAt) {
      const missing = hw.questions.length - answeredCount(hw, s);
      if (missing) return res.status(400).json({ error: `Every question needs an answer and a reason (${missing} still to do)` });
      s.submittedAt = now();
      store.save();
    }
    res.json(pupilView(hw, st));
  });

  app.post('/api/me/homework/:id/retry', (req, res) => {
    const { st, hw } = mine(req, res); if (!hw) return;
    const s = hw.subs[st.id];
    if (!s || !s.submittedAt || !hw.releasedAt) return res.status(400).json({ error: 'Your feedback hasn\'t been released yet' });
    if (s.doneAt) return res.status(400).json({ error: 'You have already finished this one' });
    const q = wrongOf(hw, s).find((x) => x.qid === req.body.qid);
    if (!q) return res.status(400).json({ error: 'That question isn\'t one you need to redo' });
    if (!LETTERS.includes(req.body.choice)) return res.status(400).json({ error: 'Pick A, B, C or D' });
    s.retry[q.qid] = req.body.choice;
    store.save();
    res.json({ ok: true });
  });

  app.post('/api/me/homework/:id/done', (req, res) => {
    const { st, hw } = mine(req, res); if (!hw) return;
    const s = hw.subs[st.id];
    if (!s || !s.submittedAt || !hw.releasedAt) return res.status(400).json({ error: 'Your feedback hasn\'t been released yet' });
    if (!s.doneAt) {
      const missing = wrongOf(hw, s).filter((q) => !s.retry[q.qid]).length;
      if (missing) return res.status(400).json({ error: `Redo all the questions first (${missing} left)` });
      s.doneAt = now();
      store.save();
    }
    res.json(pupilView(hw, st));
  });

  return {
    onPupilDeleted(sid) { for (const hw of Object.values(all())) delete hw.subs[sid]; },
    onPupilMerged(fromId, intoId) {
      for (const hw of Object.values(all())) if (hw.subs[fromId]) { if (!hw.subs[intoId]) hw.subs[intoId] = hw.subs[fromId]; delete hw.subs[fromId]; }
    },
  };
};

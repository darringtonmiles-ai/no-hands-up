// Homework feedback: the teacher uploads a feedback file (made outside the app) with each pupil's
// scores, the questions they got wrong and written feedback. Pupils see it on their "Feedback" tab:
//   Part 1 – scores and the questions to redo (pictures only, no answers). They pick a new A–D for each.
//   Part 2 – sent by the server only after they press Done: the correct answers, what they said and why
//            it was wrong, why the correct answer is right, and whether their retry was right.
//
// Stored in db.feedback[setId] = {
//   id, title, createdAt, papers: [{ key, title, total }],
//   questions: { qid: { paper, n, img, key, options: {A..D}, right } },
//   entries: { entryId: { name, classHint, scores: { paperKey: n }, items: [{ q, chose, said, wrong }],
//                         studentId, retry: { qid: 'A'..'D' }, openedAt, doneAt } } }

const LETTERS = ['A', 'B', 'C', 'D'];

module.exports = function feedbackRoutes(app, { store, db, requireTeacher, studentFrom, clean, now, io }) {
  const sets = () => (db().feedback || (db().feedback = {}));
  const nameKey = (s) => String(s || '').toLowerCase().replace(/[^a-z\s'-]/g, '').replace(/\s+/g, ' ').trim();
  const liveStudents = () => Object.values(db().students).filter((s) => !s.removed && db().classes[s.classId] && !db().classes[s.classId].archived);

  // Find the pupil an entry belongs to: full name first, then first name + surname initial,
  // then first name alone. Only a single, unambiguous match counts.
  function autoMatch(entryName, taken) {
    const pool = liveStudents().filter((s) => !taken.has(s.id));
    const full = nameKey(entryName);
    const [first, ...rest] = full.split(' ');
    const last = rest.join(' ');
    // Surnames match if they are the same, or one is just the initial of the other ("Edie R" / "Edie Rowley").
    const surnamesMatch = (a, b) => !!a && !!b && (a === b || (a.length === 1 && b[0] === a) || (b.length === 1 && a[0] === b));
    const tries = [
      (s) => nameKey(s.name) === full,
      (s) => { const [f, ...r] = nameKey(s.name).split(' '); return f === first && surnamesMatch(r.join(' '), last); },
      (s) => nameKey(s.name) === first,
    ];
    for (const t of tries) {
      const m = pool.filter(t);
      if (m.length === 1) return m[0].id;
      if (m.length > 1) return null;
    }
    return null;
  }
  function rematch(set) {
    const taken = new Set(Object.values(set.entries).map((e) => e.studentId).filter(Boolean));
    let changed = false;
    for (const e of Object.values(set.entries)) {
      if (e.studentId && !db().students[e.studentId]) { e.studentId = null; changed = true; }
      if (!e.studentId && !e.manualUnmatched) {
        const id = autoMatch(e.name, taken);
        if (id) { e.studentId = id; taken.add(id); changed = true; }
      }
    }
    if (changed) store.save();
  }
  const notify = (studentId) => {
    for (const sock of io.sockets.sockets.values()) if (sock.data.studentId === studentId) sock.emit('feedback');
  };

  function entryStatus(set, e) {
    const total = e.items.length;
    const answered = e.items.filter((it) => e.retry[it.q]).length;
    const retryRight = e.items.filter((it) => e.retry[it.q] === set.questions[it.q].key).length;
    return { total, answered, retryRight, done: !!e.doneAt, doneAt: e.doneAt || null, openedAt: e.openedAt || null };
  }
  const scoreList = (set, e) => set.papers.map((p) => ({ key: p.key, title: p.title, score: e.scores[p.key], total: p.total }));

  // ---------- teacher ----------
  app.post('/api/feedback', requireTeacher, (req, res) => {
    const pack = req.body || {};
    if (pack.app !== 'hands-up-feedback' || !Array.isArray(pack.pupils) || !pack.questions) {
      return res.status(400).json({ error: 'This is not a Hands Up feedback file' });
    }
    try {
      const set = { id: store.id(), title: clean(pack.title, 120) || 'Homework feedback', createdAt: now(),
        papers: (pack.papers || []).map((p) => ({ key: clean(p.key, 20), title: clean(p.title, 120), total: Number(p.total) || 0 })),
        questions: {}, entries: {} };
      for (const [qid, q] of Object.entries(pack.questions)) {
        const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(q.img || '');
        if (!m) throw new Error(`Question ${qid} has no picture`);
        if (!LETTERS.includes(q.key)) throw new Error(`Question ${qid} has no correct answer`);
        set.questions[clean(qid, 20)] = { paper: clean(q.paper, 20), n: Number(q.n), key: q.key,
          img: store.saveMediaBuffer('q', Buffer.from(m[1], 'base64'), 'png'),
          options: Object.fromEntries(LETTERS.map((l) => [l, clean((q.options || {})[l], 400)])),
          right: clean(q.right, 3000) };
      }
      for (const p of pack.pupils) {
        const items = (p.items || []).filter((it) => set.questions[it.q]).map((it) => ({
          q: clean(it.q, 20), chose: LETTERS.includes(it.chose) ? it.chose : '', said: clean(it.said, 1500), wrong: clean(it.wrong, 3000) }));
        set.entries[store.id()] = { name: clean(p.name, 60), classHint: clean(p.classHint, 40),
          scores: Object.fromEntries(Object.entries(p.scores || {}).map(([k, v]) => [clean(k, 20), Number(v) || 0])),
          items, studentId: null, retry: {}, openedAt: null, doneAt: null };
      }
      sets()[set.id] = set;
      rematch(set);
      store.save();
      for (const e of Object.values(set.entries)) if (e.studentId) notify(e.studentId);
      const matched = Object.values(set.entries).filter((e) => e.studentId).length;
      res.json({ id: set.id, pupils: Object.keys(set.entries).length, matched });
    } catch (e) {
      res.status(400).json({ error: e.message || 'Could not read that feedback file' });
    }
  });

  app.get('/api/feedback', requireTeacher, (req, res) => {
    res.json(Object.values(sets()).sort((a, b) => b.createdAt - a.createdAt).map((set) => {
      rematch(set);
      const es = Object.values(set.entries);
      return { id: set.id, title: set.title, createdAt: set.createdAt, pupils: es.length,
        matched: es.filter((e) => e.studentId).length, done: es.filter((e) => e.doneAt).length };
    }));
  });

  app.get('/api/feedback/:id', requireTeacher, (req, res) => {
    const set = sets()[req.params.id];
    if (!set) return res.status(404).json({ error: 'Feedback not found' });
    rematch(set);
    const pupils = liveStudents().map((s) => ({ id: s.id, name: s.name, className: db().classes[s.classId].name }))
      .sort((a, b) => a.className.localeCompare(b.className) || a.name.localeCompare(b.name));
    res.json({ id: set.id, title: set.title, createdAt: set.createdAt, papers: set.papers, pupils,
      entries: Object.entries(set.entries).map(([id, e]) => {
        const st = e.studentId && db().students[e.studentId];
        return { id, name: e.name, classHint: e.classHint, scores: scoreList(set, e),
          student: st ? { id: st.id, name: st.name, className: db().classes[st.classId].name } : null,
          ...entryStatus(set, e) };
      }).sort((a, b) => a.name.localeCompare(b.name)) });
  });

  app.patch('/api/feedback/:id', requireTeacher, (req, res) => {
    const set = sets()[req.params.id];
    if (!set) return res.status(404).json({ error: 'Feedback not found' });
    if (req.body.title != null) set.title = clean(req.body.title, 120) || set.title;
    store.save();
    res.json({ ok: true });
  });

  // Link a feedback entry to a pupil (or unlink it with studentId: null).
  app.post('/api/feedback/:id/entries/:eid/assign', requireTeacher, (req, res) => {
    const set = sets()[req.params.id];
    const e = set && set.entries[req.params.eid];
    if (!e) return res.status(404).json({ error: 'Feedback not found' });
    const sid = req.body.studentId || null;
    if (sid && !db().students[sid]) return res.status(400).json({ error: 'Pupil not found' });
    if (sid) for (const other of Object.values(set.entries)) if (other !== e && other.studentId === sid) { other.studentId = null; other.manualUnmatched = true; }
    e.studentId = sid;
    e.manualUnmatched = !sid;
    store.save();
    if (sid) notify(sid);
    res.json({ ok: true });
  });

  // Let a pupil do the retries again (clears their retry answers and hides Part 2 again).
  app.post('/api/feedback/:id/entries/:eid/reset', requireTeacher, (req, res) => {
    const set = sets()[req.params.id];
    const e = set && set.entries[req.params.eid];
    if (!e) return res.status(404).json({ error: 'Feedback not found' });
    e.retry = {}; e.doneAt = null;
    store.save();
    if (e.studentId) notify(e.studentId);
    res.json({ ok: true });
  });

  app.delete('/api/feedback/:id', requireTeacher, (req, res) => {
    const set = sets()[req.params.id];
    if (!set) return res.status(404).json({ error: 'Feedback not found' });
    for (const q of Object.values(set.questions)) store.removeMedia(q.img);
    const ids = Object.values(set.entries).map((e) => e.studentId).filter(Boolean);
    delete sets()[set.id];
    store.save();
    ids.forEach(notify);
    res.json({ ok: true });
  });

  // ---------- pupils ----------
  function mine(req, res) {
    const s = studentFrom(req.headers.cookie);
    if (!s) { res.status(401).json({ error: 'Join your class first' }); return null; }
    return s;
  }
  function findEntry(s, setId) {
    const set = sets()[setId];
    if (!set) return {};
    const entry = Object.values(set.entries).find((e) => e.studentId === s.id);
    return entry ? { set, entry } : {};
  }
  function pupilView(set, e) {
    const out = { id: set.id, title: set.title, createdAt: set.createdAt, scores: scoreList(set, e), ...entryStatus(set, e),
      redo: e.items.map((it) => { const q = set.questions[it.q]; return { q: it.q, paper: q.paper, paperTitle: (set.papers.find((p) => p.key === q.paper) || {}).title || q.paper, n: q.n, img: q.img, retry: e.retry[it.q] || null }; }) };
    // Part 2 is only ever sent once the pupil has pressed Done.
    if (e.doneAt) {
      out.feedback = e.items.map((it) => {
        const q = set.questions[it.q];
        return { q: it.q, paper: q.paper, n: q.n, img: q.img, chose: it.chose, choseText: q.options[it.chose] || '', said: it.said,
          wrong: it.wrong, key: q.key, keyText: q.options[q.key] || '', right: q.right, retry: e.retry[it.q] || null };
      });
    }
    return out;
  }

  app.get('/api/me/feedback', (req, res) => {
    const s = mine(req, res); if (!s) return;
    const list = [];
    for (const set of Object.values(sets())) {
      const e = Object.values(set.entries).find((x) => x.studentId === s.id);
      if (e) list.push({ id: set.id, title: set.title, createdAt: set.createdAt, scores: scoreList(set, e), ...entryStatus(set, e) });
    }
    res.json(list.sort((a, b) => b.createdAt - a.createdAt));
  });

  app.get('/api/me/feedback/:id', (req, res) => {
    const s = mine(req, res); if (!s) return;
    const { set, entry } = findEntry(s, req.params.id);
    if (!entry) return res.status(404).json({ error: 'Feedback not found' });
    if (!entry.openedAt) { entry.openedAt = now(); store.save(); }
    res.json(pupilView(set, entry));
  });

  app.post('/api/me/feedback/:id/retry', (req, res) => {
    const s = mine(req, res); if (!s) return;
    const { set, entry } = findEntry(s, req.params.id);
    if (!entry) return res.status(404).json({ error: 'Feedback not found' });
    if (entry.doneAt) return res.status(400).json({ error: 'You have already finished this one' });
    const q = String(req.body.q || '');
    if (!entry.items.some((it) => it.q === q)) return res.status(400).json({ error: 'That question is not one of yours' });
    if (!LETTERS.includes(req.body.choice)) return res.status(400).json({ error: 'Pick A, B, C or D' });
    entry.retry[q] = req.body.choice;
    store.save();
    res.json({ ok: true });
  });

  app.post('/api/me/feedback/:id/done', (req, res) => {
    const s = mine(req, res); if (!s) return;
    const { set, entry } = findEntry(s, req.params.id);
    if (!entry) return res.status(404).json({ error: 'Feedback not found' });
    if (!entry.doneAt) {
      const missing = entry.items.filter((it) => !entry.retry[it.q]).length;
      if (missing) return res.status(400).json({ error: `Answer all the questions first (${missing} left)` });
      entry.doneAt = now();
      store.save();
    }
    res.json(pupilView(set, entry));
  });

  // Keep feedback tidy when pupils are merged or deleted.
  return {
    onPupilDeleted(studentId) {
      for (const set of Object.values(sets())) for (const [eid, e] of Object.entries(set.entries)) if (e.studentId === studentId) delete set.entries[eid];
    },
    onPupilMerged(fromId, intoId) {
      for (const set of Object.values(sets())) {
        const hasInto = Object.values(set.entries).some((e) => e.studentId === intoId);
        for (const e of Object.values(set.entries)) if (e.studentId === fromId) e.studentId = hasInto ? null : intoId;
      }
    },
  };
};

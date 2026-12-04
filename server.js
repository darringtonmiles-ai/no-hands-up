// Hands Up – live class answers.  Run with:  npm start
const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const store = require('./store');
// pdf.js is loaded only when a PDF is downloaded, so a PDF problem can never stop the app starting.
const lessonPdf = (...args) => require('./pdf').lessonPdf(...args);

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 4e6 });

app.set('trust proxy', 1);
app.use(express.json({ limit: '12mb' }));

// ---------- helpers ----------
const db = () => store.db;
const now = () => Date.now();
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim().slice(0, max);
const nameKey = (s) => clean(s, 40).toLowerCase().replace(/\s+/g, ' ');

function parseCookies(header) {
  const out = {};
  (header || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function setCookie(res, name, value, maxAgeDays) {
  const secure = process.env.NODE_ENV === 'production' || process.env.SECURE_COOKIES === '1';
  res.append('Set-Cookie',
    `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeDays * 86400}${secure ? '; Secure' : ''}`);
}
function hashPassword(pw, salt) {
  return crypto.scryptSync(pw, salt, 32).toString('hex');
}
function isTeacher(cookieHeader) {
  const t = parseCookies(cookieHeader).hu_teacher;
  return !!(t && db().sessions[t]);
}
function studentFrom(cookieHeader) {
  const t = parseCookies(cookieHeader).hu_pupil;
  if (!t) return null;
  return Object.values(db().students).find((s) => s.token === t && !s.removed) || null;
}
const requireTeacher = (req, res, next) =>
  isTeacher(req.headers.cookie) ? next() : res.status(401).json({ error: 'Sign in as the teacher first' });

const JOIN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newJoinCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 5; i++) c += JOIN_ALPHABET[crypto.randomInt(JOIN_ALPHABET.length)];
    if (!Object.values(db().classes).some((k) => k.code === c)) return c;
  }
}

function liveOf(cls) {
  if (!cls.live) cls.live = { lessonId: null, questionId: null, board: { view: 'join', answerIds: [], showNames: false, range: 'today' } };
  if (!cls.live.hands) cls.live.hands = {};        // studentId -> time the hand went up
  if (cls.live.locked == null) cls.live.locked = false;
  if (!cls.settings) cls.settings = { helpHand: false };
  if (cls.settings.autoLeaderboard == null) cls.settings.autoLeaderboard = true; // leaderboard on iPads when answers close
  if (cls.settings.liveDrafts == null) cls.settings.liveDrafts = true;         // teacher sees answers as they are written
  if (cls.settings.blockPaste == null) cls.settings.blockPaste = true;         // pupils cannot paste into typed answers
  return cls.live;
}
const classQuestions = (lessonId) =>
  Object.values(db().questions).filter((q) => q.lessonId === lessonId).sort((a, b) => a.createdAt - b.createdAt);
const answersFor = (questionId) =>
  Object.values(db().answers).filter((a) => a.questionId === questionId);

// ---------- online pupils ----------
const online = new Map(); // studentId -> socket count
const isOnline = (sid) => (online.get(sid) || 0) > 0;

// ---------- snapshots ----------
function teacherSnapshot(classId) {
  const cls = db().classes[classId];
  if (!cls) return null;
  const live = liveOf(cls);
  const q = live.questionId ? db().questions[live.questionId] : null;
  const lesson = live.lessonId ? db().lessons[live.lessonId] : null;
  const students = Object.values(db().students)
    .filter((s) => s.classId === classId && !s.removed)
    .map((s) => ({ id: s.id, name: s.name, online: isOnline(s.id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const answers = q ? answersFor(q.id).map(publicAnswer).sort((a, b) => a.submittedAt - b.submittedAt) : [];
  const spotlight = (live.board.answerIds || [])
    .map((aid) => db().answers[aid]).filter(Boolean).map(publicAnswer);
  const askedItemIds = lesson && !lesson.endedAt ? classQuestions(lesson.id).map((x) => x.sourceItemId).filter(Boolean) : [];
  return {
    class: { id: cls.id, name: cls.name, code: cls.code, yearGroup: yearGroupOf(cls) },
    settings: cls.settings,
    locked: live.locked,
    hands: cls.settings.helpHand ? live.hands : {},
    askedItemIds,
    board: live.board,
    lesson: lesson && { id: lesson.id, title: lesson.title, startedAt: lesson.startedAt, endedAt: lesson.endedAt,
      questionCount: classQuestions(lesson.id).length },
    question: q,
    answers,
    tally: q && q.mode === 'choice' ? tallyFor(q) : null,
    spotlight,
    students,
    serverNow: now(),
  };
}
function publicAnswer(a) {
  const s = db().students[a.studentId];
  return { id: a.id, questionId: a.questionId, studentId: a.studentId, name: s ? s.name : 'Removed pupil',
    text: a.text, drawing: a.drawing, choice: a.choice, submittedAt: a.submittedAt, edits: a.edits || 0, starred: !!a.starred,
    feedback: a.feedback || '', pasteTries: a.pasteTries || 0 };
}
function tallyFor(q) {
  const counts = q.options.map(() => 0);
  for (const a of answersFor(q.id)) if (a.choice != null && counts[a.choice] != null) counts[a.choice]++;
  return counts;
}
function pupilQuestion(q) {
  if (!q) return null;
  return { id: q.id, text: q.text, mode: q.mode, options: q.options, reason: !!q.reason, image: q.image, closed: q.closed, endsAt: q.endsAt || null,
    revealed: !!q.revealed, correct: q.revealed ? q.correct : null };
}
function pupilState(student) {
  const cls = db().classes[student.classId];
  const live = liveOf(cls);
  const lesson = live.lessonId ? db().lessons[live.lessonId] : null;
  const q = live.questionId ? db().questions[live.questionId] : null;
  const mine = q ? answersFor(q.id).find((a) => a.studentId === student.id) : null;
  return {
    student: { id: student.id, name: student.name },
    class: { name: cls.name },
    lesson: lesson && { id: lesson.id, title: lesson.title, ended: !!lesson.endedAt },
    question: lesson && !lesson.endedAt ? pupilQuestion(q) : null,
    myAnswer: mine && { text: mine.text, drawing: mine.drawing, choice: mine.choice, starred: !!mine.starred, feedback: mine.feedback || '' },
    locked: !!live.locked && !!lesson && !lesson.endedAt,
    helpHand: !!cls.settings.helpHand && !!lesson && !lesson.endedAt,
    liveDrafts: !!cls.settings.liveDrafts,
    blockPaste: !!cls.settings.blockPaste,
    handUp: !!(cls.settings.helpHand && live.hands[student.id]),
    screen: lesson && !lesson.endedAt ? classScreen(cls, student, q, lesson) : null,
    serverNow: now(),
  };
}

// What the whole class sees on their iPads, as it appears to one pupil. Made of sections:
// - highlights: answers to the current question the teacher has highlighted (starred);
// - results: multiple-choice results, once shown or revealed;
// - leaderboard: when answers close (if the switch is on) or when the teacher shows it.
// The teacher's "Back to the question" (board.hold) clears it until the next highlight, close or show.
function classScreen(cls, student, q, lesson) {
  const b = liveOf(cls).board;
  if (b.hold) return null;
  const sections = [];
  const keyParts = [];

  if (b.view === 'results' && q && q.mode === 'choice') {
    const mine = answersFor(q.id).find((a) => a.studentId === student.id);
    sections.push({ type: 'results', questionText: q.text, options: q.options, tally: tallyFor(q),
      revealed: !!q.revealed, correct: q.revealed ? q.correct : null, myChoice: mine ? mine.choice : null });
    keyParts.push('res' + (q.revealed ? 'r' : ''));
  }

  const starred = q ? answersFor(q.id).filter((a) => a.starred).sort((x, y) => (x.starredAt || 0) - (y.starredAt || 0)) : [];
  if (starred.length && ['spotlight', 'leaderboard', 'results'].includes(b.view)) {
    sections.push({ type: 'highlights', questionText: q.text, answers: starred.map((a) => {
      const who = db().students[a.studentId];
      return { id: a.id, text: a.text, drawing: a.drawing, mine: a.studentId === student.id,
        choice: a.choice, choiceText: a.choice != null ? q.options[a.choice] : null,
        name: b.showNames && who ? who.name : null };
    }) });
    keyParts.push('hl:' + starred.map((a) => a.id).join(','));
  }

  const showBoard = b.view === 'leaderboard' || (b.view === 'spotlight' && q && q.closed && cls.settings.autoLeaderboard);
  if (showBoard) {
    const top = (rows) => rows.filter((r) => r.stars > 0).slice(0, 10).map((r) => ({ name: r.name, stars: r.stars, me: r.id === student.id }));
    const lessonRows = lessonLeaderboard(cls.id, lesson.id);
    const allRows = leaderboard(cls.id, 0);
    const meL = lessonRows.find((r) => r.id === student.id);
    const meA = allRows.find((r) => r.id === student.id);
    const yg = yearGroupOf(cls);
    let year = null;
    if (cls.settings.showYearGroup && yg) {
      year = { name: yg, rows: yearLeaderboard(yg, 0).filter((r) => r.stars > 0).slice(0, 10)
        .map((r) => ({ name: r.name, className: r.className, stars: r.stars, me: r.id === student.id })) };
    }
    sections.push({ type: 'leaderboard', lesson: top(lessonRows), all: top(allRows), year,
      me: { lesson: meL ? meL.stars : 0, all: meA ? meA.stars : 0 } });
    keyParts.push('lb');
  }

  if (!sections.length) return null;
  return { key: (q ? q.id : lesson.id) + '|' + keyParts.join('|'), sections };
}

// Stars per pupil in one lesson.
function lessonLeaderboard(classId, lessonId) {
  const rows = new Map();
  for (const s of Object.values(db().students)) {
    if (s.classId === classId && !s.removed) rows.set(s.id, { id: s.id, name: s.name, stars: 0 });
  }
  for (const a of Object.values(db().answers)) {
    if (a.lessonId !== lessonId || !a.starred) continue;
    const r = rows.get(a.studentId);
    if (r) r.stars++;
  }
  return [...rows.values()].sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name));
}

const pending = new Map();
function broadcast(classId) {
  if (pending.has(classId)) return;
  pending.set(classId, setTimeout(async () => {
    pending.delete(classId);
    io.to('t:' + classId).emit('snapshot', teacherSnapshot(classId));
    const sockets = await io.in('p:' + classId).fetchSockets();
    for (const s of sockets) {
      const st = db().students[s.data.studentId];
      if (st && !st.removed) s.emit('state', pupilState(st));
    }
  }, 40));
}

// ---------- teacher auth ----------
app.get('/api/auth', (req, res) => {
  res.json({ setup: !!db().auth, authed: isTeacher(req.headers.cookie) });
});
app.post('/api/setup', (req, res) => {
  if (db().auth) return res.status(400).json({ error: 'A teacher password is already set' });
  const pw = String(req.body.password || '');
  if (pw.length < 8) return res.status(400).json({ error: 'Use at least 8 characters' });
  const salt = store.id(16);
  db().auth = { salt, hash: hashPassword(pw, salt) };
  const token = store.id(24);
  db().sessions[token] = { createdAt: now() };
  store.save();
  setCookie(res, 'hu_teacher', token, 60);
  res.json({ ok: true });
});
const loginAttempts = new Map();
app.post('/api/login', (req, res) => {
  const ip = req.ip;
  const att = loginAttempts.get(ip) || { n: 0, t: now() };
  if (now() - att.t > 15 * 60e3) { att.n = 0; att.t = now(); }
  if (att.n >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes' });
  const a = db().auth;
  if (!a) return res.status(400).json({ error: 'Set a password first' });
  const ok = crypto.timingSafeEqual(Buffer.from(hashPassword(String(req.body.password || ''), a.salt), 'hex'), Buffer.from(a.hash, 'hex'));
  if (!ok) { att.n++; loginAttempts.set(ip, att); return res.status(401).json({ error: 'That password is not right' }); }
  loginAttempts.delete(ip);
  const token = store.id(24);
  db().sessions[token] = { createdAt: now() };
  store.save();
  setCookie(res, 'hu_teacher', token, 60);
  res.json({ ok: true });
});
app.post('/api/logout', (req, res) => {
  const t = parseCookies(req.headers.cookie).hu_teacher;
  if (t) { delete db().sessions[t]; store.save(); }
  setCookie(res, 'hu_teacher', '', 0);
  res.json({ ok: true });
});
app.post('/api/password', requireTeacher, (req, res) => {
  const a = db().auth;
  if (hashPassword(String(req.body.current || ''), a.salt) !== a.hash) return res.status(401).json({ error: 'Current password is not right' });
  const pw = String(req.body.password || '');
  if (pw.length < 8) return res.status(400).json({ error: 'Use at least 8 characters' });
  a.salt = store.id(16); a.hash = hashPassword(pw, a.salt);
  store.save();
  res.json({ ok: true });
});

// ---------- classes ----------
// Year group: set by the teacher, or worked out from the class name ("L6A" -> "L6", "U6E2" -> "U6", "12B Physics" -> "12").
function yearGroupOf(c) {
  if (typeof c.yearGroup === 'string') return c.yearGroup;
  const m = /^([A-Za-z]{0,3}\d{1,2})/.exec((c.name || '').trim());
  return m ? m[1].toUpperCase() : '';
}
// Top pupils across every (non-archived) class in a year group.
function yearLeaderboard(yearGroup, since) {
  if (!yearGroup) return [];
  const rows = [];
  for (const c of Object.values(db().classes)) {
    if (c.archived || yearGroupOf(c) !== yearGroup) continue;
    for (const r of leaderboard(c.id, since)) rows.push({ ...r, className: c.name });
  }
  return rows.sort((a, b) => b.stars - a.stars || b.answers - a.answers || a.name.localeCompare(b.name));
}

function classSummary(c) {
  const pupils = Object.values(db().students).filter((s) => s.classId === c.id && !s.removed).length;
  const lessons = Object.values(db().lessons).filter((l) => l.classId === c.id).length;
  return { id: c.id, name: c.name, code: c.code, archived: !!c.archived, createdAt: c.createdAt, pupils, lessons, yearGroup: yearGroupOf(c) };
}
app.get('/api/classes', requireTeacher, (req, res) => {
  res.json(Object.values(db().classes).sort((a, b) => a.createdAt - b.createdAt).map(classSummary));
});
app.post('/api/classes', requireTeacher, (req, res) => {
  const name = clean(req.body.name, 60);
  if (!name) return res.status(400).json({ error: 'Give the class a name' });
  const c = { id: store.id(), name, code: newJoinCode(), createdAt: now(), archived: false };
  liveOf(c);
  db().classes[c.id] = c;
  store.save();
  res.json(classSummary(c));
});
app.patch('/api/classes/:id', requireTeacher, (req, res) => {
  const c = db().classes[req.params.id];
  if (!c) return res.status(404).json({ error: 'Class not found' });
  if (req.body.name != null) c.name = clean(req.body.name, 60) || c.name;
  if (req.body.archived != null) c.archived = !!req.body.archived;
  if (req.body.newCode) c.code = newJoinCode();
  if (req.body.yearGroup != null) c.yearGroup = clean(req.body.yearGroup, 12).toUpperCase();
  store.save();
  broadcast(c.id);
  res.json(classSummary(c));
});

// Leaderboard: stars (highlighted answers) per pupil since a time.
app.get('/api/classes/:id/leaderboard', requireTeacher, (req, res) => {
  const c = db().classes[req.params.id];
  if (!c) return res.status(404).json({ error: 'Class not found' });
  res.json(leaderboard(c.id, Number(req.query.since) || 0));
});
function leaderboard(classId, since) {
  const rows = new Map();
  for (const s of Object.values(db().students)) {
    if (s.classId === classId && !s.removed) rows.set(s.id, { id: s.id, name: s.name, stars: 0, answers: 0, lastStar: 0 });
  }
  for (const a of Object.values(db().answers)) {
    const r = rows.get(a.studentId);
    if (!r || a.classId !== classId) continue;
    if (a.submittedAt >= since) r.answers++;
    if (a.starred && a.starredAt >= since) { r.stars++; r.lastStar = Math.max(r.lastStar, a.starredAt); }
  }
  // Full marks in a blitz quiz also earns a star.
  for (const [sid, times] of quizzes.starsFor(classId, since)) {
    const r = rows.get(sid);
    if (r) { r.stars += times.length; r.lastStar = Math.max(r.lastStar, ...times); }
  }
  return [...rows.values()].sort((a, b) => b.stars - a.stars || b.answers - a.answers || a.name.localeCompare(b.name));
}

// Lessons list + records
app.get('/api/classes/:id/lessons', requireTeacher, (req, res) => {
  const list = Object.values(db().lessons).filter((l) => l.classId === req.params.id)
    .sort((a, b) => b.startedAt - a.startedAt)
    .map((l) => {
      const qs = classQuestions(l.id);
      const ans = qs.reduce((n, q) => n + answersFor(q.id).length, 0);
      const stars = qs.reduce((n, q) => n + answersFor(q.id).filter((a) => a.starred).length, 0);
      return { id: l.id, title: l.title, startedAt: l.startedAt, endedAt: l.endedAt, questions: qs.length, answers: ans, stars };
    });
  res.json(list);
});
app.get('/api/lessons/:id/record.pdf', requireTeacher, (req, res) => {
  const lesson = db().lessons[req.params.id];
  if (!lesson) return res.status(404).send('Lesson not found');
  sendPdf(res, lesson, null);
});

// Pupils
app.get('/api/classes/:id/pupils', requireTeacher, (req, res) => {
  res.json(leaderboard(req.params.id, 0).map((r) => ({ ...r, online: isOnline(r.id), hasPin: !!(db().students[r.id] || {}).pin })));
});
app.patch('/api/pupils/:id', requireTeacher, (req, res) => {
  const s = db().students[req.params.id];
  if (!s) return res.status(404).json({ error: 'Pupil not found' });
  if (req.body.name != null) {
    const n = clean(req.body.name, 40);
    if (n) { s.name = n; s.nameKey = nameKey(n); }
  }
  store.save();
  broadcast(s.classId);
  res.json({ ok: true });
});
// Add pupils from a pasted list (one name per line). Existing names are skipped.
app.post('/api/classes/:id/pupils', requireTeacher, (req, res) => {
  const cls = db().classes[req.params.id];
  if (!cls) return res.status(404).json({ error: 'Class not found' });
  const names = String(req.body.names || '').split(/\r?\n/).map((n) => clean(n, 40)).filter((n) => n.length >= 2);
  let added = 0;
  for (const name of names) {
    const key = nameKey(name);
    if (Object.values(db().students).some((x) => x.classId === cls.id && x.nameKey === key && !x.removed)) continue;
    const s = { id: store.id(), classId: cls.id, name, nameKey: key, token: store.id(24), createdAt: now() };
    db().students[s.id] = s;
    added++;
  }
  store.save();
  broadcast(cls.id);
  res.json({ ok: true, added, skipped: names.length - added });
});

// Sign a pupil out of every device (answers, stars and PIN are kept). For shared or wrong iPads.
app.post('/api/pupils/:id/sign-out', requireTeacher, (req, res) => {
  const s = db().students[req.params.id];
  if (!s) return res.status(404).json({ error: 'Pupil not found' });
  s.token = store.id(24);
  for (const sock of io.sockets.sockets.values()) if (sock.data.studentId === s.id) { sock.emit('signedOut'); sock.disconnect(true); }
  store.save();
  broadcast(s.classId);
  res.json({ ok: true });
});

// Reset a pupil's PIN: signs them out everywhere; they choose a new PIN next time they join.
app.post('/api/pupils/:id/reset-pin', requireTeacher, (req, res) => {
  const s = db().students[req.params.id];
  if (!s) return res.status(404).json({ error: 'Pupil not found' });
  s.pin = null;
  s.token = store.id(24);
  pinFails.delete(s.id);
  for (const sock of io.sockets.sockets.values()) if (sock.data.studentId === s.id) { sock.emit('signedOut'); sock.disconnect(true); }
  store.save();
  broadcast(s.classId);
  res.json({ ok: true });
});

// Merge two records of the same pupil (e.g. "Sam" and "Sam K"). Answers, drawings and stars move across.
app.post('/api/pupils/:id/merge', requireTeacher, (req, res) => {
  const from = db().students[req.params.id];
  const into = db().students[req.body.intoId];
  if (!from || !into || from.id === into.id || from.classId !== into.classId) return res.status(400).json({ error: 'Pick another pupil in the same class' });
  quizzes.mergePupil(from.id, into.id);
  const intoQs = new Set(Object.values(db().answers).filter((a) => a.studentId === into.id).map((a) => a.questionId));
  let moved = 0;
  for (const a of Object.values(db().answers)) {
    if (a.studentId !== from.id) continue;
    if (intoQs.has(a.questionId)) {
      // Both answered the same question: keep the one already on the target, unless only this one was starred.
      const other = Object.values(db().answers).find((x) => x.studentId === into.id && x.questionId === a.questionId);
      if (a.starred && !other.starred) {
        if (other.drawing) store.removeMedia(other.drawing);
        delete db().answers[other.id];
        a.studentId = into.id; moved++;
      } else {
        if (a.drawing) store.removeMedia(a.drawing);
        delete db().answers[a.id];
      }
    } else { a.studentId = into.id; moved++; }
  }
  const cls = db().classes[from.classId];
  if (cls) delete liveOf(cls).hands[from.id];
  for (const sock of io.sockets.sockets.values()) if (sock.data.studentId === from.id) { sock.emit('signedOut'); sock.disconnect(true); }
  feedback.onPupilMerged(from.id, into.id);
  homework.onPupilMerged(from.id, into.id);
  delete db().students[from.id];
  store.save();
  broadcast(into.classId);
  res.json({ ok: true, moved });
});

// Remove a pupil and permanently delete everything they have written (answers, drawings, stars).
app.delete('/api/pupils/:id', requireTeacher, (req, res) => {
  const s = db().students[req.params.id];
  if (!s) return res.status(404).json({ error: 'Pupil not found' });
  let deleted = 0;
  for (const a of Object.values(db().answers)) {
    if (a.studentId !== s.id) continue;
    if (a.drawing) store.removeMedia(a.drawing);
    delete db().answers[a.id];
    deleted++;
  }
  const cls = db().classes[s.classId];
  if (cls) {
    const live = liveOf(cls);
    delete live.hands[s.id];
    live.board.answerIds = (live.board.answerIds || []).filter((x) => db().answers[x]);
  }
  for (const sock of io.sockets.sockets.values()) if (sock.data.studentId === s.id) { sock.emit('removed'); sock.disconnect(true); }
  feedback.onPupilDeleted(s.id);
  homework.onPupilDeleted(s.id);
  quizzes.removePupil(s.id);
  delete db().students[s.id];
  store.save();
  broadcast(s.classId);
  res.json({ ok: true, deletedAnswers: deleted });
});

// Question images
app.post('/api/upload', requireTeacher, (req, res) => {
  try { res.json({ file: store.saveMedia('q', req.body.dataUrl, 8e6) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------- question sets (prepared before the lesson, reusable across classes) ----------
// Drops blank options and keeps "correct" pointing at the same option.
function cleanOptions(raw, correctIdx, keepBlanks) {
  const list = (Array.isArray(raw) ? raw : []).slice(0, 6).map((o, i) => ({ o: clean(o, 200), i }));
  const kept = keepBlanks ? list : list.filter((x) => x.o);
  const pos = kept.findIndex((x) => x.i === correctIdx);
  return { options: kept.map((x) => x.o), correct: Number.isInteger(correctIdx) && pos >= 0 ? pos : null };
}
function cleanItem(it) {
  const mode = ['text', 'draw', 'either', 'choice'].includes(it.mode) ? it.mode : 'either';
  // Sets are edited live, so blank options are kept here and dropped when the question is asked.
  const { options, correct } = mode === 'choice' ? cleanOptions(it.options, it.correct, true) : { options: [], correct: null };
  const image = it.image && String(it.image).startsWith('q_') && store.mediaPath(it.image) ? it.image : null;
  return { id: /^[\w-]{6,30}$/.test(it.id || '') ? it.id : store.id(), text: clean(it.text, 1000), mode, options, correct, reason: mode === 'choice' && !!it.reason, image };
}
app.get('/api/sets', requireTeacher, (req, res) => {
  res.json(Object.values(db().sets).sort((a, b) => b.updatedAt - a.updatedAt));
});
app.post('/api/sets', requireTeacher, (req, res) => {
  const set = { id: store.id(), title: clean(req.body.title, 100) || 'Untitled set', createdAt: now(), updatedAt: now(),
    items: (Array.isArray(req.body.items) ? req.body.items : []).slice(0, 200).map(cleanItem) };
  db().sets[set.id] = set;
  store.save();
  res.json(set);
});
app.put('/api/sets/:id', requireTeacher, (req, res) => {
  const set = db().sets[req.params.id];
  if (!set) return res.status(404).json({ error: 'Set not found' });
  if (req.body.title != null) set.title = clean(req.body.title, 100) || set.title;
  if (Array.isArray(req.body.items)) set.items = req.body.items.slice(0, 200).map(cleanItem);
  set.updatedAt = now();
  store.save();
  res.json(set);
});
app.delete('/api/sets/:id', requireTeacher, (req, res) => {
  delete db().sets[req.params.id];
  store.save();
  res.json({ ok: true });
});
// PowerPoint import: returns each slide's text and first picture so the teacher can pick questions.
app.post('/api/import-pptx', requireTeacher, express.raw({ limit: '80mb', type: '*/*' }), (req, res) => {
  try { res.json(require('./pptx').readSlides(req.body, (buf, ext) => store.saveMediaBuffer('q', buf, ext))); }
  catch (e) { res.status(400).json({ error: e.message || 'Could not read that PowerPoint' }); }
});

// Media: question images are visible to everyone in the class; handwritten answers
// only to the teacher and the pupil who wrote them.
app.get('/media/:file', (req, res) => {
  const f = req.params.file;
  const p = store.mediaPath(f);
  if (!p) return res.status(404).end();
  if (f.startsWith('a_') && !isTeacher(req.headers.cookie)) {
    const st = studentFrom(req.headers.cookie);
    const ans = st && Object.values(db().answers).find((a) => a.drawing === f);
    const own = ans && ans.studentId === st.id;
    // Classmates may see a handwritten answer only while the teacher is showing it to the class.
    const cls = ans && db().classes[ans.classId];
    const shown = cls && st.classId === cls.id && liveOf(cls).board.view === 'spotlight' && (cls.live.board.answerIds || []).includes(ans.id);
    if (!own && !shown) return res.status(403).end();
  }
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(p);
});

// Homework feedback (Feedback tab for pupils; see feedback.js)
const feedback = require('./feedback')(app, { store, db, requireTeacher, studentFrom, clean, now, io });
// Homework answered on Hands Up (Homework tab; see homework.js)
const homework = require('./homework')(app, { store, db, requireTeacher, studentFrom, clean, now, io });

// Backup / restore
app.get('/api/backup', requireTeacher, (req, res) => {
  const d = new Date().toISOString().slice(0, 10);
  res.set('Content-Type', 'application/json');
  res.set('Content-Disposition', `attachment; filename="hands-up-backup-${d}.json"`);
  res.send(store.exportBackup());
});
app.post('/api/restore', requireTeacher, express.text({ limit: '500mb', type: '*/*' }), (req, res) => {
  try {
    store.importBackup(req.body);
    for (const c of Object.values(db().classes)) broadcast(c.id);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------- pupils ----------
// Joining: class code -> tap your name from the class list -> PIN.
// The first time a pupil uses their name they choose a 4-digit PIN; after that the name needs it.
// Their iPad remembers them (cookie), so the PIN is only needed on a new or shared device.
const classByCode = (raw) => {
  const code = clean(raw, 10).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return Object.values(db().classes).find((c) => c.code === code && !c.archived);
};
const classPupils = (classId) => Object.values(db().students)
  .filter((s) => s.classId === classId && !s.removed).sort((a, b) => a.name.localeCompare(b.name));
const pinHash = (pin, salt) => crypto.scryptSync(String(pin), salt, 24).toString('hex');
const pinFails = new Map(); // studentId -> { n, until }

app.post('/api/class-lookup', (req, res) => {
  const cls = classByCode(req.body.code);
  if (!cls) return res.status(404).json({ error: 'No class has that code. Check the code on the board' });
  res.json({ className: cls.name, pupils: classPupils(cls.id).map((s) => ({ id: s.id, name: s.name, hasPin: !!s.pin })) });
});

app.post('/api/join', (req, res) => {
  const cls = classByCode(req.body.code);
  if (!cls) return res.status(404).json({ error: 'No class has that code. Check the code on the board' });
  let s = null;
  if (req.body.studentId) {
    s = db().students[req.body.studentId];
    if (!s || s.classId !== cls.id || s.removed) return res.status(404).json({ error: 'That name is no longer on the list. Ask your teacher' });
  } else {
    const name = clean(req.body.name, 40);
    if (name.length < 2) return res.status(400).json({ error: 'Type your name (at least 2 letters)' });
    s = Object.values(db().students).find((x) => x.classId === cls.id && x.nameKey === nameKey(name) && !x.removed);
    if (!s) s = { id: store.id(), classId: cls.id, name, nameKey: nameKey(name), token: store.id(24), createdAt: now() };
  }
  const pin = String(req.body.pin || '');
  if (!/^\d{4}$/.test(pin)) return res.status(400).json({ error: 'Your PIN is 4 numbers' });

  if (s.pin) {
    const f = pinFails.get(s.id);
    if (f && f.until > now()) {
      const mins = Math.ceil((f.until - now()) / 60e3);
      return res.status(429).json({ error: `Too many wrong PINs. Try again in ${mins} ${mins === 1 ? 'minute' : 'minutes'}, or ask your teacher to reset it` });
    }
    if (pinHash(pin, s.pin.salt) !== s.pin.hash) {
      const n = (f && f.until <= now() ? 0 : (f ? f.n : 0)) + 1;
      pinFails.set(s.id, { n, until: n >= 5 ? now() + 10 * 60e3 : 0 });
      return res.status(401).json({ error: n >= 5 ? 'Too many wrong PINs. Wait 10 minutes or ask your teacher to reset it'
        : 'That PIN is not right. If you have forgotten it, ask your teacher to reset it' });
    }
    pinFails.delete(s.id);
  } else {
    const salt = store.id(8);
    s.pin = { salt, hash: pinHash(pin, salt) };
  }
  db().students[s.id] = s;
  store.save();
  setCookie(res, 'hu_pupil', s.token, 365);
  broadcast(cls.id);
  res.json({ ok: true, name: s.name, className: cls.name });
});
app.get('/api/me', (req, res) => {
  const s = studentFrom(req.headers.cookie);
  if (!s) return res.json({ joined: false });
  const cls = db().classes[s.classId];
  res.json({ joined: true, name: s.name, className: cls.name, code: cls.code });
});
app.post('/api/leave', (req, res) => {
  setCookie(res, 'hu_pupil', '', 0);
  res.json({ ok: true });
});
// The pupil's own lessons (any lesson in their class since they joined, or that they answered in).
app.get('/api/me/lessons', (req, res) => {
  const s = studentFrom(req.headers.cookie);
  if (!s) return res.status(401).json({ error: 'Join your class first' });
  const list = Object.values(db().lessons).filter((l) => l.classId === s.classId)
    .map((l) => {
      const qs = classQuestions(l.id);
      const mine = qs.map((q) => answersFor(q.id).find((a) => a.studentId === s.id)).filter(Boolean);
      return { id: l.id, title: l.title, startedAt: l.startedAt, endedAt: l.endedAt, questions: qs.length,
        answered: mine.length, stars: mine.filter((a) => a.starred).length, attended: mine.length > 0 || (l.endedAt || now()) >= s.createdAt };
    })
    .filter((l) => l.attended && l.questions > 0)
    .sort((a, b) => b.startedAt - a.startedAt);
  res.json(list);
});
app.get('/api/me/lessons/:id/notes.pdf', (req, res) => {
  const s = studentFrom(req.headers.cookie);
  if (!s) return res.status(401).send('Join your class first');
  const lesson = db().lessons[req.params.id];
  if (!lesson || lesson.classId !== s.classId) return res.status(404).send('Lesson not found');
  sendPdf(res, lesson, s);
});

function sendPdf(res, lesson, student) {
  const cls = db().classes[lesson.classId];
  const questions = classQuestions(lesson.id).map((q) => ({
    ...q,
    answers: answersFor(q.id).map(publicAnswer).sort((a, b) => a.submittedAt - b.submittedAt),
    tally: q.mode === 'choice' ? tallyFor(q) : null,
  }));
  const d = new Date(lesson.startedAt).toISOString().slice(0, 10);
  const who = student ? student.name.replace(/[^\w-]+/g, '-') : 'class-record';
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${cls.name.replace(/[^\w-]+/g, '-')}-${d}-${who}.pdf"`);
  try {
    lessonPdf(res, { className: cls.name, lesson, questions, student, mediaPath: store.mediaPath });
  } catch (e) {
    console.error('PDF failed:', e);
    if (!res.headersSent) res.status(500).type('text/plain').send('The lesson notes could not be made. Ask your teacher to check the server log.');
  }
}

// ---------- blitz quizzes (any time, outside lessons) ----------
const quizzes = require('./quiz')({ app, io, store, requireTeacher, studentFrom, clean, now, broadcast });

// ---------- live drafts (teacher-only, memory only) ----------
const drafts = new Map(); // classId -> Map(studentId -> draft)
function clearDraft(classId, studentId) {
  const m = drafts.get(classId);
  if (m && m.delete(studentId)) io.to('t:' + classId).emit('draft', { studentId, cleared: true });
}
function currentDrafts(classId) {
  const cls = db().classes[classId];
  const qid = cls && liveOf(cls).questionId;
  return [...(drafts.get(classId) || new Map()).values()].filter((d) => d.questionId === qid);
}

// ---------- closing answers and timers ----------
// Closing answers puts the leaderboard on every iPad (unless the teacher has turned that off),
// along with any highlighted answers.
function setClosed(cls, q, closed, quiet) {
  const live = liveOf(cls);
  q.closed = closed;
  if (closed) { drafts.delete(cls.id); io.to('t:' + cls.id).emit('drafts', []); }
  if (closed) { clearTimer(cls.id); if (q.endsAt && q.endsAt > now()) q.endsAt = now(); }
  else if (q.endsAt && q.endsAt <= now()) q.endsAt = null;
  if (closed && cls.settings.autoLeaderboard) live.board = { ...live.board, view: 'leaderboard', hold: false };
  // Reopening answers takes pupils back to answering (highlights can be shown again from the teacher screen).
  if (!closed && ['leaderboard', 'spotlight', 'results'].includes(live.board.view)) live.board = { ...live.board, view: 'question', hold: false };
  if (!quiet) { store.save(); broadcast(cls.id); }
}
const timers = new Map(); // classId -> timeout
const GRACE_MS = 1500;    // pupils' unsent work is auto-sent just before the end; allow it to arrive
function clearTimer(classId) { clearTimeout(timers.get(classId)); timers.delete(classId); }
function scheduleTimer(cls, q) {
  clearTimer(cls.id);
  if (!q.endsAt) return;
  timers.set(cls.id, setTimeout(() => {
    timers.delete(cls.id);
    const live = liveOf(cls);
    if (live.questionId === q.id && !q.closed && q.endsAt && q.endsAt <= now()) setClosed(cls, q, true);
  }, Math.max(0, q.endsAt - now()) + GRACE_MS));
}
// After a restart, pick up any timers that were running.
for (const cls of Object.values(db().classes)) {
  const q = cls.live && db().questions[cls.live.questionId];
  if (q && q.endsAt && !q.closed) scheduleTimer(cls, q);
}

// ---------- sockets ----------
// Changes every time the server starts (e.g. after an update), so open pages know to reload.
const VERSION = String(Date.now());
io.on('connection', (socket) => {
  socket.emit('version', VERSION);
  const cookie = socket.handshake.headers.cookie;
  const teacher = isTeacher(cookie);

  // Pupil connection
  const st = studentFrom(cookie);
  if (st && socket.handshake.auth.role === 'pupil') {
    socket.data.studentId = st.id;
    socket.join('p:' + st.classId);
    online.set(st.id, (online.get(st.id) || 0) + 1);
    socket.emit('state', pupilState(st));
    broadcast(st.classId);
    socket.on('disconnect', () => {
      online.set(st.id, Math.max(0, (online.get(st.id) || 1) - 1));
      broadcast(st.classId);
    });

    socket.on('hand', (up, ack = () => {}) => {
      const s = db().students[st.id];
      const cls = s && db().classes[s.classId];
      if (!cls) return ack({ error: 'Join your class first' });
      const live = liveOf(cls);
      if (!cls.settings.helpHand) return ack({ error: 'Your teacher has not turned this on' });
      if (up) live.hands[s.id] = now(); else delete live.hands[s.id];
      store.save();
      broadcast(cls.id);
      ack({ ok: true });
    });

    socket.on('answer', (msg, ack = () => {}) => {
      const s = db().students[st.id];
      if (!s || s.removed) return ack({ error: 'You have been removed from this class' });
      const cls = db().classes[s.classId];
      const live = liveOf(cls);
      if (live.locked) return ack({ error: 'Pens down. Your teacher has paused answers' });
      const q = db().questions[msg && msg.questionId];
      if (!q || q.id !== live.questionId) return ack({ error: 'That question has finished' });
      if (q.closed) return ack({ error: 'Your teacher has closed answers for this question' });
      if (q.endsAt && now() > q.endsAt + GRACE_MS) return ack({ error: "Time's up. Answers are closed" });
      let a = answersFor(q.id).find((x) => x.studentId === s.id);
      const isNew = !a;
      if (!a) a = { id: store.id(), questionId: q.id, lessonId: q.lessonId, classId: cls.id, studentId: s.id, text: '', drawing: null, choice: null, edits: 0 };
      try {
        let choice = null;
        if (q.mode === 'choice') {
          choice = Number(msg.choice);
          if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return ack({ error: 'Pick one of the options' });
        }
        // Written part: any non-choice question, or a multiple-choice question that asks for a reason.
        const needsWriting = q.mode !== 'choice' || q.reason;
        if (needsWriting) {
          const text = clean(msg.text, 2000);
          const keepOld = !msg.drawing && !msg.clearDrawing ? a.drawing : null;
          if (msg.drawing && q.mode === 'text') return ack({ error: 'This question is typed answers only' });
          if (q.mode === 'draw' && !msg.drawing && !keepOld) return ack({ error: 'This question needs a handwritten answer' });
          if (!text && !msg.drawing && !keepOld) {
            return ack({ error: q.mode === 'choice' ? 'Give a reason for your answer, then send it' : 'Your answer is empty' });
          }
          let drawing = keepOld;
          if (msg.drawing) {
            drawing = store.saveMedia('a', msg.drawing, 3e6);
            if (a.drawing) store.removeMedia(a.drawing);
          } else if (msg.clearDrawing && a.drawing) {
            store.removeMedia(a.drawing);
          }
          a.text = q.mode === 'draw' ? '' : text;
          a.drawing = drawing;
        }
        if (q.mode === 'choice') a.choice = choice;
      } catch (e) { return ack({ error: e.message }); }
      if (!isNew) a.edits = (a.edits || 0) + 1;
      const tries = Math.min(99, Math.max(0, Number(msg.pasteTries) || 0));
      if (tries) a.pasteTries = Math.max(a.pasteTries || 0, tries);
      a.submittedAt = now();
      db().answers[a.id] = a;
      store.save();
      clearDraft(cls.id, s.id);
      broadcast(cls.id);
      ack({ ok: true });
    });

    // Work in progress, shown live to the teacher only. Kept in memory, never saved.
    socket.on('draft', (msg) => {
      const s = db().students[st.id];
      const cls = s && db().classes[s.classId];
      if (!cls || !cls.settings.liveDrafts || !msg) return;
      const live = liveOf(cls);
      const q = db().questions[msg.questionId];
      if (!q || q.id !== live.questionId || q.closed || live.locked) return;
      const last = (drafts.get(cls.id) || new Map()).get(s.id);
      if (last && now() - last.at < 250) return; // rate limit
      const sketch = typeof msg.sketch === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(msg.sketch) && msg.sketch.length < 300000
        ? msg.sketch : (msg.sketch === null ? null : last && last.questionId === q.id ? last.sketch : null);
      const d = { studentId: s.id, name: s.name, questionId: q.id, text: clean(msg.text, 2000),
        choice: Number.isInteger(msg.choice) && msg.choice >= 0 && msg.choice < q.options.length ? msg.choice : null,
        sketch, at: now(), pasteTries: Math.min(99, Math.max(0, Number(msg.pasteTries) || 0)) };
      if (!d.text && !d.sketch && d.choice == null) { clearDraft(cls.id, s.id); return; }
      if (!drafts.has(cls.id)) drafts.set(cls.id, new Map());
      drafts.get(cls.id).set(s.id, d);
      io.to('t:' + cls.id).emit('draft', d);
    });
    return;
  }

  if (!teacher || socket.handshake.auth.role !== 'teacher') {
    socket.emit('auth-required');
    return;
  }

  // Teacher / board connection
  let classId = null;
  const own = (cid) => cid && db().classes[cid];
  const touch = (cid) => { store.save(); broadcast(cid); };

  socket.on('watch', (cid, ack = () => {}) => {
    if (!own(cid)) return ack({ error: 'Class not found' });
    if (classId) socket.leave('t:' + classId);
    classId = cid;
    socket.join('t:' + cid);
    ack({ ok: true, snapshot: teacherSnapshot(cid), drafts: currentDrafts(cid) });
  });

  function currentLesson(cls) {
    const live = liveOf(cls);
    let l = live.lessonId && db().lessons[live.lessonId];
    if (!l || l.endedAt) {
      l = { id: store.id(), classId: cls.id, title: '', startedAt: now(), endedAt: null };
      db().lessons[l.id] = l;
      live.lessonId = l.id;
    }
    return l;
  }

  socket.on('question:post', (m, ack = () => {}) => {
    const cls = own(classId);
    if (!cls) return ack({ error: 'Open a class first' });
    const mode = ['text', 'draw', 'either', 'choice'].includes(m.mode) ? m.mode : 'either';
    const text = clean(m.text, 1000);
    let options = [];
    let correct = null;
    if (mode === 'choice') {
      const raw = (Array.isArray(m.options) ? m.options : []).slice(0, 6);
      if (raw.length >= 2 && raw.every((o) => !clean(o, 200))) {
        // Letters only: the options are on the teacher's slide, pupils just see A, B, C...
        options = raw.map(() => '');
        correct = Number.isInteger(m.correct) && m.correct >= 0 && m.correct < options.length ? m.correct : null;
      } else {
        ({ options, correct } = cleanOptions(m.options, m.correct));
        if (options.length < 2) return ack({ error: 'Add at least two options, or leave them all blank to use letters only' });
      }
    }
    const image = m.image && store.mediaPath(m.image) && m.image.startsWith('q_') ? m.image : null;
    // A question with no text is fine: pupils are told to answer the question on the board.
    const lesson = currentLesson(cls);
    const live = liveOf(cls);
    if (live.questionId && db().questions[live.questionId]) db().questions[live.questionId].closed = true;
    clearTimer(cls.id);
    const timer = Math.max(0, Math.min(1800, Number(m.timer) || 0));
    const sourceItemId = typeof m.sourceItemId === 'string' ? m.sourceItemId.slice(0, 30) : null;
    const reason = mode === 'choice' && !!m.reason;
    const q = { id: store.id(), classId: cls.id, lessonId: lesson.id, text, mode, options, correct, reason, revealed: false, image,
      createdAt: now(), closed: false, sourceItemId, endsAt: timer ? now() + timer * 1000 : null };
    db().questions[q.id] = q;
    live.questionId = q.id;
    live.board = { ...live.board, view: 'question', answerIds: [], hold: false };
    drafts.delete(cls.id);
    io.to('t:' + cls.id).emit('drafts', []);
    if (q.endsAt) scheduleTimer(cls, q);
    touch(cls.id);
    ack({ ok: true });
  });

  socket.on('question:close', (closed, ack = () => {}) => {
    const cls = own(classId);
    const q = cls && db().questions[liveOf(cls).questionId];
    if (!q) return ack({ error: 'No question is live' });
    setClosed(cls, q, !!closed);
    ack({ ok: true });
  });

  // Timer: { seconds } starts (or restarts) it, { add } adds time, { stop: true } stops it.
  socket.on('timer', (m, ack = () => {}) => {
    const cls = own(classId);
    const q = cls && db().questions[liveOf(cls).questionId];
    if (!q) return ack({ error: 'No question is live' });
    if (m && m.stop) { q.endsAt = null; clearTimer(cls.id); }
    else {
      const add = Math.max(0, Math.min(1800, Number(m && (m.seconds || m.add)) || 0));
      if (!add) return ack({ error: 'Choose a time' });
      const base = m.add && q.endsAt && q.endsAt > now() ? q.endsAt : now();
      if (q.closed) setClosed(cls, q, false, true);
      q.endsAt = base + add * 1000;
      scheduleTimer(cls, q);
    }
    touch(cls.id);
    ack({ ok: true });
  });

  socket.on('choice:reveal', (revealed, ack = () => {}) => {
    const cls = own(classId);
    const q = cls && db().questions[liveOf(cls).questionId];
    if (!q || q.mode !== 'choice') return ack({ error: 'No multiple-choice question is live' });
    if (q.correct == null && revealed) return ack({ error: 'Mark the correct option first' });
    q.revealed = !!revealed;
    if (revealed) { q.closed = true; liveOf(cls).board = { ...cls.live.board, view: 'results' }; }
    touch(cls.id);
    ack({ ok: true });
  });

  socket.on('choice:correct', (idx, ack = () => {}) => {
    const cls = own(classId);
    const q = cls && db().questions[liveOf(cls).questionId];
    if (!q || q.mode !== 'choice' || !Number.isInteger(idx) || idx < 0 || idx >= q.options.length) return ack({ error: 'Not possible' });
    q.correct = idx;
    touch(cls.id);
    ack({ ok: true });
  });

  socket.on('answer:star', (m, ack = () => {}) => {
    const a = db().answers[m && m.answerId];
    if (!a || !own(a.classId)) return ack({ error: 'Answer not found' });
    a.starred = !!m.starred;
    a.starredAt = a.starred ? now() : null;
    // Highlighting an answer to the current question shows it on every pupil's iPad straight away.
    const scls = db().classes[a.classId];
    const slive = liveOf(scls);
    if (a.questionId === slive.questionId) {
      const ids = answersFor(a.questionId).filter((x) => x.starred).sort((x, y) => x.starredAt - y.starredAt).map((x) => x.id);
      slive.board = { ...slive.board, answerIds: ids, hold: false };
      if (a.starred && !['leaderboard', 'results'].includes(slive.board.view)) slive.board.view = 'spotlight';
      if (!ids.length && slive.board.view === 'spotlight') slive.board.view = 'question';
    }
    touch(a.classId);
    // Other classes in the same year group showing the year-group top 10 get the new star too.
    const yg = yearGroupOf(db().classes[a.classId]);
    for (const c of Object.values(db().classes)) {
      if (c.id !== a.classId && c.settings && c.settings.showYearGroup && yearGroupOf(c) === yg) broadcast(c.id);
    }
    ack({ ok: true });
  });

  socket.on('board:set', (m, ack = () => {}) => {
    const cls = own(classId);
    if (!cls) return ack({ error: 'Open a class first' });
    const live = liveOf(cls);
    const b = { ...live.board };
    if (['join', 'question', 'results', 'spotlight', 'leaderboard', 'blank'].includes(m.view)) b.view = m.view;
    b.hold = m.view === 'question' ? !!m.hold : (m.view ? false : !!b.hold);
    if (Array.isArray(m.answerIds)) b.answerIds = m.answerIds.filter((x) => db().answers[x] && db().answers[x].classId === cls.id).slice(0, 12);
    if (m.showNames != null) b.showNames = !!m.showNames;
    if (['today', '7', '30', 'all'].includes(m.range)) b.range = m.range;
    if (m.since != null) b.since = Number(m.since) || 0;
    live.board = b;
    touch(cls.id);
    ack({ ok: true });
  });

  socket.on('answer:feedback', (m, ack = () => {}) => {
    const a = db().answers[m && m.answerId];
    if (!a || !own(a.classId)) return ack({ error: 'Answer not found' });
    a.feedback = clean(m.text, 300);
    a.feedbackAt = a.feedback ? now() : null;
    touch(a.classId);
    ack({ ok: true });
  });

  socket.on('pens', (locked, ack = () => {}) => {
    const cls = own(classId);
    if (!cls) return ack({ error: 'Open a class first' });
    liveOf(cls).locked = !!locked;
    touch(cls.id);
    ack({ ok: true });
  });

  socket.on('settings', (m, ack = () => {}) => {
    const cls = own(classId);
    if (!cls) return ack({ error: 'Open a class first' });
    liveOf(cls);
    if (m.helpHand != null) {
      cls.settings.helpHand = !!m.helpHand;
      if (!cls.settings.helpHand) cls.live.hands = {};
    }
    if (m.autoLeaderboard != null) cls.settings.autoLeaderboard = !!m.autoLeaderboard;
    if (m.showYearGroup != null) cls.settings.showYearGroup = !!m.showYearGroup;
    if (m.blockPaste != null) cls.settings.blockPaste = !!m.blockPaste;
    if (m.liveDrafts != null) {
      cls.settings.liveDrafts = !!m.liveDrafts;
      if (!cls.settings.liveDrafts) { drafts.delete(cls.id); io.to('t:' + cls.id).emit('drafts', []); }
    }
    touch(cls.id);
    ack({ ok: true });
  });

  socket.on('hand:lower', (studentId, ack = () => {}) => {
    const cls = own(classId);
    if (!cls) return ack({ error: 'Open a class first' });
    if (studentId === '*') cls.live.hands = {}; else delete liveOf(cls).hands[studentId];
    touch(cls.id);
    ack({ ok: true });
  });

  socket.on('leaderboard', (m, ack = () => {}) => {
    const cls = own(classId);
    if (!cls) return ack({ error: 'Open a class first' });
    const since = Number(typeof m === 'object' && m ? m.since : m) || 0;
    if (m && m.scope === 'year') return ack({ ok: true, yearGroup: yearGroupOf(cls), rows: yearLeaderboard(yearGroupOf(cls), since) });
    ack({ ok: true, rows: leaderboard(classId, since) });
  });

  socket.on('lesson:title', (title, ack = () => {}) => {
    const cls = own(classId);
    const l = cls && db().lessons[liveOf(cls).lessonId];
    if (!l) return ack({ error: 'No lesson yet' });
    l.title = clean(title, 100);
    touch(cls.id);
    ack({ ok: true });
  });

  socket.on('lesson:end', (_, ack = () => {}) => {
    const cls = own(classId);
    const live = cls && liveOf(cls);
    const l = live && db().lessons[live.lessonId];
    if (!l || l.endedAt) return ack({ error: 'No lesson is running' });
    l.endedAt = now();
    const q = db().questions[live.questionId];
    if (q) q.closed = true;
    live.questionId = null;
    clearTimer(cls.id);
    drafts.delete(cls.id);
    io.to('t:' + cls.id).emit('drafts', []);
    live.locked = false;
    live.hands = {};
    live.board = { ...live.board, view: 'join', answerIds: [] };
    touch(cls.id);
    io.to('p:' + cls.id).emit('lessonEnded', { lessonId: l.id });
    ack({ ok: true, lessonId: l.id });
  });
});

// ---------- pages ----------
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/healthz', (req, res) => res.send('ok'));

server.listen(PORT, () => {
  console.log(`Hands Up is running on http://localhost:${PORT}`);
  console.log(`  Pupils:  http://localhost:${PORT}/`);
  console.log(`  Teacher: http://localhost:${PORT}/teacher`);
  console.log(`  Data is stored in ${store.DATA_DIR}`);
});

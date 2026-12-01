// In-memory ONLY live proctoring relay (ZERO database or disk storage for video frames)
// Sessions auto-expire after 25s of inactivity and are deleted immediately on test submit/exit.

const _liveSessions = new Map();
const SESSION_TTL_MS = 25000;

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [key, sess] of _liveSessions.entries()) {
    if (now - Number(sess.updatedAt || 0) > SESSION_TTL_MS) {
      _liveSessions.delete(key);
    }
  }
}

export function clearLiveProctorSession(studentId, testId) {
  if (!studentId || !testId) return;
  _liveSessions.delete(`${Number(testId)}_${Number(studentId)}`);
}

export async function pushProctorFrame(req, res) {
  pruneExpiredSessions();
  const studentId = Number(req.user?.sub || 0);
  if (!studentId) return res.status(401).json({ message: 'Unauthorized' });

  const {
    testId,
    testTitle = 'Mock Test',
    exam = '',
    frameDataUri = '',
    tabSwitchCount = 0,
  } = req.body || {};

  if (!testId || !frameDataUri || typeof frameDataUri !== 'string') {
    return res.status(400).json({ message: 'testId and frameDataUri are required' });
  }

  // Reject oversized payloads (>600KB) to keep memory lightweight
  if (frameDataUri.length > 600 * 1024) {
    return res.status(413).json({ message: 'Frame too large' });
  }

  const key = `${Number(testId)}_${studentId}`;
  const existing = _liveSessions.get(key);
  const now = Date.now();

  let studentName = existing?.studentName || req.user?.name || '';
  let studentEmail = existing?.studentEmail || req.user?.email || '';
  if (!studentName) {
    try {
      const { User } = await import('../models/index.js');
      const u = await User.findOne({ id: studentId }, { _id: 0, name: 1, email: 1 }).lean();
      studentName = u?.name || `Student #${studentId}`;
      studentEmail = u?.email || '';
    } catch {
      studentName = `Student #${studentId}`;
    }
  }

  const session = {
    sessionKey: key,
    testId: Number(testId),
    testTitle: String(testTitle || 'Mock Test'),
    exam: String(exam || ''),
    studentId,
    studentName,
    studentEmail,
    frameDataUri,
    tabSwitchCount: Number(tabSwitchCount || 0),
    flaggedCopied: Boolean(existing?.flaggedCopied),
    flaggedAt: existing?.flaggedAt || null,
    startedAt: existing?.startedAt || now,
    updatedAt: now,
  };

  _liveSessions.set(key, session);
  return res.json({
    ok: true,
    flaggedCopied: session.flaggedCopied,
  });
}

export async function stopProctorSession(req, res) {
  const studentId = Number(req.user?.sub || 0);
  const testId = Number(req.body?.testId || req.query?.testId || 0);
  if (studentId && testId) {
    clearLiveProctorSession(studentId, testId);
  }
  return res.json({ ok: true });
}

export async function listLiveProctorSessions(req, res) {
  pruneExpiredSessions();
  const sessions = Array.from(_liveSessions.values()).sort(
    (a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)
  );
  return res.json({ success: true, sessions });
}

export async function flagProctorSessionCopied(req, res) {
  pruneExpiredSessions();
  const { sessionKey, flaggedCopied = true } = req.body || {};
  if (!sessionKey || !_liveSessions.has(String(sessionKey))) {
    return res.status(404).json({ message: 'Live test session not found or already ended' });
  }
  const sess = _liveSessions.get(String(sessionKey));
  sess.flaggedCopied = Boolean(flaggedCopied);
  sess.flaggedAt = sess.flaggedCopied ? new Date().toISOString() : null;
  _liveSessions.set(String(sessionKey), sess);
  return res.json({ success: true, session: sess });
}

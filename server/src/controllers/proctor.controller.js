import jwt from 'jsonwebtoken';
import { WebSocketServer } from 'ws';

// In-memory ONLY live proctoring relay (ZERO database or disk storage for video frames)
// Sessions auto-expire after 25s of inactivity and are deleted immediately on test submit/exit.

const _liveSessions = new Map();
const _adminSockets = new Set();
const SESSION_TTL_MS = 25000;

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [key, sess] of _liveSessions.entries()) {
    if (now - Number(sess.updatedAt || 0) > SESSION_TTL_MS) {
      _liveSessions.delete(key);
      broadcastToAdmins({ type: 'stop', sessionKey: key });
    }
  }
}

function broadcastToAdmins(payload) {
  if (_adminSockets.size === 0) return;
  const raw = JSON.stringify(payload);
  for (const client of _adminSockets) {
    try {
      if (client.readyState === 1) {
        client.send(raw);
      }
    } catch {}
  }
}

export function clearLiveProctorSession(studentId, testId) {
  if (!studentId || !testId) return;
  const key = `${Number(testId)}_${Number(studentId)}`;
  if (_liveSessions.has(key)) {
    _liveSessions.delete(key);
    broadcastToAdmins({ type: 'stop', sessionKey: key });
  }
}

async function upsertFrame({ studentId, userName, userEmail, testId, testTitle, exam, frameDataUri, tabSwitchCount }) {
  const key = `${Number(testId)}_${studentId}`;
  const existing = _liveSessions.get(key);
  const now = Date.now();

  let studentName = existing?.studentName || userName || '';
  let studentEmail = existing?.studentEmail || userEmail || '';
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
  broadcastToAdmins({ type: 'frame', session });
  return session;
}

export function attachProctorWebSocket(httpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws/proctor' });

  wss.on('connection', (ws, req) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const token = url.searchParams.get('token') || '';
      const mode = url.searchParams.get('mode') || '';
      const secret = process.env.JWT_SECRET;
      if (!token || !secret) {
        ws.close(1008, 'Unauthorized');
        return;
      }

      const decoded = jwt.verify(token, secret);
      const userId = Number(decoded?.sub || 0);
      const role = String(decoded?.role || '').toLowerCase();

      if (role === 'admin' && mode !== 'student') {
        _adminSockets.add(ws);
        pruneExpiredSessions();
        const sessions = Array.from(_liveSessions.values()).sort(
          (a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0)
        );
        ws.send(JSON.stringify({ type: 'snapshot', sessions }));

        ws.on('message', (buf) => {
          try {
            const msg = JSON.parse(buf.toString());
            if (msg?.type === 'flag' && msg.sessionKey && _liveSessions.has(String(msg.sessionKey))) {
              const sess = _liveSessions.get(String(msg.sessionKey));
              sess.flaggedCopied = Boolean(msg.flaggedCopied);
              sess.flaggedAt = sess.flaggedCopied ? new Date().toISOString() : null;
              _liveSessions.set(String(msg.sessionKey), sess);
              broadcastToAdmins({ type: 'frame', session: sess });
            }
          } catch {}
        });

        ws.on('close', () => {
          _adminSockets.delete(ws);
        });
        ws.on('error', () => {
          _adminSockets.delete(ws);
        });
        return;
      }

      // Student stream socket
      ws._proctorKeys = new Set();
      ws.on('message', async (buf) => {
        try {
          const msg = JSON.parse(buf.toString());
          if (msg?.type === 'frame' && msg.testId && typeof msg.frameDataUri === 'string') {
            if (msg.frameDataUri.length > 600 * 1024) return;
            const key = `${Number(msg.testId)}_${userId}`;
            ws._proctorKeys.add(key);
            await upsertFrame({
              studentId: userId,
              userName: decoded?.name || '',
              userEmail: decoded?.email || '',
              testId: msg.testId,
              testTitle: msg.testTitle,
              exam: msg.exam,
              frameDataUri: msg.frameDataUri,
              tabSwitchCount: msg.tabSwitchCount,
            });
          } else if (msg?.type === 'stop' && msg.testId) {
            clearLiveProctorSession(userId, msg.testId);
          }
        } catch {}
      });

      ws.on('close', () => {
        if (ws._proctorKeys) {
          for (const k of ws._proctorKeys) {
            if (_liveSessions.has(k)) {
              _liveSessions.delete(k);
              broadcastToAdmins({ type: 'stop', sessionKey: k });
            }
          }
        }
      });
    } catch {
      try {
        ws.close(1008, 'Invalid token');
      } catch {}
    }
  });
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
  if (frameDataUri.length > 600 * 1024) {
    return res.status(413).json({ message: 'Frame too large' });
  }

  const session = await upsertFrame({
    studentId,
    userName: req.user?.name || '',
    userEmail: req.user?.email || '',
    testId,
    testTitle,
    exam,
    frameDataUri,
    tabSwitchCount,
  });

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
  broadcastToAdmins({ type: 'frame', session: sess });
  return res.json({ success: true, session: sess });
}

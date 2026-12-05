import jwt from 'jsonwebtoken';

const _onlineUsersMap = new Map(); // userId -> lastSeenMs
const _lastDbWriteMap = new Map(); // userId -> lastDbWriteMs
const _blockCache = new Map(); // userId -> { isBlocked, reason, exp }

export function clearUserBlockCache(userId) {
  const uid = Number(userId);
  if (Number.isFinite(uid)) _blockCache.delete(uid);
}

export function getOnlineUsersMap() {
  return _onlineUsersMap;
}

export function recordUserActivity(userId) {
  const uid = Number(userId);
  if (!Number.isFinite(uid) || uid <= 0) return;
  const now = Date.now();
  _onlineUsersMap.set(uid, now);

  const lastWrite = _lastDbWriteMap.get(uid) || 0;
  if (now - lastWrite > 2 * 60 * 1000) {
    _lastDbWriteMap.set(uid, now);
    import('../models/index.js')
      .then(({ User }) => User.updateOne({ id: uid }, { $set: { last_active_at: new Date(now) } }).exec())
      .catch(() => {});
  }
}

export async function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  const queryToken = req.query.token;

  let token = null;
  if (header && header.startsWith('Bearer ')) {
    token = header.slice('Bearer '.length);
  } else if (queryToken) {
    token = queryToken;
  }

  if (!token) {
    return res.status(401).json({ message: 'Missing Authorization token' });
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET || 'dev-secret');
    req.user = payload;
    if (payload?.role === 'student') {
      const uid = Number(payload.sub || payload.id);
      recordUserActivity(uid);

      if (Number.isFinite(uid) && uid > 0) {
        const now = Date.now();
        let cached = _blockCache.get(uid);
        if (!cached || cached.exp <= now) {
          try {
            const { User } = await import('../models/index.js');
            const u = await User.findOne({ id: uid }).select({ is_blocked: 1, block_reason: 1 }).lean();
            cached = {
              isBlocked: Boolean(u?.is_blocked),
              reason: u?.block_reason || '',
              exp: now + 3000,
            };
            _blockCache.set(uid, cached);
          } catch (_) {
            cached = null;
          }
        }
        if (cached?.isBlocked) {
          return res.status(403).json({
            code: 'ACCOUNT_BLOCKED',
            message: 'Account temporarily blocked',
            reason: cached.reason || 'Your account has been temporarily blocked by administrator.',
          });
        }
      }
    }
    return next();
  } catch (err) {
    return res.status(401).json({ message: 'Invalid token' });
  }
}

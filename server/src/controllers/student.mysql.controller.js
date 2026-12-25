import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import mongoose from 'mongoose';
import nodemailer from 'nodemailer';
import path from 'path';
import { getFilesDb } from '../config/db.js';
import { getMockResultModel, getMockTestModel, getMockTestQuestionModel } from '../config/mockTestDb.js';
import {
  Feedback,
  getExamCentreModel,
  getExamCentreYearModel,
  getMaterialModel,
  getPyqModel,
  MaterialCompletion,
  Menu,
  Notification,
  PasswordReset,
  Payment,
  Plan,
  Specimen,
  User,
  UserAccess,
  UserNotification,
  Video
} from '../models/index.js';
import { ensureSettings } from '../seed/ensureSettings.js';


function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }

  return a;
}

const _ttlCache = new Map();
export function clearStudentCache() {
  _ttlCache.clear();
}

function getCached(key, ttlMs) {
  const hit = _ttlCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts > ttlMs) {
    _ttlCache.delete(key);
    return null;
  }
  return hit.value;
}

function setCached(key, value) {
  if (_ttlCache.size >= 1500) {
    const oldest = _ttlCache.keys().next().value;
    if (oldest !== undefined) _ttlCache.delete(oldest);
  }
  _ttlCache.set(key, { ts: Date.now(), value });
  return value;
}

async function getOrSetCached(key, ttlMs, fn) {
  const cached = getCached(key, ttlMs);
  if (cached) return cached;
  const inFlightKey = `${key}.__inflight`;
  const inFlight = _ttlCache.get(inFlightKey);
  if (inFlight && inFlight.value) return inFlight.value;
  const p = (async () => {
    try {
      const v = await fn();
      setCached(key, v);
      return v;
    } finally {
      _ttlCache.delete(inFlightKey);
    }
  })();
  _ttlCache.set(inFlightKey, { ts: Date.now(), value: p });
  return p;
}

function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1;
  if (typeof v === 'string') return v === '1' || v.toLowerCase() === 'true' || v.toLowerCase() === 'yes';
  return Boolean(v);
}

function mapSettingsRow(row) {
  return {
    id: row.id,
    videosEnabled: toBool(row.videos_enabled),
    testsEnabled: toBool(row.tests_enabled),
    pdfsEnabled: toBool(row.pdfs_enabled),
    pyqsEnabled: toBool(row.pyqs_enabled),
    notificationsEnabled: toBool(row.notifications_enabled),
  };
}

function toDateOrNull(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isFuture(d) {
  if (!d) return false;
  return d.getTime() > Date.now();
}

async function getPlanByCode(code) {
  const row = await Plan.findOne({ code: String(code || '').trim().toLowerCase() })
    .select({ id: 1, code: 1, status: 1, is_free: 1 })
    .lean();
  return row || null;
}

async function ensureUserAccessRow(userId) {
  const uid = Number(userId);
  if (!Number.isFinite(uid)) return null;

  try {
    const doc = await UserAccess.findOneAndUpdate(
      { user_id: uid },
      { $setOnInsert: { user_id: uid, created_at: new Date(), updated_at: new Date() } },
      { new: true, upsert: true }
    ).lean();
    return doc || null;
  } catch (e) {
    // In case of race condition duplicate key, read the row that likely got created.
    if (e && (e.code === 11000 || String(e.message || '').includes('E11000'))) {
      const existing = await UserAccess.findOne({ user_id: uid }).lean();
      return existing || null;
    }
    throw e;
  }
}

function computeActiveAccess(row) {
  const comboExpiry = toDateOrNull(row?.expiry);
  const comboActive = toBool(row?.combo_access) && isFuture(comboExpiry);
  const pyqExpiry = toDateOrNull(row?.pyq_expiry);
  const materialExpiry = toDateOrNull(row?.material_expiry);

  const pyqActive = comboActive || (toBool(row?.pyq_access) && isFuture(pyqExpiry));
  const materialActive = comboActive || (toBool(row?.material_access) && isFuture(materialExpiry));

  return {
    comboActive,
    pyqActive,
    materialActive,
    comboExpiry: comboActive ? comboExpiry : null,
    pyqExpiry: pyqActive ? (comboActive ? comboExpiry : pyqExpiry) : null,
    materialExpiry: materialActive ? (comboActive ? comboExpiry : materialExpiry) : null,
  };
}

async function canAccessPlan(userId, role, planCode) {
  if (role === 'admin') return true;
  const reqCode = String(planCode || '').trim().toLowerCase();
  const plan = await getPlanByCode(reqCode);
  if (plan && plan.status === 'active' && toBool(plan.is_free)) return true;

  const accessRow = await ensureUserAccessRow(userId);
  const active = computeActiveAccess(accessRow);

  if (reqCode === 'combo' && active.comboActive) return true;
  if ((reqCode === 'pyq' || reqCode === 'pyqs') && active.pyqActive) return true;
  if (reqCode === 'materials' && active.materialActive) return true;

  // Also check active Agri / Global Payments (supports custom Agri plans & multi-plan OR semantics)
  try {
    const paidDocs = await Payment.find({
      user_id: Number(userId),
      status: { $in: ['paid', 'free'] },
      admin_revoked: { $ne: true },
      $or: [
        { exam: 'agri' },
        { exam: 'global' },
        { exam: null },
        { exam: '' },
      ],
    }).sort({ paid_at: -1, created_at: -1 }).lean();

    const now = new Date();
    for (const doc of paidDocs) {
      const paidDate = doc.paid_at || doc.created_at || now;
      const durationDays = Number(doc.duration_days || 365);
      const expiresAt = new Date(new Date(paidDate).getTime() + durationDays * 86400000);
      if (expiresAt <= now) continue;

      // Skip bulk plans (they only unlock specific allowed_items, never whole modules)
      const ai = doc.allowed_items;
      if (ai && typeof ai === 'object') {
        const hasItems = (Array.isArray(ai.materials) && ai.materials.length > 0)
          || (Array.isArray(ai.pyqs) && ai.pyqs.length > 0)
          || (Array.isArray(ai.tests) && ai.tests.length > 0);
        if (hasItems) continue;
      }

      if (doc.exam === 'global' && Array.isArray(doc.target_exams) && doc.target_exams.length > 0) {
        if (!doc.target_exams.map((x) => String(x).toLowerCase()).includes('agri')) continue;
      }

      if (String(doc.plan_code || '').toLowerCase() === reqCode) return true;

      const mods = Array.isArray(doc.access_modules)
        ? doc.access_modules.map((m) => String(m).toLowerCase())
        : (typeof doc.access_modules === 'string' ? [doc.access_modules.toLowerCase()] : ['all']);

      if (mods.includes('all') || mods.includes('combo')) return true;
      if (reqCode === 'materials' && mods.includes('materials')) return true;
      if ((reqCode === 'pyq' || reqCode === 'pyqs') && (mods.includes('pyq') || mods.includes('pyqs'))) return true;
      if (reqCode === 'tests' && mods.includes('tests')) return true;
    }
  } catch (_) { }

  return false;
}

async function getPlanDetailsByCode(code) {
  const row = await Plan.findOne({ code: String(code || '').trim().toLowerCase() })
    .select({ id: 1, code: 1, name: 1, price_paise: 1, original_price_paise: 1, duration_days: 1, access_modules: 1, features: 1, status: 1, is_free: 1 })
    .lean();
  return row || null;
}

async function listActivePlans() {
  const rows = await Plan.find({ status: 'active' })
    .sort({ id: 1 })
    .select({ id: 1, code: 1, name: 1, price_paise: 1, original_price_paise: 1, duration_days: 1, access_modules: 1, features: 1, status: 1, is_free: 1 })
    .lean();
  return rows;
}

async function grantAccessForPlan(userId, planCode, durationDays) {
  await ensureUserAccessRow(userId);
  const code = String(planCode || '').trim().toLowerCase();
  const expiry = new Date(Date.now() + Number(durationDays || 365) * 24 * 60 * 60 * 1000);

  if (code === 'pyq') {
    await UserAccess.updateOne(
      { user_id: Number(userId) },
      { $set: { pyq_access: true, pyq_expiry: expiry, admin_revoked_at: null, updated_at: new Date() } }
    );
    return expiry;
  }
  if (code === 'materials') {
    await UserAccess.updateOne(
      { user_id: Number(userId) },
      { $set: { material_access: true, material_expiry: expiry, admin_revoked_at: null, updated_at: new Date() } }
    );
    return expiry;
  }
  // 'combo' or any custom Agri plan grants full Agri access
  await UserAccess.updateOne(
    { user_id: Number(userId) },
    { $set: { combo_access: true, expiry, admin_revoked_at: null, updated_at: new Date() } }
  );
  return expiry;
}

async function createUserNotification(userId, title, message) {
  await new UserNotification({ user_id: Number(userId), title, message, status: 'unread' }).save();
}

async function razorpayCreateOrder({ amountPaise, receipt, notes }) {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    const err = new Error('Payment gateway not configured');
    err.status = 500;
    throw err;
  }

  const payload = JSON.stringify({
    amount: Number(amountPaise),
    currency: 'INR',
    receipt,
    payment_capture: 1,
    notes: notes || {},
  });

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const options = {
    method: 'POST',
    hostname: 'api.razorpay.com',
    path: '/v1/orders',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      Authorization: `Basic ${auth}`,
    },
  };

  const data = await new Promise((resolve, reject) => {
    const req = https.request(options, (resp) => {
      let body = '';
      resp.setEncoding('utf8');
      resp.on('data', (chunk) => {
        body += chunk;
      });
      resp.on('end', () => {
        let parsed;
        try {
          parsed = body ? JSON.parse(body) : null;
        } catch {
          parsed = { message: body };
        }

        if (resp.statusCode && resp.statusCode >= 200 && resp.statusCode < 300) {
          resolve(parsed);
          return;
        }

        const err = new Error(parsed?.error?.description || parsed?.message || 'Failed to create order');
        err.status = 502;
        reject(err);
      });
    });
    req.on('error', (e) => reject(e));
    req.write(payload);
    req.end();
  });

  return data;
}

function verifyRazorpayPaymentSignature({ orderId, paymentId, signature }) {
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keySecret) return false;
  const expected = crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  return expected === signature;
}

function verifyRazorpayWebhookSignature(rawBodyBuffer, signature) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBodyBuffer).digest('hex');
  return expected === signature;
}

export async function razorpayWebhook(req, res, next) {
  try {
    const sig = String(req.headers['x-razorpay-signature'] || '').trim();
    const raw = req.body;
    if (!Buffer.isBuffer(raw)) {
      return res.status(400).json({ message: 'Invalid webhook body' });
    }
    if (!sig || !verifyRazorpayWebhookSignature(raw, sig)) {
      return res.status(400).json({ message: 'Invalid webhook signature' });
    }

    const jsonText = raw.toString('utf8') || '{}';
    let payload;
    try {
      payload = JSON.parse(jsonText);
    } catch {
      payload = {};
    }

    const event = String(payload?.event || '').trim();
    const orderId =
      payload?.payload?.payment?.entity?.order_id ||
      payload?.payload?.order?.entity?.id ||
      payload?.payload?.payment_link?.entity?.order_id ||
      '';
    const paymentId = payload?.payload?.payment?.entity?.id || '';

    if (!orderId) {
      return res.json({ ok: true, ignored: true });
    }

    const paymentDoc = await Payment.findOne({ razorpay_order_id: String(orderId) }).lean();
    if (!paymentDoc) {
      return res.json({ ok: true, missing: true });
    }

    const planDoc = await Plan.findOne({ id: Number(paymentDoc.plan_id) })
      .select({ code: 1, name: 1, duration_days: 1 })
      .lean();

    const payment = {
      ...paymentDoc,
      plan_code: paymentDoc.plan_code || planDoc?.code || 'exam_pro',
      plan_name: paymentDoc.plan_name || planDoc?.name || 'Exam Access Plan',
      duration_days: paymentDoc.duration_days || planDoc?.duration_days || 365,
    };

    if (payment.status === 'paid' || payment.status === 'free') {
      return res.json({ ok: true, alreadyProcessed: true });
    }

    if (!['payment.captured', 'order.paid'].includes(event)) {
      return res.json({ ok: true, ignored: true });
    }

    const nextPaymentId = payment.razorpay_payment_id || (paymentId ? String(paymentId) : null);
    await Payment.updateOne(
      { id: Number(payment.id), status: 'created' },
      {
        $set: {
          status: 'paid',
          razorpay_payment_id: nextPaymentId,
          paid_at: new Date(),
          updated_at: new Date(),
        },
      }
    );

    let expiry = null;
    const targetExam = String(paymentDoc.exam || '').toLowerCase().trim();
    if (targetExam && ['puc', 'kcet', 'neet'].includes(targetExam)) {
      try {
        const { grantExamAccess } = await import('./exam.controller.js');
        const planCode = payment.plan_code || 'all';
        const pName = payment.plan_name || 'Exam Premium';
        const durationDays = Number(payment.duration_days || 365);
        const accessModules = paymentDoc.access_modules || ['all'];
        await grantExamAccess(Number(payment.user_id), targetExam, planCode, accessModules, durationDays);
        await createUserNotification(Number(payment.user_id), 'Premium activated', `Your ${pName} for ${targetExam.toUpperCase()} is active.`);
        expiry = new Date(Date.now() + durationDays * 86400000);
      } catch (examErr) {
        console.error('[razorpayWebhook] Exam access grant error:', examErr);
      }
    } else if (planDoc) {
      // Existing Agri Practical MongoDB Plan
      expiry = await grantAccessForPlan(Number(payment.user_id), String(payment.plan_code), Number(payment.duration_days || 365));
      await createUserNotification(Number(payment.user_id), 'Premium activated', `Your ${payment.plan_name} is active.`);
    } else {
      // Exam Plan fallback
      try {
        const { grantExamAccess } = await import('./exam.controller.js');
        await grantExamAccess(Number(payment.user_id), targetExam || 'puc', payment.plan_code, paymentDoc.access_modules || ['all'], Number(payment.duration_days || 365));
        await createUserNotification(Number(payment.user_id), 'Premium activated', `Your ${payment.plan_name} is active.`);
        expiry = new Date(Date.now() + Number(payment.duration_days || 365) * 86400000);
      } catch (examErr) {
        console.error('[razorpayWebhook] Exam access grant fallback error:', examErr);
      }
    }

    // Invalidate server-side TTL caches for this user and shared material caches
    const uid = Number(payment.user_id);
    _ttlCache.delete(`access:status:${uid}`);
    _ttlCache.delete('materials:list:v1:pdf:all');
    _ttlCache.delete('materials:list:v1:pdf:paid');
    _ttlCache.delete('materials:list:v1:pyq:all');
    _ttlCache.delete('materials:list:v1:pyq:paid');
    _ttlCache.delete('materials:list:v1:all:all');
    _ttlCache.delete('dashboard:pdfs:v1');
    _ttlCache.delete('dashboard:pyqs:v1');

    return res.json({ ok: true, planCode: payment.plan_code, expiry });
  } catch (err) {
    return next(err);
  }
}

export async function getSubscriptionSettingsStudent(req, res, next) {
  try {
    const row = await ensureSettings();
    const disabled = Array.isArray(row?.subscriptions_disabled)
      ? row.subscriptions_disabled.map((x) => String(x || '').toLowerCase().trim()).filter(Boolean)
      : [];
    const disabledExams = Array.isArray(row?.disabled_exams)
      ? row.disabled_exams.map((x) => String(x || '').toLowerCase().trim()).filter(Boolean)
      : [];
    return res.json({ subscriptionsDisabled: disabled, disabledExams });
  } catch (err) {
    return next(err);
  }
}

export async function listPlansStudent(req, res, next) {
  try {
    const settingsRow = await ensureSettings();
    const disabledList = Array.isArray(settingsRow?.subscriptions_disabled)
      ? settingsRow.subscriptions_disabled.map((x) => String(x || '').toLowerCase().trim())
      : [];
    if (disabledList.includes('all') || disabledList.includes('agri')) {
      return res.json({
        plans: [],
        subscriptionDisabled: true,
        activePlanCodes: [],
        hasActivePlan: false,
        activePlanCode: null,
      });
    }

    const userId = Number(req.user?.sub || req.user?.id);
    const rows = await getOrSetCached('plans:agri:v1', 30000, () => listActivePlans());

    let activePlanCodes = [];
    if (Number.isFinite(userId)) {
      try {
        const [accessRow, agriPaidDocs] = await Promise.all([
          ensureUserAccessRow(userId),
          Payment.find({
            user_id: userId,
            status: { $in: ['paid', 'free'] },
            admin_revoked: { $ne: true },
            $or: [{ exam: 'agri' }, { exam: null }, { exam: '' }],
          }).lean(),
        ]);
        const active = computeActiveAccess(accessRow);
        if (active.pyqActive) activePlanCodes.push('pyq');
        if (active.materialActive) activePlanCodes.push('materials');
        if (active.comboActive) {
          activePlanCodes.push('combo', 'pyq', 'materials');
        }
        const now = new Date();
        for (const pd of agriPaidDocs) {
          const paidDate = pd.paid_at || pd.created_at || now;
          const dur = Number(pd.duration_days || 365);
          if (new Date(new Date(paidDate).getTime() + dur * 86400000) > now) {
            if (pd.plan_code) activePlanCodes.push(String(pd.plan_code).toLowerCase().trim());
          }
        }
      } catch (_) { }
    }
    activePlanCodes = [...new Set(activePlanCodes)];

    const plans = rows.map((p) => {
      const pCode = String(p.code || '').toLowerCase().trim();
      const isActive = activePlanCodes.includes(pCode) || toBool(p.is_free);
      return {
        id: p.id,
        code: p.code,
        name: p.name,
        pricePaise: Number(p.price_paise || 0),
        originalPricePaise: Number(p.original_price_paise || 0),
        durationDays: Number(p.duration_days || 365),
        isFree: toBool(p.is_free),
        status: p.status,
        isActive: Boolean(isActive),
      };
    });

    // Also include active Bulk/Global Plans from Neon PG that target 'agri'
    try {
      const { getKcetNeetPool } = await import('../config/examPgs.js');
      const pgPool = getKcetNeetPool();
      if (pgPool) {
        const pgRes = await pgPool.query(
          `SELECT * FROM plans WHERE exam = 'global' AND status = 'active' AND allowed_items IS NOT NULL ORDER BY price_paise ASC`
        );
        let userBulkCodes = new Set();
        let userBulkIds = new Set();
        if (Number.isFinite(userId)) {
          const paidDocs = await Payment.find({
            user_id: userId,
            status: { $in: ['paid', 'free'] },
            admin_revoked: { $ne: true },
            allowed_items: { $ne: null },
          }).lean();
          const now = new Date();
          for (const d of paidDocs) {
            const paidDate = d.paid_at || d.created_at || now;
            const exp = new Date(new Date(paidDate).getTime() + Number(d.duration_days || 365) * 86400000);
            if (exp > now) {
              if (d.plan_code) userBulkCodes.add(String(d.plan_code).toLowerCase().trim());
              if (d.plan_id) userBulkIds.add(Number(d.plan_id));
            }
          }
        }
        for (const bp of pgRes.rows) {
          const targets = Array.isArray(bp.target_exams)
            ? bp.target_exams
            : typeof bp.target_exams === 'string'
              ? JSON.parse(bp.target_exams || '[]')
              : [];
          if (!targets.map((x) => String(x).toLowerCase().trim()).includes('agri')) continue;
          const bCode = String(bp.code || '').toLowerCase().trim();
          const isBulkActive = userBulkCodes.has(bCode) || userBulkIds.has(Number(bp.id));
          if (isBulkActive) activePlanCodes.push(bCode);
          plans.push({
            id: bp.id,
            code: bp.code,
            name: bp.name,
            exam: 'global',
            pricePaise: Number(bp.price_paise || 0),
            durationDays: Number(bp.duration_days || 365),
            isFree: Number(bp.price_paise || 0) <= 0,
            status: bp.status,
            allowedItems: bp.allowed_items,
            targetExams: targets,
            isActive: Boolean(isBulkActive),
          });
        }
      }
    } catch (_) { }

    activePlanCodes = [...new Set(activePlanCodes)];
    return res.json({
      plans,
      activePlanCodes,
      hasActivePlan: activePlanCodes.length > 0,
      activePlanCode: activePlanCodes[0] || null,
    });
  } catch (err) {
    return next(err);
  }
}

export async function getAccessStatusStudent(req, res, next) {
  try {
    const userId = Number(req.user?.sub);
    const role = String(req.user?.role || 'student');
    if (!Number.isFinite(userId)) return res.status(401).json({ message: 'Unauthorized' });

    const [pyqPlan, materialsPlan, comboPlan] = await Promise.all([
      getPlanDetailsByCode('pyq'),
      getPlanDetailsByCode('materials'),
      getPlanDetailsByCode('combo'),
    ]);

    const accessRow = await ensureUserAccessRow(userId);
    const active = computeActiveAccess(accessRow);

    const pyqUnlocked = role === 'admin' || (pyqPlan?.status === 'active' && (toBool(pyqPlan?.is_free) || active.pyqActive));
    const materialsUnlocked = role === 'admin' || (materialsPlan?.status === 'active' && (toBool(materialsPlan?.is_free) || active.materialActive));
    const comboUnlocked = role === 'admin' || (comboPlan?.status === 'active' && (toBool(comboPlan?.is_free) || active.comboActive));

    return res.json({
      access: {
        pyq: { unlocked: Boolean(pyqUnlocked), expiry: active.pyqExpiry },
        materials: { unlocked: Boolean(materialsUnlocked), expiry: active.materialExpiry },
        combo: { unlocked: Boolean(comboUnlocked), expiry: active.comboExpiry },
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function createPaymentOrderStudent(req, res, next) {
  try {
    const userId = Number(req.user?.sub || req.user?.id);
    if (!Number.isFinite(userId)) return res.status(401).json({ message: 'Unauthorized' });

    const planCode = String(req.body?.planCode || req.body?.code || '').trim().toLowerCase();
    const planId = req.body?.planId || req.body?.id;
    const exam = String(req.body?.exam || '').toLowerCase().trim();
    const couponCode = String(req.body?.couponCode || '').trim().toUpperCase();

    // ── Check if this is an Exam Plan (PUC, KCET, NEET, Global) ──────────────
    if ((exam && exam !== 'agri') || planCode.startsWith('activity_')) {
      const { getPoolForExam, getKcetNeetPool } = await import('../config/examPgs.js');
      const { grantExamAccess } = await import('./exam.controller.js');
      const pool = getPoolForExam(exam) || getKcetNeetPool();
      let pgPlan = null;
      if (pool && exam && exam !== 'agri') {
        if (planId) {
          const r = await pool.query('SELECT * FROM plans WHERE id = $1 AND LOWER(exam) = $2', [planId, exam]);
          if (r.rows.length > 0) pgPlan = r.rows[0];
        }
        if (!pgPlan && planCode) {
          const r = await pool.query('SELECT * FROM plans WHERE LOWER(code) = $1 AND LOWER(exam) = $2', [planCode, exam]);
          if (r.rows.length > 0) pgPlan = r.rows[0];
        }
        if (!pgPlan && planCode) {
          const r = await pool.query('SELECT * FROM plans WHERE LOWER(code) = $1', [planCode]);
          if (r.rows.length > 0) pgPlan = r.rows[0];
        }
      }

      if (!pgPlan && planCode.startsWith('activity_')) {
        const actId = Number(planCode.replace('activity_', ''));
        if (Number.isFinite(actId)) {
          const { Activity } = await import('../models/index.js');
          const act = await Activity.findOne({ id: actId, is_active: true }).lean();
          if (act) {
            const allowedItems = { materials: [], pyqs: [], tests: [], videos: [] };
            for (const it of Array.isArray(act.items) ? act.items : []) {
              const bucket = allowedItems[it.itemType] || allowedItems.materials;
              bucket.push({ exam: String(it.exam || act.exam).toLowerCase(), id: Number(it.itemId), title: it.title });
            }
            pgPlan = {
              id: Number(act.id),
              code: `activity_${act.id}`,
              name: act.title,
              exam: act.exam,
              price_paise: Number(act.price_paise || 0),
              duration_days: Number(act.duration_days || 365),
              status: 'active',
              access_modules: ['activity'],
              target_exams: [act.exam],
              allowed_items: allowedItems,
            };
          }
        }
      }

      if (pgPlan && pgPlan.status === 'active') {
        const originalPricePaise = Number(pgPlan.price_paise || 0);
        let pricePaise = originalPricePaise;
        let discountPaise = 0;
        let appliedCouponCode = null;
        const durationDays = Number(pgPlan.duration_days || 365);
        const targetExam = pgPlan.exam || exam || 'kcet';

        if (couponCode && originalPricePaise > 0) {
          const { validateCouponForPurchase } = await import('./coupon.controller.js');
          const planKey = String(pgPlan.code || '').startsWith('activity_')
            ? `activity:${String(pgPlan.code).replace('activity_', '')}`
            : `${String(targetExam).toLowerCase()}:${String(pgPlan.code || pgPlan.id).toLowerCase()}`;
          const cRes = await validateCouponForPurchase({
            code: couponCode,
            userId,
            planKey,
            planCode: pgPlan.code,
            planId: pgPlan.id,
            exam: targetExam,
            originalPricePaise,
          });
          if (!cRes.valid) {
            return res.status(400).json({ message: cRes.message });
          }
          pricePaise = cRes.finalPricePaise;
          discountPaise = cRes.discountPaise;
          appliedCouponCode = cRes.coupon.code;
        }
        let accessModules = pgPlan.access_modules;
        if (typeof accessModules === 'string') {
          try { accessModules = JSON.parse(accessModules); } catch { accessModules = [accessModules]; }
        }
        if (!Array.isArray(accessModules)) accessModules = ['all'];

        let targetExams = pgPlan.target_exams;
        if (typeof targetExams === 'string') {
          try { targetExams = JSON.parse(targetExams); } catch { targetExams = []; }
        }
        if (!Array.isArray(targetExams)) targetExams = [];

        let allowedItems = pgPlan.allowed_items || null;
        if (typeof allowedItems === 'string') {
          try { allowedItems = JSON.parse(allowedItems); } catch { allowedItems = null; }
        }

        if (pricePaise <= 0) {
          if (appliedCouponCode) {
            const { redeemCouponAtomic } = await import('./coupon.controller.js');
            const redeemed = await redeemCouponAtomic(appliedCouponCode, userId);
            if (!redeemed) {
              return res.status(409).json({ message: 'Coupon usage limit reached or expired' });
            }
          }
          await grantExamAccess(userId, targetExam, pgPlan.code, accessModules, durationDays, allowedItems);
          await new Payment({
            user_id: userId,
            plan_id: Number(pgPlan.id || 0),
            amount_paise: 0,
            original_amount_paise: originalPricePaise,
            discount_paise: discountPaise,
            coupon_code: appliedCouponCode,
            razorpay_order_id: `free_${userId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
            exam: String(targetExam),
            plan_code: String(pgPlan.code),
            plan_name: String(pgPlan.name),
            access_modules: accessModules,
            target_exams: targetExams,
            allowed_items: allowedItems,
            duration_days: durationDays,
            status: 'free',
            paid_at: new Date(),
          }).save();
          await createUserNotification(userId, 'Premium activated', `Your ${pgPlan.name} is active.`);
          return res.json({ success: true, free: true, plan: { code: pgPlan.code, name: pgPlan.name } });
        }

        const receipt = `rcpt_${userId}_${pgPlan.code}_${Date.now()}`.slice(0, 40);
        const order = await razorpayCreateOrder({
          amountPaise: pricePaise,
          receipt,
          notes: {
            userId: String(userId),
            planCode: String(pgPlan.code),
            exam: String(targetExam),
            accessModules: JSON.stringify(accessModules),
            durationDays: String(durationDays),
            planName: String(pgPlan.name),
            couponCode: appliedCouponCode || '',
          },
        });

        await new Payment({
          user_id: userId,
          plan_id: Number(pgPlan.id || 0),
          amount_paise: pricePaise,
          original_amount_paise: originalPricePaise,
          discount_paise: discountPaise,
          coupon_code: appliedCouponCode,
          razorpay_order_id: String(order.id),
          exam: String(targetExam),
          plan_code: String(pgPlan.code),
          plan_name: String(pgPlan.name),
          access_modules: accessModules,
          target_exams: targetExams,
          allowed_items: allowedItems,
          duration_days: durationDays,
          status: 'created',
        }).save();

        return res.json({
          success: true,
          orderId: String(order.id),
          amountPaise: pricePaise,
          currency: 'INR',
          keyId: process.env.RAZORPAY_KEY_ID,
          plan: { code: pgPlan.code, name: pgPlan.name, durationDays },
          user: { name: req.user?.name, email: req.user?.email },
        });
      }
    }

    // ── Agri Practical MongoDB Plans (standard & custom) ─────────────────────
    let plan = planCode ? await getPlanDetailsByCode(planCode) : null;
    if (!plan && planId && Number.isFinite(Number(planId))) {
      plan = await Plan.findOne({ id: Number(planId) })
        .select({ id: 1, code: 1, name: 1, price_paise: 1, duration_days: 1, access_modules: 1, status: 1, is_free: 1 })
        .lean();
    }
    if (!plan || plan.status !== 'active') return res.status(400).json({ message: 'Plan is not available' });
    const effectivePlanCode = String(plan.code || planCode || '').trim().toLowerCase();

    const durationDays = Number(plan.duration_days || 365);

    const role = String(req.user?.role || 'student');
    const alreadyActive = await canAccessPlan(userId, role, effectivePlanCode);
    if (alreadyActive) {
      _ttlCache.delete(`access:status:${userId}`);
      return res.json({ alreadyActive: true, plan: { code: plan.code, name: plan.name } });
    }

    let finalAgriPaise = Number(plan.price_paise || 0);
    const originalAgriPaise = finalAgriPaise;
    let discountAgriPaise = 0;
    let appliedAgriCoupon = null;

    if (couponCode && !toBool(plan.is_free) && originalAgriPaise > 0) {
      const { validateCouponForPurchase } = await import('./coupon.controller.js');
      const cRes = await validateCouponForPurchase({
        code: couponCode,
        userId,
        planKey: `agri:${effectivePlanCode}`,
        planCode: effectivePlanCode,
        planId: plan.id,
        exam: 'agri',
        originalPricePaise: originalAgriPaise,
      });
      if (!cRes.valid) {
        return res.status(400).json({ message: cRes.message });
      }
      finalAgriPaise = cRes.finalPricePaise;
      discountAgriPaise = cRes.discountPaise;
      appliedAgriCoupon = cRes.coupon.code;
    }

    if (toBool(plan.is_free) || finalAgriPaise <= 0) {
      if (appliedAgriCoupon) {
        const { redeemCouponAtomic } = await import('./coupon.controller.js');
        const redeemed = await redeemCouponAtomic(appliedAgriCoupon, userId);
        if (!redeemed) {
          return res.status(409).json({ message: 'Coupon usage limit reached or expired' });
        }
      }
      const agriModules = Array.isArray(plan.access_modules) && plan.access_modules.length > 0
        ? plan.access_modules
        : (effectivePlanCode === 'pyq' ? ['pyqs'] : effectivePlanCode === 'materials' ? ['materials'] : ['all']);
      const expiry = await grantAccessForPlan(userId, effectivePlanCode, durationDays);
      await createUserNotification(userId, 'Premium activated', `Your ${plan.name} is active.`);
      const orderId = `free_${userId}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
      await new Payment({
        user_id: userId,
        plan_id: Number(plan.id),
        amount_paise: 0,
        original_amount_paise: originalAgriPaise,
        discount_paise: discountAgriPaise,
        coupon_code: appliedAgriCoupon,
        razorpay_order_id: orderId,
        exam: 'agri',
        plan_code: String(plan.code),
        plan_name: String(plan.name),
        access_modules: agriModules,
        duration_days: durationDays,
        status: 'free',
        paid_at: new Date(),
      }).save();
      _ttlCache.delete(`access:status:${userId}`);
      return res.json({ free: true, plan: { code: plan.code, name: plan.name }, expiry });
    }

    const receipt = `rcpt_${userId}_${effectivePlanCode}_${Date.now()}`.slice(0, 40);
    const order = await razorpayCreateOrder({
      amountPaise: finalAgriPaise,
      receipt,
      notes: { userId: String(userId), planCode: plan.code, couponCode: appliedAgriCoupon || '' },
    });

    const agriModules = Array.isArray(plan.access_modules) && plan.access_modules.length > 0
      ? plan.access_modules
      : (effectivePlanCode === 'pyq' ? ['pyqs'] : effectivePlanCode === 'materials' ? ['materials'] : ['all']);
    await new Payment({
      user_id: userId,
      plan_id: Number(plan.id),
      amount_paise: finalAgriPaise,
      original_amount_paise: originalAgriPaise,
      discount_paise: discountAgriPaise,
      coupon_code: appliedAgriCoupon,
      razorpay_order_id: String(order.id),
      exam: 'agri',
      plan_code: String(plan.code),
      plan_name: String(plan.name),
      access_modules: agriModules,
      duration_days: durationDays,
      status: 'created',
    }).save();

    return res.json({
      success: true,
      orderId: String(order.id),
      amountPaise: finalAgriPaise,
      currency: 'INR',
      keyId: process.env.RAZORPAY_KEY_ID,
      plan: { code: plan.code, name: plan.name, durationDays },
      user: { name: req.user?.name, email: req.user?.email },
    });
  } catch (err) {
    return next(err);
  }
}

export async function verifyPaymentStudent(req, res, next) {
  try {
    const userId = Number(req.user?.sub);
    if (!Number.isFinite(userId)) return res.status(401).json({ message: 'Unauthorized' });

    const orderId = String(req.body?.razorpay_order_id || req.body?.orderId || '').trim();
    const paymentId = String(req.body?.razorpay_payment_id || req.body?.paymentId || '').trim();
    const signature = String(req.body?.razorpay_signature || req.body?.signature || '').trim();
    if (!orderId || !paymentId || !signature) {
      return res.status(400).json({ message: 'razorpay_order_id, razorpay_payment_id, razorpay_signature are required' });
    }

    const paymentDoc = await Payment.findOne({ razorpay_order_id: orderId }).lean();
    if (!paymentDoc) return res.status(404).json({ message: 'Payment not found' });
    if (Number(paymentDoc.user_id) !== userId) return res.status(403).json({ message: 'Forbidden' });

    const planDoc = await Plan.findOne({ id: Number(paymentDoc.plan_id) }).select({ code: 1, name: 1, duration_days: 1 }).lean();
    const planCode = paymentDoc.plan_code || planDoc?.code || '';
    const planName = paymentDoc.plan_name || planDoc?.name || 'Premium Access';
    const durationDays = Number(paymentDoc.duration_days || planDoc?.duration_days || 365);
    const exam = paymentDoc.exam || 'kcet';
    const accessModules = paymentDoc.access_modules || ['all'];

    if (!verifyRazorpayPaymentSignature({ orderId, paymentId, signature })) {
      return res.status(400).json({ message: 'Invalid payment signature' });
    }

    if (paymentDoc.status === 'paid' || paymentDoc.status === 'free') {
      return res.json({ ok: true, alreadyProcessed: true });
    }

    await Payment.updateOne(
      { id: Number(paymentDoc.id) },
      {
        $set: {
          status: 'paid',
          razorpay_payment_id: paymentId,
          razorpay_signature: signature,
          paid_at: new Date(),
          updated_at: new Date(),
        },
      }
    );

    if (paymentDoc.coupon_code) {
      try {
        const { redeemCouponAtomic } = await import('./coupon.controller.js');
        await redeemCouponAtomic(paymentDoc.coupon_code, paymentDoc.user_id);
      } catch (_) { }
    }

    // Invalidate server-side TTL caches for this user and shared material caches
    const uid2 = Number(userId);
    _ttlCache.delete(`access:status:${uid2}`);
    _ttlCache.delete('materials:list:v1:pdf:all');
    _ttlCache.delete('materials:list:v1:pdf:paid');
    _ttlCache.delete('materials:list:v1:pyq:all');
    _ttlCache.delete('materials:list:v1:pyq:paid');
    _ttlCache.delete('materials:list:v1:all:all');
    _ttlCache.delete('dashboard:pdfs:v1');
    _ttlCache.delete('dashboard:pyqs:v1');

    let expiry = null;
    const targetExam = String(paymentDoc.exam || exam || '').toLowerCase().trim();
    const allowedItems = paymentDoc.allowed_items || null;
    if (targetExam && ['puc', 'kcet', 'neet', 'global'].includes(targetExam)) {
      const { grantExamAccess } = await import('./exam.controller.js');
      await grantExamAccess(userId, targetExam, planCode, accessModules, durationDays, allowedItems);
      await createUserNotification(userId, 'Premium activated', `Your ${planName}${targetExam !== 'global' ? ` for ${targetExam.toUpperCase()}` : ''} is active.`);
      expiry = new Date(Date.now() + durationDays * 86400000);
    } else if (planDoc) {
      expiry = await grantAccessForPlan(userId, String(planCode), durationDays);
      await createUserNotification(userId, 'Premium activated', `Your ${planName} is active.`);
    } else {
      const { grantExamAccess } = await import('./exam.controller.js');
      await grantExamAccess(userId, targetExam || 'puc', planCode, accessModules, durationDays, allowedItems);
      await createUserNotification(userId, 'Premium activated', `Your ${planName} is active.`);
      expiry = new Date(Date.now() + durationDays * 86400000);
    }

    return res.json({ ok: true, planCode, expiry });
  } catch (err) {
    return next(err);
  }
}

async function verifyWithGooglePlayDeveloperApi({ packageName, productId, purchaseToken }) {
  const rawJson = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (!rawJson) return { skipped: true, valid: true };
  try {
    const creds = JSON.parse(rawJson);
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        iss: creds.client_email,
        scope: 'https://www.googleapis.com/auth/androidpublisher',
        aud: 'https://oauth2.googleapis.com/token',
        exp: now + 3600,
        iat: now,
      })
    ).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${payload}`);
    const signature = signer.sign(creds.private_key, 'base64url');
    const jwtAssertion = `${header}.${payload}.${signature}`;

    const tokenRes = await axios.post(
      'https://oauth2.googleapis.com/token',
      new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: jwtAssertion,
      }).toString(),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 }
    );
    const accessToken = tokenRes.data?.access_token;
    if (!accessToken) return { skipped: false, valid: false };

    const verifyUrl = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
      packageName
    )}/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}`;
    const gpRes = await axios.get(verifyUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: 10000,
    });
    // purchaseState === 0 means Purchased
    const isPurchased = Number(gpRes.data?.purchaseState) === 0;
    return { skipped: false, valid: isPurchased, data: gpRes.data };
  } catch (err) {
    console.warn('[verifyGooglePlayPurchase] API check error:', err?.message || err);
    return { skipped: false, valid: false, error: err?.message };
  }
}

export async function verifyGooglePlayPurchase(req, res, next) {
  try {
    const userId = Number(req.user?.sub || req.user?.id);
    if (!Number.isFinite(userId)) return res.status(401).json({ message: 'Unauthorized' });

    const productId = String(req.body?.productId || '').trim();
    const purchaseToken = String(req.body?.purchaseToken || '').trim();
    const gpOrderId = String(req.body?.orderId || '').trim();
    const planCodeInput = String(req.body?.planCode || req.body?.code || '').trim().toLowerCase();
    const planIdInput = req.body?.planId || req.body?.id;
    const examInput = String(req.body?.exam || 'agri').toLowerCase().trim();
    const couponCode = String(req.body?.couponCode || '').trim().toUpperCase();

    if (!productId || !purchaseToken) {
      return res.status(400).json({ message: 'productId and purchaseToken are required' });
    }

    const packageName = process.env.ANDROID_PACKAGE_NAME || 'com.chandu.kcetapp';
    const gpCheck = await verifyWithGooglePlayDeveloperApi({ packageName, productId, purchaseToken });
    if (!gpCheck.skipped && !gpCheck.valid) {
      return res.status(400).json({ message: 'Google Play purchase verification failed.' });
    }

    const paymentKey = `gplay_${gpOrderId || purchaseToken.slice(0, 32)}`;
    const existingPayment = await Payment.findOne({ razorpay_payment_id: paymentKey }).lean();
    if (existingPayment && existingPayment.status === 'paid') {
      return res.json({ ok: true, alreadyProcessed: true });
    }

    let targetPlan = null;
    let targetExam = examInput || 'agri';
    let accessModules = ['all'];
    let allowedItems = null;

    if ((targetExam && targetExam !== 'agri') || planCodeInput.startsWith('activity_')) {
      const { getPoolForExam, getKcetNeetPool } = await import('../config/examPgs.js');
      const pool = getPoolForExam(targetExam) || getKcetNeetPool();
      if (pool && targetExam !== 'agri') {
        if (planIdInput) {
          const r = await pool.query('SELECT * FROM plans WHERE id = $1 AND LOWER(exam) = $2', [planIdInput, targetExam]);
          if (r.rows.length > 0) targetPlan = r.rows[0];
        }
        if (!targetPlan && planCodeInput) {
          const r = await pool.query('SELECT * FROM plans WHERE LOWER(code) = $1 AND LOWER(exam) = $2', [planCodeInput, targetExam]);
          if (r.rows.length > 0) targetPlan = r.rows[0];
        }
      }
      if (!targetPlan && planCodeInput.startsWith('activity_')) {
        const actId = Number(planCodeInput.replace('activity_', ''));
        if (Number.isFinite(actId)) {
          const { Activity } = await import('../models/index.js');
          const act = await Activity.findOne({ id: actId, is_active: true }).lean();
          if (act) {
            const itemsMap = { materials: [], pyqs: [], tests: [], videos: [] };
            for (const it of Array.isArray(act.items) ? act.items : []) {
              const bucket = itemsMap[it.itemType] || itemsMap.materials;
              bucket.push({ exam: String(it.exam || act.exam).toLowerCase(), id: Number(it.itemId), title: it.title });
            }
            targetPlan = {
              id: Number(act.id),
              code: `activity_${act.id}`,
              name: act.title,
              exam: act.exam,
              price_paise: Number(act.price_paise || 0),
              duration_days: Number(act.duration_days || 365),
              access_modules: ['activity'],
              allowed_items: itemsMap,
            };
          }
        }
      }
      if (targetPlan) {
        targetExam = String(targetPlan.exam || targetExam).toLowerCase();
        accessModules = targetPlan.access_modules || ['all'];
        allowedItems = targetPlan.allowed_items || null;
      }
    } else {
      targetPlan = await Plan.findOne({ code: planCodeInput }).lean();
    }

    const planCode = targetPlan?.code || planCodeInput || productId;
    const planName = targetPlan?.name || 'StudyHack Plan';
    const durationDays = Number(targetPlan?.duration_days || 365);
    const amountPaise = Number(targetPlan?.price_paise || 0);

    const payDoc = new Payment({
      user_id: userId,
      plan_id: Number(targetPlan?.id || 0),
      plan_code: planCode,
      plan_name: planName,
      exam: targetExam,
      access_modules: accessModules,
      allowed_items: allowedItems,
      duration_days: durationDays,
      amount_paise: amountPaise,
      currency: 'INR',
      razorpay_order_id: `gplay_order_${Date.now()}_${userId}`,
      razorpay_payment_id: paymentKey,
      razorpay_signature: purchaseToken.slice(0, 64),
      coupon_code: couponCode || null,
      status: 'paid',
      paid_at: new Date(),
    });
    await payDoc.save();

    if (couponCode) {
      try {
        const { redeemCouponAtomic } = await import('./coupon.controller.js');
        await redeemCouponAtomic(couponCode, userId);
      } catch (_) {}
    }

    _ttlCache.delete(`access:status:${userId}`);
    if (['puc', 'kcet', 'neet', 'global'].includes(targetExam)) {
      const { grantExamAccess } = await import('./exam.controller.js');
      await grantExamAccess(userId, targetExam, planCode, accessModules, durationDays, allowedItems);
      await createUserNotification(
        userId,
        'Premium activated',
        `Your ${planName}${targetExam !== 'global' ? ` for ${targetExam.toUpperCase()}` : ''} is active via Google Play.`
      );
    } else {
      await grantAccessForPlan(userId, String(planCode), durationDays);
      await createUserNotification(userId, 'Premium activated', `Your ${planName} is active via Google Play.`);
    }

    return res.json({ ok: true, planCode, gateway: 'google_play' });
  } catch (err) {
    return next(err);
  }
}

export async function reportAlternativeBillingToken(req, res, next) {
  try {
    const userId = Number(req.user?.sub || req.user?.id);
    if (!Number.isFinite(userId)) return res.status(401).json({ message: 'Unauthorized' });

    const externalTransactionToken = String(req.body?.externalTransactionToken || '').trim();
    const orderId = String(req.body?.orderId || '').trim();
    if (!externalTransactionToken) {
      return res.status(400).json({ message: 'externalTransactionToken is required' });
    }

    if (orderId) {
      await Payment.updateOne(
        { razorpay_order_id: orderId, user_id: userId },
        { $set: { external_transaction_token: externalTransactionToken, billing_program: 'user_choice_billing' } }
      ).catch(() => {});
    }

    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

function renderPaymentBridgeHtml({ success, targetAppUrl, androidIntentUrl = '', message, planName = 'Premium Access' }) {
  // If redirect is a website URL (http / https), immediately redirect back to website without showing app buttons
  if (/^https?:\/\//i.test(targetAppUrl)) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="refresh" content="0; url=${targetAppUrl}">
  <title>Payment Successful - Redirecting...</title>
  <script>
    window.location.replace("${targetAppUrl}");
  </script>
</head>
<body style="font-family: sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; background: #f8fafc;">
  <p style="font-size: 16px; color: #334155;">Payment successful! Redirecting to your materials... <a href="${targetAppUrl}">Click here if not redirected</a></p>
</body>
</html>`;
  }

  const safeTitle = success ? 'Payment Successful' : 'Payment Update';
  const safeHeading = success ? '🎉 Payment Successful!' : '⏳ Payment Received';
  const btnText = success ? 'Open App & Access Premium' : 'Return to App';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <title>${safeTitle} - StudyHack</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background-color: #f1f5f9;
      display: flex;
      justify-content: center;
      align-items: center;
      min-height: 100vh;
      padding: 20px;
    }
    .card {
      background: #ffffff;
      border-radius: 18px;
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.05);
      padding: 36px 24px;
      max-width: 420px;
      width: 100%;
      text-align: center;
    }
    .icon {
      font-size: 56px;
      margin-bottom: 16px;
      line-height: 1;
    }
    h2 {
      color: ${success ? '#15803d' : '#b45309'};
      font-size: 22px;
      font-weight: 700;
      margin-bottom: 12px;
    }
    p {
      color: #475569;
      font-size: 15px;
      line-height: 1.5;
      margin-bottom: 24px;
    }
    .btn {
      display: block;
      width: 100%;
      background-color: ${success ? '#16a34a' : '#2563eb'};
      color: #ffffff;
      border: none;
      padding: 14px 20px;
      border-radius: 12px;
      font-size: 16px;
      font-weight: 700;
      text-decoration: none;
      cursor: pointer;
      box-shadow: 0 4px 12px ${success ? 'rgba(22, 163, 74, 0.35)' : 'rgba(37, 99, 235, 0.35)'};
      margin-bottom: 12px;
    }
    .btn:active {
      opacity: 0.9;
    }
    .hint {
      color: #94a3b8;
      font-size: 12px;
      margin-top: 8px;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${success ? '🎉' : '⏳'}</div>
    <h2>${safeHeading}</h2>
    <p>${message}</p>
    <a id="open-app-btn" href="${targetAppUrl}" class="btn">${btnText}</a>
    <div class="hint">Tap above to return to the app if it doesn't open automatically</div>
  </div>
  <script>
    function openApp() {
      try {
        var isAndroid = /android/i.test(navigator.userAgent || '');
        if (isAndroid && "${androidIntentUrl}") {
          window.location.href = "${androidIntentUrl}";
        } else {
          window.location.href = "${targetAppUrl}";
        }
      } catch (e) {}
    }

    openApp();

    window.onload = function() {
      setTimeout(openApp, 300);
      setTimeout(function() {
        var btn = document.getElementById('open-app-btn');
        if (btn) btn.focus();
      }, 1000);
    };
  </script>
</body>
</html>`;
}

export async function verifyPaymentRedirect(req, res, next) {
  try {
    const orderId = String(
      req.body?.razorpay_order_id ||
      req.query?.razorpay_order_id ||
      req.body?.orderId ||
      req.query?.orderId ||
      req.body?.order_id ||
      req.query?.order_id ||
      ''
    ).trim();

    const paymentId = String(
      req.body?.razorpay_payment_id ||
      req.query?.razorpay_payment_id ||
      req.body?.paymentId ||
      req.query?.paymentId ||
      req.body?.payment_id ||
      req.query?.payment_id ||
      ''
    ).trim();

    const signature = String(
      req.body?.razorpay_signature ||
      req.query?.razorpay_signature ||
      req.body?.signature ||
      req.query?.signature ||
      ''
    ).trim();

    const customRedirect = String(req.query?.redirect_url || req.body?.redirect_url || '').trim();
    const defaultAppBase = 'mymobileapp://student/premium';
    const targetAppBase = customRedirect || defaultAppBase;

    let userAuthToken = '';
    const paymentDoc = orderId ? await Payment.findOne({ razorpay_order_id: orderId }).lean() : null;
    if (paymentDoc?.user_id) {
      try {
        const { signToken } = await import('../utils/auth.js');
        const { User } = await import('../models/index.js');
        const uDoc = await User.findOne({ id: Number(paymentDoc.user_id) }).lean();
        if (uDoc) {
          userAuthToken = signToken(uDoc);
        }
      } catch (_) { }
    }

    const buildUrl = (base, param) => {
      let url = `${base}${base.includes('?') ? '&' : '?'}${param}`;
      if (userAuthToken && /^https?:\/\//i.test(base)) {
        url += `&token=${encodeURIComponent(userAuthToken)}`;
      }
      return url;
    };
    const successAppUrl = buildUrl(targetAppBase, 'success=PremiumActivated');
    const failAppUrl = buildUrl(targetAppBase, 'error=PaymentVerificationFailed');
    const cleanAppPath = targetAppBase.startsWith('mymobileapp://')
      ? targetAppBase.replace('mymobileapp://', '').split('?')[0]
      : 'student/premium';
    const successIntentUrl = `intent://${cleanAppPath}?success=PremiumActivated#Intent;scheme=mymobileapp;package=com.chandu.kcetapp;end;`;
    const failIntentUrl = `intent://${cleanAppPath}?error=PaymentVerificationFailed#Intent;scheme=mymobileapp;package=com.chandu.kcetapp;end;`;

    if (!orderId) {
      res.setHeader('Content-Type', 'text/html');
      return res.status(200).send(renderPaymentBridgeHtml({
        success: false,
        targetAppUrl: failAppUrl,
        androidIntentUrl: failIntentUrl,
        message: 'Order information was not received. If payment was deducted, please tap Return to App to check status.',
      }));
    }

    if (!paymentDoc) {
      res.setHeader('Content-Type', 'text/html');
      return res.status(200).send(renderPaymentBridgeHtml({
        success: false,
        targetAppUrl: failAppUrl,
        androidIntentUrl: failIntentUrl,
        message: 'Payment order could not be located. Tap Return to App to check your payment status.',
      }));
    }

    const planDoc = await Plan.findOne({ id: Number(paymentDoc.plan_id) }).select({ code: 1, name: 1, duration_days: 1 }).lean();
    const planName = planDoc?.name || 'Premium Access';

    let verified = false;
    if (paymentDoc.status === 'paid' || paymentDoc.status === 'free') {
      // Already marked paid by Razorpay webhook!
      verified = true;
    } else if (orderId && paymentId && signature && verifyRazorpayPaymentSignature({ orderId, paymentId, signature })) {
      verified = true;
      await Payment.updateOne(
        { id: Number(paymentDoc.id) },
        {
          $set: {
            status: 'paid',
            razorpay_payment_id: paymentId,
            razorpay_signature: signature,
            paid_at: new Date(),
            updated_at: new Date(),
          },
        }
      );
    } else if (orderId && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
      // Query Razorpay API directly as fallback to guarantee payment status check
      try {
        const keyId = process.env.RAZORPAY_KEY_ID;
        const keySecret = process.env.RAZORPAY_KEY_SECRET;
        const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
        const https = (await import('https')).default;
        const rzpData = await new Promise((resolve) => {
          const r = https.request({
            method: 'GET',
            hostname: 'api.razorpay.com',
            path: `/v1/orders/${orderId}/payments`,
            headers: { Authorization: `Basic ${auth}` },
          }, (resp) => {
            let body = '';
            resp.on('data', c => { body += c; });
            resp.on('end', () => {
              try { resolve(JSON.parse(body)); } catch { resolve({}); }
            });
          });
          r.on('error', () => resolve({}));
          r.end();
        });

        if (rzpData && Array.isArray(rzpData.items)) {
          const successful = rzpData.items.find(i => i.status === 'captured' || i.status === 'authorized');
          if (successful) {
            verified = true;
            await Payment.updateOne(
              { id: Number(paymentDoc.id) },
              {
                $set: {
                  status: 'paid',
                  razorpay_payment_id: successful.id,
                  paid_at: new Date(),
                  updated_at: new Date(),
                },
              }
            );
          }
        }
      } catch (_) { }
    }

    if (verified) {
      if (paymentDoc.coupon_code) {
        try {
          const { redeemCouponAtomic } = await import('./coupon.controller.js');
          await redeemCouponAtomic(paymentDoc.coupon_code, paymentDoc.user_id);
        } catch (_) { }
      }
      const targetExam = String(paymentDoc.exam || '').toLowerCase().trim();
      const planCode = paymentDoc.plan_code || planDoc?.code || 'exam_pro';
      const durationDays = Number(paymentDoc.duration_days || planDoc?.duration_days || 365);
      const accessModules = paymentDoc.access_modules || ['all'];
      let pName = paymentDoc.plan_name || planDoc?.name || 'Premium Access';

      const allowedItems = paymentDoc.allowed_items || null;
      if (targetExam && ['puc', 'kcet', 'neet', 'global'].includes(targetExam)) {
        try {
          const { grantExamAccess } = await import('./exam.controller.js');
          await grantExamAccess(Number(paymentDoc.user_id), targetExam, planCode, accessModules, durationDays, allowedItems);
          await createUserNotification(Number(paymentDoc.user_id), 'Premium activated', `Your ${pName}${targetExam !== 'global' ? ` for ${targetExam.toUpperCase()}` : ''} is active.`);
          planName = pName;
        } catch (e) {
          console.error('[verifyPaymentRedirect] Exam grant error:', e);
        }
      } else if (targetExam === 'agri' || planDoc) {
        const agriCode = String(planDoc?.code || planCode || 'combo').toLowerCase();
        await grantAccessForPlan(Number(paymentDoc.user_id), agriCode, durationDays);
        await createUserNotification(Number(paymentDoc.user_id), 'Premium activated', `Your ${planDoc?.name || pName} is active.`);
        planName = planDoc?.name || pName;
      } else {
        try {
          const { grantExamAccess } = await import('./exam.controller.js');
          await grantExamAccess(Number(paymentDoc.user_id), targetExam || 'puc', planCode, accessModules, durationDays, allowedItems);
          await createUserNotification(Number(paymentDoc.user_id), 'Premium activated', `Your ${pName} is active.`);
        } catch (e) {
          console.error('[verifyPaymentRedirect] Fallback grant error:', e);
        }
      }

      // Invalidate server-side TTL caches so next requests return fresh data
      const uid = Number(paymentDoc.user_id);
      _ttlCache.delete(`access:status:${uid}`);
      _ttlCache.delete('materials:list:v1:pdf:all');
      _ttlCache.delete('materials:list:v1:pdf:paid');
      _ttlCache.delete('materials:list:v1:pyq:all');
      _ttlCache.delete('materials:list:v1:pyq:paid');
      _ttlCache.delete('materials:list:v1:all:all');
      _ttlCache.delete('dashboard:pdfs:v1');
      _ttlCache.delete('dashboard:pyqs:v1');

      res.setHeader('Content-Type', 'text/html');
      return res.status(200).send(renderPaymentBridgeHtml({
        success: true,
        targetAppUrl: successAppUrl,
        androidIntentUrl: successIntentUrl,
        planName,
        message: `Your payment was successful and ${planName} is now active! Returning to app…`,
      }));
    }

    res.setHeader('Content-Type', 'text/html');
    return res.status(200).send(renderPaymentBridgeHtml({
      success: false,
      targetAppUrl: failAppUrl,
      androidIntentUrl: failIntentUrl,
      message: 'Payment verification could not be completed immediately. Tap Return to App to check status.',
    }));
  } catch (err) {
    const fallbackUrl = 'mymobileapp://student/premium?error=ServerError';
    const fallbackIntent = `intent://student/premium?error=ServerError#Intent;scheme=mymobileapp;package=com.chandu.kcetapp;end;`;
    res.setHeader('Content-Type', 'text/html');
    return res.status(200).send(renderPaymentBridgeHtml({
      success: false,
      targetAppUrl: fallbackUrl,
      androidIntentUrl: fallbackIntent,
      message: 'An unexpected error occurred. Tap Return to App to check your payment status.',
    }));
  }
}

// Called by the frontend when the student returns to the page.
// Checks whether any recent 'paid' payment hasn't had its access granted yet.
// IMPORTANT: Respects admin_revoked_at — if an admin revoked access AFTER the
// payment was made, this function will NOT re-grant access automatically.
// The student would need to make a new payment (paid_at > admin_revoked_at) for
// auto-recovery to fire again.
export async function getPaymentStatusStudent(req, res, next) {
  try {
    const userId = Number(req.user?.sub);
    if (!Number.isFinite(userId)) return res.status(401).json({ message: 'Unauthorized' });

    // Read the student's access row to check if admin has revoked access
    const accessRow = await UserAccess.findOne({ user_id: userId })
      .select({ admin_revoked_at: 1 })
      .lean();
    const adminRevokedAt = accessRow?.admin_revoked_at ? new Date(accessRow.admin_revoked_at) : null;

    // Find the most recent payment for this user that is 'paid' or 'created'
    // within the last 7 days.
    const recentPayment = await Payment.findOne({
      user_id: userId,
      status: { $in: ['paid', 'created'] },
      created_at: { $gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
    })
      .sort({ created_at: -1 })
      .lean();

    if (!recentPayment) {
      return res.json({ hasPending: false });
    }

    if (recentPayment.status === 'paid') {
      const paidAt = recentPayment.paid_at ? new Date(recentPayment.paid_at) : null;

      if (adminRevokedAt && paidAt && adminRevokedAt > paidAt) {
        return res.json({
          hasPending: false,
          adminRevoked: true,
        });
      }

      const planDoc = await Plan.findOne({ id: Number(recentPayment.plan_id) })
        .select({ code: 1, name: 1, duration_days: 1 })
        .lean();
      const targetExam = String(recentPayment.exam || '').toLowerCase().trim();
      const durationDays = Number(recentPayment.duration_days || planDoc?.duration_days || 365);
      const planCode = recentPayment.plan_code || planDoc?.code || 'exam_pro';
      const planName = recentPayment.plan_name || planDoc?.name || 'Exam Premium';
      const accessModules = recentPayment.access_modules || ['all'];

      if (targetExam && ['puc', 'kcet', 'neet'].includes(targetExam)) {
        const { grantExamAccess } = await import('./exam.controller.js');
        await grantExamAccess(userId, targetExam, planCode, accessModules, durationDays);
        _ttlCache.delete(`access:status:${userId}`);
        return res.json({
          activated: true,
          planCode,
          planName,
          expiry: new Date(Date.now() + durationDays * 86400000),
        });
      } else if (targetExam === 'agri' || ['combo', 'pyq', 'materials'].includes(String(planCode).toLowerCase()) || planDoc) {
        const agriCode = String(planDoc?.code || planCode || 'combo').toLowerCase();
        const expiry = await grantAccessForPlan(userId, agriCode, durationDays);
        _ttlCache.delete(`access:status:${userId}`);
        return res.json({
          activated: true,
          planCode: agriCode,
          planName: planDoc?.name || planName,
          expiry,
        });
      } else if (recentPayment.plan_code) {
        const { grantExamAccess } = await import('./exam.controller.js');
        await grantExamAccess(userId, targetExam || 'puc', planCode, accessModules, durationDays);
        return res.json({
          activated: true,
          planCode,
          planName,
          expiry: new Date(Date.now() + durationDays * 86400000),
        });
      }
    }

    const createdAt = recentPayment.created_at ? new Date(recentPayment.created_at) : null;
    if (adminRevokedAt && createdAt && adminRevokedAt > createdAt) {
      return res.json({ hasPending: false, adminRevoked: true });
    }

    // ── Razorpay Auto-Recovery Polling ──────────────────────────────────────────
    // If webhook failed or was missed when switching UPI apps, we manually poll
    // the Razorpay API dynamically to force-capture the payment success.
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (keyId && keySecret && recentPayment.razorpay_order_id) {
      try {
        const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
        const https = (await import('https')).default;
        const data = await new Promise((resolve) => {
          const r = https.request({
            method: 'GET', hostname: 'api.razorpay.com',
            path: `/v1/orders/${recentPayment.razorpay_order_id}/payments`,
            headers: { Authorization: `Basic ${auth}` }
          }, (resp) => {
            let body = ''; resp.on('data', c => { body += c });
            resp.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { resolve({}); } });
          });
          r.on('error', () => resolve({}));
          r.end();
        });

        if (data && data.items && Array.isArray(data.items)) {
          const successful = data.items.find(i => i.status === 'captured' || i.status === 'authorized');
          if (successful) {
            await Payment.updateOne({ id: recentPayment.id }, { $set: { status: 'paid', razorpay_payment_id: successful.id, paid_at: new Date(), updated_at: new Date() } });
            const planDoc = await Plan.findOne({ id: Number(recentPayment.plan_id) }).lean();
            const targetExam = String(recentPayment.exam || '').toLowerCase().trim();
            const durationDays = Number(recentPayment.duration_days || planDoc?.duration_days || 365);
            const planCode = recentPayment.plan_code || planDoc?.code || 'exam_pro';
            const planName = recentPayment.plan_name || planDoc?.name || 'Exam Premium';
            const accessModules = recentPayment.access_modules || ['all'];

            if (targetExam && ['puc', 'kcet', 'neet'].includes(targetExam)) {
              const { grantExamAccess } = await import('./exam.controller.js');
              await grantExamAccess(userId, targetExam, planCode, accessModules, durationDays);
              return res.json({
                activated: true,
                planCode,
                planName,
                expiry: new Date(Date.now() + durationDays * 86400000),
              });
            } else if (planDoc) {
              const expiry = await grantAccessForPlan(userId, String(planDoc.code), Number(planDoc.duration_days || 365));
              _ttlCache.delete(`access:status:${userId}`);
              return res.json({ activated: true, planCode: planDoc.code, planName: planDoc.name, expiry });
            } else if (recentPayment.plan_code) {
              const { grantExamAccess } = await import('./exam.controller.js');
              await grantExamAccess(userId, targetExam || 'puc', planCode, accessModules, durationDays);
              return res.json({
                activated: true,
                planCode,
                planName,
                expiry: new Date(Date.now() + durationDays * 86400000),
              });
            }
          }
        }
      } catch (err) { }
    }

    return res.json({
      hasPending: true,
      orderId: recentPayment.razorpay_order_id,
    });
  } catch (err) {
    return next(err);
  }
}

export async function listMaterialsStudent(req, res, next) {
  try {
    const userId = Number(req.user?.sub);
    const role = String(req.user?.role || 'student');
    if (!Number.isFinite(userId)) return res.status(401).json({ message: 'Unauthorized' });

    const access = String(req.query?.access || req.query?.accessType || '').trim().toLowerCase();
    const type = String(req.query?.type || 'pdf').trim().toLowerCase();
    const allowedAccess = new Set(['free', 'paid']);
    const allowedType = new Set(['pdf', 'pyq']);

    const filter = {};
    if (allowedType.has(type)) filter.type = type;
    if (allowedAccess.has(access)) filter.access_type = access;

    const dbFilter = { ...filter, status: 'active' };
    const cacheKey = `materials:list:v1:${dbFilter.type || 'all'}:${dbFilter.access_type || 'all'}`;
    const rows = await getOrSetCached(cacheKey, 45000, async () => (await getMaterialModel()).find(dbFilter)
      .sort({ sort_order: 1, created_at: -1, id: -1 })
      .select({ id: 1, title: 1, pdf_url: 1, thumbnail_url: 1, subject: 1, type: 1, access_type: 1, sort_order: 1, created_at: 1 })
      .lean()
    );

    const { getUserBulkAllowedItems, isItemUnlockedByBulk } = await import('./exam.controller.js');
    const [materialsUnlocked, pyqUnlocked, bulkItems] = await Promise.all([
      canAccessPlan(userId, role, 'materials'),
      canAccessPlan(userId, role, 'pyq'),
      Number.isFinite(userId) ? getUserBulkAllowedItems(userId) : Promise.resolve(null),
    ]);
    const materials = rows.map((m) => {
      const accessType = String(m.access_type || 'paid').toLowerCase();
      const planUnlocked = String(m.type || '').toLowerCase() === 'pyq' ? pyqUnlocked : materialsUnlocked;
      const bulkUnlocked = isItemUnlockedByBulk(bulkItems, 'materials', 'agri', m.id);
      const locked = accessType === 'paid' && !planUnlocked && !bulkUnlocked;
      const fileEndpoint = `/api/student/materials/${m.id}/file`;
      const pdfUrl = fileEndpoint;
      return {
        id: m.id,
        title: m.title,
        pdfUrl,
        thumbnailUrl: m.thumbnail_url || null,
        subject: m.subject,
        type: m.type,
        accessType,
        locked,
      };
    });

    return res.json({ materials });
  } catch (err) {
    return next(err);
  }
}

function resolveAndValidateFile(ref, allowedBases) {
  const uploadRoot = path.resolve(process.env.UPLOAD_ROOT || process.cwd());
  const privateBaseMaterials = path.resolve(uploadRoot, 'private_uploads', 'materials');
  const privateBasePyqs = path.resolve(uploadRoot, 'private_uploads', 'pyqs');
  const uploadsBase = path.resolve(uploadRoot, 'uploads');

  let abs;
  const r = String(ref || '').trim();
  if (r.startsWith('/uploads/')) {
    abs = path.resolve(uploadRoot, r.slice(1));
  } else if (r.startsWith('uploads/')) {
    abs = path.resolve(uploadRoot, r);
  } else if (r.startsWith('private_uploads/')) {
    abs = path.resolve(uploadRoot, r);
  } else {
    abs = path.resolve(uploadRoot, r);
  }

  const resolved = path.resolve(abs);
  const allowedMap = {
    uploads: resolved.startsWith(uploadsBase),
    pyqs: resolved.startsWith(privateBasePyqs),
    materials: resolved.startsWith(privateBaseMaterials),
  };

  const allowed = allowedBases.some((b) => allowedMap[b]);
  return { resolved, allowed };
}

function contentTypeForPath(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.pdf') return 'application/pdf';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'application/octet-stream';
}

export async function getMenus(req, res, next) {
  try {
    const rows = await Menu.find({ status: 'active', type: { $in: ['student', 'both'] } })
      .sort({ menu_order: 1, id: 1 })
      .lean();
    return res.json({ menus: rows });
  } catch (err) {
    return next(err);
  }
}

export async function listVideosStudent(req, res, next) {
  try {
    const examFilter = String(req.query.exam || '').toLowerCase().trim();
    const filter = { status: 'active' };
    if (examFilter && examFilter !== 'all') {
      if (examFilter === 'agri') {
        filter.$or = [{ exam: 'agri' }, { exam: { $exists: false } }, { exam: null }];
      } else {
        filter.exam = examFilter;
      }
    }
    const rows = await Video.find(filter).sort({ created_at: -1, id: -1 }).limit(40).lean();
    const videos = rows.map((v) => ({
      id: v.id,
      title: v.title,
      videoUrl: v.video_url,
      exam: v.exam || 'agri',
      subject: v.subject,
      status: v.status,
    }));
    return res.json({ videos });
  } catch (err) {
    return next(err);
  }
}

export async function listNotificationsStudent(req, res, next) {
  try {
    const globalRow = await Notification.find({ status: 'active' })
      .sort({ created_at: -1, id: -1 })
      .limit(10)
      .lean();
    const globalN = globalRow.map((n) => ({
      _id: n._id?.toString() || Math.random().toString(),
      id: n.id,
      title: n.title,
      message: n.message,
      image_url: n.image_url || '',
      cta_text: n.cta_text || '',
      action_route: n.action_route || '',
      status: n.status,
      created_at: n.created_at,
      type: 'global'
    }));

    let personalN = [];
    if (req.user?.sub) {
      const { UserNotification } = await import('../models/index.js');
      const up = await UserNotification.find({ user_id: Number(req.user.sub) })
        .sort({ created_at: -1 })
        .limit(10)
        .lean();
      personalN = up.map((n) => ({
        _id: n._id?.toString() || Math.random().toString(),
        id: n.id,
        title: n.title,
        message: n.message,
        status: n.status,
        created_at: n.created_at,
        type: 'personal'
      }));
    }

    const notifications = [...globalN, ...personalN].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return res.json({ notifications: notifications.slice(0, 15) });
  } catch (err) {
    return next(err);
  }
}

export async function getDashboard(req, res, next) {
  try {
    const settingsRow = await getOrSetCached('settings:v1', 5000, () => ensureSettings());
    const settings = mapSettingsRow(settingsRow);

    const [videos, pdfs, pyqs, notifications, tests] = await Promise.all([
      settings.videosEnabled
        ? getOrSetCached('dashboard:videos:v1', 800, () =>
          Video.find({ status: 'active' })
            .sort({ created_at: -1, id: -1 })
            .limit(12)
            .select({ id: 1, title: 1, video_url: 1, subject: 1, status: 1 })
            .lean()
        )
        : [],
      settings.pdfsEnabled
        ? getOrSetCached('dashboard:pdfs:v1', 800, async () => (await getMaterialModel()).find({ type: 'pdf', status: 'active' })
          .sort({ created_at: -1, id: -1 })
          .limit(12)
          .select({ id: 1, title: 1, pdf_url: 1, subject: 1, type: 1, access_type: 1 })
          .lean()
        )
        : [],
      settings.pyqsEnabled
        ? getOrSetCached('dashboard:pyqs:v1', 800, async () => {
          const MaterialModel = await getMaterialModel();
          const PyqModel = await getPyqModel();

          const [fromMaterials, fromPyqs] = await Promise.all([
            MaterialModel.find({ type: 'pyq', status: 'active' })
              .sort({ created_at: -1, id: -1 })
              .limit(12)
              .select({ id: 1, title: 1, pdf_url: 1, subject: 1, type: 1, access_type: 1 })
              .lean(),
            PyqModel.find({ status: 'active' })
              .sort({ created_at: -1, id: -1 })
              .limit(12)
              .select({ id: 1, title: 1, pdf_url: 1, subject: 1, access_type: 1 })
              .lean()
          ]);

          const merged = [...fromMaterials, ...fromPyqs]
            .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
            .slice(0, 12);
          return merged;
        })
        : [],
      settings.notificationsEnabled
        ? getOrSetCached('dashboard:notifications:v1', 5000, () =>
          Notification.find({ status: 'active' })
            .sort({ created_at: -1, id: -1 })
            .limit(10)
            .select({ id: 1, title: 1, message: 1, status: 1 })
            .lean()
        )
        : [],
      settings.testsEnabled
        ? (async () => {
          const MockTest = await getMockTestModel();
          const newT = await MockTest.find({ is_active: true, question_count: { $gt: 0 } }).sort({ created_at: -1, id: -1 }).limit(20).select({ id: 1, title: 1, question_count: 1, per_question_seconds: 1, marks_correct: 1, is_active: 1 }).lean();
          return newT || [];
        })()
        : [],
    ]);

    const userId = Number(req.user?.sub);
    const role = String(req.user?.role || 'student');
    const [materialsUnlocked, pyqUnlocked] = await Promise.all([
      Number.isFinite(userId) ? canAccessPlan(userId, role, 'materials') : false,
      Number.isFinite(userId) ? canAccessPlan(userId, role, 'pyq') : false,
    ]);
    const accessRow = Number.isFinite(userId) ? await ensureUserAccessRow(userId) : null;
    const activeAccess = computeActiveAccess(accessRow);

    const planRows = await listActivePlans();
    const premiumPlans = planRows.map((p) => ({
      code: p.code,
      name: p.name,
      pricePaise: Number(p.price_paise || 0),
      durationDays: Number(p.duration_days || 365),
      isFree: toBool(p.is_free),
    }));

    return res.json({
      settings,
      premiumPlans,
      premiumStatus: {
        comboActive: activeAccess.comboActive,
        pyqActive: activeAccess.pyqActive,
        materialActive: activeAccess.materialActive,
        comboExpiry: activeAccess.comboExpiry,
        pyqExpiry: activeAccess.pyqExpiry,
        materialExpiry: activeAccess.materialExpiry,
      },
      videos: videos.map((v) => ({ id: v.id, title: v.title, videoUrl: v.video_url, subject: v.subject, status: v.status })),
      pdfs: pdfs.map((m) => {
        const accessType = String(m.access_type || 'free').toLowerCase();
        const locked = accessType === 'paid' && !materialsUnlocked;
        const pdfUrl = `/api/student/materials/${m.id}/file`;
        return {
          id: m.id,
          title: m.title,
          pdfUrl,
          subject: m.subject,
          type: m.type,
          accessType,
          locked,
        };
      }),
      pyqs: pyqs.map((m) => {
        const accessType = String(m.access_type || 'free').toLowerCase();
        const locked = accessType === 'paid' && !pyqUnlocked;
        const pdfUrl = `/api/student/materials/${m.id}/file`;
        return {
          id: m.id,
          title: m.title,
          pdfUrl,
          subject: m.subject,
          type: m.type,
          accessType,
          locked,
        };
      }),
      notifications: notifications.map((n) => ({ id: n.id, title: n.title, message: n.message, status: n.status })),
      tests: tests.map((t) => ({
        id: t.id,
        title: t.title,
        questionCount: t.question_count,
        perQuestionSeconds: t.per_question_seconds,
        marksCorrect: t.marks_correct,
        isActive: toBool(t.is_active),
      })),
    });
  } catch (err) {
    return next(err);
  }
}

export async function listActiveTests(req, res, next) {
  try {
    const settingsRow = await getOrSetCached('settings:v1', 5000, () => ensureSettings());
    if (!toBool(settingsRow.tests_enabled)) {
      return res.json({ tests: [] });
    }

    const userId = Number(req.user?.sub || req.user?.id);
    const role = String(req.user?.role || 'student');
    const { getUserBulkAllowedItems, isItemUnlockedByBulk } = await import('./exam.controller.js');
    const [accessChecks, bulkItems, rows] = await Promise.all([
      userId
        ? Promise.all([
          canAccessPlan(userId, role, 'combo'),
          canAccessPlan(userId, role, 'materials'),
          canAccessPlan(userId, role, 'pyq'),
        ])
        : Promise.resolve([false, false, false]),
      Number.isFinite(userId) ? getUserBulkAllowedItems(userId) : Promise.resolve(null),
      getOrSetCached('tests:active:agri:v1', 45000, async () => {
        const MockTest = await getMockTestModel();
        return MockTest.find({ is_active: true, question_count: { $gt: 0 } })
          .sort({ sort_order: 1, created_at: -1, id: -1 })
          .select({ id: 1, title: 1, is_active: 1, is_free: 1, question_count: 1, per_question_seconds: 1, marks_correct: 1, test_mode: 1, start_time: 1, end_time: 1, sort_order: 1 })
          .lean();
      }),
    ]);
    const isSubscribed = Boolean(accessChecks[0] || accessChecks[1] || accessChecks[2]);

    const nowMs = Date.now();
    const visibleRows = (rows || []).filter((t) => {
      const mode = String(t.test_mode || 'practice').toLowerCase();
      if (mode === 'live_proctored' && t.end_time) {
        const endMs = new Date(t.end_time).getTime();
        if (Number.isFinite(endMs) && nowMs > endMs) {
          return false;
        }
      }
      return true;
    });

    const tests = visibleRows.map((t) => {
      const isFree = t.is_free === true || t.is_free === null || t.is_free === undefined ? (t.is_free !== false) : false;
      const bulkUnlocked = isItemUnlockedByBulk(bulkItems, 'tests', 'agri', t.id);
      const locked = !isFree && !isSubscribed && !bulkUnlocked;
      return {
        id: t.id,
        title: t.title,
        isActive: toBool(t.is_active),
        questionCount: t.question_count,
        perQuestionSeconds: t.per_question_seconds,
        marksCorrect: t.marks_correct,
        testMode: t.test_mode || 'practice',
        startTime: t.start_time || null,
        endTime: t.end_time || null,
        isFree,
        locked,
      };
    });

    return res.json({ tests });
  } catch (err) {
    return next(err);
  }
}

export async function startTest(req, res, next) {
  try {
    const { testId } = req.params;
    console.log('[startTest] Called with testId:', testId);

    const settingsRow = await ensureSettings();
    if (!toBool(settingsRow.tests_enabled)) {
      console.log('[startTest] Tests are disabled');
      return res.status(403).json({ message: 'Tests are disabled' });
    }

    const examParam = String(req.query?.exam || '').toLowerCase().trim();
    const isPgExam = ['puc', 'kcet', 'neet'].includes(examParam);

    // Check new mock-test DB (skip if request explicitly targets PUC/KCET/NEET)
    const MockTest = await getMockTestModel();
    const MockQuestion = await getMockTestQuestionModel();
    let test = isPgExam ? null : await MockTest.findOne({ id: Number(testId) }).lean();
    if (!test || !toBool(test.is_active)) {
      // Check PostgreSQL Neon DB (PUC, KCET, NEET)
      const { getPucPool, getKcetNeetPool, getPoolForExam } = await import('../config/examPgs.js');
      const { checkUserModuleAccess } = await import('./exam.controller.js');
      const pools = isPgExam
        ? [getPoolForExam(examParam)].filter(Boolean)
        : [getPucPool(), getKcetNeetPool()].filter(Boolean);
      let pgTest = null;
      let pgQuestions = [];
      let foundPool = null;

      for (const pool of pools) {
        try {
          const tRes = isPgExam
            ? await pool.query('SELECT * FROM mock_tests WHERE id = $1 AND LOWER(exam) = $2 AND is_active = true', [Number(testId), examParam])
            : await pool.query('SELECT * FROM mock_tests WHERE id = $1 AND is_active = true', [Number(testId)]);
          if (tRes.rows.length > 0) {
            pgTest = tRes.rows[0];
            foundPool = pool;
            const qRes = await pool.query(
              'SELECT * FROM mock_questions WHERE test_id = $1 ORDER BY question_order ASC, id ASC',
              [Number(testId)]
            );
            pgQuestions = qRes.rows;
            break;
          }
        } catch (_) { }
      }

      if (!pgTest) {
        return res.status(404).json({ message: 'Test not found' });
      }

      // Check access if test is paid
      const isFree = pgTest.is_free === true || pgTest.is_free === null || pgTest.is_free === undefined ? (pgTest.is_free !== false) : false;
      const userId = Number(req.user?.sub || req.user?.id);
      if (!isFree) {
        const hasAccess = await checkUserModuleAccess(foundPool, userId, pgTest.exam, 'tests');
        if (!hasAccess) {
          return res.status(403).json({ message: 'This test is exclusive to premium members. Upgrade your plan to unlock.' });
        }
      }

      const pgMode = String(pgTest.test_mode || 'practice').toLowerCase() === 'live_proctored' ? 'live_proctored' : 'practice';
      if (pgMode === 'live_proctored') {
        const MockResult = await getMockResultModel();
        const existingPg = await foundPool.query(
          'SELECT id FROM mock_results WHERE user_id = $1 AND test_id = $2 LIMIT 1',
          [userId, Number(testId)]
        ).catch(() => ({ rows: [] }));
        const existingMongo = await MockResult.findOne({ user_id: userId, test_id: Number(testId) }).select({ id: 1 }).lean();
        if (existingPg.rows.length > 0 || existingMongo) {
          return res.status(403).json({
            code: 'ALREADY_ATTEMPTED',
            message: 'You have already attended this Live Proctored Assessment. Only one attempt is permitted.',
          });
        }
        if (pgTest.end_time && Date.now() > new Date(pgTest.end_time).getTime()) {
          return res.status(403).json({
            code: 'TEST_ENDED',
            message: 'This Live Proctored Assessment has ended.',
          });
        }
      }

      const questions = pgQuestions.map((q, idx) => ({
        index: idx,
        id: q.id,
        specimenId: q.id,
        questionText: q.question_text || '',
        imageUrl: q.image_url || '',
        image_url: q.image_url || '',
        options: [q.option_a, q.option_b, q.option_c, q.option_d],
        correctOption: q.correct_option,
      }));

      return res.json({
        test: {
          id: pgTest.id,
          title: pgTest.title,
          exam: pgTest.exam,
          subject: pgTest.subject,
          testMode: pgMode,
          startTime: pgTest.start_time || null,
          endTime: pgTest.end_time || null,
          questionCount: questions.length,
          durationMinutes: pgTest.duration_minutes || 30,
          perQuestionSeconds: pgTest.per_question_seconds || 30,
          marksCorrect: pgTest.marks_correct || 4,
          totalMarks: pgTest.total_marks || (questions.length * (pgTest.marks_correct || 4)),
        },
        questions,
        serverTime: Date.now(),
      });
    }

    const mongoMode = String(test.test_mode || 'practice').toLowerCase() === 'live_proctored' ? 'live_proctored' : 'practice';
    if (mongoMode === 'live_proctored') {
      const MockResult = await getMockResultModel();
      const existing = await MockResult.findOne({ user_id: Number(req.user.sub), test_id: Number(testId) }).select({ id: 1 }).lean();
      if (existing) {
        return res.status(403).json({
          code: 'ALREADY_ATTEMPTED',
          message: 'You have already attended this Live Proctored Assessment. Only one attempt is permitted.',
        });
      }
      if (test.end_time && Date.now() > new Date(test.end_time).getTime()) {
        return res.status(403).json({
          code: 'TEST_ENDED',
          message: 'This Live Proctored Assessment has ended.',
        });
      }
    }

    // Fetch questions using aggregation to check for image presence without downloading 12MB of base64 data
    let questionRows = await MockQuestion.aggregate([
      { $match: { test_id: Number(testId) } },
      {
        $project: {
          id: 1,
          question_text: 1,
          option_a: 1,
          option_b: 1,
          option_c: 1,
          option_d: 1,
          correct_option: 1,
          question_order: 1,
          // Check if image_url exists and is not empty
          has_image: { $cond: [{ $and: [{ $ne: ["$image_url", null] }, { $ne: ["$image_url", ""] }] }, true, false] }
        }
      },
      { $sort: { question_order: 1, id: 1 } }
    ]);
    console.log('[startTest] Questions found:', questionRows.length);

    if (!Array.isArray(questionRows) || questionRows.length === 0) {
      console.log('[startTest] Fallback to Specimen for legacy tests');
      const specimens = await Specimen.aggregate([
        { $match: { status: 'active' } },
        { $sample: { size: test.question_count || 50 } }
      ]);

      questionRows = specimens.map((s, idx) => {
        let opts = ['Option A', 'Option B', 'Option C', 'Option D'];
        try {
          if (s.options_json) {
            const parsed = JSON.parse(s.options_json);
            if (Array.isArray(parsed) && parsed.length >= 4) {
              opts = parsed;
            }
          }
        } catch (e) { }
        return {
          id: s.id,
          image_url: s.image_url,
          question_text: s.question_text || '',
          option_a: opts[0],
          option_b: opts[1],
          option_c: opts[2],
          option_d: opts[3],
          correct_option: ['A', 'B', 'C', 'D'][s.correct] || 'A',
          question_order: idx + 1
        };
      });
    }

    if (!Array.isArray(questionRows) || questionRows.length === 0) {
      console.log('[startTest] No questions available');
      return res.status(400).json({ message: 'No questions available to start the test' });
    }

    if (questionRows.length < test.question_count) {
      console.log('[startTest] Not enough questions. Need:', test.question_count, 'Have:', questionRows.length);
      return res.status(400).json({ message: 'Not enough questions to start the test' });
    }

    // Format questions for frontend
    // Use the has_image flag from aggregation to selectively serve images via proxy.
    // For legacy specimens, q.has_image is undefined but q.image_url has the actual path.
    // Build absolute URL so it works on Vercel → Render without needing VITE_API_BASE_URL.
    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.get('host') || 'localhost';
    const baseUrl = `${proto}://${host}`;
    const questions = questionRows.map((q, idx) => {
      let finalImgUrl = '';
      if (q.has_image) {
        finalImgUrl = `/api/mock-question-image/${q.id}`;
      } else if (q.image_url && typeof q.image_url === 'string') {
        finalImgUrl = q.image_url;
      }

      return {
        index: idx,
        id: q.id,
        imageUrl: finalImgUrl,
        image_url: finalImgUrl, // snake_case fallback
        questionText: q.question_text || 'Identify the specimen',
        options: [q.option_a, q.option_b, q.option_c, q.option_d],
        correctOption: q.correct_option
      };
    });

    console.log('[startTest] Returning', questions.length, 'questions');

    return res.json({
      test: {
        id: test.id,
        title: test.title,
        testMode: mongoMode,
        startTime: test.start_time || null,
        endTime: test.end_time || null,
        questionCount: test.question_count,
        perQuestionSeconds: test.per_question_seconds,
        marksCorrect: test.marks_correct,
      },
      questions,
      serverTime: Date.now(),
    });
  } catch (err) {
    return next(err);
  }
}

export async function submitTest(req, res, next) {
  try {
    const { testId } = req.params;
    const userId = Number(req.user.sub);
    import('./proctor.controller.js').then((m) => m.clearLiveProctorSession(userId, testId)).catch(() => { });

    const settingsRow = await ensureSettings();
    if (!toBool(settingsRow.tests_enabled)) {
      return res.status(403).json({ message: 'Tests are disabled' });
    }

    const examParam = String(req.query?.exam || req.body?.exam || '').toLowerCase().trim();
    const isPgExam = ['puc', 'kcet', 'neet'].includes(examParam);

    // Check new mock-test DB (skip if request explicitly targets PUC/KCET/NEET)
    const MockTest = await getMockTestModel();
    let test = isPgExam ? null : await MockTest.findOne({ id: Number(testId) }).lean();
    if (!test) {
      // Check PostgreSQL Neon DB (PUC, KCET, NEET)
      const { getPucPool, getKcetNeetPool, getPoolForExam } = await import('../config/examPgs.js');
      const pools = isPgExam
        ? [getPoolForExam(examParam)].filter(Boolean)
        : [getPucPool(), getKcetNeetPool()].filter(Boolean);
      let pgTest = null;
      let pgQuestions = [];
      let foundPool = null;

      for (const pool of pools) {
        try {
          const tRes = isPgExam
            ? await pool.query('SELECT * FROM mock_tests WHERE id = $1 AND LOWER(exam) = $2', [Number(testId), examParam])
            : await pool.query('SELECT * FROM mock_tests WHERE id = $1', [Number(testId)]);
          if (tRes.rows.length > 0) {
            pgTest = tRes.rows[0];
            foundPool = pool;
            const qRes = await pool.query(
              'SELECT * FROM mock_questions WHERE test_id = $1 ORDER BY question_order ASC, id ASC',
              [Number(testId)]
            );
            pgQuestions = qRes.rows;
            break;
          }
        } catch (_) { }
      }

      if (!pgTest) {
        return res.status(404).json({ message: 'Test not found' });
      }

      const { responses, timeTakenSec } = req.body;
      if (!Array.isArray(responses) || typeof timeTakenSec !== 'number') {
        return res.status(400).json({ message: 'responses (array) and timeTakenSec (number) are required' });
      }

      const correctMap = new Map(pgQuestions.map((q) => [Number(q.id), String(q.correct_option || '').trim().toUpperCase()]));
      let correctCount = 0;
      let wrongCount = 0;
      const optionLetters = ['A', 'B', 'C', 'D'];

      const normalizedResponses = responses.map((r) => {
        const questionId = Number(r.questionId || r.specimenId);
        const correctOption = correctMap.get(questionId);
        const selected = typeof r.selected === 'number' ? optionLetters[r.selected] : (typeof r.selected === 'string' ? r.selected.toUpperCase() : null);
        const isCorrect = correctOption && selected === correctOption;
        if (selected) {
          if (isCorrect) correctCount += 1;
          else wrongCount += 1;
        }
        return {
          questionId,
          selected,
          correct: Boolean(isCorrect),
          correctOption,
          selectedIndex: typeof r.selected === 'number' ? r.selected : null,
        };
      });

      const totalQuestions = pgQuestions.length;
      const marksCorrect = pgTest.marks_correct || 4;
      const score = correctCount * marksCorrect;
      const accuracy = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 10000) / 100 : 0;

      const MockResult = await getMockResultModel();
      const inserted = await new MockResult({
        user_id: userId,
        test_id: Number(testId),
        exam: pgTest.exam || 'kcet',
        subject: pgTest.subject || '',
        score,
        correct_count: correctCount,
        wrong_count: wrongCount,
        total_questions: totalQuestions,
        accuracy,
        time_taken_sec: timeTakenSec,
        responses_json: JSON.stringify(normalizedResponses),
        date: new Date(),
      }).save();

      // Also persist to PostgreSQL mock_results for live aggregated progress
      if (foundPool) {
        try {
          await foundPool.query(
            `INSERT INTO mock_results (user_id, exam, test_id, score, correct_count, wrong_count, total_questions, accuracy, time_taken_sec, responses_json)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              userId,
              pgTest.exam || 'kcet',
              Number(testId),
              score,
              correctCount,
              wrongCount,
              totalQuestions,
              accuracy,
              timeTakenSec,
              JSON.stringify(normalizedResponses),
            ]
          );
        } catch (pgErr) {
          console.error('[submitTest] Postgres mock_results insert error:', pgErr.message);
        }
      }

      return res.json({
        testMode: pgTest.test_mode || 'practice',
        result: {
          id: inserted._id || inserted.id,
          testId: Number(testId),
          score,
          correctCount,
          wrongCount,
          totalQuestions,
          accuracy,
          timeTakenSec,
        },
      });
    }

    const { responses, timeTakenSec } = req.body;
    if (!Array.isArray(responses) || typeof timeTakenSec !== 'number') {
      return res.status(400).json({ message: 'responses (array) and timeTakenSec (number) are required' });
    }

    console.log('[submitTest] Received responses:', responses);

    const ids = responses.map((r) => Number(r.questionId || r.specimenId)).filter((n) => Number.isFinite(n));
    const uniqueIds = [...new Set(ids)];

    // Look up correct answers
    const MockQuestion = await getMockTestQuestionModel();
    let questionRows = uniqueIds.length
      ? await MockQuestion.find({ id: { $in: uniqueIds } }).select({ id: 1, correct_option: 1 }).lean()
      : [];

    if (questionRows.length === 0 && uniqueIds.length > 0) {
      // Fallback for older tests using Specimen
      const specimenRows = await Specimen.find({ id: { $in: uniqueIds } }).select({ id: 1, correct: 1 }).lean();
      questionRows = specimenRows.map(s => ({
        id: s.id,
        correct_option: ['A', 'B', 'C', 'D'][s.correct] || 'A'
      }));
    }

    const correctMap = new Map(questionRows.map((q) => [Number(q.id), q.correct_option]));

    let correctCount = 0;
    let wrongCount = 0;

    const normalizedResponses = responses.map((r) => {
      const questionId = Number(r.questionId || r.specimenId);
      const correctOption = correctMap.get(questionId);
      const selected = typeof r.selected === 'number' ? ['A', 'B', 'C', 'D'][r.selected] : null;
      const isCorrect = correctOption && selected === correctOption;

      console.log(`[submitTest] Question ${questionId}: selected=${selected}, correct=${correctOption}, isCorrect=${isCorrect}`);

      if (correctOption) {
        if (isCorrect) correctCount += 1;
        else wrongCount += 1;
      }

      return {
        questionId,
        selected,
        correct: Boolean(isCorrect),
        correctOption,
        selectedIndex: typeof r.selected === 'number' ? r.selected : null,
      };
    });

    const totalQuestions = test.question_count;
    const marksCorrect = test.marks_correct || 4;
    const score = correctCount * marksCorrect;
    const accuracy = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 10000) / 100 : 0;

    console.log('[submitTest] Results:', { correctCount, wrongCount, totalQuestions, score, accuracy });

    // Save result to mock-test DB
    const MockResult = await getMockResultModel();
    const inserted = await new MockResult({
      user_id: userId,
      test_id: Number(testId),
      score,
      correct_count: correctCount,
      wrong_count: wrongCount,
      total_questions: totalQuestions,
      accuracy,
      time_taken_sec: timeTakenSec,
      responses_json: JSON.stringify(normalizedResponses),
      date: new Date(),
    }).save();

    // Count better results to compute rank
    const rankFilter = {
      test_id: Number(testId),
      $or: [{ score: { $gt: score } }, { score, time_taken_sec: { $lt: timeTakenSec } }],
    };
    const betterCount = await MockResult.countDocuments(rankFilter);
    const rank = Number(betterCount || 0) + 1;

    return res.status(201).json({
      testMode: test?.test_mode || 'practice',
      result: {
        id: inserted.id,
        score,
        outOf: totalQuestions * marksCorrect,
        accuracy,
        correctCount,
        wrongCount,
        totalQuestions,
        timeTakenSec,
        rank,
        date: new Date(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function myResults(req, res, next) {
  try {
    const userId = Number(req.user.sub);
    const MockResult = await getMockResultModel();
    const MockTest = await getMockTestModel();

    const sel = { id: 1, test_id: 1, score: 1, correct_count: 1, wrong_count: 1, total_questions: 1, accuracy: 1, time_taken_sec: 1, date: 1 };
    const rows = await MockResult.find({ user_id: userId }).sort({ date: -1, id: -1 }).limit(50).select(sel).lean();

    const testIds = [...new Set((rows || []).map((r) => Number(r.test_id)).filter((x) => Number.isFinite(x)))];
    const tests = testIds.length ? await MockTest.find({ id: { $in: testIds } }).select({ id: 1, title: 1 }).lean() : [];
    const testTitleById = new Map((tests || []).map((t) => [Number(t.id), t.title]));

    const results = (rows || []).map((r) => ({
      id: r.id,
      testId: r.test_id,
      testTitle: testTitleById.get(Number(r.test_id)) || '',
      score: r.score,
      correctCount: r.correct_count,
      wrongCount: r.wrong_count,
      totalQuestions: r.total_questions,
      accuracy: Number(r.accuracy),
      timeTakenSec: r.time_taken_sec,
      date: r.date,
    }));

    return res.json({ results });
  } catch (err) {
    return next(err);
  }
}

export async function resultDetails(req, res, next) {
  try {
    const userId = Number(req.user.sub);
    const { id } = req.params;
    const MockResult = await getMockResultModel();
    const MockQuestion = await getMockTestQuestionModel();
    const MockTest = await getMockTestModel();

    let r = await MockResult.findOne({ id: Number(id), user_id: userId }).lean();
    if (!r) return res.status(404).json({ message: 'Result not found' });

    let t = await MockTest.findOne({ id: Number(r.test_id) }).select({ id: 1, title: 1 }).lean();
    const responses = JSON.parse(r.responses_json || '[]');

    const questionIds = responses
      .map((resp) => resp.questionId)
      .filter((qid) => Number.isFinite(Number(qid)))
      .map((qid) => Number(qid));

    const sel = { id: 1, question_text: 1, image_url: 1, option_a: 1, option_b: 1, option_c: 1, option_d: 1, correct_option: 1, question_order: 1 };
    let questionRows = questionIds.length
      ? await MockQuestion.find({ id: { $in: questionIds } }).select(sel).sort({ question_order: 1, id: 1 }).lean()
      : [];

    const questionById = new Map(questionRows.map((q) => [Number(q.id), q]));

    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.headers['x-forwarded-host'] || req.get('host') || 'localhost';
    const baseUrl = `${proto}://${host}`;

    const detailedResponses = responses.map((resp) => {
      const question = questionById.get(Number(resp.questionId));

      let finalImgUrl = '';
      if (question && question.image_url) {
        if (typeof question.image_url === 'string' && question.image_url.startsWith('http')) {
          finalImgUrl = question.image_url;
        } else {
          finalImgUrl = `/api/mock-question-image/${question.id}`;
        }
      }

      return {
        ...resp,
        questionText: question?.question_text || '',
        imageUrl: finalImgUrl,
        options: question ? [question.option_a, question.option_b, question.option_c, question.option_d] : [],
        correctOption: question?.correct_option || '',
        questionOrder: question?.question_order || 0,
      };
    });

    return res.json({
      result: {
        id: r.id,
        testId: r.test_id,
        testTitle: t?.title || '',
        score: r.score,
        correctCount: r.correct_count,
        wrongCount: r.wrong_count,
        totalQuestions: r.total_questions,
        accuracy: Number(r.accuracy),
        timeTakenSec: r.time_taken_sec,
        responses: detailedResponses,
        date: r.date,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function myProgress(req, res, next) {
  try {
    const userId = Number(req.user.sub);
    const MockResult = await getMockResultModel();

    const rows = await MockResult.find({ user_id: userId }).sort({ date: -1, id: -1 }).limit(10).select({ date: 1, score: 1, accuracy: 1 }).lean();

    const points = [...(rows || [])].reverse().map((r) => ({ date: r.date, score: r.score, accuracy: Number(r.accuracy) }));

    return res.json({ points });
  } catch (err) {
    return next(err);
  }
}

export async function completeMaterial(req, res, next) {
  try {
    const userId = Number(req.user.sub);
    const { materialId } = req.body;
    if (!materialId) return res.status(400).json({ message: 'materialId is required' });

    const mid = Number(materialId);
    await MaterialCompletion.updateOne(
      { user_id: userId, material_id: mid },
      { $setOnInsert: { user_id: userId, material_id: mid } },
      { upsert: true, setDefaultsOnInsert: true }
    );

    return res.json({ completed: true });
  } catch (err) {
    return next(err);
  }
}

export async function getMaterialCompletions(req, res, next) {
  try {
    const userId = Number(req.user.sub);

    const rows = await MaterialCompletion.find({ user_id: userId }).select({ material_id: 1 }).lean();
    return res.json({ completedIds: rows.map((r) => r.material_id) });
  } catch (err) {
    return next(err);
  }
}

export async function getProfile(req, res, next) {
  try {
    const userId = Number(req.user.sub);

    const user = await User.findOne({ id: userId }).select({ id: 1, name: 1, email: 1, role: 1 }).lean();
    if (!user) return res.status(404).json({ message: 'User not found' });

    const accessRow = await ensureUserAccessRow(userId);
    const active = computeActiveAccess(accessRow);
    const isPremium = active.comboActive || active.pyqActive || active.materialActive;

    return res.json({ user: { ...user, isPremium } });
  } catch (err) {
    return next(err);
  }
}

export async function updateProfile(req, res, next) {
  try {
    const userId = Number(req.user.sub);
    const { name } = req.body;
    if (!name) return res.status(400).json({ message: 'name is required' });

    await User.updateOne({ id: userId }, { $set: { name: String(name), updated_at: new Date() } });
    return res.json({ updated: true });
  } catch (err) {
    return next(err);
  }
}

export async function requestPasswordReset(req, res, next) {
  try {
    const userId = Number(req.user.sub);
    if (!Number.isFinite(userId)) return res.status(401).json({ message: 'Unauthorized' });

    const userDoc = await User.findOne({ id: userId }).select({ id: 1, email: 1 }).lean();
    if (!userDoc) return res.status(404).json({ message: 'User not found' });
    const email = String(userDoc.email || '').trim();
    if (!email) return res.status(400).json({ message: 'Email not found for this account' });

    const otp = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const secret = process.env.PASSWORD_RESET_OTP_SECRET || process.env.JWT_SECRET || 'dev-secret';
    const tokenHash = crypto.createHash('sha256').update(`${otp}.${secret}.${userId}`).digest('hex');
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await PasswordReset.updateMany({ user_id: userId, used_at: null }, { $set: { used_at: new Date() } });
    await new PasswordReset({ user_id: userId, token: tokenHash, expires_at: expiresAt }).save();

    const host = process.env.SMTP_HOST;
    const port = Number(process.env.SMTP_PORT || 587);
    const smtpUser = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    const secure = String(process.env.SMTP_SECURE || '').toLowerCase() === 'true';
    const fromRaw = String(process.env.SMTP_FROM || process.env.SMTP_USER || 'no-reply@studyhack.in').trim();
    const fromMatch = fromRaw.match(/^(.*)<([^>]+)>\s*$/);
    const fromEmail = fromMatch ? String(fromMatch[2] || '').trim() : fromRaw;
    const from = `StudyHack <${fromEmail}>`;

    if (host && smtpUser && pass) {
      const transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: { user: smtpUser, pass },
      });

      await transporter.sendMail({
        from,
        to: email,
        subject: 'StudyHack — Password Reset OTP',
        text: `Your StudyHack password reset OTP is ${otp}. This OTP is valid for 10 minutes. If you did not request this, you can ignore this email.`,
      });

      return res.json({ message: 'OTP sent to your registered email.' });
    }

    if (String(process.env.NODE_ENV || '').toLowerCase() !== 'production') {
      return res.json({
        message: 'OTP generated (SMTP not configured).',
        otp,
      });
    }

    return res.status(500).json({ message: 'Email service not configured' });
  } catch (err) {
    return next(err);
  }
}

export async function resetPassword(req, res, next) {
  try {
    const userId = Number(req.user.sub);
    if (!Number.isFinite(userId)) return res.status(401).json({ message: 'Unauthorized' });

    const { otp, newPassword } = req.body;
    const otpValue = typeof otp === 'string' ? otp.trim() : String(otp || '').trim();
    if (!otpValue || !newPassword) return res.status(400).json({ message: 'otp and newPassword are required' });

    const secret = process.env.PASSWORD_RESET_OTP_SECRET || process.env.JWT_SECRET || 'dev-secret';
    const tokenHash = crypto.createHash('sha256').update(`${otpValue}.${secret}.${userId}`).digest('hex');

    const pr = await PasswordReset.findOne({ user_id: userId, token: tokenHash })
      .select({ id: 1, expires_at: 1, used_at: 1 })
      .lean();

    if (!pr) return res.status(400).json({ message: 'Invalid OTP' });
    if (pr.used_at) return res.status(400).json({ message: 'OTP already used' });
    if (new Date() > new Date(pr.expires_at)) return res.status(400).json({ message: 'OTP expired' });

    const passwordHash = await (await import('../utils/auth.js')).hashPassword(newPassword);
    await User.updateOne({ id: userId }, { $set: { password_hash: passwordHash, updated_at: new Date() } });
    await PasswordReset.updateOne({ id: Number(pr.id) }, { $set: { used_at: new Date() } });
    return res.json({ reset: true });
  } catch (err) {
    return next(err);
  }
}

export async function listPyqsStudent(req, res, next) {
  try {
    const userId = Number(req.user?.sub);
    const role = String(req.user?.role || 'student');
    const { getUserBulkAllowedItems, isItemUnlockedByBulk } = await import('./exam.controller.js');
    const [pyqUnlocked, bulkItems] = await Promise.all([
      Number.isFinite(userId) ? canAccessPlan(userId, role, 'pyq') : Promise.resolve(false),
      Number.isFinite(userId) ? getUserBulkAllowedItems(userId) : Promise.resolve(null),
    ]);

    const PyqModel = await getPyqModel();
    const rows = await getOrSetCached(
      'pyqs:all:v1',
      800,
      () => PyqModel.find({ status: 'active' })
        .sort({ sort_order: 1, year: -1, created_at: -1, id: -1 })
        .select({ id: 1, title: 1, subject: 1, year: 1, access_type: 1, sort_order: 1 })
        .lean()
    );
    const pyqs = rows.map((p) => {
      const accessType = String(p.access_type || 'paid').toLowerCase();
      const bulkUnlocked = isItemUnlockedByBulk(bulkItems, 'pyqs', 'agri', p.id);
      const locked = accessType === 'paid' && !pyqUnlocked && !bulkUnlocked;
      return {
        id: p.id,
        title: p.title,
        subject: p.subject,
        year: p.year,
        accessType,
        locked,
      };
    });
    return res.json({ pyqs });
  } catch (err) {
    return next(err);
  }
}

export async function listExamCentresStudent(req, res, next) {
  try {
    const PyqModel = await getPyqModel();
    const ExamCentreModel = await getExamCentreModel();
    const activePyqCentreIds = await PyqModel.distinct('centre_id', { status: 'active' });
    const rows = await ExamCentreModel.find({ status: 'active', id: { $in: activePyqCentreIds } })
      .sort({ name: 1, id: 1 })
      .select({ id: 1, name: 1 })
      .lean();
    return res.json({ centres: rows });
  } catch (err) {
    return next(err);
  }
}

export async function listExamCentreYearsStudent(req, res, next) {
  try {
    const { centreId } = req.params;
    const cid = Number(centreId);
    if (!Number.isFinite(cid)) return res.status(400).json({ message: 'centreId is required' });

    const PyqModel = await getPyqModel();
    const ExamCentreYearModel = await getExamCentreYearModel();
    const activePyqYears = await PyqModel.distinct('year', { status: 'active', centre_id: cid });
    const rows = await ExamCentreYearModel.find({ centre_id: cid, status: 'active', year: { $in: activePyqYears } })
      .sort({ year: -1, id: -1 })
      .select({ id: 1, year: 1 })
      .lean();
    return res.json({ years: rows });
  } catch (err) {
    return next(err);
  }
}

export async function listPyqsByCentreYear(req, res, next) {
  try {
    const centreId = Number(req.query.centreId);
    const year = typeof req.query.year === 'string' ? req.query.year.trim() : '';
    if (!Number.isFinite(centreId)) return res.status(400).json({ message: 'centreId is required' });
    if (!year) return res.status(400).json({ message: 'year is required' });

    const userId = Number(req.user?.sub);
    const role = String(req.user?.role || 'student');
    const { getUserBulkAllowedItems, isItemUnlockedByBulk } = await import('./exam.controller.js');
    const [pyqUnlocked, bulkItems] = await Promise.all([
      Number.isFinite(userId) ? canAccessPlan(userId, role, 'pyq') : Promise.resolve(false),
      Number.isFinite(userId) ? getUserBulkAllowedItems(userId) : Promise.resolve(null),
    ]);

    const cacheKey = `pyqs:centreYear:v1:${centreId}:${year}`;
    const PyqModel = await getPyqModel();
    const rows = await getOrSetCached(
      cacheKey,
      45000,
      () => PyqModel.find({ status: 'active', centre_id: centreId, year })
        .sort({ sort_order: 1, created_at: -1, id: -1 })
        .select({ id: 1, title: 1, subject: 1, year: 1, access_type: 1, sort_order: 1 })
        .lean()
    );
    const pyqs = rows.map((p) => {
      const accessType = String(p.access_type || 'paid').toLowerCase();
      const bulkUnlocked = isItemUnlockedByBulk(bulkItems, 'pyqs', 'agri', p.id);
      const locked = accessType === 'paid' && !pyqUnlocked && !bulkUnlocked;
      return {
        id: p.id,
        title: p.title,
        subject: p.subject,
        year: p.year,
        accessType,
        locked,
      };
    });
    return res.json({ pyqs });
  } catch (err) {
    return next(err);
  }
}

export async function streamPyqPdf(req, res, next) {
  try {
    const { id } = req.params;
    const PyqModel = await getPyqModel();
    let p = await PyqModel.findOne({ id: Number(id) })
      .select({ id: 1, title: 1, pdf_url: 1, status: 1, access_type: 1, exam: 1 })
      .lean();

    if (!p) {
      // Check PostgreSQL pyqs (PUC, KCET, NEET)
      try {
        const { getPucPool, getKcetNeetPool } = await import('../config/examPgs.js');
        const pools = [getPucPool(), getKcetNeetPool()].filter(Boolean);
        for (const pool of pools) {
          const r = await pool.query('SELECT * FROM pyqs WHERE id = $1', [Number(id)]);
          if (r.rows.length > 0) {
            const row = r.rows[0];
            p = {
              id: row.id,
              title: row.title,
              pdf_url: row.pdf_url,
              access_type: row.is_free ? 'free' : 'paid',
              status: row.status || 'active',
              exam: row.exam,
            };
            break;
          }
        }
      } catch (_) { }
    }

    if (!p || p.status !== 'active') return res.status(404).json({ message: 'PYQ not found' });

    const accessType = String(p.access_type || 'paid').toLowerCase();

    const userId = Number(req.user?.sub);
    const role = String(req.user?.role || 'student');
    if (accessType === 'paid') {
      let ok = Number.isFinite(userId) ? await canAccessPlan(userId, role, 'pyq') : false;
      if (!ok && Number.isFinite(userId)) {
        try {
          const { checkUserModuleAccess, getUserBulkAllowedItems, isItemUnlockedByBulk } = await import('./exam.controller.js');
          const { getPoolForExam } = await import('../config/examPgs.js');
          const exam = String(p.exam || 'agri').toLowerCase();
          ok = await checkUserModuleAccess(getPoolForExam(exam), userId, exam, 'pyqs');
          if (!ok) {
            const bulkItems = await getUserBulkAllowedItems(userId);
            ok = isItemUnlockedByBulk(bulkItems, 'pyqs', exam, p.id);
          }
        } catch (_) { }
      }
      if (!ok) return res.status(403).json({ message: 'Premium access required' });
    }

    const ref = String(p.pdf_url || '').trim();
    if (!ref) return res.status(404).json({ message: 'File not found' });

    if (ref.startsWith('data:')) {
      const match = ref.match(/^data:([^;]+);base64,(.+)$/);
      if (!match) return res.status(400).json({ message: 'Invalid file encoding' });
      const mimeType = match[1];
      const buffer = Buffer.from(match[2], 'base64');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.end(buffer);
    }

    if (ref.startsWith('gridfs:') || ref.includes('/api/public/gridfs/')) {
      const gridId = ref.split('gridfs:').pop().split('/api/public/gridfs/').pop().trim();
      try {
        const filesDb = getFilesDb();
        if (!filesDb) return res.status(503).json({ message: 'Database connecting...' });
        let bucket = new mongoose.mongo.GridFSBucket(filesDb, { bucketName: 'uploads' });
        const objId = new mongoose.Types.ObjectId(gridId);

        const cacheDir = path.join(process.cwd(), 'uploads', 'gridfs_cache');
        if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
        const cachePath = path.join(cacheDir, `${gridId}.pdf`);
        const tmpPath = `${cachePath}.tmp`;

        if (fs.existsSync(cachePath)) {
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          return res.sendFile(cachePath, {
            headers: { 'Content-Disposition': 'inline', 'Content-Type': 'application/pdf' }
          });
        }

        let files = await bucket.find({ _id: objId }).toArray();
        if ((!files || files.length === 0) && filesDb !== mongoose.connection.db) {
          const fallbackBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
          const fallbackFiles = await fallbackBucket.find({ _id: objId }).toArray();
          if (fallbackFiles && fallbackFiles.length > 0) {
            bucket = fallbackBucket;
            files = fallbackFiles;
          }
        }

        if (!files || files.length === 0) return res.status(404).json({ message: 'File not found locally or in GridFS' });

        res.setHeader('Content-Type', files[0].contentType || 'application/pdf');
        res.setHeader('Content-Length', files[0].length);
        res.setHeader('Content-Disposition', 'inline');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('X-Content-Type-Options', 'nosniff');

        const readStream = bucket.openDownloadStream(objId);
        readStream.on('error', (e) => {
          console.error('GridFS read stream error:', e);
          if (!res.headersSent) res.status(500).json({ message: 'Error streaming from database' });
        });
        readStream.pipe(res);

        res.on('finish', () => {
          if (fs.existsSync(cachePath) || fs.existsSync(tmpPath)) return;
          try {
            const cacheStream = bucket.openDownloadStream(objId);
            const writeStream = fs.createWriteStream(tmpPath);
            cacheStream.pipe(writeStream);
            writeStream.on('finish', () => {
              try { fs.renameSync(tmpPath, cachePath); } catch (_) { }
            });
            writeStream.on('error', () => { try { fs.unlinkSync(tmpPath); } catch (_) { } });
          } catch (err) { console.error('BG cache error:', err); }
        });
        return;
      } catch (e) {
        console.error('GridFS stream error:', e);
        return res.status(400).json({ message: 'Invalid GridFS reference' });
      }
    }

    const allowedBases = accessType === 'paid' ? ['pyqs'] : ['uploads'];
    const { resolved, allowed } = resolveAndValidateFile(ref, allowedBases);
    if (!allowed) return res.status(400).json({ message: 'Invalid file reference' });
    if (!fs.existsSync(resolved)) return res.status(404).json({ message: 'File not found' });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    return res.sendFile(resolved, {
      headers: {
        'Content-Disposition': 'inline',
        'Content-Type': 'application/pdf'
      }
    });
  } catch (err) {
    return next(err);
  }
}

export async function streamMaterialFile(req, res, next) {
  try {
    const { id } = req.params;
    let m = await (await getMaterialModel()).findOne({ id: Number(id) }).select({ id: 1, title: 1, pdf_url: 1, access_type: 1, type: 1, exam: 1 }).lean();

    if (!m) {
      // Check PostgreSQL materials (PUC, KCET, NEET)
      try {
        const { getPucPool, getKcetNeetPool } = await import('../config/examPgs.js');
        const pools = [getPucPool(), getKcetNeetPool()].filter(Boolean);
        for (const pool of pools) {
          const r = await pool.query('SELECT * FROM materials WHERE id = $1', [Number(id)]);
          if (r.rows.length > 0) {
            const row = r.rows[0];
            m = {
              id: row.id,
              title: row.title,
              pdf_url: row.pdf_url,
              access_type: row.is_free ? 'free' : 'paid',
              type: row.type || 'pdf',
              exam: row.exam,
            };
            break;
          }
        }
      } catch (_) { }
    }

    if (!m) return res.status(404).json({ message: 'Material not found' });

    const accessType = String(m.access_type || 'free').toLowerCase();

    const userId = Number(req.user?.sub);
    const role = String(req.user?.role || 'student');
    if (accessType === 'paid') {
      const planCode = String(m.type || '').toLowerCase() === 'pyq' ? 'pyq' : 'materials';
      let ok = Number.isFinite(userId) ? await canAccessPlan(userId, role, planCode) : false;
      if (!ok && Number.isFinite(userId)) {
        try {
          const { checkUserModuleAccess, getUserBulkAllowedItems, isItemUnlockedByBulk } = await import('./exam.controller.js');
          const { getPoolForExam } = await import('../config/examPgs.js');
          const exam = String(m.exam || 'agri').toLowerCase();
          const targetModule = String(m.type || '').toLowerCase() === 'pyq' ? 'pyqs' : 'materials';
          ok = await checkUserModuleAccess(getPoolForExam(exam), userId, exam, targetModule);
          if (!ok) {
            const bulkItems = await getUserBulkAllowedItems(userId);
            ok = isItemUnlockedByBulk(bulkItems, targetModule, exam, m.id);
          }
        } catch (_) { }
      }
      if (!ok) return res.status(403).json({ message: 'Premium access required' });
    }

    const ref = String(m.pdf_url || '').trim();
    if (!ref) return res.status(404).json({ message: 'File not found' });

    if (ref.startsWith('data:')) {
      const match = ref.match(/^data:([^;]+);base64,(.+)$/);
      if (!match) return res.status(400).json({ message: 'Invalid file encoding' });
      const mimeType = match[1];
      const buffer = Buffer.from(match[2], 'base64');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'private, no-store, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.end(buffer);
    }

    if (ref.startsWith('gridfs:') || ref.includes('/api/public/gridfs/')) {
      const gridId = ref.split('gridfs:').pop().split('/api/public/gridfs/').pop().trim();
      try {
        const filesDb = getFilesDb();
        if (!filesDb) return res.status(503).json({ message: 'Database connecting...' });
        let bucket = new mongoose.mongo.GridFSBucket(filesDb, { bucketName: 'uploads' });
        const objId = new mongoose.Types.ObjectId(gridId);

        const cacheDir = path.join(process.cwd(), 'uploads', 'gridfs_cache');
        if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
        const cachePath = path.join(cacheDir, `${gridId}.pdf`);
        const tmpPath = `${cachePath}.tmp`;

        if (fs.existsSync(cachePath)) {
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          return res.sendFile(cachePath, {
            headers: { 'Content-Disposition': 'inline', 'Content-Type': 'application/pdf' }
          });
        }

        let files = await bucket.find({ _id: objId }).toArray();
        if ((!files || files.length === 0) && filesDb !== mongoose.connection.db) {
          const fallbackBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
          const fallbackFiles = await fallbackBucket.find({ _id: objId }).toArray();
          if (fallbackFiles && fallbackFiles.length > 0) {
            bucket = fallbackBucket;
            files = fallbackFiles;
          }
        }

        if (!files || files.length === 0) return res.status(404).json({ message: 'File not found locally or in GridFS' });

        res.setHeader('Content-Type', files[0].contentType || 'application/pdf');
        res.setHeader('Content-Length', files[0].length);
        res.setHeader('Content-Disposition', 'inline');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('X-Content-Type-Options', 'nosniff');

        const readStream = bucket.openDownloadStream(objId);
        readStream.on('error', (e) => {
          console.error('GridFS read stream error:', e);
          if (!res.headersSent) res.status(500).json({ message: 'Error streaming from database' });
        });
        readStream.pipe(res);

        res.on('finish', () => {
          if (fs.existsSync(cachePath) || fs.existsSync(tmpPath)) return;
          try {
            const cacheStream = bucket.openDownloadStream(objId);
            const writeStream = fs.createWriteStream(tmpPath);
            cacheStream.pipe(writeStream);
            writeStream.on('finish', () => {
              try { fs.renameSync(tmpPath, cachePath); } catch (_) { }
            });
            writeStream.on('error', () => { try { fs.unlinkSync(tmpPath); } catch (_) { } });
          } catch (err) { console.error('BG cache error:', err); }
        });
        return;
      } catch (e) {
        console.error('GridFS material error:', e);
        return res.status(400).json({ message: 'Invalid GridFS reference' });
      }
    }

    const isPyqMaterial = String(m.type || '').toLowerCase() === 'pyq';
    const allowedBases = accessType === 'paid'
      ? (isPyqMaterial ? ['pyqs', 'materials'] : ['materials'])
      : ['materials', 'uploads'];
    const { resolved, allowed } = resolveAndValidateFile(ref, allowedBases);
    if (!allowed) return res.status(400).json({ message: 'Invalid file reference' });
    if (!fs.existsSync(resolved)) return res.status(404).json({ message: 'File not found' });

    res.setHeader('Content-Type', contentTypeForPath(resolved));
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    return res.sendFile(resolved, {
      headers: {
        'Content-Disposition': 'inline',
        'Content-Type': contentTypeForPath(resolved)
      }
    });
  } catch (err) {
    return next(err);
  }
}

export async function submitFeedback(req, res, next) {
  try {
    const { message } = req.body;
    if (!message || String(message).trim() === '') {
      return res.status(400).json({ message: 'Message is required' });
    }

    // req.user is the JWT payload — use sub for id and direct name/email from token
    const userId = Number(req.user?.sub);
    const userName = String(req.user?.name || 'Unknown');
    const userEmail = String(req.user?.email || '');

    const feedback = new Feedback({
      user_name: userName,
      user_email: userEmail,
      message: String(message).trim(),
      created_at: new Date(),
    });
    await feedback.save();

    return res.status(201).json({ success: true, message: 'Feedback submitted successfully! Thank you.' });
  } catch (err) {
    return next(err);
  }
}

export async function serveRazorpayCheckoutHtml(req, res) {
  const { orderId, amount, name, email, planId, redirect_url } = req.query;
  if (!orderId) {
    return res.status(400).send('Invalid request: Missing Order ID');
  }

  const razorpayKey = process.env.RAZORPAY_KEY_ID;
  const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const host = req.headers['x-forwarded-host'] || req.get('host') || 'kcet-agri-practical.onrender.com';
  const baseUrl = `${protocol}://${host}`;
  const redirectParam = redirect_url ? `&redirect_url=${encodeURIComponent(redirect_url)}` : '';
  const webCallbackUrl = `${baseUrl}/api/webhooks/razorpay-redirect?orderId=${encodeURIComponent(orderId)}${redirectParam}`;

  const html = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=yes">
        <title>Premium Access Checkout</title>
        <style>
            body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; }
            .container { text-align: center; padding: 30px; background: white; border-radius: 12px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06); width: 90%; max-width: 400px; }
            h2 { color: #0f172a; margin-bottom: 8px; }
            p { color: #475569; margin-bottom: 24px; font-size: 14px; }
            button { background-color: #2563eb; color: white; border: none; padding: 12px 24px; border-radius: 8px; font-size: 16px; font-weight: bold; cursor: pointer; width: 100%; transition: background-color 0.2s; }
            button:active { background-color: #1d4ed8; }
            .loading { color: #64748b; font-size: 14px; margin-top: 16px; display: none; }
        </style>
    </head>
    <body>
        <div class="container">
            <h2>Secure Checkout</h2>
            <p>You are upgrading to <b>${planId || 'Premium'}</b> for ₹${amount ? (amount / 100).toFixed(2) : '0.00'}.</p>
            <button id="pay-btn">Pay Now with Razorpay</button>
            <div id="loading" class="loading">Loading Razorpay... Please do not close this window.</div>
        </div>

        <form id="rzp-form" method="POST" action="${webCallbackUrl}" style="display:none;">
            <input type="hidden" name="razorpay_payment_id" id="rzp_payment_id" value="">
            <input type="hidden" name="razorpay_order_id" id="rzp_order_id" value="${orderId}">
            <input type="hidden" name="razorpay_signature" id="rzp_signature" value="">
            <input type="hidden" name="redirect_url" value="${redirect_url || ''}">
        </form>

        <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
        <script>
            var options = {
                "key": "${razorpayKey}",
                "amount": "${amount}", 
                "currency": "INR",
                "name": "StudyHack",
                "description": "Premium Access Upgrade",
                "image": "https://kcet-agri-practical.onrender.com/assets/images/favicon.png",
                "order_id": "${orderId}",
                "callback_url": "${webCallbackUrl}",
                "redirect": true,
                "handler": function (response) {
                    document.getElementById('rzp_payment_id').value = response.razorpay_payment_id || '';
                    document.getElementById('rzp_order_id').value = response.razorpay_order_id || '${orderId}';
                    document.getElementById('rzp_signature').value = response.razorpay_signature || '';
                    document.getElementById('rzp-form').submit();
                },
                "prefill": {
                    "name": "${name || ''}",
                    "email": "${email || ''}"
                },
                "theme": {
                    "color": "#2563eb"
                },
                "modal": {
                    "ondismiss": function() {
                         document.getElementById('loading').style.display = 'none';
                         document.getElementById('pay-btn').style.display = 'block';
                    }
                }
            };
            var rzp = new Razorpay(options);

            document.getElementById('pay-btn').onclick = function(e){
                e.preventDefault();
                document.getElementById('pay-btn').style.display = 'none';
                document.getElementById('loading').style.display = 'block';
                rzp.open();
            }
            
            // Auto open on load
            window.onload = function() {
                document.getElementById('pay-btn').style.display = 'none';
                document.getElementById('loading').style.display = 'block';
                rzp.open();
            };
        </script>
    </body>
    </html>
  `;
  res.setHeader('Content-Type', 'text/html');
  res.send(html);
}

export async function getSocialLinksStudent(req, res, next) {
  try {
    const settingsRow = await ensureSettings();
    const links = settingsRow?.social_links || {};
    return res.json({
      success: true,
      socialLinks: {
        whatsapp: String(links.whatsapp || '').trim(),
        instagram: String(links.instagram || '').trim(),
        youtube: String(links.youtube || '').trim(),
      },
    });
  } catch (err) {
    return next(err);
  }
}


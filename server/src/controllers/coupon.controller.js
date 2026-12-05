import { Activity, Coupon, Plan } from '../models/index.js';
import { getKcetNeetPool, getPucPool } from '../config/examPgs.js';

function normalizeCode(code) {
  return String(code || '').trim().toUpperCase();
}

function matchesPlan(allowedPlans, { planKey, planCode, planId, exam }) {
  const list = Array.isArray(allowedPlans) ? allowedPlans : [];
  const normKey = String(planKey || '').trim().toLowerCase();
  const normCode = String(planCode || '').trim().toLowerCase();
  const normExam = String(exam || '').trim().toLowerCase();
  const normId = planId !== undefined && planId !== null ? String(planId) : '';

  return list.some((entry) => {
    if (!entry) return false;
    if (typeof entry === 'string') {
      const e = entry.trim().toLowerCase();
      return (normKey && e === normKey) || (normCode && e === normCode);
    }
    const eKey = String(entry.key || '').trim().toLowerCase();
    const eCode = String(entry.planCode || entry.code || '').trim().toLowerCase();
    const eExam = String(entry.exam || '').trim().toLowerCase();
    const eId = entry.planId !== undefined && entry.planId !== null ? String(entry.planId) : '';

    if (normKey && eKey && eKey === normKey) return true;
    if (normCode && eCode && eCode === normCode) {
      if (!eExam || !normExam || eExam === normExam) return true;
    }
    if (normId && eId && eId === normId && (!eExam || !normExam || eExam === normExam)) return true;
    return false;
  });
}

export async function validateCouponForPurchase({
  code,
  userId,
  planKey = '',
  planCode = '',
  planId = null,
  exam = '',
  originalPricePaise = 0,
}) {
  const normalized = normalizeCode(code);
  if (!normalized) {
    return { valid: false, message: 'Please enter a coupon code' };
  }

  const coupon = await Coupon.findOne({ code: normalized }).lean();
  if (!coupon || !coupon.is_active) {
    return { valid: false, message: 'Invalid or expired coupon' };
  }

  if (coupon.valid_until) {
    const expiryMs = new Date(coupon.valid_until).getTime();
    if (Number.isFinite(expiryMs) && Date.now() > expiryMs) {
      return { valid: false, message: 'Coupon has expired' };
    }
  }

  const maxUses = Math.max(1, Number(coupon.max_uses || 1));
  const usedCount = Number(coupon.used_count || 0);
  if (usedCount >= maxUses) {
    return { valid: false, message: 'Coupon usage limit reached' };
  }

  const uid = Number(userId);
  if (
    Number.isFinite(uid) &&
    Array.isArray(coupon.used_by_user_ids) &&
    coupon.used_by_user_ids.map(Number).includes(uid)
  ) {
    return { valid: false, message: 'You have already used this coupon' };
  }

  if (coupon.student_scope === 'specific') {
    const allowedIds = (coupon.allowed_student_ids || []).map(Number);
    if (!Number.isFinite(uid) || !allowedIds.includes(uid)) {
      return { valid: false, message: 'Invalid or expired coupon' };
    }
  }

  if (coupon.plan_scope === 'specific') {
    if (!matchesPlan(coupon.allowed_plans, { planKey, planCode, planId, exam })) {
      return { valid: false, message: 'Coupon is not valid for this plan' };
    }
  }

  const origPaise = Math.max(0, Math.round(Number(originalPricePaise || 0)));
  let discountPaise = 0;
  if (coupon.discount_type === 'percentage') {
    const pct = Math.min(100, Math.max(0, Number(coupon.discount_value || 0)));
    discountPaise = Math.round((origPaise * pct) / 100);
    // Razorpay minimum charge is ₹1 (100 paise); if a % discount leaves < ₹1 (or plan is ₹1), unlock free
    if (origPaise > 0 && discountPaise > 0 && origPaise - discountPaise < 100) {
      discountPaise = origPaise;
    }
  } else {
    const flatPaise = Math.round(Math.max(0, Number(coupon.discount_value || 0)) * 100);
    discountPaise = Math.min(origPaise, flatPaise);
  }

  let finalPricePaise = Math.max(0, origPaise - discountPaise);
  if (finalPricePaise > 0 && finalPricePaise < 100 && discountPaise > 0) {
    finalPricePaise = 0;
    discountPaise = origPaise;
  }

  return {
    valid: true,
    coupon,
    originalPricePaise: origPaise,
    discountPaise,
    finalPricePaise,
  };
}

export async function redeemCouponAtomic(code, userId) {
  const normalized = normalizeCode(code);
  const uid = Number(userId);
  if (!normalized || !Number.isFinite(uid)) return null;

  return Coupon.findOneAndUpdate(
    {
      code: normalized,
      is_active: true,
      valid_until: { $gte: new Date() },
      $expr: { $lt: ['$used_count', '$max_uses'] },
      used_by_user_ids: { $ne: uid },
    },
    {
      $inc: { used_count: 1 },
      $addToSet: { used_by_user_ids: uid },
      $set: { updated_at: new Date() },
    },
    { new: true }
  ).lean();
}

function serializeCoupon(c) {
  const nowMs = Date.now();
  const validUntilMs = c.valid_until ? new Date(c.valid_until).getTime() : null;
  const isExpired = Boolean(validUntilMs && nowMs > validUntilMs);
  const isExhausted = Number(c.used_count || 0) >= Number(c.max_uses || 1);

  return {
    id: c.id,
    name: c.name,
    code: c.code,
    discountType: c.discount_type,
    discountValue: Number(c.discount_value || 0),
    validUntil: c.valid_until,
    maxUses: Number(c.max_uses || 1),
    usedCount: Number(c.used_count || 0),
    usedByUserIds: Array.isArray(c.used_by_user_ids) ? c.used_by_user_ids : [],
    studentScope: c.student_scope || 'global',
    allowedStudentIds: Array.isArray(c.allowed_student_ids) ? c.allowed_student_ids : [],
    planScope: c.plan_scope || 'global',
    allowedPlans: Array.isArray(c.allowed_plans) ? c.allowed_plans : [],
    isActive: Boolean(c.is_active),
    isExpired,
    isExhausted,
    createdAt: c.created_at,
  };
}

export async function listCouponsAdmin(req, res, next) {
  try {
    const docs = await Coupon.find({}).sort({ created_at: -1, id: -1 }).lean();
    return res.json({ coupons: docs.map(serializeCoupon) });
  } catch (err) {
    return next(err);
  }
}

export async function createCouponAdmin(req, res, next) {
  try {
    const name = String(req.body?.name || '').trim();
    const code = normalizeCode(req.body?.code);
    const discountType = req.body?.discountType === 'amount' ? 'amount' : 'percentage';
    const discountValue = Number(req.body?.discountValue);
    const validUntilRaw = req.body?.validUntil;
    const maxUses = Math.max(1, Math.floor(Number(req.body?.maxUses || 1)));
    const studentScope = req.body?.studentScope === 'specific' ? 'specific' : 'global';
    const allowedStudentIds = Array.isArray(req.body?.allowedStudentIds)
      ? req.body.allowedStudentIds.map(Number).filter(Number.isFinite)
      : [];
    const planScope = req.body?.planScope === 'specific' ? 'specific' : 'global';
    const allowedPlans = Array.isArray(req.body?.allowedPlans) ? req.body.allowedPlans : [];

    if (!name || !code) {
      return res.status(400).json({ message: 'Coupon name and code are required' });
    }
    if (!Number.isFinite(discountValue) || discountValue <= 0) {
      return res.status(400).json({ message: 'Discount value must be greater than 0' });
    }
    if (discountType === 'percentage' && discountValue > 100) {
      return res.status(400).json({ message: 'Percentage discount cannot exceed 100%' });
    }
    const validUntil = new Date(validUntilRaw);
    if (!validUntilRaw || Number.isNaN(validUntil.getTime())) {
      return res.status(400).json({ message: 'Valid expiry date/time is required' });
    }
    if (studentScope === 'specific' && allowedStudentIds.length === 0) {
      return res.status(400).json({ message: 'Select at least one student or choose Global' });
    }
    if (planScope === 'specific' && allowedPlans.length === 0) {
      return res.status(400).json({ message: 'Select at least one plan or choose Global' });
    }

    const exists = await Coupon.findOne({ code }).lean();
    if (exists) {
      return res.status(409).json({ message: `Coupon code "${code}" already exists` });
    }

    const created = await new Coupon({
      name,
      code,
      discount_type: discountType,
      discount_value: discountValue,
      valid_until: validUntil,
      max_uses: maxUses,
      student_scope: studentScope,
      allowed_student_ids: studentScope === 'specific' ? allowedStudentIds : [],
      plan_scope: planScope,
      allowed_plans: planScope === 'specific' ? allowedPlans : [],
      is_active: req.body?.isActive !== false,
    }).save();

    return res.status(201).json({ coupon: serializeCoupon(created.toObject()) });
  } catch (err) {
    return next(err);
  }
}

export async function updateCouponAdmin(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ message: 'Invalid coupon id' });

    const existing = await Coupon.findOne({ id });
    if (!existing) return res.status(404).json({ message: 'Coupon not found' });

    if (req.body?.isActive !== undefined) {
      existing.is_active = Boolean(req.body.isActive);
    }
    if (req.body?.name !== undefined && String(req.body.name).trim()) {
      existing.name = String(req.body.name).trim();
    }
    if (req.body?.maxUses !== undefined) {
      existing.max_uses = Math.max(1, Math.floor(Number(req.body.maxUses)));
    }
    if (req.body?.validUntil !== undefined) {
      const dt = new Date(req.body.validUntil);
      if (!Number.isNaN(dt.getTime())) existing.valid_until = dt;
    }

    await existing.save();
    return res.json({ coupon: serializeCoupon(existing.toObject()) });
  } catch (err) {
    return next(err);
  }
}

export async function deleteCouponAdmin(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ message: 'Invalid coupon id' });
    await Coupon.deleteOne({ id });
    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
}

export async function listAllPlansForCouponAdmin(req, res, next) {
  try {
    const catalog = [];

    // 1. Agri / App plans (MongoDB)
    const agriPlans = await Plan.find({ status: 'active' }).sort({ id: 1 }).lean();
    for (const p of agriPlans) {
      catalog.push({
        key: `agri:${String(p.code || p.id).toLowerCase()}`,
        label: `Agri • ${p.name} (₹${Math.round(Number(p.price_paise || 0) / 100)})`,
        exam: 'agri',
        planCode: String(p.code || ''),
        planId: Number(p.id),
      });
    }

    // 2. PG Exam plans (PUC & KCET/NEET)
    const pools = [
      { name: 'puc', pool: getPucPool() },
      { name: 'kcet_neet', pool: getKcetNeetPool() },
    ];
    for (const { pool } of pools) {
      if (!pool) continue;
      try {
        const r = await pool.query(
          "SELECT id, code, name, exam, price_paise FROM plans WHERE status = 'active' ORDER BY exam, id"
        );
        for (const p of r.rows) {
          const ex = String(p.exam || 'kcet').toLowerCase();
          catalog.push({
            key: `${ex}:${String(p.code || p.id).toLowerCase()}`,
            label: `${ex.toUpperCase()} • ${p.name} (₹${Math.round(Number(p.price_paise || 0) / 100)})`,
            exam: ex,
            planCode: String(p.code || ''),
            planId: Number(p.id),
          });
        }
      } catch (_) {}
    }

    // 3. Activity packages (MongoDB)
    const acts = await Activity.find({ is_active: true }).sort({ id: -1 }).lean();
    for (const a of acts) {
      if (Number(a.price_paise || 0) <= 0) continue;
      catalog.push({
        key: `activity:${a.id}`,
        label: `${String(a.exam || '').toUpperCase()} Package • ${a.title} (₹${Math.round(Number(a.price_paise || 0) / 100)})`,
        exam: String(a.exam || '').toLowerCase(),
        planCode: `activity_${a.id}`,
        planId: Number(a.id),
      });
    }

    return res.json({ plans: catalog });
  } catch (err) {
    return next(err);
  }
}

export async function validateCouponStudent(req, res, next) {
  try {
    const userId = Number(req.user?.sub || req.user?.id);
    if (!Number.isFinite(userId)) return res.status(401).json({ message: 'Unauthorized' });

    const code = normalizeCode(req.body?.code || req.body?.couponCode);
    const planCode = String(req.body?.planCode || '').trim().toLowerCase();
    const planId = req.body?.planId || null;
    const exam = String(req.body?.exam || '').trim().toLowerCase();
    let originalPricePaise = Number(req.body?.originalPricePaise || 0);

    // Resolve authoritative price from DB if not provided or to prevent client tampering
    if (planCode.startsWith('activity_')) {
      const actId = Number(planCode.replace('activity_', ''));
      if (Number.isFinite(actId)) {
        const act = await Activity.findOne({ id: actId, is_active: true }).select({ price_paise: 1 }).lean();
        if (act) originalPricePaise = Number(act.price_paise || 0);
      }
    } else if (planCode.startsWith('bulk_') || exam === 'bulk') {
      const { BulkPlan } = await import('../models/index.js');
      const bpId = Number(planCode.startsWith('bulk_') ? planCode.replace('bulk_', '') : planId);
      if (Number.isFinite(bpId)) {
        const bp = await BulkPlan.findOne({ id: bpId, status: 'active' }).select({ price_paise: 1 }).lean();
        if (bp) originalPricePaise = Number(bp.price_paise || 0);
      }
    } else if (!exam || exam === 'agri') {
      let p = null;
      if (planCode) {
        p = await Plan.findOne({ code: planCode, status: 'active' }).select({ price_paise: 1 }).lean();
      }
      if (!p && planId && Number.isFinite(Number(planId))) {
        p = await Plan.findOne({ id: Number(planId), status: 'active' }).select({ price_paise: 1 }).lean();
      }
      if (p) originalPricePaise = Number(p.price_paise || 0);
    } else {
      const { getPoolForExam, getKcetNeetPool } = await import('../config/examPgs.js');
      const pool = getPoolForExam(exam) || getKcetNeetPool();
      let found = null;
      if (pool) {
        if (planId) {
          const r = await pool.query('SELECT price_paise FROM plans WHERE id = $1 AND LOWER(exam) = $2', [planId, exam]);
          if (r.rows.length > 0) found = r.rows[0];
        }
        if (!found && planCode) {
          const r = await pool.query('SELECT price_paise FROM plans WHERE LOWER(code) = $1 AND LOWER(exam) = $2', [planCode, exam]);
          if (r.rows.length > 0) found = r.rows[0];
        }
        if (!found && planCode) {
          const r = await pool.query('SELECT price_paise FROM plans WHERE LOWER(code) = $1', [planCode]);
          if (r.rows.length > 0) found = r.rows[0];
        }
      }
      if (found) originalPricePaise = Number(found.price_paise || 0);
    }

    const planKey = planCode.startsWith('activity_')
      ? `activity:${planCode.replace('activity_', '')}`
      : `${exam || 'agri'}:${planCode || planId}`;

    const result = await validateCouponForPurchase({
      code,
      userId,
      planKey,
      planCode,
      planId,
      exam,
      originalPricePaise,
    });

    if (!result.valid) {
      return res.status(400).json({ valid: false, message: result.message });
    }

    return res.json({
      valid: true,
      coupon: {
        name: result.coupon.name,
        code: result.coupon.code,
        discountType: result.coupon.discount_type,
        discountValue: Number(result.coupon.discount_value || 0),
      },
      originalPricePaise: result.originalPricePaise,
      discountPaise: result.discountPaise,
      finalPricePaise: result.finalPricePaise,
    });
  } catch (err) {
    return next(err);
  }
}

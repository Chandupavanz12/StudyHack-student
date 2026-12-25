import fs from 'fs';
import mongoose from 'mongoose';

import { getFilesDb } from '../config/db.js';
import { getMockResultModel, getMockTestModel, getMockTestQuestionModel } from '../config/mockTestDb.js';
import {
  AccountDeletionRequest,
  Counter,
  Feedback,
  getExamCentreModel,
  getExamCentreYearModel,
  getMaterialModel,
  getPyqModel,
  MaterialCompletion,
  Menu,
  Notification,
  Payment,
  Plan,
  Result,
  Settings,
  Specimen,
  User,
  UserAccess,
  UserNotification,
  Video
} from '../models/index.js';
import { ensureSettings } from '../seed/ensureSettings.js';
import { sendPushNotificationToUser } from '../services/counseling/notifier.js';
import { hashPassword } from '../utils/auth.js';

async function deleteFromGridFSByUrl(url) {
  if (!url) return;
  const db = getFilesDb();
  if (!db) return;

  let gridFsIdStr = null;
  if (typeof url === 'string') {
    if (url.includes('gridfs:')) gridFsIdStr = url.split('gridfs:')[1];
    else if (url.includes('/api/public/gridfs/')) gridFsIdStr = url.split('/api/public/gridfs/')[1];
  }

  if (gridFsIdStr) {
    try {
      const objId = new mongoose.Types.ObjectId(gridFsIdStr);
      let bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: 'uploads' });

      // Try to find the file in the new DB
      let files = await bucket.find({ _id: objId }).toArray();

      // If not in new DB, fallback to old DB
      if ((!files || files.length === 0) && db !== mongoose.connection.db) {
        const fallbackBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
        const fallbackFiles = await fallbackBucket.find({ _id: objId }).toArray();
        if (fallbackFiles && fallbackFiles.length > 0) {
          bucket = fallbackBucket;
        }
      }

      await bucket.delete(objId);
    } catch (err) {
      // Ignore if not found
    }
  }
}

async function uploadToGridFS(filePath, filename, mimetype) {
  const db = getFilesDb();
  const chunkSizeBytes = 4 * 1024 * 1024; // 4 MB chunks for fast >1GB streaming
  const bucket = new mongoose.mongo.GridFSBucket(db, {
    bucketName: 'uploads',
    chunkSizeBytes,
  });

  return new Promise((resolve, reject) => {
    const uploadStream = bucket.openUploadStream(filename, {
      contentType: mimetype,
      chunkSizeBytes,
    });
    const readStream = fs.createReadStream(filePath, {
      highWaterMark: chunkSizeBytes,
    });

    readStream.on('error', reject);
    uploadStream.on('error', reject);

    readStream.pipe(uploadStream)
      .on('finish', () => resolve(uploadStream.id.toString()));
  });
}


const _ttlCache = new Map();

function getOrSetCached(key, ttlMs, getter) {
  const now = Date.now();
  const hit = _ttlCache.get(key);
  if (hit && hit.exp > now) return hit.value;
  const p = Promise.resolve().then(getter);
  _ttlCache.set(key, { exp: now + Number(ttlMs || 0), value: p });
  p.catch(() => {
    const cur = _ttlCache.get(key);
    if (cur && cur.value === p) _ttlCache.delete(key);
  });
  return p;
}

async function getNextNumericId(sequenceName, ensureAtLeast) {
  const min = Number(ensureAtLeast || 0);
  if (Number.isFinite(min) && min > 0) {
    await Counter.findByIdAndUpdate(
      sequenceName,
      { $max: { seq: min } },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }

  const doc = await Counter.findByIdAndUpdate(
    sequenceName,
    { $inc: { seq: 1 } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  ).lean();
  return Number(doc.seq);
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
    subscriptionsDisabled: Array.isArray(row.subscriptions_disabled)
      ? row.subscriptions_disabled.map((x) => String(x).toLowerCase().trim())
      : [],
    disabledExams: Array.isArray(row.disabled_exams)
      ? row.disabled_exams.map((x) => String(x).toLowerCase().trim())
      : [],
  };
}

function buildUpdate(fields, mapping) {
  const set = [];
  const params = [];

  for (const [key, col] of Object.entries(mapping)) {
    if (Object.prototype.hasOwnProperty.call(fields, key)) {
      set.push(`${col} = ?`);
      params.push(fields[key]);
    }
  }

  return { set, params };
}

function extractYouTubeId(url) {
  const s = String(url || '').trim();
  if (!s) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/|youtube\.com\/live\/)([a-zA-Z0-9_-]{11})/,
    /[?&]v=([a-zA-Z0-9_-]{11})/,
  ];

  for (const pattern of patterns) {
    const match = s.match(pattern);
    if (match) return match[1];
  }
  return null;
}

function badRequest(res, message, details) {
  return res.status(400).json({ message, details });
}

function asNonEmptyString(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s.length ? s : null;
}

function normalizeStatus(v, allowed) {
  const s = asNonEmptyString(v);
  if (!s) return null;
  const lower = s.toLowerCase();
  if (!allowed.includes(lower)) return null;
  return lower;
}

async function ensureExamCentreByName(name) {
  const centreName = typeof name === 'string' ? name.trim() : '';
  if (!centreName) return null;

  const ExamCentreModel = await getExamCentreModel();
  let doc = await ExamCentreModel.findOne({ name: centreName }).lean();

  if (!doc) {
    const newCentre = new ExamCentreModel({
      name: centreName,
      status: 'active',
      created_at: new Date(),
      updated_at: new Date(),
    });
    await newCentre.save();
    return newCentre.id;
  }

  if (doc.id === undefined || doc.id === null) {
    const maxRow = await ExamCentreModel.findOne({ id: { $ne: null } }).sort({ id: -1 }).select({ id: 1 }).lean();
    const nextId = await getNextNumericId('exam_centres', Number(maxRow?.id || 0));
    await ExamCentreModel.updateOne(
      { _id: doc._id, $or: [{ id: { $exists: false } }, { id: null }] },
      { $set: { id: nextId, updated_at: new Date() } }
    );
    return nextId;
  }

  if (doc.status !== 'active') {
    await ExamCentreModel.updateOne(
      { name: centreName },
      { $set: { status: 'active', updated_at: new Date() } }
    );
  }

  return doc?.id != null ? Number(doc.id) : null;
}

async function ensureExamCentreYearActive(centreId, year) {
  const yr = typeof year === 'string' ? year.trim() : String(year ?? '').trim();
  if (!yr) return null;

  const cid = Number(centreId);
  if (!Number.isFinite(cid)) return null;

  const ExamCentreYearModel = await getExamCentreYearModel();
  const existing = await ExamCentreYearModel.findOne({ centre_id: cid, year: yr }).lean();
  if (!existing) {
    const doc = new ExamCentreYearModel({
      centre_id: cid,
      year: yr,
      status: 'active',
      created_at: new Date(),
      updated_at: new Date(),
    });
    await doc.save();
    return yr;
  }

  if (existing.id === undefined || existing.id === null) {
    const maxRow = await ExamCentreYearModel.findOne({ id: { $ne: null } }).sort({ id: -1 }).select({ id: 1 }).lean();
    const nextId = await getNextNumericId('exam_centre_years', Number(maxRow?.id || 0));
    await ExamCentreYearModel.updateOne(
      { _id: existing._id, $or: [{ id: { $exists: false } }, { id: null }] },
      { $set: { id: nextId, updated_at: new Date() } }
    );
  }

  if (existing.status !== 'active') {
    await ExamCentreYearModel.updateOne(
      { _id: existing._id },
      { $set: { status: 'active', updated_at: new Date() } }
    );
  }

  return yr;
}

function parseOptions(input) {
  // Accept:
  // - array of strings
  // - JSON string of array
  // - object {0,1,2,3} from form
  if (Array.isArray(input)) {
    return input.map((x) => String(x ?? '').trim());
  }
  if (typeof input === 'string') {
    const s = input.trim();
    if (!s) return null;
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x ?? '').trim());
    } catch (_) {
      return null;
    }
  }
  if (input && typeof input === 'object') {
    const arr = [input[0], input[1], input[2], input[3]].map((x) => String(x ?? '').trim());
    return arr;
  }
  return null;
}

export async function uploadSpecimenImage(req, res) {
  const uploadedFile = req.file || (Array.isArray(req.files) ? req.files[0] : null);
  if (!uploadedFile) {
    return res.status(400).json({ message: 'file is required' });
  }

  try {
    const fileBuffer = fs.readFileSync(uploadedFile.path);
    const base64 = fileBuffer.toString('base64');
    const mimeType = uploadedFile.mimetype || 'image/jpeg';
    const dataUri = `data:${mimeType};base64,${base64}`;

    // Attempt to clean up the temporary ephemeral file
    fs.unlink(uploadedFile.path, () => { });

    return res.json({ url: dataUri });
  } catch (err) {
    console.error('Error generating base64 for image:', err);
    return res.status(500).json({ message: 'Failed to process image' });
  }
}

export async function uploadMaterialPdf(req, res) {
  if (!req.file) {
    return res.status(400).json({ message: 'file is required' });
  }
  try {
    const gridFsId = await uploadToGridFS(req.file.path, req.file.originalname, req.file.mimetype || 'application/pdf');
    fs.unlink(req.file.path, () => { });
    return res.json({ url: `/api/public/gridfs/${gridFsId}` });
  } catch (err) {
    console.error('Error generating gridfs id for material pdf:', err);
    return res.status(500).json({ message: 'Failed to process file' });
  }
}

export async function uploadMaterialPdfPrivate(req, res) {
  if (!req.file) {
    return res.status(400).json({ message: 'file is required' });
  }
  try {
    const gridFsId = await uploadToGridFS(req.file.path, req.file.originalname, req.file.mimetype || 'application/pdf');
    fs.unlink(req.file.path, () => { });
    return res.json({ ref: `gridfs:${gridFsId}` });
  } catch (err) {
    console.error('Error generating gridfs id for private material pdf:', err);
    return res.status(500).json({ message: 'Failed to process file' });
  }
}

export async function uploadPyqPdfPrivate(req, res) {
  if (!req.file) {
    return res.status(400).json({ message: 'file is required' });
  }
  try {
    const gridFsId = await uploadToGridFS(req.file.path, req.file.originalname, req.file.mimetype || 'application/pdf');
    fs.unlink(req.file.path, () => { });
    return res.json({ ref: `gridfs:${gridFsId}` });
  } catch (err) {
    console.error('Error generating gridfs id for private pyq pdf:', err);
    return res.status(500).json({ message: 'Failed to process file' });
  }
}

export async function uploadPyqPdfPublic(req, res) {
  if (!req.file) {
    return res.status(400).json({ message: 'file is required' });
  }
  try {
    const gridFsId = await uploadToGridFS(req.file.path, req.file.originalname, req.file.mimetype || 'application/pdf');
    fs.unlink(req.file.path, () => { });
    return res.json({ url: `/api/public/gridfs/${gridFsId}` });
  } catch (err) {
    console.error('Error generating gridfs id for public pyq pdf:', err);
    return res.status(500).json({ message: 'Failed to process file' });
  }
}

export async function createExamCentre(req, res, next) {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const status = typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : 'active';
    if (!name) return res.status(400).json({ message: 'name is required' });
    if (!['active', 'inactive'].includes(status)) return res.status(400).json({ message: 'status must be active|inactive' });

    const ExamCentreModel = await getExamCentreModel();
    const centre = new ExamCentreModel({ name, status, created_at: new Date(), updated_at: new Date() });
    await centre.save();
    const doc = await ExamCentreModel.findOne({ id: centre.id }, { _id: 0, __v: 0 }).lean();
    return res.status(201).json({ centre: doc });
  } catch (err) {
    return next(err);
  }
}

export async function listExamCentres(req, res, next) {
  try {
    const ExamCentreModel = await getExamCentreModel();
    const centres = await ExamCentreModel.find({}, { _id: 0, __v: 0 }).sort({ name: 1, id: 1 }).lean();
    return res.json({ centres });
  } catch (err) {
    return next(err);
  }
}

export async function updateExamCentre(req, res, next) {
  try {
    const { id } = req.params;
    const fields = req.body || {};
    const updates = {};
    if (Object.prototype.hasOwnProperty.call(fields, 'name')) updates.name = fields.name;
    if (Object.prototype.hasOwnProperty.call(fields, 'status')) updates.status = fields.status;

    if (Object.keys(updates).length === 0) return res.status(400).json({ message: 'No fields to update' });

    updates.updated_at = new Date();
    const ExamCentreModel = await getExamCentreModel();
    await ExamCentreModel.updateOne({ id: Number(id) }, { $set: updates });
    const doc = await ExamCentreModel.findOne({ id: Number(id) }, { _id: 0, __v: 0 }).lean();
    if (!doc) return res.status(404).json({ message: 'Centre not found' });
    return res.json({ centre: doc });
  } catch (err) {
    return next(err);
  }
}

export async function deleteExamCentre(req, res, next) {
  try {
    const { id } = req.params;

    const ExamCentreModel = await getExamCentreModel();
    const existing = await ExamCentreModel.findOne({ id: Number(id) }, { id: 1, _id: 0 }).lean();
    if (!existing) return res.status(404).json({ message: 'Centre not found' });

    const ExamCentreYearModel = await getExamCentreYearModel();
    const PyqModel = await getPyqModel();
    await ExamCentreYearModel.deleteMany({ centre_id: Number(id) });
    await PyqModel.updateMany({ centre_id: Number(id) }, { $set: { centre_id: null } });
    await ExamCentreModel.deleteOne({ id: Number(id) });
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

export async function createExamCentreYear(req, res, next) {
  try {
    const { centreId } = req.params;
    const year = typeof req.body?.year === 'string' ? req.body.year.trim() : '';
    const status = typeof req.body?.status === 'string' ? req.body.status.trim().toLowerCase() : 'active';
    if (!year) return res.status(400).json({ message: 'year is required' });
    if (!['active', 'inactive'].includes(status)) return res.status(400).json({ message: 'status must be active|inactive' });

    const ExamCentreModel = await getExamCentreModel();
    const ExamCentreYearModel = await getExamCentreYearModel();
    const centre = await ExamCentreModel.findOne({ id: Number(centreId) }, { id: 1, _id: 0 }).lean();
    if (!centre) return res.status(404).json({ message: 'Centre not found' });

    const doc = new ExamCentreYearModel({
      centre_id: Number(centreId),
      year,
      status,
      created_at: new Date(),
      updated_at: new Date(),
    });
    await doc.save();
    const saved = await ExamCentreYearModel.findOne({ id: doc.id }, { _id: 0, __v: 0 }).lean();
    return res.status(201).json({ year: saved });
  } catch (err) {
    return next(err);
  }
}

export async function listExamCentreYears(req, res, next) {
  try {
    const { centreId } = req.params;
    const ExamCentreYearModel = await getExamCentreYearModel();
    const years = await ExamCentreYearModel.find({ centre_id: Number(centreId) }, { _id: 0, __v: 0 })
      .sort({ year: -1, id: -1 })
      .lean();
    return res.json({ years });
  } catch (err) {
    return next(err);
  }
}

export async function updateExamCentreYear(req, res, next) {
  try {
    const { id } = req.params;
    const fields = req.body || {};
    const updates = {};
    if (Object.prototype.hasOwnProperty.call(fields, 'year')) updates.year = fields.year;
    if (Object.prototype.hasOwnProperty.call(fields, 'status')) updates.status = fields.status;

    if (Object.keys(updates).length === 0) return res.status(400).json({ message: 'No fields to update' });

    updates.updated_at = new Date();
    const ExamCentreYearModel = await getExamCentreYearModel();
    await ExamCentreYearModel.updateOne({ id: Number(id) }, { $set: updates });
    const doc = await ExamCentreYearModel.findOne({ id: Number(id) }, { _id: 0, __v: 0 }).lean();
    if (!doc) return res.status(404).json({ message: 'Year not found' });
    return res.json({ year: doc });
  } catch (err) {
    return next(err);
  }
}

export async function deleteExamCentreYear(req, res, next) {
  try {
    const { id } = req.params;

    const ExamCentreYearModel = await getExamCentreYearModel();
    const PyqModel = await getPyqModel();
    const y = await ExamCentreYearModel.findOne({ id: Number(id) }, { id: 1, centre_id: 1, year: 1, _id: 0 }).lean();
    if (!y) return res.status(404).json({ message: 'Year not found' });

    const cnt = await PyqModel.countDocuments({ centre_id: Number(y.centre_id), year: String(y.year) });
    if (Number(cnt || 0) > 0) {
      return res.status(400).json({ message: 'Cannot delete year with existing PYQs' });
    }

    await ExamCentreYearModel.deleteOne({ id: Number(id) });
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

let _studentsListCache = null;

export function clearAdminStudentsCache() {
  _studentsListCache = null;
}

export async function listStudents(req, res, next) {
  try {
    const { getOnlineUsersMap } = await import('../middleware/auth.js');
    const onlineMap = getOnlineUsersMap();
    const ONLINE_WINDOW_MS = 5 * 60 * 1000;
    const nowMs = Date.now();

    const attachOnlineStatus = (list) => {
      let onlineCount = 0;
      const enriched = list.map((s) => {
        const uid = Number(s.id);
        const memMs = onlineMap.get(uid) || 0;
        const dbMs = s.lastActiveAt ? new Date(s.lastActiveAt).getTime() : 0;
        const lastMs = Math.max(memMs, dbMs);
        const isOnline = lastMs > 0 && nowMs - lastMs < ONLINE_WINDOW_MS;
        if (isOnline) onlineCount += 1;
        return {
          ...s,
          isOnline,
          lastActiveAt: lastMs > 0 ? new Date(lastMs).toISOString() : null,
        };
      });
      return { students: enriched, onlineCount };
    };

    if (_studentsListCache && nowMs < _studentsListCache.expiresAt) {
      return res.json(attachOnlineStatus(_studentsListCache.data));
    }

    const { getPucPool, getKcetNeetPool } = await import('../config/examPgs.js');
    const pgPools = [getPucPool(), getKcetNeetPool()].filter(Boolean);

    const [rows, accessRows, paidDocs, ...pgResults] = await Promise.all([
      User.find(
        { role: 'student' },
        { _id: 0, id: 1, name: 1, email: 1, is_blocked: 1, block_reason: 1, created_at: 1, last_active_at: 1 }
      )
        .sort({ created_at: -1, id: -1 })
        .lean(),
      UserAccess.find({}).lean(),
      Payment.find({
        status: { $in: ['paid', 'free'] },
        admin_revoked: { $ne: true },
      }).lean(),
      ...pgPools.map((pool) =>
        pool.query(`SELECT user_id, exam, plan_code, expires_at FROM user_access WHERE expires_at > NOW()`).catch(() => ({ rows: [] }))
      ),
    ]);

    const now = new Date();
    const accessByUserId = new Map(accessRows.map((a) => [Number(a.user_id), a]));

    const paymentsByUser = new Map();
    for (const p of paidDocs) {
      const uid = Number(p.user_id);
      const paidDate = p.paid_at || p.created_at || now;
      const duration = Number(p.duration_days || 365);
      const expiry = new Date(new Date(paidDate).getTime() + duration * 86400000);
      if (expiry > now) {
        if (!paymentsByUser.has(uid)) paymentsByUser.set(uid, []);
        paymentsByUser.get(uid).push(p);
      }
    }

    const pgAccessByUser = new Map();
    const pgPlanKeysByUser = new Map();
    for (const pgRes of pgResults) {
      for (const row of pgRes?.rows || []) {
        const uid = Number(row.user_id);
        const ex = String(row.exam || '').toLowerCase();
        const pc = String(row.plan_code || '').toLowerCase();
        if (!pgAccessByUser.has(uid)) pgAccessByUser.set(uid, new Set());
        pgAccessByUser.get(uid).add(ex);
        if (pc) {
          if (!pgPlanKeysByUser.has(uid)) pgPlanKeysByUser.set(uid, new Set());
          pgPlanKeysByUser.get(uid).add(`${ex}:${pc}`);
        }
      }
    }

    const students = rows.map((u) => {
      const uid = Number(u.id);
      const acc = accessByUserId.get(uid);
      const uPayments = paymentsByUser.get(uid) || [];
      const pgExams = pgAccessByUser.get(uid) || new Set();

      const hasCombo = acc?.combo_access && (!acc.expiry || new Date(acc.expiry) > now);
      const hasPyq = acc?.pyq_access && (!acc.pyq_expiry || new Date(acc.pyq_expiry) > now);
      const hasMaterial = acc?.material_access && (!acc.material_expiry || new Date(acc.material_expiry) > now);

      const activeExamSet = new Set();
      const activePlanKeySet = new Set(pgPlanKeysByUser.get(uid) || []);
      if (hasCombo) {
        activeExamSet.add('Agri Combo');
        activePlanKeySet.add('agri:combo');
      } else if (hasPyq && hasMaterial) {
        activeExamSet.add('Agri (PYQ+Notes)');
        activePlanKeySet.add('agri:pyq');
        activePlanKeySet.add('agri:materials');
      } else if (hasPyq) {
        activeExamSet.add('Agri PYQ');
        activePlanKeySet.add('agri:pyq');
      } else if (hasMaterial) {
        activeExamSet.add('Agri Notes');
        activePlanKeySet.add('agri:materials');
      }

      for (const p of uPayments) {
        const ex = String(p.exam || '').toLowerCase();
        const pc = String(p.plan_code || '').toLowerCase();
        if (ex && pc) activePlanKeySet.add(`${ex}:${pc}`);
        if (ex === 'puc') activeExamSet.add('PUC');
        else if (ex === 'kcet') activeExamSet.add('KCET');
        else if (ex === 'neet') activeExamSet.add('NEET');
        else if (ex === 'agri' && !hasCombo && !hasPyq && !hasMaterial) activeExamSet.add('Agri');
        else if (ex === 'global') {
          activeExamSet.add('PUC');
          activeExamSet.add('KCET');
          activeExamSet.add('NEET');
        }
      }
      for (const ex of pgExams) {
        if (ex === 'puc') activeExamSet.add('PUC');
        else if (ex === 'kcet') activeExamSet.add('KCET');
        else if (ex === 'neet') activeExamSet.add('NEET');
        else if (ex === 'global') {
          activeExamSet.add('PUC');
          activeExamSet.add('KCET');
          activeExamSet.add('NEET');
        }
      }

      const activePlans = Array.from(activeExamSet);
      const activePlanKeys = Array.from(activePlanKeySet);
      let premiumStatus = 'Free';
      if (activePlans.length > 0) {
        premiumStatus = activePlans.join(' • ');
      }

      return {
        id: u.id,
        name: u.name,
        email: u.email,
        isBlocked: Boolean(u.is_blocked),
        blockReason: u.block_reason || '',
        createdAt: u.created_at,
        lastActiveAt: u.last_active_at || null,
        premiumStatus,
        activePlans,
        activePlanKeys,
      };
    });

    _studentsListCache = { data: students, expiresAt: nowMs + 15000 };
    return res.json(attachOnlineStatus(students));
  } catch (err) {
    return next(err);
  }
}

export async function manageStudentSubscription(req, res, next) {
  try {
    const { id } = req.params;
    const { planCode, action, exam, planId, planName, durationDays } = req.body;
    const userId = Number(id);
    clearAdminStudentsCache();

    if (!['subscribe', 'unsubscribe'].includes(action)) {
      return res.status(400).json({ message: 'action must be subscribe or unsubscribe' });
    }

    const user = await User.findOne({ id: userId, role: 'student' }).lean();
    if (!user) return res.status(404).json({ message: 'Student not found' });

    const normalizedCode = String(planCode || exam || '').toLowerCase().trim();
    const targetExam = String(exam || '').toLowerCase().trim();
    const { grantExamAccess, revokeExamAccess } = await import('./exam.controller.js');
    const { getPucPool, getKcetNeetPool } = await import('../config/examPgs.js');

    // ── REVOKE ACTION ─────────────────────────────────────────────────────────
    if (action === 'unsubscribe') {
      if (normalizedCode === 'all') {
        let acc = await UserAccess.findOne({ user_id: userId });
        if (acc) {
          acc.combo_access = false;
          acc.expiry = null;
          acc.pyq_access = false;
          acc.pyq_expiry = null;
          acc.material_access = false;
          acc.material_expiry = null;
          acc.admin_revoked_at = new Date();
          acc.updated_at = new Date();
          await acc.save();
        }
        await revokeExamAccess(userId, 'all');
        await Payment.updateMany(
          { user_id: userId, status: { $in: ['paid', 'free'] } },
          { $set: { status: 'revoked', admin_revoked: true, admin_revoked_at: new Date() } }
        );
        _ttlCache.delete(`access:status:${userId}`);
        return res.json({ success: true, message: `Successfully revoked ALL access for ${user.name}` });
      }

      if (targetExam === 'agri' || ['combo', 'pyq', 'materials', 'agri_combo', 'agri_pyq', 'agri_materials', 'agri'].includes(normalizedCode)) {
        let acc = await UserAccess.findOne({ user_id: userId });
        if (acc) {
          if (normalizedCode === 'combo' || normalizedCode === 'agri_combo' || normalizedCode === 'agri') {
            acc.combo_access = false;
            acc.expiry = null;
          }
          if (normalizedCode === 'pyq' || normalizedCode === 'agri_pyq' || normalizedCode === 'agri') {
            acc.pyq_access = false;
            acc.pyq_expiry = null;
          }
          if (normalizedCode === 'materials' || normalizedCode === 'agri_materials' || normalizedCode === 'agri') {
            acc.material_access = false;
            acc.material_expiry = null;
          }
          acc.admin_revoked_at = new Date();
          acc.updated_at = new Date();
          await acc.save();
        }
        await Payment.updateMany(
          { user_id: userId, $or: [{ exam: 'agri' }, { plan_code: normalizedCode }] },
          { $set: { status: 'revoked', admin_revoked: true, admin_revoked_at: new Date() } }
        );
        _ttlCache.delete(`access:status:${userId}`);
        return res.json({ success: true, message: `Successfully revoked ${normalizedCode} access for ${user.name}` });
      }

      // PG exam / specific plan revoke
      const revokeExam = targetExam || (['puc', 'kcet', 'neet', 'global'].includes(normalizedCode) ? normalizedCode : '');
      for (const pool of [getPucPool(), getKcetNeetPool()].filter(Boolean)) {
        if (revokeExam && normalizedCode === revokeExam) {
          await pool.query('DELETE FROM user_access WHERE user_id = $1 AND exam = $2', [userId, revokeExam]).catch(() => {});
        } else if (normalizedCode) {
          await pool.query('DELETE FROM user_access WHERE user_id = $1 AND LOWER(plan_code) = $2', [userId, normalizedCode]).catch(() => {});
        }
      }
      if (revokeExam && normalizedCode === revokeExam) {
        await revokeExamAccess(userId, revokeExam);
      }
      await Payment.updateMany(
        {
          user_id: userId,
          status: { $in: ['paid', 'free'] },
          $or: [
            ...(normalizedCode ? [{ plan_code: normalizedCode }] : []),
            ...(revokeExam && normalizedCode === revokeExam ? [{ exam: revokeExam }] : []),
          ],
        },
        { $set: { status: 'revoked', admin_revoked: true, admin_revoked_at: new Date() } }
      );
      _ttlCache.delete(`access:status:${userId}`);
      return res.json({ success: true, message: `Successfully revoked ${normalizedCode} access for ${user.name}` });
    }

    // ── SUBSCRIBE / UNLOCK ACTION ─────────────────────────────────────────────
    const days = Math.max(1, Number(durationDays || 365));
    if (targetExam === 'agri' || ['combo', 'pyq', 'materials', 'agri_combo', 'agri_pyq', 'agri_materials'].includes(normalizedCode)) {
      let acc = await UserAccess.findOne({ user_id: userId });
      if (!acc) acc = new UserAccess({ user_id: userId });
      const expiryDate = new Date(Date.now() + days * 86400000);
      if (normalizedCode === 'combo' || normalizedCode === 'agri_combo') {
        acc.combo_access = true;
        acc.expiry = expiryDate;
      } else if (normalizedCode === 'pyq' || normalizedCode === 'agri_pyq') {
        acc.pyq_access = true;
        acc.pyq_expiry = expiryDate;
      } else if (normalizedCode === 'materials' || normalizedCode === 'agri_materials') {
        acc.material_access = true;
        acc.material_expiry = expiryDate;
      } else {
        acc.combo_access = true;
        acc.expiry = expiryDate;
      }
      acc.admin_revoked_at = null;
      acc.updated_at = new Date();
      await acc.save();
      await new Payment({
        user_id: userId,
        plan_id: Number(planId || 1),
        amount_paise: 0,
        status: 'paid',
        exam: 'agri',
        plan_code: normalizedCode,
        plan_name: planName || `${normalizedCode.toUpperCase()} (Admin Grant)`,
        duration_days: days,
        paid_at: new Date(),
      }).save();
      _ttlCache.delete(`access:status:${userId}`);
      return res.json({ success: true, message: `Successfully granted ${planName || normalizedCode} for ${user.name}` });
    }

    const grantExam = targetExam || (['puc', 'kcet', 'neet', 'global'].includes(normalizedCode) ? normalizedCode : 'kcet');
    const grantCode = normalizedCode || `${grantExam}_pro`;
    await grantExamAccess(userId, grantExam, grantCode, ['all'], days);
    await new Payment({
      user_id: userId,
      plan_id: Number(planId || 1),
      amount_paise: 0,
      status: 'paid',
      exam: grantExam,
      plan_code: grantCode,
      plan_name: planName || `${grantExam.toUpperCase()} Access (Admin Grant)`,
      access_modules: ['all'],
      duration_days: days,
      paid_at: new Date(),
    }).save();
    _ttlCache.delete(`access:status:${userId}`);
    return res.json({ success: true, message: `Successfully granted ${planName || grantCode} for ${user.name}` });
  } catch (err) {
    return next(err);
  }
}

export async function createStudent(req, res, next) {
  try {
    const { name, email, password } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ message: 'name, email, password are required' });
    }

    const normalizedEmail = String(email || '').toLowerCase();
    const existing = await User.findOne({ email: normalizedEmail }, { id: 1, _id: 0 }).lean();
    if (existing) {
      return res.status(409).json({ message: 'Email already exists' });
    }

    const passwordHash = await hashPassword(password);

    try {
      const user = new User({
        name,
        email: normalizedEmail,
        password_hash: passwordHash,
        role: 'student',
        created_at: new Date(),
        updated_at: new Date(),
      });
      await user.save();

      return res.status(201).json({
        user: { id: user.id, name: user.name, email: user.email, role: user.role },
      });
    } catch (e) {
      if (e && (e.code === 11000 || e.code === 11001)) {
        return res.status(409).json({ message: 'Email already exists' });
      }
      throw e;
    }
  } catch (err) {
    return next(err);
  }
}

export async function updateStudent(req, res, next) {
  try {
    const { id } = req.params;
    const { name, email, password } = req.body;

    const student = await User.findOne({ id: Number(id), role: 'student' }, { _id: 0, __v: 0 }).lean();
    if (!student) {
      return res.status(404).json({ message: 'Student not found' });
    }

    const normalizedEmail = email ? String(email).toLowerCase() : null;
    if (normalizedEmail && normalizedEmail !== student.email) {
      const existing = await User.findOne({ email: normalizedEmail }, { id: 1, _id: 0 }).lean();
      if (existing) {
        return res.status(409).json({ message: 'Email already exists' });
      }
    }

    const updates = {};
    if (name) updates.name = name;
    if (normalizedEmail) updates.email = normalizedEmail;
    if (password) {
      updates.password_hash = await hashPassword(password);
    }

    if (Object.keys(updates).length === 0) {
      return res.json({ user: { id: student.id, name: student.name, email: student.email, role: student.role } });
    }

    updates.updated_at = new Date();
    try {
      await User.updateOne({ id: Number(id), role: 'student' }, { $set: updates });
    } catch (e) {
      if (e && (e.code === 11000 || e.code === 11001)) {
        return res.status(409).json({ message: 'Email already exists' });
      }
      throw e;
    }

    const updated = await User.findOne(
      { id: Number(id) },
      { _id: 0, id: 1, name: 1, email: 1, role: 1 }
    ).lean();

    return res.json({ user: updated });
  } catch (err) {
    return next(err);
  }
}

export async function blockStudent(req, res, next) {
  try {
    const uid = Number(req.params.id);
    const reason = String(req.body?.reason || '').trim() || 'Your account has been temporarily blocked by administrator.';
    const updated = await User.findOneAndUpdate(
      { id: uid, role: 'student' },
      { $set: { is_blocked: true, block_reason: reason, updated_at: new Date() } },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ message: 'Student not found' });
    const { clearUserBlockCache } = await import('../middleware/auth.js');
    clearUserBlockCache(uid);
    clearAdminStudentsCache();
    return res.json({ ok: true, isBlocked: true, blockReason: updated.block_reason });
  } catch (err) {
    return next(err);
  }
}

export async function unblockStudent(req, res, next) {
  try {
    const uid = Number(req.params.id);
    const updated = await User.findOneAndUpdate(
      { id: uid, role: 'student' },
      { $set: { is_blocked: false, block_reason: '', updated_at: new Date() } },
      { new: true }
    ).lean();
    if (!updated) return res.status(404).json({ message: 'Student not found' });
    const { clearUserBlockCache } = await import('../middleware/auth.js');
    clearUserBlockCache(uid);
    clearAdminStudentsCache();
    return res.json({ ok: true, isBlocked: false });
  } catch (err) {
    return next(err);
  }
}

async function permanentlyDeleteStudentRecord(uid, email) {
  const MockResult = await getMockResultModel();
  const { getPucPool, getKcetNeetPool } = await import('../config/examPgs.js');
  const pools = [getPucPool(), getKcetNeetPool()].filter(Boolean);

  await Promise.all([
    Result.deleteMany({ user_id: uid }),
    MockResult.deleteMany({ user_id: uid }),
    UserAccess.deleteMany({ user_id: uid }),
    Payment.deleteMany({ user_id: uid }),
    MaterialCompletion.deleteMany({ user_id: uid }),
    UserNotification.deleteMany({ user_id: uid }),
    email ? Feedback.deleteMany({ user_email: email }) : Promise.resolve(),
    ...pools.map((p) => p.query('DELETE FROM user_access WHERE user_id = $1', [uid]).catch(() => {})),
    ...pools.map((p) => p.query('DELETE FROM mock_results WHERE user_id = $1', [uid]).catch(() => {})),
  ]);
  await User.deleteOne({ id: uid });
  clearAdminStudentsCache();
  _ttlCache.delete(`access:status:${uid}`);
}

export async function deleteStudent(req, res, next) {
  try {
    const uid = Number(req.params.id);

    const existing = await User.findOne({ id: uid, role: 'student' }, { id: 1, email: 1, _id: 0 }).lean();
    if (!existing) {
      return res.status(404).json({ message: 'Student not found' });
    }

    await permanentlyDeleteStudentRecord(uid, existing.email);
    await AccountDeletionRequest.updateMany(
      { $or: [{ user_id: uid }, { email: existing.email }], status: 'pending' },
      { $set: { status: 'approved', reviewed_at: new Date() } }
    );

    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

export async function submitAccountDeletionRequest(req, res, next) {
  try {
    const rawEmail = String(req.body?.email || '').trim().toLowerCase();
    const rawName = String(req.body?.name || '').trim();
    const rawReason = String(req.body?.reason || '').trim();

    if (!rawEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      return res.status(400).json({ message: 'Please enter a valid registered email address.' });
    }

    const user = await User.findOne({ email: rawEmail, role: 'student' }, { id: 1, name: 1, email: 1, _id: 0 }).lean();
    if (!user) {
      return res.status(404).json({ message: 'No student account found with this email address.' });
    }

    const existingPending = await AccountDeletionRequest.findOne({
      email: user.email,
      status: 'pending',
    }).lean();

    if (existingPending) {
      await AccountDeletionRequest.updateOne(
        { id: existingPending.id },
        {
          $set: {
            reason: rawReason || existingPending.reason,
            name: rawName || user.name || existingPending.name,
            requested_at: new Date(),
          },
        }
      );
      return res.json({
        success: true,
        message: 'Your account deletion request is already pending administrator approval.',
      });
    }

    const doc = new AccountDeletionRequest({
      user_id: user.id,
      name: rawName || user.name || 'Student',
      email: user.email,
      reason: rawReason || 'User requested account and data deletion',
      status: 'pending',
      requested_at: new Date(),
    });
    await doc.save();

    return res.status(201).json({
      success: true,
      message: 'Account deletion request submitted. An administrator will review and permanently delete your account.',
    });
  } catch (err) {
    return next(err);
  }
}

export async function listDeletionRequests(_req, res, next) {
  try {
    const requests = await AccountDeletionRequest.find({}, { _id: 0, __v: 0 })
      .sort({ status: 1, requested_at: -1, id: -1 })
      .limit(200)
      .lean();
    return res.json({ requests });
  } catch (err) {
    return next(err);
  }
}

export async function approveDeletionRequest(req, res, next) {
  try {
    const reqId = Number(req.params.id);
    const delReq = await AccountDeletionRequest.findOne({ id: reqId }).lean();
    if (!delReq) {
      return res.status(404).json({ message: 'Deletion request not found' });
    }

    const student = await User.findOne(
      delReq.user_id ? { id: delReq.user_id, role: 'student' } : { email: delReq.email, role: 'student' },
      { id: 1, email: 1, _id: 0 }
    ).lean();

    if (student) {
      await permanentlyDeleteStudentRecord(student.id, student.email);
    }

    await AccountDeletionRequest.updateOne(
      { id: reqId },
      { $set: { status: 'approved', reviewed_at: new Date() } }
    );

    return res.json({ ok: true, message: 'Student account and associated data permanently deleted.' });
  } catch (err) {
    return next(err);
  }
}

export async function rejectDeletionRequest(req, res, next) {
  try {
    const reqId = Number(req.params.id);
    const delReq = await AccountDeletionRequest.findOne({ id: reqId }).lean();
    if (!delReq) {
      return res.status(404).json({ message: 'Deletion request not found' });
    }
    await AccountDeletionRequest.updateOne(
      { id: reqId },
      { $set: { status: 'rejected', reviewed_at: new Date() } }
    );
    return res.json({ ok: true, message: 'Deletion request rejected.' });
  } catch (err) {
    return next(err);
  }
}


export async function createVideo(req, res, next) {
  try {
    const body = req.body || {};
    const title = asNonEmptyString(body.title);
    const rawYoutubeId = asNonEmptyString(body.youtubeId);
    const rawVideoUrl = asNonEmptyString(body.videoUrl);
    const extractedId = extractYouTubeId(rawVideoUrl || rawYoutubeId);
    const videoUrl = extractedId
      ? `https://www.youtube.com/watch?v=${extractedId}`
      : rawVideoUrl || (rawYoutubeId && /^https?:\/\//i.test(rawYoutubeId) ? rawYoutubeId : rawYoutubeId ? `https://www.youtube.com/watch?v=${rawYoutubeId}` : '');
    const exam = String(body.exam || 'agri').toLowerCase().trim();
    const subject = asNonEmptyString(body.subject) || 'General';
    const status = normalizeStatus(body.status, ['active', 'inactive']) || 'active';

    const errors = {};
    if (!title) errors.title = 'title is required';
    if (!videoUrl) errors.videoUrl = 'videoUrl or youtubeId is required';
    if (!subject) errors.subject = 'subject is required';
    if (!normalizeStatus(status, ['active', 'inactive'])) errors.status = 'status must be active|inactive';
    if (Object.keys(errors).length) return badRequest(res, 'Validation failed', errors);

    const v = new Video({
      title,
      video_url: videoUrl,
      exam,
      subject,
      status,
      created_at: new Date(),
      updated_at: new Date(),
    });
    await v.save();

    return res.status(201).json({
      video: {
        id: v.id,
        title: v.title,
        videoUrl: v.video_url,
        exam: v.exam || 'agri',
        subject: v.subject,
        status: v.status,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function listVideos(req, res, next) {
  try {
    const examFilter = String(req.query.exam || '').toLowerCase().trim();
    const filter = {};
    if (examFilter && examFilter !== 'all') {
      if (examFilter === 'agri') {
        filter.$or = [{ exam: 'agri' }, { exam: { $exists: false } }, { exam: null }];
      } else {
        filter.exam = examFilter;
      }
    }
    const rows = await Video.find(filter, { _id: 0, __v: 0 })
      .sort({ created_at: -1, id: -1 })
      .lean();
    const videos = (rows || []).map((v) => ({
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

export async function updateVideo(req, res, next) {
  try {
    const { id } = req.params;

    const body = { ...(req.body || {}) };
    if (Object.prototype.hasOwnProperty.call(body, 'status')) {
      const st = normalizeStatus(body.status, ['active', 'inactive']);
      if (!st) return badRequest(res, 'Validation failed', { status: 'status must be active|inactive' });
      body.status = st;
    }

    const updates = {};
    if (Object.prototype.hasOwnProperty.call(body, 'title')) updates.title = body.title;
    if (Object.prototype.hasOwnProperty.call(body, 'videoUrl')) updates.video_url = body.videoUrl;
    if (Object.prototype.hasOwnProperty.call(body, 'subject')) updates.subject = body.subject;
    if (Object.prototype.hasOwnProperty.call(body, 'status')) updates.status = body.status;

    if (Object.keys(updates).length === 0) {
      const v = await Video.findOne({ id: Number(id) }, { _id: 0, __v: 0 }).lean();
      if (!v) return res.status(404).json({ message: 'Video not found' });
      return res.json({
        video: {
          id: v.id,
          title: v.title,
          videoUrl: v.video_url,
          subject: v.subject,
          status: v.status,
        },
      });
    }

    updates.updated_at = new Date();
    await Video.updateOne({ id: Number(id) }, { $set: updates });

    const v = await Video.findOne({ id: Number(id) }, { _id: 0, __v: 0 }).lean();
    if (!v) return res.status(404).json({ message: 'Video not found' });
    return res.json({
      video: {
        id: v.id,
        title: v.title,
        videoUrl: v.video_url,
        subject: v.subject,
        status: v.status,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function getDashboard(req, res, next) {
  try {
    const data = await getOrSetCached('admin:dashboard:v1', 800, async () => {
      const [studentsCount, testsCount, videosCount, materialsCount] = await Promise.all([
        User.countDocuments({ role: 'student' }).catch(() => 0),
        (await getMockTestModel()).countDocuments({ is_active: true }).catch(() => 0),
        Video.countDocuments({ status: 'active' }).catch(() => 0),
        (await getMaterialModel()).countDocuments({}).catch(() => 0),
      ]);

      return {
        students: { count: Number(studentsCount || 0) },
        tests: { count: Number(testsCount || 0) },
        videos: { count: Number(videosCount || 0) },
        materials: { count: Number(materialsCount || 0) },
      };
    });

    return res.json(data);
  } catch (err) {
    console.error('[getDashboard] Error:', err);
    return res.status(500).json({
      message: 'Failed to load dashboard data',
      error: err.message
    });
  }
}

export async function deleteVideo(req, res, next) {
  try {
    const { id } = req.params;

    const existing = await Video.findOne({ id: Number(id) }, { id: 1, _id: 0 }).lean();
    if (!existing) return res.status(404).json({ message: 'Video not found' });

    await Video.deleteOne({ id: Number(id) });
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

export async function createMaterial(req, res, next) {
  try {
    const body = req.body || {};
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const pdfUrl = typeof body.pdfUrl === 'string' && body.pdfUrl.trim() ? body.pdfUrl.trim() : (typeof body.pdf_url === 'string' ? body.pdf_url.trim() : '');
    const thumbnailUrl = typeof body.thumbnailUrl === 'string' && body.thumbnailUrl.trim() ? body.thumbnailUrl.trim() : (typeof body.thumbnail_url === 'string' && body.thumbnail_url.trim() ? body.thumbnail_url.trim() : null);
    const subject = typeof body.subject === 'string' && body.subject.trim() ? body.subject.trim() : 'General';
    const type = typeof body.type === 'string' && body.type.trim() ? body.type.trim() : 'pdf';
    const accessTypeRaw = typeof body.accessType === 'string' && body.accessType.trim() ? body.accessType.trim() : (typeof body.access_type === 'string' ? body.access_type.trim() : 'free');
    const accessType = String(accessTypeRaw || 'free').toLowerCase();

    const errors = {};
    if (!title) errors.title = 'title is required';
    if (!pdfUrl) errors.pdfUrl = 'pdfUrl is required';
    if (!['free', 'paid'].includes(accessType)) errors.accessType = 'accessType must be free|paid';
    if (Object.keys(errors).length) return res.status(400).json({ message: 'Validation failed', errors });

    const m = new (await getMaterialModel())({
      title,
      pdf_url: pdfUrl,
      thumbnail_url: thumbnailUrl,
      subject,
      type,
      access_type: accessType,
      created_at: new Date(),
      updated_at: new Date(),
    });
    await m.save();

    return res.status(201).json({
      material: { id: m.id, title: m.title, pdfUrl: m.pdf_url, thumbnailUrl: m.thumbnail_url || null, subject: m.subject, type: m.type, accessType: m.access_type },
    });
  } catch (err) {
    return next(err);
  }
}

export async function listMaterials(req, res, next) {
  try {
    const { type } = req.query;

    const filter = {};
    if (type) filter.type = String(type);

    const rows = await (await getMaterialModel()).find(filter, { _id: 0, __v: 0 })
      .sort({ sort_order: 1, created_at: -1, id: -1 })
      .lean();

    const materials = (rows || []).map((m) => ({
      id: m.id,
      title: m.title,
      pdfUrl: m.pdf_url,
      thumbnailUrl: m.thumbnail_url || null,
      subject: m.subject,
      type: m.type,
      accessType: m.access_type,
      sortOrder: Number(m.sort_order || 0),
      status: m.status || 'active',
    }));
    return res.json({ materials });
  } catch (err) {
    return next(err);
  }
}

export async function updateMaterial(req, res, next) {
  try {
    const { id } = req.params;

    const body = req.body || {};
    const updates = {};

    if (Object.prototype.hasOwnProperty.call(body, 'title')) updates.title = body.title;
    if (Object.prototype.hasOwnProperty.call(body, 'pdfUrl')) updates.pdf_url = body.pdfUrl;
    if (Object.prototype.hasOwnProperty.call(body, 'pdf_url')) updates.pdf_url = body.pdf_url;
    if (Object.prototype.hasOwnProperty.call(body, 'thumbnailUrl')) updates.thumbnail_url = body.thumbnailUrl || null;
    if (Object.prototype.hasOwnProperty.call(body, 'thumbnail_url')) updates.thumbnail_url = body.thumbnail_url || null;
    if (Object.prototype.hasOwnProperty.call(body, 'subject')) updates.subject = body.subject;
    if (Object.prototype.hasOwnProperty.call(body, 'type')) updates.type = body.type;
    if (Object.prototype.hasOwnProperty.call(body, 'accessType')) updates.access_type = body.accessType;
    if (Object.prototype.hasOwnProperty.call(body, 'access_type')) updates.access_type = body.access_type;
    if (Object.prototype.hasOwnProperty.call(body, 'status')) updates.status = String(body.status).toLowerCase() === 'inactive' ? 'inactive' : 'active';

    if (Object.keys(updates).length > 0) {
      if (updates.pdf_url) {
        const existing = await (await getMaterialModel()).findOne({ id: Number(id) }, { pdf_url: 1 }).lean();
        if (existing && existing.pdf_url && existing.pdf_url !== updates.pdf_url) {
          await deleteFromGridFSByUrl(existing.pdf_url);
        }
      }
      updates.updated_at = new Date();
      await (await getMaterialModel()).updateOne({ id: Number(id) }, { $set: updates });
    }

    const m = await (await getMaterialModel()).findOne({ id: Number(id) }, { _id: 0, __v: 0 }).lean();
    if (!m) return res.status(404).json({ message: 'Material not found' });
    return res.json({
      material: { id: m.id, title: m.title, pdfUrl: m.pdf_url, thumbnailUrl: m.thumbnail_url || null, subject: m.subject, type: m.type, accessType: m.access_type, status: m.status || 'active' },
    });
  } catch (err) {
    return next(err);
  }
}

export async function deleteMaterial(req, res, next) {
  try {
    const { id } = req.params;

    const existing = await (await getMaterialModel()).findOne({ id: Number(id) }, { id: 1, pdf_url: 1, _id: 0 }).lean();
    if (!existing) return res.status(404).json({ message: 'Material not found' });

    if (existing.pdf_url) {
      await deleteFromGridFSByUrl(existing.pdf_url);
    }

    await (await getMaterialModel()).deleteOne({ id: Number(id) });
    try {
      const { clearStudentCache } = await import('./student.mysql.controller.js');
      clearStudentCache();
    } catch (_) {}
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

export async function createPlan(req, res, next) {
  try {
    const body = req.body || {};

    const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : '';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const status = typeof body.status === 'string' ? body.status.trim().toLowerCase() : 'active';
    const pricePaise = Object.prototype.hasOwnProperty.call(body, 'pricePaise') ? Number(body.pricePaise) : Number(body.price_paise);
    const originalPricePaise = Object.prototype.hasOwnProperty.call(body, 'originalPricePaise')
      ? Number(body.originalPricePaise || 0)
      : Number(body.original_price_paise || 0);
    const durationDays = Object.prototype.hasOwnProperty.call(body, 'durationDays') ? Number(body.durationDays) : Number(body.duration_days);
    const isFree = Object.prototype.hasOwnProperty.call(body, 'isFree') ? toBool(body.isFree) : toBool(body.is_free);
    const rawModules = body.access_modules || body.accessModules;
    const accessModules = Array.isArray(rawModules) && rawModules.length > 0
      ? rawModules.map((m) => String(m).trim().toLowerCase()).filter(Boolean)
      : (typeof rawModules === 'string' && rawModules.trim() ? [rawModules.trim().toLowerCase()] : ['all']);
    const features = Array.isArray(body.features) ? body.features.map((f) => String(f).trim()).filter(Boolean) : [];

    if (!code) return res.status(400).json({ message: 'code is required' });
    if (!name) return res.status(400).json({ message: 'name is required' });
    if (!['active', 'inactive'].includes(status)) return res.status(400).json({ message: 'status must be active|inactive' });
    if (!Number.isFinite(pricePaise) || pricePaise < 0) return res.status(400).json({ message: 'pricePaise must be a non-negative number' });
    if (!Number.isFinite(durationDays) || durationDays <= 0) return res.status(400).json({ message: 'durationDays must be a positive number' });

    const doc = new Plan({
      code,
      name,
      price_paise: Number(pricePaise || 0),
      original_price_paise: Number.isFinite(originalPricePaise) && originalPricePaise > 0 ? originalPricePaise : 0,
      duration_days: Number(durationDays || 365),
      access_modules: accessModules,
      features,
      status,
      is_free: Boolean(isFree),
      created_at: new Date(),
      updated_at: new Date(),
    });

    try {
      await doc.save();
    } catch (e) {
      if (e && (e.code === 11000 || e.code === 11001)) {
        return res.status(409).json({ message: 'code already exists' });
      }
      throw e;
    }

    return res.status(201).json({ id: doc.id });
  } catch (err) {
    return next(err);
  }
}

export async function listPlans(req, res, next) {
  try {
    const rows = await Plan.find(
      {},
      { _id: 0, id: 1, code: 1, name: 1, price_paise: 1, original_price_paise: 1, duration_days: 1, access_modules: 1, features: 1, status: 1, is_free: 1 }
    )
      .sort({ id: 1 })
      .lean();

    const plans = (rows || []).map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      pricePaise: Number(p.price_paise || 0),
      originalPricePaise: Number(p.original_price_paise || 0),
      durationDays: Number(p.duration_days || 365),
      access_modules: Array.isArray(p.access_modules) && p.access_modules.length > 0 ? p.access_modules : ['all'],
      features: Array.isArray(p.features) ? p.features : [],
      status: p.status,
      isFree: toBool(p.is_free),
    }));
    return res.json({ plans });
  } catch (err) {
    return next(err);
  }
}

function normalizePlanUpdateFields(body) {
  const b = body || {};
  const out = {};
  if (Object.prototype.hasOwnProperty.call(b, 'code')) out.code = String(b.code || '').trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(b, 'name')) out.name = String(b.name || '').trim();
  if (Object.prototype.hasOwnProperty.call(b, 'pricePaise')) out.price_paise = Number(b.pricePaise || 0);
  if (Object.prototype.hasOwnProperty.call(b, 'price_paise')) out.price_paise = Number(b.price_paise || 0);
  if (Object.prototype.hasOwnProperty.call(b, 'originalPricePaise')) out.original_price_paise = Number(b.originalPricePaise || 0);
  if (Object.prototype.hasOwnProperty.call(b, 'original_price_paise')) out.original_price_paise = Number(b.original_price_paise || 0);
  if (Object.prototype.hasOwnProperty.call(b, 'durationDays')) out.duration_days = Number(b.durationDays || 365);
  if (Object.prototype.hasOwnProperty.call(b, 'duration_days')) out.duration_days = Number(b.duration_days || 365);
  if (Object.prototype.hasOwnProperty.call(b, 'access_modules') || Object.prototype.hasOwnProperty.call(b, 'accessModules')) {
    const rawMods = b.access_modules || b.accessModules;
    out.access_modules = Array.isArray(rawMods) && rawMods.length > 0
      ? rawMods.map((m) => String(m).trim().toLowerCase()).filter(Boolean)
      : (typeof rawMods === 'string' && rawMods.trim() ? [rawMods.trim().toLowerCase()] : ['all']);
  }
  if (Object.prototype.hasOwnProperty.call(b, 'features') && Array.isArray(b.features)) {
    out.features = b.features.map((f) => String(f).trim()).filter(Boolean);
  }
  if (Object.prototype.hasOwnProperty.call(b, 'status')) out.status = String(b.status || '').trim().toLowerCase();

  if (Object.prototype.hasOwnProperty.call(b, 'isFree')) {
    const v = b.isFree;
    out.is_free = v === true || v === 1 || v === '1' || String(v || '').toLowerCase() === 'true' ? 1 : 0;
  }
  if (Object.prototype.hasOwnProperty.call(b, 'is_free')) {
    const v = b.is_free;
    out.is_free = v === true || v === 1 || v === '1' || String(v || '').toLowerCase() === 'true' ? 1 : 0;
  }

  return out;
}

export async function updatePlan(req, res, next) {
  try {
    const { id } = req.params;
    const fields = normalizePlanUpdateFields(req.body);

    const updates = {};
    if (Object.prototype.hasOwnProperty.call(fields, 'code')) updates.code = fields.code;
    if (Object.prototype.hasOwnProperty.call(fields, 'name')) updates.name = fields.name;
    if (Object.prototype.hasOwnProperty.call(fields, 'price_paise')) updates.price_paise = fields.price_paise;
    if (Object.prototype.hasOwnProperty.call(fields, 'original_price_paise')) updates.original_price_paise = fields.original_price_paise;
    if (Object.prototype.hasOwnProperty.call(fields, 'duration_days')) updates.duration_days = fields.duration_days;
    if (Object.prototype.hasOwnProperty.call(fields, 'access_modules')) updates.access_modules = fields.access_modules;
    if (Object.prototype.hasOwnProperty.call(fields, 'features')) updates.features = fields.features;
    if (Object.prototype.hasOwnProperty.call(fields, 'status')) updates.status = fields.status;
    if (Object.prototype.hasOwnProperty.call(fields, 'is_free')) updates.is_free = Boolean(fields.is_free);
    if (Object.keys(updates).length === 0) return res.status(400).json({ message: 'No fields to update' });

    if (Object.prototype.hasOwnProperty.call(fields, 'code')) {
      const code = String(fields.code || '').trim().toLowerCase();
      if (!code) return res.status(400).json({ message: 'code is required' });
      updates.code = code;
    }
    if (Object.prototype.hasOwnProperty.call(fields, 'status') && !['active', 'inactive'].includes(fields.status)) {
      return res.status(400).json({ message: 'status must be active|inactive' });
    }
    if (Object.prototype.hasOwnProperty.call(fields, 'price_paise') && (!Number.isFinite(fields.price_paise) || fields.price_paise < 0)) {
      return res.status(400).json({ message: 'pricePaise must be a non-negative number' });
    }
    if (Object.prototype.hasOwnProperty.call(fields, 'duration_days') && (!Number.isFinite(fields.duration_days) || fields.duration_days <= 0)) {
      return res.status(400).json({ message: 'durationDays must be a positive number' });
    }

    updates.updated_at = new Date();
    await Plan.updateOne({ id: Number(id) }, { $set: updates });

    const p = await Plan.findOne(
      { id: Number(id) },
      { _id: 0, id: 1, code: 1, name: 1, price_paise: 1, duration_days: 1, status: 1, is_free: 1 }
    ).lean();
    if (!p) return res.status(404).json({ message: 'Plan not found' });
    return res.json({
      plan: {
        id: p.id,
        code: p.code,
        name: p.name,
        pricePaise: Number(p.price_paise || 0),
        durationDays: Number(p.duration_days || 365),
        status: p.status,
        isFree: toBool(p.is_free),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function deletePlan(req, res, next) {
  try {
    const { id } = req.params;
    const numId = Number(id);

    // Delete from MongoDB Plan (guard against non-numeric / null / undefined ids)
    if (Number.isFinite(numId)) {
      await Plan.deleteOne({ id: numId });
    } else {
      await Plan.deleteMany({ $or: [{ id: null }, { code: String(id || '').toLowerCase() }] }).catch(() => {});
    }

    // Also delete from PostgreSQL pools if this numeric id existed there
    if (Number.isFinite(numId)) {
      try {
        const { getPucPool, getKcetNeetPool } = await import('../config/examPgs.js');
        const pools = [getPucPool(), getKcetNeetPool()].filter(Boolean);
        for (const p of pools) {
          await p.query('DELETE FROM plans WHERE id = $1', [numId]);
        }
      } catch (_) {}
    }

    try {
      const { clearExamCache } = await import('./exam.controller.js');
      clearExamCache();
    } catch (_) {}

    return res.json({ ok: true, message: 'Plan deleted' });
  } catch (err) {
    return next(err);
  }
}

export async function listPayments(req, res, next) {
  try {
    // ---- Auto-sync latest created payments from Razorpay ----
    const pending = await Payment.find({ status: { $in: ['created', 'pending'] } }).sort({ created_at: -1 }).limit(10).lean();
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (pending.length > 0 && keyId && keySecret) {
      const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const https = (await import('https')).default;
      await Promise.all(pending.map(async p => {
        if (!p.razorpay_order_id) return;
        try {
          const data = await new Promise((resolve) => {
            const rq = https.request({
              method: 'GET', hostname: 'api.razorpay.com',
              path: `/v1/orders/${p.razorpay_order_id}/payments`,
              headers: { Authorization: `Basic ${auth}` }
            }, (resp) => {
              let body = ''; resp.on('data', c => { body += c });
              resp.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { resolve({}); } });
            });
            rq.on('error', () => resolve({}));
            rq.end();
          });
          if (data && data.items && Array.isArray(data.items)) {
            const successful = data.items.find(i => i.status === 'captured' || i.status === 'authorized');
            if (successful) {
              await Payment.updateOne({ id: p.id }, { $set: { status: 'paid', razorpay_payment_id: successful.id, paid_at: new Date(), updated_at: new Date() } });
              const planDoc = await Plan.findOne({ id: Number(p.plan_id) }).lean();
              if (planDoc) {
                const duration = Number(planDoc.duration_days || 365);
                const expiry = new Date(Date.now() + duration * 24 * 60 * 60 * 1000);
                const pc = planDoc.code;
                let acc = await UserAccess.findOne({ user_id: Number(p.user_id) });
                if (!acc) acc = new UserAccess({ user_id: Number(p.user_id) });
                if (pc === 'combo') { acc.combo_access = true; acc.expiry = expiry; }
                else if (pc === 'pyq') { acc.pyq_access = true; acc.pyq_expiry = expiry; }
                else if (pc === 'materials') { acc.material_access = true; acc.material_expiry = expiry; }
                acc.updated_at = new Date();
                await acc.save();
              }
            }
          }
        } catch (e) { }
      }));
    }
    // ---------------------------------------------------------

    const rows = await Payment.find({}, { _id: 0, __v: 0 })
      .sort({ created_at: -1, id: -1 })
      .limit(5000)
      .lean();

    const userIds = [...new Set((rows || []).map((r) => Number(r.user_id)).filter((x) => Number.isFinite(x)))];
    const planIds = [...new Set((rows || []).map((r) => Number(r.plan_id)).filter((x) => Number.isFinite(x)))];

    const [users, plans] = await Promise.all([
      User.find({ id: { $in: userIds } }, { _id: 0, id: 1, name: 1, email: 1 }).lean(),
      Plan.find({ id: { $in: planIds } }, { _id: 0, id: 1, code: 1, name: 1 }).lean(),
    ]);

    const userById = new Map((users || []).map((u) => [Number(u.id), u]));
    const planById = new Map((plans || []).map((p) => [Number(p.id), p]));

    const payments = (rows || []).map((r) => {
      const u = userById.get(Number(r.user_id));
      const p = planById.get(Number(r.plan_id));
      const rawExam = String(r.exam || (p?.code ? 'agri' : 'puc')).toLowerCase();

      // Display correct plan name and accessed modules
      const planName = r.plan_name || p?.name || (r.plan_code ? `${r.plan_code.toUpperCase()} Plan` : `${rawExam.toUpperCase()} Plan`);
      const planCode = r.plan_code || p?.code || 'plan';
      let accessModules = r.access_modules;
      if (typeof accessModules === 'string') {
        try { accessModules = JSON.parse(accessModules); } catch { accessModules = [accessModules]; }
      }
      if (!Array.isArray(accessModules)) accessModules = ['all'];

      let paymentMethod = 'Razorpay';
      const orderStr = String(r.razorpay_order_id || '');
      if (orderStr.startsWith('ADMIN_') || String(planName).includes('(Admin Grant)')) {
        paymentMethod = 'Admin Grant';
      } else if (orderStr.startsWith('free_') || r.status === 'free') {
        paymentMethod = 'Free / Promo';
      } else if (r.razorpay_payment_id || orderStr.startsWith('order_')) {
        paymentMethod = 'Razorpay';
      } else {
        paymentMethod = 'Online';
      }

      return {
        id: r.id,
        userId: r.user_id,
        userName: u?.name ?? 'Student',
        userEmail: u?.email ?? '',
        exam: rawExam,
        planCode,
        planName,
        accessModules,
        amountPaise: Number(r.amount_paise || 0),
        paymentMethod,
        orderId: r.razorpay_order_id,
        paymentId: r.razorpay_payment_id,
        status: r.status,
        createdAt: r.created_at,
        paidAt: r.paid_at,
      };
    });

    return res.json({ payments });
  } catch (err) {
    return next(err);
  }
}

export async function deletePayments(req, res, next) {
  try {
    const { ids } = req.body; // Expecting an array of numeric IDs
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ message: 'ids must be a non-empty array' });
    }
    await Payment.deleteMany({ id: { $in: ids.map(Number) } });
    return res.json({ success: true, message: `Deleted ${ids.length} payment records.` });
  } catch (err) {
    return next(err);
  }
}

export async function createNotification(req, res, next) {
  try {
    const body = req.body || {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const titleRaw = typeof body.title === 'string' ? body.title.trim() : '';
    const status = typeof body.status === 'string' ? body.status : 'active';

    const image_url = typeof body.image_url === 'string' ? body.image_url.trim() : '';
    const cta_text = typeof body.cta_text === 'string' ? body.cta_text.trim() : '';
    const action_route = typeof body.action_route === 'string' ? body.action_route.trim() : '';

    if (!message) {
      return badRequest(res, 'Validation failed', { message: 'message is required' });
    }

    const title = titleRaw || (message.length > 60 ? `${message.slice(0, 60)}…` : message);

    const n = new Notification({
      title,
      message,
      image_url,
      cta_text,
      action_route,
      status,
      created_at: new Date(),
      updated_at: new Date(),
    });
    await n.save();

    // Broadcast Expo Push Notification for Admin Notifications
    try {
      const { sendPushNotifications } = await import('../services/counseling/notifier.js');
      // Fire-and-forget push notification globally to all devices
      sendPushNotifications(`📢 Admin: ${title}`, message, { type: 'admin_notification', id: n.id }).catch(e => console.error('Admin Push Err:', e));
    } catch (pushErr) {
      console.error('[Admin] Push hook error:', pushErr);
    }

    return res.status(201).json({
      notification: {
        id: n.id,
        title: n.title,
        message: n.message,
        image_url: n.image_url || '',
        cta_text: n.cta_text || '',
        action_route: n.action_route || '',
        banner_id: n.banner_id || null,
        status: n.status,
        created_at: n.created_at,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function listNotifications(req, res, next) {
  try {
    const rows = await Notification.find({}, { _id: 0, __v: 0 })
      .sort({ created_at: -1, id: -1 })
      .lean();
    const notifications = (rows || []).map((n) => ({
      id: n.id,
      title: n.title,
      message: n.message,
      image_url: n.image_url || '',
      cta_text: n.cta_text || '',
      action_route: n.action_route || '',
      banner_id: n.banner_id || null,
      status: n.status,
      created_at: n.created_at,
    }));
    return res.json({ notifications });
  } catch (err) {
    return next(err);
  }
}

export async function updateNotification(req, res, next) {
  try {
    const { id } = req.params;

    const body = req.body || {};
    const updates = {};
    if (Object.prototype.hasOwnProperty.call(body, 'title')) updates.title = body.title;
    if (Object.prototype.hasOwnProperty.call(body, 'message')) updates.message = body.message;
    if (Object.prototype.hasOwnProperty.call(body, 'image_url')) updates.image_url = body.image_url;
    if (Object.prototype.hasOwnProperty.call(body, 'cta_text')) updates.cta_text = body.cta_text;
    if (Object.prototype.hasOwnProperty.call(body, 'action_route')) updates.action_route = body.action_route;
    if (Object.prototype.hasOwnProperty.call(body, 'status')) updates.status = body.status;

    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date();
      await Notification.updateOne({ id: Number(id) }, { $set: updates });
    }

    const n = await Notification.findOne({ id: Number(id) }, { _id: 0, __v: 0 }).lean();
    if (!n) return res.status(404).json({ message: 'Notification not found' });
    return res.json({
      notification: {
        id: n.id,
        title: n.title,
        message: n.message,
        image_url: n.image_url || '',
        cta_text: n.cta_text || '',
        action_route: n.action_route || '',
        banner_id: n.banner_id || null,
        status: n.status,
        created_at: n.created_at,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function deleteNotification(req, res, next) {
  try {
    const { id } = req.params;

    const existing = await Notification.findOne({ id: Number(id) }, { id: 1, _id: 0 }).lean();
    if (!existing) return res.status(404).json({ message: 'Notification not found' });

    await Notification.deleteOne({ id: Number(id) });
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

export async function createSpecimen(req, res, next) {
  try {
    const body = req.body || {};
    const imageUrl = asNonEmptyString(body.imageUrl ?? body.image_url);
    const rawOptions = body.options ?? body.options_json ?? body.optionsJson;
    const options = parseOptions(rawOptions);
    const correct = Number(body.correct ?? body.correctOption ?? body.correct_option);
    const status = normalizeStatus(body.status, ['active', 'inactive']) || 'active';
    const questionText = asNonEmptyString(body.questionText ?? body.question_text) || null;

    const errors = {};
    if (!imageUrl) errors.imageUrl = 'imageUrl is required';
    if (!options || options.length !== 4 || options.some((x) => !asNonEmptyString(x))) {
      errors.options = 'options must be an array of 4 non-empty strings';
    }
    if (!Number.isInteger(correct) || correct < 0 || correct > 3) {
      errors.correct = 'correct option index must be 0-3';
    }
    if (!normalizeStatus(status, ['active', 'inactive'])) errors.status = 'status must be active|inactive';
    if (Object.keys(errors).length) return badRequest(res, 'Validation failed', errors);

    const s = new Specimen({
      image_url: imageUrl,
      options_json: JSON.stringify(options),
      correct,
      status,
      question_text: questionText,
      created_at: new Date(),
      updated_at: new Date(),
    });
    await s.save();

    return res.status(201).json({
      specimen: {
        id: s.id,
        imageUrl: s.image_url,
        options: JSON.parse(s.options_json),
        correct: s.correct,
        status: s.status,
        questionText: s.question_text ?? null,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function listSpecimens(req, res, next) {
  try {
    const rows = await Specimen.find({}, { _id: 0, __v: 0 })
      .sort({ created_at: -1, id: -1 })
      .lean();

    const specimens = (rows || []).map((s) => ({
      id: s.id,
      imageUrl: s.image_url,
      options: JSON.parse(s.options_json),
      correct: s.correct,
      status: s.status,
      questionText: s.question_text ?? null,
    }));
    return res.json({ specimens });
  } catch (err) {
    return next(err);
  }
}

export async function updateSpecimen(req, res, next) {
  try {
    const { id } = req.params;
    const body = { ...(req.body || {}) };

    if (Object.prototype.hasOwnProperty.call(body, 'image_url') && !Object.prototype.hasOwnProperty.call(body, 'imageUrl')) {
      body.imageUrl = body.image_url;
      delete body.image_url;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'options')) {
      const opts = parseOptions(body.options);
      if (!opts || opts.length !== 4 || opts.some((x) => !asNonEmptyString(x))) {
        return badRequest(res, 'Validation failed', { options: 'options must be an array of 4 non-empty strings' });
      }
      body.optionsJson = JSON.stringify(opts);
      delete body.options;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'options_json') && !Object.prototype.hasOwnProperty.call(body, 'optionsJson')) {
      const opts = parseOptions(body.options_json);
      if (!opts || opts.length !== 4 || opts.some((x) => !asNonEmptyString(x))) {
        return badRequest(res, 'Validation failed', { options: 'options must be an array of 4 non-empty strings' });
      }
      body.optionsJson = JSON.stringify(opts);
      delete body.options_json;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'correct')) {
      const c = Number(body.correct);
      if (!Number.isInteger(c) || c < 0 || c > 3) return badRequest(res, 'Validation failed', { correct: 'correct option index must be 0-3' });
    }

    if (Object.prototype.hasOwnProperty.call(body, 'status')) {
      const st = normalizeStatus(body.status, ['active', 'inactive']);
      if (!st) return badRequest(res, 'Validation failed', { status: 'status must be active|inactive' });
      body.status = st;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'question_text') && !Object.prototype.hasOwnProperty.call(body, 'questionText')) {
      body.questionText = body.question_text;
      delete body.question_text;
    }

    const mapping = { imageUrl: 'image_url', optionsJson: 'options_json', correct: 'correct', status: 'status' };
    if (Object.prototype.hasOwnProperty.call(body, 'questionText')) {
      body.questionText = asNonEmptyString(body.questionText) || null;
    }

    const updates = {};
    if (Object.prototype.hasOwnProperty.call(body, 'imageUrl')) updates.image_url = body.imageUrl;
    if (Object.prototype.hasOwnProperty.call(body, 'optionsJson')) updates.options_json = body.optionsJson;
    if (Object.prototype.hasOwnProperty.call(body, 'correct')) updates.correct = Number(body.correct);
    if (Object.prototype.hasOwnProperty.call(body, 'status')) updates.status = body.status;
    if (Object.prototype.hasOwnProperty.call(body, 'questionText')) updates.question_text = body.questionText;

    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date();
      await Specimen.updateOne({ id: Number(id) }, { $set: updates });
    }

    const s = await Specimen.findOne({ id: Number(id) }, { _id: 0, __v: 0 }).lean();
    if (!s) return res.status(404).json({ message: 'Specimen not found' });
    return res.json({ specimen: { id: s.id, imageUrl: s.image_url, options: JSON.parse(s.options_json), correct: s.correct, status: s.status, questionText: s.question_text ?? null } });
  } catch (err) {
    return next(err);
  }
}

export async function createTestWithQuestions(req, res, next) {
  try {
    const body = req.body || {};
    console.log('[createTestWithQuestions] Received body:', JSON.stringify(body, null, 2));

    const title = asNonEmptyString(body.title);
    const perQuestionSeconds = Number(body.perQuestionSeconds ?? 30);
    const marksCorrect = Number(body.marksCorrect ?? 4);
    const isActive = toBool(body.isActive ?? true);
    const questions = Array.isArray(body.questions) ? body.questions : null;
    const questionCount = Number(body.questionCount ?? (questions ? questions.length : 10));

    console.log('[createTestWithQuestions] Parsed values:', {
      title,
      perQuestionSeconds,
      marksCorrect,
      isActive,
      questionCount,
      questionsCount: questions?.length
    });

    const errors = {};
    if (!title) errors.title = 'title is required';
    if (!Number.isFinite(perQuestionSeconds) || perQuestionSeconds <= 0) errors.perQuestionSeconds = 'must be a positive number';
    if (!Number.isFinite(marksCorrect) || marksCorrect <= 0) errors.marksCorrect = 'must be a positive number';
    if (!Number.isFinite(questionCount) || questionCount <= 0 || questionCount > 50) errors.questionCount = 'must be between 1 and 50';
    if (!questions || questions.length === 0) errors.questions = 'at least 1 question is required';
    if (questions && questions.length !== questionCount) errors.questions = `question count mismatch: expected ${questionCount}, got ${questions.length}`;
    if (Object.keys(errors).length) return badRequest(res, 'Validation failed', errors);

    // Validate each question
    const normalizedQuestions = questions.map((q, idx) => {
      console.log(`[createTestWithQuestions] Processing question ${idx}:`, JSON.stringify(q, null, 2));

      const questionText = asNonEmptyString(q.questionText ?? q.question_text);
      const imageUrl = asNonEmptyString(q.imageUrl ?? q.image_url);
      const opts = Array.isArray(q.options) ? q.options : [];
      const optionA = asNonEmptyString(q.optionA ?? q.option_a ?? opts[0]);
      const optionB = asNonEmptyString(q.optionB ?? q.option_b ?? opts[1]);
      const optionC = asNonEmptyString(q.optionC ?? q.option_c ?? opts[2]);
      const optionD = asNonEmptyString(q.optionD ?? q.option_d ?? opts[3]);
      const rawCorrect = q.correctOption ?? q.correct_option ?? (q.correct !== undefined ? ['A', 'B', 'C', 'D'][Number(q.correct)] : undefined);
      const correctOption = rawCorrect ? String(rawCorrect).toUpperCase().trim() : undefined;
      const questionOrder = Number(q.questionOrder ?? q.question_order ?? idx + 1);

      console.log(`[createTestWithQuestions] Parsed question ${idx}:`, {
        questionText,
        imageUrl,
        optionA,
        optionB,
        optionC,
        optionD,
        correctOption,
        questionOrder
      });

      const qErrors = {};
      if (!questionText && !imageUrl) qErrors.questionText = 'questionText or imageUrl is required';
      // Image is completely optional now
      if (!optionA) qErrors.optionA = 'optionA is required';
      if (!optionB) qErrors.optionB = 'optionB is required';
      if (!optionC) qErrors.optionC = 'optionC is required';
      if (!optionD) qErrors.optionD = 'optionD is required';
      if (!['A', 'B', 'C', 'D'].includes(correctOption)) qErrors.correctOption = 'correctOption must be A, B, C, or D';

      if (Object.keys(qErrors).length > 0) {
        console.log(`[createTestWithQuestions] Question ${idx} errors:`, qErrors);
      }

      return { idx, questionText: questionText || '', imageUrl, optionA, optionB, optionC, optionD, correctOption, questionOrder, qErrors };
    });

    const questionErrors = normalizedQuestions.filter((q) => Object.keys(q.qErrors).length);
    if (questionErrors.length) {
      return badRequest(res, 'Validation failed', { questions: questionErrors.map((q) => ({ index: q.idx, ...q.qErrors })) });
    }

    const MockTest = await getMockTestModel();
    const MockQuestion = await getMockTestQuestionModel();

    const isFree = body.is_free !== false && body.isFree !== false;
    const rawMode = String(body.testMode || body.test_mode || 'practice').toLowerCase().trim();
    const testMode = rawMode === 'live_proctored' ? 'live_proctored' : 'practice';
    const startTime = testMode === 'live_proctored' && (body.startTime || body.start_time) ? new Date(body.startTime || body.start_time) : null;
    const endTime = testMode === 'live_proctored' && (body.endTime || body.end_time) ? new Date(body.endTime || body.end_time) : null;

    const t = new MockTest({
      title,
      is_active: Boolean(isActive),
      is_free: Boolean(isFree),
      test_mode: testMode,
      start_time: startTime,
      end_time: endTime,
      question_count: Number(questionCount),
      per_question_seconds: Number(perQuestionSeconds),
      marks_correct: Number(marksCorrect),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await t.save();

    const testId = t.id;
    const qDocs = normalizedQuestions.map((q) => ({
      test_id: Number(testId),
      question_text: q.questionText,
      image_url: q.imageUrl,
      option_a: q.optionA,
      option_b: q.optionB,
      option_c: q.optionC,
      option_d: q.optionD,
      correct_option: q.correctOption,
      question_order: Number(q.questionOrder),
      created_at: new Date(),
    }));

    for (const q of qDocs) {
      const doc = new MockQuestion(q);
      await doc.save();
    }

    return res.status(201).json({
      test: {
        id: t.id,
        title: t.title,
        isActive: toBool(t.is_active),
        questionCount: t.question_count,
        perQuestionSeconds: t.per_question_seconds,
        marksCorrect: t.marks_correct,
      },
    });
  } catch (err) {
    console.error('[createTestWithQuestions]', err);
    return next(err);
  }
}

export async function deleteSpecimen(req, res, next) {
  try {
    const { id } = req.params;

    const existing = await Specimen.findOne({ id: Number(id) }, { id: 1, _id: 0 }).lean();
    if (!existing) return res.status(404).json({ message: 'Specimen not found' });

    await Specimen.deleteOne({ id: Number(id) });
    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

export async function createTest(req, res, next) {
  try {
    const { title, isActive = true, questionCount = 50, perQuestionSeconds = 30, marksCorrect = 4 } = req.body;

    const MockTest = await getMockTestModel();
    const isFree = body.is_free !== false && body.isFree !== false;
    const rawMode = String(body.testMode || body.test_mode || 'practice').toLowerCase().trim();
    const testMode = rawMode === 'live_proctored' ? 'live_proctored' : 'practice';
    const startTime = testMode === 'live_proctored' && (body.startTime || body.start_time) ? new Date(body.startTime || body.start_time) : null;
    const endTime = testMode === 'live_proctored' && (body.endTime || body.end_time) ? new Date(body.endTime || body.end_time) : null;

    const t = new MockTest({
      title,
      is_active: Boolean(isActive),
      is_free: Boolean(isFree),
      test_mode: testMode,
      start_time: startTime,
      end_time: endTime,
      question_count: Number(questionCount),
      per_question_seconds: Number(perQuestionSeconds),
      marks_correct: Number(marksCorrect),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await t.save();

    return res.status(201).json({
      test: {
        id: t.id,
        title: t.title,
        isActive: toBool(t.is_active),
        questionCount: t.question_count,
        perQuestionSeconds: t.per_question_seconds,
        marksCorrect: t.marks_correct,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function listTests(req, res, next) {
  try {
    const MockTest = await getMockTestModel();
    const rows = await MockTest.find({}, { _id: 0, __v: 0 }).sort({ sort_order: 1, created_at: -1, id: -1 }).lean();

    const tests = (rows || []).map((t) => ({
      id: t.id,
      exam: 'agri',
      uniqueId: `agri_${t.id}`,
      title: t.title,
      displayTitle: `[Agri] ${t.title}`,
      isActive: toBool(t.is_active),
      testMode: t.test_mode || 'practice',
      startTime: t.start_time || null,
      endTime: t.end_time || null,
      questionCount: t.question_count,
      perQuestionSeconds: t.per_question_seconds,
      marksCorrect: t.marks_correct,
      sortOrder: Number(t.sort_order || 0),
    }));

    // Also query PostgreSQL mock_tests for PUC, KCET, NEET
    try {
      const { getPucPool, getKcetNeetPool } = await import('../config/examPgs.js');
      const { ensureSortOrderColumns } = await import('./exam.controller.js');
      const pools = [
        { pool: getPucPool(), defaultExam: 'puc' },
        { pool: getKcetNeetPool(), defaultExam: 'kcet' },
      ];

      for (const { pool, defaultExam } of pools) {
        if (!pool) continue;
        await ensureSortOrderColumns(pool);
        const r = await pool.query(`
          SELECT t.id, t.exam, t.subject, t.title, t.is_active, t.marks_correct, t.per_question_seconds,
                 t.test_mode, t.start_time, t.end_time, COALESCE(t.sort_order, 0) as sort_order,
                 COUNT(q.id) as question_count
          FROM mock_tests t
          LEFT JOIN mock_questions q ON q.test_id = t.id
          GROUP BY t.id
          ORDER BY COALESCE(t.sort_order, 0) ASC, t.id DESC
        `);
        for (const row of r.rows) {
          const ex = String(row.exam || defaultExam).toLowerCase();
          // Ensure no duplicate if same pool serves both
          if (!tests.some((x) => x.exam === ex && x.id === row.id)) {
            tests.push({
              id: row.id,
              exam: ex,
              uniqueId: `${ex}_${row.id}`,
              title: row.title,
              displayTitle: `[${ex.toUpperCase()}] ${row.title}`,
              subject: row.subject,
              isActive: Boolean(row.is_active),
              testMode: row.test_mode || 'practice',
              startTime: row.start_time || null,
              endTime: row.end_time || null,
              questionCount: Number(row.question_count || 0),
              perQuestionSeconds: row.per_question_seconds || 30,
              marksCorrect: row.marks_correct || 4,
              sortOrder: Number(row.sort_order || 0),
            });
          }
        }
      }
    } catch (pgErr) {
      console.warn('[listTests] Postgres tests query notice:', pgErr?.message || pgErr);
    }

    return res.json({ tests });
  } catch (err) {
    return next(err);
  }
}

export async function updateTest(req, res, next) {
  try {
    const rawId = String(req.params.id || '');
    let examPrefix = null;
    let numericId = Number(rawId);
    if (rawId.includes('_')) {
      const parts = rawId.split('_');
      examPrefix = parts[0].toLowerCase();
      numericId = Number(parts[1]);
    }
    const body = { ...(req.body || {}) };

    // Handle re-enable for X minutes
    if (body.reEnableMinutes && Number(body.reEnableMinutes) > 0) {
      const now = new Date();
      body.isActive = true;
      body.testMode = 'live_proctored';
      body.startTime = now.toISOString();
      body.endTime = new Date(now.getTime() + Number(body.reEnableMinutes) * 60000).toISOString();
    }

    const parsedMode = body.testMode !== undefined || body.test_mode !== undefined
      ? (String(body.testMode || body.test_mode).toLowerCase() === 'live_proctored' ? 'live_proctored' : 'practice')
      : null;
    const parsedStart = body.startTime !== undefined || body.start_time !== undefined
      ? (body.startTime || body.start_time ? new Date(body.startTime || body.start_time) : null)
      : undefined;
    const parsedEnd = body.endTime !== undefined || body.end_time !== undefined
      ? (body.endTime || body.end_time ? new Date(body.endTime || body.end_time) : null)
      : undefined;

    // 1. Try updating in PostgreSQL
    try {
      const { getPucPool, getKcetNeetPool, getPoolForExam } = await import('../config/examPgs.js');
      const pools = examPrefix ? [getPoolForExam(examPrefix) || getKcetNeetPool()] : [getPucPool(), getKcetNeetPool()].filter(Boolean);
      for (const pool of pools) {
        if (!pool) continue;
        const u = await pool.query(
          `UPDATE mock_tests SET
            title = COALESCE($1, title),
            is_active = COALESCE($2, is_active),
            per_question_seconds = COALESCE($3, per_question_seconds),
            marks_correct = COALESCE($4, marks_correct),
            test_mode = COALESCE($5, test_mode),
            start_time = CASE WHEN $6::boolean THEN $7::timestamptz ELSE start_time END,
            end_time = CASE WHEN $8::boolean THEN $9::timestamptz ELSE end_time END,
            updated_at = NOW()
           WHERE id = $10
           RETURNING *`,
          [
            body.title !== undefined ? body.title : null,
            body.isActive !== undefined ? Boolean(body.isActive) : null,
            body.perQuestionSeconds !== undefined ? Number(body.perQuestionSeconds) : null,
            body.marksCorrect !== undefined ? Number(body.marksCorrect) : null,
            parsedMode,
            parsedStart !== undefined,
            parsedStart !== undefined ? parsedStart : null,
            parsedEnd !== undefined,
            parsedEnd !== undefined ? parsedEnd : null,
            numericId,
          ]
        );
        if (u.rows.length > 0) {
          const row = u.rows[0];
          return res.json({
            test: {
              id: row.id,
              title: row.title,
              isActive: Boolean(row.is_active),
              testMode: row.test_mode || 'practice',
              startTime: row.start_time || null,
              endTime: row.end_time || null,
              perQuestionSeconds: row.per_question_seconds || 30,
              marksCorrect: row.marks_correct || 4,
            },
          });
        }
      }
    } catch (_) {}

    // 2. Try updating in MongoDB
    const updates = {};
    if (Object.prototype.hasOwnProperty.call(body, 'title')) updates.title = body.title;
    if (Object.prototype.hasOwnProperty.call(body, 'isActive')) updates.is_active = Boolean(body.isActive);
    if (Object.prototype.hasOwnProperty.call(body, 'questionCount')) updates.question_count = Number(body.questionCount);
    if (Object.prototype.hasOwnProperty.call(body, 'perQuestionSeconds')) updates.per_question_seconds = Number(body.perQuestionSeconds);
    if (Object.prototype.hasOwnProperty.call(body, 'marksCorrect')) updates.marks_correct = Number(body.marksCorrect);
    if (parsedMode) updates.test_mode = parsedMode;
    if (parsedStart !== undefined) updates.start_time = parsedStart;
    if (parsedEnd !== undefined) updates.end_time = parsedEnd;

    const MockTest = await getMockTestModel();

    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date();
      await MockTest.updateOne({ id: numericId }, { $set: updates });
    }

    const t = await MockTest.findOne({ id: numericId }, { _id: 0, __v: 0 }).lean();
    if (!t) return res.status(404).json({ message: 'Test not found' });

    return res.json({
      test: {
        id: t.id,
        title: t.title,
        isActive: toBool(t.is_active),
        testMode: t.test_mode || 'practice',
        startTime: t.start_time || null,
        endTime: t.end_time || null,
        questionCount: t.question_count,
        perQuestionSeconds: t.per_question_seconds,
        marksCorrect: t.marks_correct,
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function deleteTest(req, res, next) {
  try {
    const rawId = String(req.params.id || '');
    let examPrefix = null;
    let numericId = Number(rawId);
    if (rawId.includes('_')) {
      const parts = rawId.split('_');
      examPrefix = parts[0].toLowerCase();
      numericId = Number(parts[1]);
    }

    // 1. Try deleting from PostgreSQL
    try {
      const { getPucPool, getKcetNeetPool, getPoolForExam } = await import('../config/examPgs.js');
      const { clearExamCache } = await import('./exam.controller.js');
      const pools = examPrefix ? [getPoolForExam(examPrefix) || getKcetNeetPool()] : [getPucPool(), getKcetNeetPool()].filter(Boolean);
      for (const pool of pools) {
        if (!pool) continue;
        await pool.query('DELETE FROM mock_questions WHERE test_id = $1', [numericId]).catch(() => {});
        const r = await pool.query('DELETE FROM mock_tests WHERE id = $1 RETURNING id', [numericId]);
        if (r.rows.length > 0) {
          clearExamCache();
          return res.json({ ok: true, message: 'Test deleted' });
        }
      }
    } catch (pgErr) {
      console.warn('[deleteTest] Postgres delete notice:', pgErr?.message || pgErr);
    }

    // 2. Try deleting from MongoDB
    const MockTest = await getMockTestModel();
    const MockQuestion = await getMockTestQuestionModel();
    const MockResult = await getMockResultModel();

    await MockResult.deleteMany({ test_id: numericId });
    await MockQuestion.deleteMany({ test_id: numericId });
    await MockTest.deleteOne({ id: numericId });
    try {
      const { clearStudentCache } = await import('./student.mysql.controller.js');
      clearStudentCache();
    } catch (_) {}

    return res.json({ ok: true });
  } catch (err) {
    return next(err);
  }
}

export async function getSettings(req, res, next) {
  try {
    const row = await ensureSettings();
    return res.json({ settings: mapSettingsRow(row) });
  } catch (err) {
    return next(err);
  }
}

export async function updateSettings(req, res, next) {
  try {
    await ensureSettings();

    const mapping = {
      videosEnabled: 'videos_enabled',
      testsEnabled: 'tests_enabled',
      pdfsEnabled: 'pdfs_enabled',
      pyqsEnabled: 'pyqs_enabled',
      notificationsEnabled: 'notifications_enabled',
    };

    const updates = {};
    for (const [k, col] of Object.entries(mapping)) {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, k)) {
        updates[col] = toBool(req.body[k]);
      }
    }

    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'subscriptionsDisabled')) {
      const raw = req.body.subscriptionsDisabled;
      updates.subscriptions_disabled = Array.isArray(raw)
        ? [...new Set(raw.map((x) => String(x || '').toLowerCase().trim()).filter(Boolean))]
        : [];
    }

    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'disabledExams')) {
      const raw = req.body.disabledExams;
      updates.disabled_exams = Array.isArray(raw)
        ? [...new Set(raw.map((x) => String(x || '').toLowerCase().trim()).filter(Boolean))]
        : [];
    }

    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date();
      await Settings.updateOne({ id: 1 }, { $set: updates });
    }

    const row = await Settings.findOne({ id: 1 }, { _id: 0, __v: 0 }).lean();
    return res.json({ settings: mapSettingsRow(row) });
  } catch (err) {
    return next(err);
  }
}

function toCsv(rows) {
  const escape = (v) => {
    const s = String(v ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  return rows.map((r) => r.map(escape).join(',')).join('\n');
}

export async function listResults(req, res, next) {
  try {
    const { testId, exam } = req.query;
    const MockResult = await getMockResultModel();
    const MockTest = await getMockTestModel();

    let targetExam = exam ? String(exam).toLowerCase().trim() : null;
    let numericTestId = null;

    if (testId) {
      const strId = String(testId).trim();
      if (strId.includes('_')) {
        const parts = strId.split('_');
        targetExam = parts[0].toLowerCase();
        numericTestId = Number(parts[1]);
      } else {
        numericTestId = Number(strId);
      }
    }

    // ── CASE 1: SPECIFIC TEST SELECTED ──────────────────────────────────────
    if (numericTestId) {
      // Check if it's a PostgreSQL exam test (PUC, KCET, NEET)
      if (targetExam && ['puc', 'kcet', 'neet'].includes(targetExam)) {
        try {
          const { getPoolForExam } = await import('../config/examPgs.js');
          const pool = getPoolForExam(targetExam);
          if (pool) {
            const r = await pool.query(
              `SELECT r.*, t.title as test_title, t.exam as test_exam
               FROM mock_results r
               JOIN mock_tests t ON t.id = r.test_id
               WHERE r.test_id = $1 AND (r.exam = $2 OR t.exam = $2)
               ORDER BY r.score DESC, r.time_taken_sec ASC, r.date ASC`,
              [numericTestId, targetExam]
            );

            const userIds = [...new Set(r.rows.map((row) => Number(row.user_id)).filter(Number.isFinite))];
            const users = await User.find({ id: { $in: userIds } }, { _id: 0, id: 1, name: 1, email: 1, created_at: 1 }).lean();
            const userById = new Map(users.map((u) => [Number(u.id), u]));

            const out = r.rows.map((row, idx) => {
              const u = userById.get(Number(row.user_id));
              return {
                id: row.id,
                test_id: row.test_id,
                exam: targetExam,
                user_id: row.user_id,
                student_name: u?.name ?? `Student #${row.user_id}`,
                student_email: u?.email ?? '',
                student_created_at: u?.created_at || null,
                test_title: row.test_title || `${targetExam.toUpperCase()} Test`,
                score: Number(row.score || 0),
                accuracy: Number(row.accuracy || 0),
                correct_count: Number(row.correct_count || 0),
                wrong_count: Number(row.wrong_count || 0),
                total_questions: Number(row.total_questions || 0),
                time_taken_sec: Number(row.time_taken_sec || 0),
                date: row.date || row.created_at,
                rank: idx + 1,
              };
            });

            return res.json({ results: out, total: out.length });
          }
        } catch (pgErr) {
          console.error('[listResults] Postgres test query error:', pgErr);
        }
      }

      // Agri test from Mongo
      const firstAttempts = await MockResult.aggregate([
        { $match: { test_id: numericTestId } },
        { $sort: { id: 1 } },
        { $group: { _id: '$user_id', first: { $first: '$$ROOT' } } },
        { $replaceRoot: { newRoot: '$first' } },
        { $sort: { score: -1, time_taken_sec: 1, date: 1, id: 1 } },
        { $project: { _id: 0, __v: 0 } },
      ]);

      const userIds = [...new Set(firstAttempts.map((r) => Number(r.user_id)).filter((x) => Number.isFinite(x)))];
      const [users, test] = await Promise.all([
        User.find({ id: { $in: userIds } }, { _id: 0, id: 1, name: 1, email: 1, created_at: 1 }).lean(),
        MockTest.findOne({ id: numericTestId }, { _id: 0, id: 1, title: 1 }).lean(),
      ]);

      const userById = new Map((users || []).map((u) => [Number(u.id), u]));
      const out = firstAttempts.map((r, idx) => {
        const u = userById.get(Number(r.user_id));
        return {
          ...r,
          exam: 'agri',
          student_name: u?.name ?? null,
          student_email: u?.email ?? null,
          student_created_at: u?.created_at || null,
          test_title: test?.title ?? null,
          rank: idx + 1,
        };
      });

      return res.json({ results: out, total: out.length });
    }

    // ── CASE 2: OVERVIEW OF RECENT RESULTS (All Exams Combined) ──────────────
    const allResults = [];

    // 1. Mongo Agri results
    const mongoRows = await MockResult.find({}, { _id: 0, __v: 0 }).sort({ date: -1, id: -1 }).limit(60).lean();
    const mongoUserIds = [...new Set(mongoRows.map((r) => Number(r.user_id)).filter(Number.isFinite))];
    const mongoTestIds = [...new Set(mongoRows.map((r) => Number(r.test_id)).filter(Number.isFinite))];

    const [mongoUsers, mongoTests] = await Promise.all([
      User.find({ id: { $in: mongoUserIds } }, { _id: 0, id: 1, name: 1, email: 1, created_at: 1 }).lean(),
      MockTest.find({ id: { $in: mongoTestIds } }, { _id: 0, id: 1, title: 1 }).lean(),
    ]);

    const mongoUserMap = new Map(mongoUsers.map((u) => [Number(u.id), u]));
    const mongoTestMap = new Map(mongoTests.map((t) => [Number(t.id), t]));

    for (const r of mongoRows) {
      const u = mongoUserMap.get(Number(r.user_id));
      const t = mongoTestMap.get(Number(r.test_id));
      allResults.push({
        ...r,
        exam: 'agri',
        student_name: u?.name ?? null,
        student_email: u?.email ?? null,
        student_created_at: u?.created_at || null,
        test_title: t?.title ?? 'Agri Practical Test',
      });
    }

    // 2. PostgreSQL results (PUC, KCET, NEET)
    try {
      const { getPucPool, getKcetNeetPool } = await import('../config/examPgs.js');
      const pools = [getPucPool(), getKcetNeetPool()].filter(Boolean);
      for (const pool of pools) {
        const r = await pool.query(`
          SELECT r.*, t.title as test_title, t.exam as test_exam
          FROM mock_results r
          JOIN mock_tests t ON t.id = r.test_id
          ORDER BY r.date DESC, r.id DESC
          LIMIT 60
        `);
        const pgUserIds = [...new Set(r.rows.map((row) => Number(row.user_id)).filter(Number.isFinite))];
        const pgUsers = await User.find({ id: { $in: pgUserIds } }, { _id: 0, id: 1, name: 1, email: 1, created_at: 1 }).lean();
        const pgUserMap = new Map(pgUsers.map((u) => [Number(u.id), u]));

        for (const row of r.rows) {
          const u = pgUserMap.get(Number(row.user_id));
          allResults.push({
            id: row.id,
            test_id: row.test_id,
            exam: row.exam || row.test_exam || 'puc',
            user_id: row.user_id,
            student_name: u?.name ?? `Student #${row.user_id}`,
            student_email: u?.email ?? '',
            student_created_at: u?.created_at || null,
            test_title: row.test_title || 'Mock Test',
            score: Number(row.score || 0),
            accuracy: Number(row.accuracy || 0),
            correct_count: Number(row.correct_count || 0),
            wrong_count: Number(row.wrong_count || 0),
            total_questions: Number(row.total_questions || 0),
            time_taken_sec: Number(row.time_taken_sec || 0),
            date: row.date || row.created_at,
          });
        }
      }
    } catch (_) {}

    // Sort combined by date descending
    allResults.sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));

    return res.json({ results: allResults.slice(0, 500) });
  } catch (err) {
    return next(err);
  }
}

export async function exportResultsCsv(req, res) {
  try {
    const { testId } = req.query;
    const MockResult = await getMockResultModel();
    const MockTest = await getMockTestModel();

    let rows = [];
    if (testId) {
      const tid = Number(testId);
      if (!Number.isFinite(tid)) return res.status(400).json({ message: 'testId must be a number' });

      const firstAttempts = await MockResult.aggregate([
        { $match: { test_id: tid } },
        { $sort: { id: 1 } },
        { $group: { _id: '$user_id', first: { $first: '$$ROOT' } } },
        { $replaceRoot: { newRoot: '$first' } },
        { $sort: { score: -1, time_taken_sec: 1, date: 1, id: 1 } },
        { $limit: 5000 },
        { $project: { _id: 0, date: 1, user_id: 1, test_id: 1, score: 1, accuracy: 1, time_taken_sec: 1 } },
      ]);

      const userIds = [...new Set(firstAttempts.map((r) => Number(r.user_id)).filter((x) => Number.isFinite(x)))];
      const [users, test] = await Promise.all([
        User.find({ id: { $in: userIds } }, { _id: 0, id: 1, name: 1, email: 1 }).lean(),
        MockTest.findOne({ id: tid }, { _id: 0, id: 1, title: 1 }).lean(),
      ]);

      const userById = new Map((users || []).map((u) => [Number(u.id), u]));
      rows = firstAttempts.map((r) => {
        const u = userById.get(Number(r.user_id));
        return { date: r.date, student_name: u?.name ?? null, student_email: u?.email ?? null, test_title: test?.title ?? null, score: r.score, accuracy: r.accuracy, time_taken_sec: r.time_taken_sec };
      });
    } else {
      const results = await MockResult.find({}, { _id: 0, date: 1, user_id: 1, test_id: 1, score: 1, accuracy: 1, time_taken_sec: 1 }).sort({ date: -1, id: -1 }).limit(5000).lean();

      const userIds = [...new Set(results.map((r) => Number(r.user_id)).filter((x) => Number.isFinite(x)))];
      const testIds = [...new Set(results.map((r) => Number(r.test_id)).filter((x) => Number.isFinite(x)))];
      const [users, tests] = await Promise.all([
        User.find({ id: { $in: userIds } }, { _id: 0, id: 1, name: 1, email: 1 }).lean(),
        MockTest.find({ id: { $in: testIds } }, { _id: 0, id: 1, title: 1 }).lean(),
      ]);
      const userById = new Map((users || []).map((u) => [Number(u.id), u]));
      const testById = new Map((tests || []).map((t) => [Number(t.id), t.title]));
      rows = results.map((r) => {
        const u = userById.get(Number(r.user_id));
        const testTitle = testById.get(Number(r.test_id));
        return { date: r.date, student_name: u?.name ?? null, student_email: u?.email ?? null, test_title: testTitle ?? null, score: r.score, accuracy: r.accuracy, time_taken_sec: r.time_taken_sec };
      });
    }

    const csvRows = testId
      ? [
        ['rank', 'date', 'student_name', 'student_email', 'test_title', 'score', 'accuracy', 'time_taken_sec'],
        ...rows.map((r, idx) => [
          idx + 1,
          r.date?.toISOString?.() ?? r.date,
          r.student_name,
          r.student_email,
          r.test_title,
          r.score,
          r.accuracy,
          r.time_taken_sec,
        ]),
      ]
      : [
        ['date', 'student_name', 'student_email', 'test_title', 'score', 'accuracy', 'time_taken_sec'],
        ...rows.map((r) => [
          r.date?.toISOString?.() ?? r.date,
          r.student_name,
          r.student_email,
          r.test_title,
          r.score,
          r.accuracy,
          r.time_taken_sec,
        ]),
      ];

    const csv = toCsv(csvRows);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="results.csv"');
    return res.send(csv);
  } catch (err) {
    console.error('[exportResultsCsv]', err);
    return res.status(500).json({ message: 'Failed to export results' });
  }
}

export async function createPyq(req, res) {
  try {
    const { title, pdf_url, solution_url, subject, year, centre_id, centre_name, status, access_type } = req.body;

    const trimmedTitle = typeof title === 'string' ? title.trim() : '';
    const trimmedPdfUrl = typeof pdf_url === 'string' ? pdf_url.trim() : '';
    if (!trimmedTitle || !trimmedPdfUrl) {
      return res.status(400).json({ message: 'title and pdf_url are required' });
    }
    const st = status ? String(status).trim().toLowerCase() : 'active';
    if (!['active', 'inactive'].includes(st)) return res.status(400).json({ message: 'status must be active|inactive' });

    const accessType = access_type ? String(access_type).trim().toLowerCase() : 'paid';
    if (!['free', 'paid'].includes(accessType)) return res.status(400).json({ message: 'access_type must be free|paid' });

    let centreId = null;
    const centreName = typeof centre_name === 'string' ? centre_name.trim() : '';
    if (centreName) {
      centreId = await ensureExamCentreByName(centreName);
      if (!centreId) {
        return res.status(400).json({ message: 'Invalid centre_name' });
      }
    } else {
      centreId = centre_id === undefined || centre_id === null || centre_id === '' ? null : Number(centre_id);
      if (centreId !== null && !Number.isFinite(centreId)) return res.status(400).json({ message: 'centre_id must be a number' });
      if (centreId !== null) {
        const ExamCentreModel = await getExamCentreModel();
        const centre = await ExamCentreModel.findOne({ id: Number(centreId) }, { id: 1, _id: 0 }).lean();
        if (!centre) return res.status(400).json({ message: 'Invalid centre_id' });
      }
    }

    if (centreId === null) {
      return res.status(400).json({ message: 'exam centre is required' });
    }

    let yr = year ? String(year).trim() : '';
    if (!yr) return res.status(400).json({ message: 'year is required' });
    yr = await ensureExamCentreYearActive(centreId, yr);
    if (!yr) return res.status(400).json({ message: 'Invalid year' });

    const PyqModel = await getPyqModel();
    const doc = new PyqModel({
      title: trimmedTitle,
      pdf_url: trimmedPdfUrl,
      solution_url: solution_url || null,
      subject: subject || 'General',
      year: yr || null,
      centre_id: Number(centreId),
      access_type: accessType,
      status: st,
      created_at: new Date(),
      updated_at: new Date(),
    });
    await doc.save();
    return res.json({ id: doc.id });
  } catch (err) {
    console.error('[createPyq]', err);
    return res.status(500).json({ message: 'Failed to create PYQ' });
  }
}

export async function listPyqs(req, res, next) {
  try {
    const PyqModel = await getPyqModel();
    const rows = await PyqModel.find({}, { _id: 0, __v: 0 })
      .sort({ sort_order: 1, created_at: -1, id: -1 })
      .lean();

    const pyqList = (rows || []);

    const centreIds = [...new Set(pyqList.map((p) => Number(p.centre_id)).filter((x) => Number.isFinite(x) && x > 0))];
    const ExamCentreModel = await getExamCentreModel();
    const centres = centreIds.length > 0
      ? await ExamCentreModel.find({ id: { $in: centreIds } }, { _id: 0, id: 1, name: 1 }).lean()
      : [];

    const centreById = new Map((centres || []).map((c) => [Number(c.id), c]));

    const out = pyqList.map((p) => ({
      ...p,
      centre_name: p.centre_id ? (centreById.get(Number(p.centre_id))?.name ?? null) : null,
    }));

    return res.json({ pyqs: out });
  } catch (err) {
    console.error('[listPyqs]', err);
    return next(err);
  }
}

export async function updatePyq(req, res) {
  try {
    const { id } = req.params;
    const { title, pdf_url, solution_url, subject, year, status, centre_id, centre_name, access_type } = req.body;

    const PyqModel = await getPyqModel();
    const existing = await PyqModel.findOne({ id: Number(id) }, { _id: 0, id: 1, centre_id: 1, year: 1 }).lean();
    if (!existing) return res.status(404).json({ message: 'PYQ not found' });

    let nextCentreId = existing.centre_id === null || existing.centre_id === undefined ? null : Number(existing.centre_id);
    let nextYear = existing.year === null || existing.year === undefined ? null : String(existing.year).trim();

    const centreName = typeof centre_name === 'string' ? centre_name.trim() : '';
    if (centre_name !== undefined) {
      if (!centreName) {
        nextCentreId = null;
      } else {
        const ensured = await ensureExamCentreByName(centreName);
        if (!ensured) return res.status(400).json({ message: 'Invalid centre_name' });
        nextCentreId = ensured;
      }
    }

    if (centre_id !== undefined) {
      if (centre_id === '' || centre_id === null) {
        nextCentreId = null;
      } else {
        const parsed = Number(centre_id);
        if (!Number.isFinite(parsed)) return res.status(400).json({ message: 'centre_id must be a number' });
        const ExamCentreModel = await getExamCentreModel();
        const centre = await ExamCentreModel.findOne({ id: Number(parsed) }, { id: 1, _id: 0 }).lean();
        if (!centre) return res.status(400).json({ message: 'Invalid centre_id' });
        nextCentreId = parsed;
      }
    }

    if (year !== undefined) {
      nextYear = year === null ? null : String(year).trim();
    }

    if (nextCentreId !== null) {
      if (!nextYear) return res.status(400).json({ message: 'year is required' });
      await ensureExamCentreYearActive(nextCentreId, nextYear);
    }

    const updates = {};
    if (title !== undefined) updates.title = title;
    if (pdf_url !== undefined) updates.pdf_url = pdf_url;
    if (solution_url !== undefined) updates.solution_url = solution_url;
    if (subject !== undefined) updates.subject = subject;
    if (year !== undefined) updates.year = nextYear;

    if (centre_name !== undefined || centre_id !== undefined) {
      updates.centre_id = nextCentreId;
    }

    if (access_type !== undefined) {
      const at = access_type === null ? null : String(access_type).trim().toLowerCase();
      if (!at || !['free', 'paid'].includes(at)) return res.status(400).json({ message: 'access_type must be free|paid' });
      updates.access_type = at;
    }

    if (status !== undefined) updates.status = status;
    if (Object.keys(updates).length === 0) return res.status(400).json({ message: 'No fields to update' });

    if (updates.pdf_url !== undefined || updates.solution_url !== undefined) {
      const existingPyq = await PyqModel.findOne({ id: Number(id) }, { pdf_url: 1, solution_url: 1 }).lean();
      if (existingPyq) {
        if (updates.pdf_url && existingPyq.pdf_url && existingPyq.pdf_url !== updates.pdf_url) {
          await deleteFromGridFSByUrl(existingPyq.pdf_url);
        }
        if (updates.solution_url && existingPyq.solution_url && existingPyq.solution_url !== updates.solution_url) {
          await deleteFromGridFSByUrl(existingPyq.solution_url);
        }
      }
    }

    updates.updated_at = new Date();
    await PyqModel.updateOne({ id: Number(id) }, { $set: updates });
    return res.json({ updated: true });
  } catch (err) {
    console.error('[updatePyq]', err);
    return res.status(500).json({ message: 'Failed to update PYQ' });
  }
}

export async function deletePyq(req, res) {
  try {
    const { id } = req.params;

    const PyqModel = await getPyqModel();
    const existing = await PyqModel.findOne({ id: Number(id) }, { id: 1, pdf_url: 1, _id: 0 }).lean();
    if (existing && existing.pdf_url) {
      await deleteFromGridFSByUrl(existing.pdf_url);
    }

    await PyqModel.deleteOne({ id: Number(id) });
    try {
      const { clearStudentCache } = await import('./student.mysql.controller.js');
      clearStudentCache();
    } catch (_) {}
    return res.json({ deleted: true });
  } catch (err) {
    console.error('[deletePyq]', err);
    return res.status(500).json({ message: 'Failed to delete PYQ' });
  }
}

export async function getMenus(req, res) {
  try {
    const { type, status } = req.query;
    const filter = {};
    if (status) {
      const st = normalizeStatus(status, ['active', 'inactive']);
      if (!st) return badRequest(res, 'Validation failed', { status: 'status must be active|inactive' });
      filter.status = st;
    }

    if (type) {
      filter.type = { $in: [String(type), 'both'] };
    }

    const rows = await Menu.find(filter, { _id: 0, __v: 0 }).sort({ menu_order: 1, id: 1 }).lean();
    return res.json({ menus: rows });
  } catch (err) {
    console.error('[getMenus]', err);
    return res.status(500).json({ message: 'Failed to fetch menus' });
  }
}

export async function createMenu(req, res) {
  try {
    const body = req.body || {};

    const name = asNonEmptyString(body.name);
    const route = typeof body.route === 'string' ? body.route.trim() : null;
    const icon = asNonEmptyString(body.icon) || '📄';
    const type = asNonEmptyString(body.type) || 'student';
    const status = normalizeStatus(body.status, ['active', 'inactive']) || 'active';
    const menuOrder = Number.isFinite(Number(body.menu_order)) ? Number(body.menu_order) : 0;

    if (!name) return badRequest(res, 'Validation failed', { name: 'name is required' });
    if (!['student', 'admin', 'both'].includes(type)) {
      return badRequest(res, 'Validation failed', { type: 'type must be student|admin|both' });
    }

    const doc = new Menu({
      name,
      route: route || null,
      icon,
      type,
      status,
      menu_order: menuOrder,
      parent_id: body.parent_id ?? null,
      created_at: new Date(),
      updated_at: new Date(),
    });
    await doc.save();

    const saved = await Menu.findOne({ id: doc.id }, { _id: 0, __v: 0 }).lean();
    return res.status(201).json({ menu: saved });
  } catch (err) {
    console.error('[createMenu]', err);
    return res.status(500).json({ message: 'Failed to create menu' });
  }
}

export async function updateMenu(req, res) {
  try {
    const { id } = req.params;
    const body = req.body || {};

    const updates = {};

    if (Object.prototype.hasOwnProperty.call(body, 'name')) {
      const name = asNonEmptyString(body.name);
      if (!name) return badRequest(res, 'Validation failed', { name: 'name is required' });
      updates.name = name;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'route')) {
      const route = typeof body.route === 'string' ? body.route.trim() : null;
      updates.route = route || null;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'icon')) {
      const icon = asNonEmptyString(body.icon) || '📄';
      updates.icon = icon;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'type')) {
      const type = asNonEmptyString(body.type);
      if (!type || !['student', 'admin', 'both'].includes(type)) {
        return badRequest(res, 'Validation failed', { type: 'type must be student|admin|both' });
      }
      updates.type = type;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'status')) {
      const status = normalizeStatus(body.status, ['active', 'inactive']);
      if (!status) return badRequest(res, 'Validation failed', { status: 'status must be active|inactive' });
      updates.status = status;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'menu_order')) {
      updates.menu_order = Number(body.menu_order) || 0;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'parent_id')) {
      updates.parent_id = body.parent_id ?? null;
    }

    if (Object.keys(updates).length === 0) return badRequest(res, 'No fields to update');

    updates.updated_at = new Date();
    await Menu.updateOne({ id: Number(id) }, { $set: updates });

    const row = await Menu.findOne({ id: Number(id) }, { _id: 0, __v: 0 }).lean();
    if (!row) return res.status(404).json({ message: 'Menu not found' });

    return res.json({ menu: row });
  } catch (err) {
    console.error('[updateMenu]', err);
    return res.status(500).json({ message: 'Failed to update menu' });
  }
}

export async function deleteMenu(req, res) {
  try {
    const { id } = req.params;
    await Menu.deleteOne({ id: Number(id) });
    return res.json({ deleted: true });
  } catch (err) {
    console.error('[deleteMenu]', err);
    return res.status(500).json({ message: 'Failed to delete menu' });
  }
}

export async function reorderMenus(req, res) {
  try {
    const { orders } = req.body || {};
    if (!Array.isArray(orders)) {
      return badRequest(res, 'Validation failed', { orders: 'orders must be an array of {id, menu_order}' });
    }

    for (const item of orders) {
      if (!item || !item.id) return badRequest(res, 'Validation failed', { orders: 'each item must have id' });
      await Menu.updateOne({ id: Number(item.id) }, { $set: { menu_order: Number(item.menu_order) || 0, updated_at: new Date() } });
    }

    return res.json({ reordered: true });
  } catch (err) {
    console.error('[reorderMenus]', err);
    return res.status(500).json({ message: 'Failed to reorder menus' });
  }
}

// Analytics dashboard
export async function getAnalytics(req, res) {
  try {
    const data = await getOrSetCached('admin:analytics:v1', 800, async () => {
      const [
        studentsCount,
        testsCount,
        specimensCount,
        videosCount,
        materialsCount,
        pyqsCount,
        resultsCount,
        avgAccuracyAgg,
      ] = await Promise.all([
        User.countDocuments({ role: 'student' }),
        (await getMockTestModel()).countDocuments({ is_active: true }),
        Specimen.countDocuments({ status: 'active' }),
        Video.countDocuments({ status: 'active' }),
        (await getMaterialModel()).countDocuments({}),
        (await getPyqModel()).countDocuments({}),
        (await getMockResultModel()).countDocuments({}),
        (await getMockResultModel()).aggregate([{ $group: { _id: null, avg: { $avg: '$accuracy' } } }]).catch(() => []),
      ]);

      return {
        studentsCount: Number(studentsCount || 0),
        testsCount: Number(testsCount || 0),
        specimensCount: Number(specimensCount || 0),
        videosCount: Number(videosCount || 0),
        materialsCount: Number(materialsCount || 0),
        pyqsCount: Number(pyqsCount || 0),
        resultsCount: Number(resultsCount || 0),
        avgAccuracy: Number(avgAccuracyAgg?.[0]?.avg || 0),
      };
    });

    return res.json(data);
  } catch (err) {
    console.error('[getAnalytics]', err);
    return res.status(500).json({ message: 'Failed to fetch analytics' });
  }
}

export async function getFeedbacks(req, res, next) {
  try {
    const feedbacks = await Feedback.find({}, { _id: 0, __v: 0 })
      .sort({ created_at: -1 })
      .lean();
    return res.json({ feedbacks });
  } catch (err) {
    return next(err);
  }
}

export async function deleteFeedback(req, res, next) {
  try {
    const { id } = req.params;
    await Feedback.deleteOne({ id: Number(id) });
    return res.json({ success: true, message: 'Deleted feedback.' });
  } catch (err) {
    return next(err);
  }
}

export async function replyFeedback(req, res, next) {
  try {
    const { id } = req.params;
    const { replyText } = req.body;
    if (!replyText) return res.status(400).json({ message: 'Reply text is required' });

    const feedback = await Feedback.findOne({ id: Number(id) }).lean();
    if (!feedback) return res.status(404).json({ message: 'Feedback not found' });

    const userDoc = await User.findOne({ email: feedback.user_email }).lean();
    if (userDoc) {
      const title = 'Feedback Reply';
      const message = `Admin replied to your feedback:\n\n${replyText}`;

      const userNotification = new UserNotification({
        user_id: userDoc.id,
        title,
        message,
        status: 'unread',
        created_at: new Date()
      });
      await userNotification.save();

      // Ensure the push notification is sent with high priority
      await sendPushNotificationToUser(userDoc.id, title, message, {
        type: 'feedback_reply',
        feedbackId: feedback.id
      });
    } else {
      // We only reply in app now.
      return res.status(404).json({ message: 'User not found in system for in-app reply' });
    }

    return res.json({ success: true, message: 'In-app reply sent successfully.' });
  } catch (err) {
    console.error('[replyFeedback]', err);
    return res.status(500).json({ message: 'Failed to send reply' });
  }
}

export async function getTestQuestions(req, res, next) {
  try {
    const rawId = String(req.params.id || '');
    let examPrefix = null;
    let numericId = Number(rawId);

    if (rawId.includes('_')) {
      const parts = rawId.split('_');
      examPrefix = parts[0].toLowerCase();
      numericId = Number(parts[1]);
    }

    // 1. Check PostgreSQL (PUC, KCET, NEET)
    try {
      const { getPucPool, getKcetNeetPool, getPoolForExam } = await import('../config/examPgs.js');
      const poolsToCheck = examPrefix
        ? [getPoolForExam(examPrefix) || getKcetNeetPool()]
        : [getPucPool(), getKcetNeetPool()].filter(Boolean);

      for (const pool of poolsToCheck) {
        if (!pool) continue;
        const testRes = await pool.query('SELECT * FROM mock_tests WHERE id = $1', [numericId]);
        if (testRes.rows.length > 0) {
          const test = testRes.rows[0];
          const qRes = await pool.query(
            'SELECT * FROM mock_questions WHERE test_id = $1 ORDER BY question_order ASC, id ASC',
            [numericId]
          );
          const questions = qRes.rows.map(q => ({
            id: q.id,
            questionText: q.question_text,
            imageUrl: q.image_url || '',
            optionA: q.option_a,
            optionB: q.option_b,
            optionC: q.option_c,
            optionD: q.option_d,
            correctOption: q.correct_option,
            questionOrder: q.question_order,
          }));
          return res.json({
            success: true,
            testTitle: `[${(test.exam || 'EXAM').toUpperCase()}] ${test.title}`,
            questions,
          });
        }
      }
    } catch (pgErr) {
      console.warn('[getTestQuestions] Postgres check notice:', pgErr?.message || pgErr);
    }

    // 2. Check MongoDB (Agri Practical)
    const MockTest = await getMockTestModel();
    const MockQuestion = await getMockTestQuestionModel();
    const testDoc = await MockTest.findOne({ id: numericId }).lean();
    let questionsRows = await MockQuestion.find({ test_id: numericId }).sort({ question_order: 1, id: 1 }).lean();

    const questions = (questionsRows || []).map(q => ({
      id: q.id,
      questionText: q.question_text,
      imageUrl: q.image_url,
      optionA: q.option_a,
      optionB: q.option_b,
      optionC: q.option_c,
      optionD: q.option_d,
      correctOption: q.correct_option,
      questionOrder: q.question_order,
    }));

    return res.json({
      success: true,
      testTitle: testDoc?.title ? `[Agri] ${testDoc.title}` : `Test ${rawId}`,
      questions,
    });
  } catch (err) {
    return next(err);
  }
}

export async function addTestQuestion(req, res, next) {
  try {
    const rawId = String(req.params.id || '');
    let examPrefix = null;
    let numericId = Number(rawId);
    if (rawId.includes('_')) {
      const parts = rawId.split('_');
      examPrefix = parts[0].toLowerCase();
      numericId = Number(parts[1]);
    }
    const body = req.body || {};

    // 1. Check PostgreSQL
    try {
      const { getPucPool, getKcetNeetPool, getPoolForExam } = await import('../config/examPgs.js');
      const poolsToCheck = examPrefix
        ? [getPoolForExam(examPrefix) || getKcetNeetPool()]
        : [getPucPool(), getKcetNeetPool()].filter(Boolean);

      for (const pool of poolsToCheck) {
        if (!pool) continue;
        const testRes = await pool.query('SELECT * FROM mock_tests WHERE id = $1', [numericId]);
        if (testRes.rows.length > 0) {
          await pool.query('ALTER TABLE mock_questions ADD COLUMN IF NOT EXISTS image_url TEXT').catch(() => {});
          const ins = await pool.query(
            `INSERT INTO mock_questions (test_id, question_text, image_url, option_a, option_b, option_c, option_d, correct_option, question_order)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING id`,
            [
              numericId,
              body.questionText || 'New Question',
              body.imageUrl || body.image_url || null,
              body.optionA || 'Option A',
              body.optionB || 'Option B',
              body.optionC || 'Option C',
              body.optionD || 'Option D',
              body.correctOption || 'A',
              999,
            ]
          );
          return res.json({ success: true, questionId: ins.rows[0].id });
        }
      }
    } catch (pgErr) {
      console.warn('[addTestQuestion] Postgres insert notice:', pgErr?.message || pgErr);
    }

    // 2. Check MongoDB
    const MockTest = await getMockTestModel();
    const MockQuestion = await getMockTestQuestionModel();
    let test = await MockTest.findOne({ id: numericId }).lean();
    if (!test) return res.status(404).json({ message: 'Test not found' });

    const newQuestionRow = new MockQuestion({
      test_id: numericId,
      question_text: body.questionText || 'New Question',
      image_url: body.imageUrl || '',
      option_a: body.optionA || 'Option A',
      option_b: body.optionB || 'Option B',
      option_c: body.optionC || 'Option C',
      option_d: body.optionD || 'Option D',
      correct_option: body.correctOption || 'A',
      question_order: 999,
    });

    await newQuestionRow.save();
    await MockTest.updateOne({ id: numericId }, { $inc: { question_count: 1 } });
    return res.json({ success: true, questionId: newQuestionRow.id });
  } catch (err) {
    return next(err);
  }
}

export async function updateTestQuestion(req, res, next) {
  try {
    const rawId = String(req.params.id || '');
    const { questionId } = req.params;
    let numericId = Number(rawId.includes('_') ? rawId.split('_')[1] : rawId);
    const body = req.body || {};

    // 1. Try updating in PostgreSQL
    try {
      const { getPucPool, getKcetNeetPool } = await import('../config/examPgs.js');
      const pools = [getPucPool(), getKcetNeetPool()].filter(Boolean);
      for (const pool of pools) {
        await pool.query('ALTER TABLE mock_questions ADD COLUMN IF NOT EXISTS image_url TEXT').catch(() => {});
        const u = await pool.query(
          `UPDATE mock_questions SET
            question_text = COALESCE($1, question_text),
            image_url = COALESCE($2, image_url),
            option_a = COALESCE($3, option_a),
            option_b = COALESCE($4, option_b),
            option_c = COALESCE($5, option_c),
            option_d = COALESCE($6, option_d),
            correct_option = COALESCE($7, correct_option)
           WHERE id = $8 AND test_id = $9
           RETURNING id`,
          [
            body.questionText !== undefined ? body.questionText : null,
            body.imageUrl !== undefined ? body.imageUrl : null,
            body.optionA !== undefined ? body.optionA : null,
            body.optionB !== undefined ? body.optionB : null,
            body.optionC !== undefined ? body.optionC : null,
            body.optionD !== undefined ? body.optionD : null,
            body.correctOption !== undefined ? body.correctOption : null,
            Number(questionId),
            numericId,
          ]
        );
        if (u.rows.length > 0) {
          return res.json({ success: true });
        }
      }
    } catch (_) {}

    // 2. Try updating in MongoDB
    const updates = {};
    if (Object.prototype.hasOwnProperty.call(body, 'questionText')) updates.question_text = body.questionText;
    if (Object.prototype.hasOwnProperty.call(body, 'imageUrl')) updates.image_url = body.imageUrl;
    if (Object.prototype.hasOwnProperty.call(body, 'optionA')) updates.option_a = body.optionA;
    if (Object.prototype.hasOwnProperty.call(body, 'optionB')) updates.option_b = body.optionB;
    if (Object.prototype.hasOwnProperty.call(body, 'optionC')) updates.option_c = body.optionC;
    if (Object.prototype.hasOwnProperty.call(body, 'optionD')) updates.option_d = body.optionD;
    if (Object.prototype.hasOwnProperty.call(body, 'correctOption')) updates.correct_option = body.correctOption;

    if (Object.keys(updates).length > 0) {
      const MockQuestion = await getMockTestQuestionModel();
      await MockQuestion.updateOne({ id: Number(questionId), test_id: numericId }, { $set: updates });
    }

    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
}

export async function deleteTestQuestion(req, res, next) {
  try {
    const rawId = String(req.params.id || '');
    const { questionId } = req.params;
    let numericId = Number(rawId.includes('_') ? rawId.split('_')[1] : rawId);

    // 1. Try deleting in PostgreSQL
    try {
      const { getPucPool, getKcetNeetPool } = await import('../config/examPgs.js');
      const pools = [getPucPool(), getKcetNeetPool()].filter(Boolean);
      for (const pool of pools) {
        const d = await pool.query(
          'DELETE FROM mock_questions WHERE id = $1 AND test_id = $2 RETURNING id',
          [Number(questionId), numericId]
        );
        if (d.rows.length > 0) {
          return res.json({ success: true });
        }
      }
    } catch (_) {}

    // 2. Try deleting in MongoDB
    const MockTest = await getMockTestModel();
    const MockQuestion = await getMockTestQuestionModel();

    const r = await MockQuestion.deleteOne({ id: Number(questionId), test_id: numericId });
    if (r.deletedCount > 0) {
      await MockTest.updateOne({ id: numericId }, { $inc: { question_count: -1 } });
    }

    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
}

export async function getSocialLinksAdmin(req, res, next) {
  try {
    const settingsRow = await ensureSettings();
    const links = settingsRow?.social_links || {};
    return res.json({
      success: true,
      socialLinks: {
        whatsapp: String(links.whatsapp || ''),
        instagram: String(links.instagram || ''),
        youtube: String(links.youtube || ''),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function updateSocialLinksAdmin(req, res, next) {
  try {
    await ensureSettings();
    const body = req.body || {};
    const updates = {};
    if (body.whatsapp !== undefined) updates['social_links.whatsapp'] = String(body.whatsapp || '').trim();
    if (body.instagram !== undefined) updates['social_links.instagram'] = String(body.instagram || '').trim();
    if (body.youtube !== undefined) updates['social_links.youtube'] = String(body.youtube || '').trim();

    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date();
      await Settings.updateOne({ id: 1 }, { $set: updates });
    }
    const row = await Settings.findOne({ id: 1 }).lean();
    const links = row?.social_links || {};
    return res.json({
      success: true,
      socialLinks: {
        whatsapp: String(links.whatsapp || ''),
        instagram: String(links.instagram || ''),
        youtube: String(links.youtube || ''),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function reorderContent(req, res, next) {
  try {
    const exam = String(req.body?.exam || 'agri').toLowerCase().trim();
    const type = String(req.body?.type || '').toLowerCase().trim();
    const items = Array.isArray(req.body?.items) ? req.body.items : [];

    if (!['materials', 'pyqs', 'tests', 'model_papers', 'model-papers'].includes(type)) {
      return res.status(400).json({ message: 'type must be materials, pyqs, tests, or model_papers' });
    }
    if (items.length === 0) {
      return res.status(400).json({ message: 'items array is required' });
    }

    if (exam === 'agri' || !['puc', 'kcet', 'neet'].includes(exam)) {
      if (type === 'materials') {
        const MatModel = await getMaterialModel();
        await MatModel.bulkWrite(
          items.map((it, idx) => ({
            updateOne: {
              filter: { id: Number(it.id) },
              update: { $set: { sort_order: Number(it.sortOrder ?? idx + 1) } },
            },
          }))
        );
      } else if (type === 'pyqs') {
        const PyqModel = await getPyqModel();
        await PyqModel.bulkWrite(
          items.map((it, idx) => ({
            updateOne: {
              filter: { id: Number(it.id) },
              update: { $set: { sort_order: Number(it.sortOrder ?? idx + 1) } },
            },
          }))
        );
      } else if (type === 'tests') {
        const MockTest = await getMockTestModel();
        await MockTest.bulkWrite(
          items.map((it, idx) => ({
            updateOne: {
              filter: { id: Number(it.id) },
              update: { $set: { sort_order: Number(it.sortOrder ?? idx + 1) } },
            },
          }))
        );
      }
      try {
        const { clearStudentCache } = await import('./student.mysql.controller.js');
        if (typeof clearStudentCache === 'function') clearStudentCache();
      } catch (_) {}
    } else {
      const { getPoolForExam } = await import('../config/examPgs.js');
      const { clearExamCache, ensureSortOrderColumns } = await import('./exam.controller.js');
      const pool = getPoolForExam(exam);
      if (!pool) return res.status(400).json({ message: 'Invalid exam pool' });
      await ensureSortOrderColumns(pool);
      const table =
        type === 'materials'
          ? 'materials'
          : type === 'pyqs'
            ? 'pyqs'
            : type === 'model_papers' || type === 'model-papers'
              ? 'model_papers'
              : 'mock_tests';
      await Promise.all(
        items.map((it, idx) =>
          pool.query(`UPDATE ${table} SET sort_order = $1 WHERE id = $2 AND exam = $3`, [
            Number(it.sortOrder ?? idx + 1),
            Number(it.id),
            exam,
          ])
        )
      );
      clearExamCache();
    }

    return res.json({ ok: true, message: 'Order updated' });
  } catch (err) {
    return next(err);
  }
}

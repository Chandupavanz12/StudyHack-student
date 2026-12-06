import cors from 'cors';
import express from 'express';
import fs from 'fs';
import mongoose from 'mongoose';
import morgan from 'morgan';
import path from 'path';
import zlib from 'node:zlib';

import { razorpayWebhook } from './controllers/student.mysql.controller.js';
import { errorHandler } from './middleware/errorHandler.js';
import { adminRouter } from './routes/admin.routes.js';
import { authRouter } from './routes/auth.routes.js';
import { counselingRouter } from './routes/counseling.routes.js';
import { doubtRouter } from './routes/doubt.routes.js';
import { studentRouter } from './routes/student.routes.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Lightweight gzip compression for JSON/text responses > 1KB (cuts mobile bandwidth by ~75%)
  app.use((req, res, next) => {
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (!acceptEnc.includes('gzip') || req.path.includes('/file') || req.path.includes('/stream')) {
      return next();
    }
    const origJson = res.json.bind(res);
    res.json = (body) => {
      try {
        const raw = JSON.stringify(body);
        if (raw && raw.length > 1024 && !res.headersSent) {
          const gz = zlib.gzipSync(raw);
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Length', gz.length);
          return res.send(gz);
        }
      } catch (_) {}
      return origJson(body);
    };
    return next();
  });

  const uploadRoot = path.resolve(process.env.UPLOAD_ROOT || process.cwd());
  const publicUploadsDir = path.join(uploadRoot, 'uploads');


  app.post('/api/webhooks/razorpay', express.raw({ type: '*/*' }), razorpayWebhook);
  app.use(express.urlencoded({ extended: true }));

  // Public Privacy Policy HTML page for Play Store listing
  app.get('/privacy-policy', (req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>StudyHack - Privacy Policy</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 780px; margin: 40px auto; padding: 0 20px; line-height: 1.65; color: #1e293b; background: #f8fafc; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 28px; box-shadow: 0 4px 16px rgba(15,23,42,0.05); }
    h1 { color: #064e3b; margin-top: 0; }
    h2 { color: #0f172a; font-size: 1.1rem; margin-top: 22px; }
    .meta { color: #64748b; font-size: 0.9rem; margin-bottom: 18px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>StudyHack Privacy Policy</h1>
    <p class="meta">Effective Date: December 2026</p>
    <p>This Privacy Policy explains how StudyHack collects, uses, and protects your information across our Android, iOS, and web applications.</p>
    <h2>1. Information We Collect</h2>
    <p>We collect your full name, email address, selected exam track (PUC, KCET, NEET, or Agri Practical), test attempts/scores, study progress, and support messages.</p>
    <h2>2. Camera &amp; Live Proctoring</h2>
    <p>Live Proctored Tests require front-camera access to maintain test integrity. Live camera frames are streamed only during the active test session for real-time invigilation and are not permanently stored in our database.</p>
    <h2>3. Screen Protection &amp; Test Integrity</h2>
    <p>Screenshot/screen-recording capture is restricted on protected study and exam screens, and tab-switching activity may be monitored during active tests.</p>
    <h2>4. Payments</h2>
    <p>Subscription payments and coupon redemptions are processed securely via Razorpay. We do not store card numbers, UPI PINs, or banking credentials.</p>
    <h2>5. Push Notifications</h2>
    <p>With your permission, we send notifications for test schedules, results, and study updates. You can disable notifications anytime in device settings.</p>
    <h2>6. Contact &amp; Deletion Requests</h2>
    <p>To request account or data deletion, use the Feedback section inside the StudyHack app.</p>
  </div>
</body>
</html>`);
  });

  // Public image endpoint for mock test question images (avoids sending base64 in startTest)
  // Placed BEFORE cors() middleware to ensure simple image loading without CORS credential conflicts
  app.get('/api/mock-question-image/:questionId', async (req, res) => {
    try {
      const qId = Number(req.params.questionId);
      if (isNaN(qId)) return res.status(400).send('Invalid question id');

      const { getMockTestQuestionModel, connectMockTestDb } = await import('./config/mockTestDb.js');
      await connectMockTestDb();
      const MockQuestion = await getMockTestQuestionModel();
      const q = await MockQuestion.findOne({ id: qId }).lean();

      if (!q || !q.image_url) {
        console.warn(`[image-proxy] Image not found for Q#${qId}`);
        return res.status(404).send('Image not found');
      }

      const imgData = q.image_url;

      // Explicitly allow any origin to read the image (simple CORS for images)
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      // DO NOT set Access-Control-Allow-Credentials to true when Origin is *

      if (imgData.startsWith('data:')) {
        const [header, base64] = imgData.split(',');
        const mimeType = header.match(/data:([^;]+)/)?.[1] || 'image/jpeg';
        const buffer = Buffer.from(base64, 'base64');
        res.setHeader('Content-Type', mimeType);
        res.setHeader('Content-Length', buffer.length); // explicitly set size
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.end(buffer);
      }

      // It's a URL path – redirect
      return res.redirect(imgData);
    } catch (err) {
      console.error('[image-proxy] Error:', err);
      res.status(500).send('Error serving image');
    }
  });
  // (moved cors here, after the proxy)
  // Allow all origins for mobile app, webviews, Razorpay callbacks, and dev servers
  app.use(
    cors({
      origin: true,
      credentials: true,
    })
  );

  const handleRazorpayRedirect = async (req, res, next) => {
    const { verifyPaymentRedirect } = await import('./controllers/student.mysql.controller.js');
    return verifyPaymentRedirect(req, res, next);
  };

  app.all('/api/webhooks/razorpay-redirect', handleRazorpayRedirect);
  app.all('/api/student/premium/redirect', handleRazorpayRedirect);
  app.all('/api/student/premium/callback', handleRazorpayRedirect);

  app.use(express.json({ limit: '100mb' }));
  app.use(morgan('dev'));

  // (Removed image route from here)

  app.use((req, res, next) => {
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ message: 'Database unavailable. Please try again.' });
    }
    return next();
  });

  // In-memory cache for high-concurrency image serving (1000+ students)
  const imageCache = new Map();
  app.use('/uploads', (req, res, next) => {
    if (req.method !== 'GET') return next();

    try {
      const cleanPath = decodeURIComponent(req.path);
      if (cleanPath.includes('..')) return next();

      const filePath = path.join(publicUploadsDir, cleanPath);

      if (imageCache.has(filePath)) {
        res.type(path.extname(filePath)); // Natively set correct MIME
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        return res.end(imageCache.get(filePath)); // Safest binary send
      }

      fs.readFile(filePath, (err, data) => {
        if (err) return next();
        if (imageCache.size < 5000) {
          imageCache.set(filePath, data);
        }
        res.type(path.extname(filePath));
        res.set('Cache-Control', 'public, max-age=31536000, immutable');
        res.end(data);
      });
    } catch {
      next();
    }
  });

  app.use('/uploads', express.static(publicUploadsDir, { maxAge: '365d', immutable: true }));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, db: mongoose.connection.readyState === 1 ? 'up' : 'down' });
  });

  // Lightweight ping – warms up Express, MongoDB, and Neon Postgres pools so
  // subsequent login/data requests after inactivity complete sub-second.
  let lastWarmupAt = 0;
  app.get('/api/ping', (req, res) => {
    const now = Date.now();
    if (now - lastWarmupAt > 20000) {
      lastWarmupAt = now;
      Promise.resolve().then(async () => {
        try {
          if (mongoose.connection.readyState === 1 && mongoose.connection.db) {
            await mongoose.connection.db.admin().ping();
          }
        } catch (_) {}
        try {
          const { getPucPool, getKcetNeetPool } = await import('./config/examPgs.js');
          await Promise.allSettled([
            getPucPool()?.query('SELECT 1'),
            getKcetNeetPool()?.query('SELECT 1'),
          ]);
        } catch (_) {}
      }).catch(() => {});
    }
    res.json({ pong: true, version: '2.0.0-verified', ts: now });
  });

  app.get('/api/public/gridfs/:id', async (req, res, next) => {
    try {
      const gridId = String(req.params.id || '').trim();
      const filesDb = (await import('./config/db.js')).getFilesDb();
      if (!filesDb) return res.status(503).send('Database unavailable');
      const objId = new mongoose.Types.ObjectId(gridId);

      const cacheDir = path.join(process.cwd(), 'uploads', 'gridfs_cache');
      if (!fs.existsSync(cacheDir)) fs.mkdirSync(cacheDir, { recursive: true });
      const cachePath = path.join(cacheDir, `${gridId}.pdf`);
      const tmpPath = `${cachePath}.tmp`;

      if (fs.existsSync(cachePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        return res.sendFile(cachePath, {
          headers: { 'Content-Disposition': 'inline', 'Content-Type': 'application/pdf' }
        });
      }

      let bucket = new mongoose.mongo.GridFSBucket(filesDb, { bucketName: 'uploads' });
      let files = await bucket.find({ _id: objId }).toArray();

      if ((!files || files.length === 0) && filesDb !== mongoose.connection.db) {
        const fallbackBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'uploads' });
        const fallbackFiles = await fallbackBucket.find({ _id: objId }).toArray();
        if (fallbackFiles && fallbackFiles.length > 0) {
          bucket = fallbackBucket;
          files = fallbackFiles;
        }
      }

      if (!files || files.length === 0) return res.status(404).send('File not found');

      res.setHeader('Content-Type', files[0].contentType || 'application/pdf');
      res.setHeader('Content-Length', files[0].length);
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

      const readStream = bucket.openDownloadStream(objId);
      readStream.on('error', (e) => {
        console.error('Public GridFS read error:', e);
        if (!res.headersSent) res.status(500).send('Error streaming from database');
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
        } catch (_) { }
      });
    } catch (err) {
      if (err.name === 'BSONError' || String(err.message).includes('hex')) {
        return res.status(404).send('Invalid file id');
      }
      next(err);
    }
  });

  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/student', studentRouter);
  app.use('/api/counseling', counselingRouter);
  app.use('/api/doubts', doubtRouter);

  app.use(errorHandler);

  return app;
}

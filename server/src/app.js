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

  app.get('/privacy-policy', (_req, res) => {
    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>StudyHack — Privacy Policy</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 820px; margin: 0 auto; padding: 28px 18px 48px; color: #0f172a; background: #f8fafc; line-height: 1.6; }
    .hero { background: #0f172a; color: #fff; padding: 24px; border-radius: 16px; margin-bottom: 20px; }
    .hero h1 { margin: 0 0 6px; font-size: 24px; }
    .hero p { margin: 0; color: #cbd5e1; font-size: 14px; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 14px; padding: 18px 20px; margin-bottom: 14px; }
    .card h2 { margin: 0 0 8px; font-size: 16px; color: #1e293b; }
    .card p { margin: 0; font-size: 14px; color: #475569; }
  </style>
</head>
<body>
  <div class="hero">
    <h1>StudyHack — Privacy Policy</h1>
    <p>Effective Date: December 2026 &nbsp;|&nbsp; Applies to StudyHack Mobile &amp; Web Apps</p>
  </div>
  <div class="card"><h2>1. Information We Collect</h2><p>When you register or use StudyHack, we collect your full name, email address, selected exam track (PUC, KCET, NEET, or Agri Practical), test scores, study progress, and support/feedback messages.</p></div>
  <div class="card"><h2>2. Camera &amp; Live Proctoring</h2><p>Certain assessments marked as Live Proctored Tests require front-camera access to maintain exam integrity. Live video frames are transmitted only while the test is active for real-time invigilation by authorized administrators and are NOT permanently recorded or stored in our database.</p></div>
  <div class="card"><h2>3. Screen Protection &amp; Test Integrity</h2><p>To protect copyrighted study materials, question papers (PYQs), and mock test integrity, screenshot/screen-recording capture is restricted on protected study and exam screens, and tab-switching activity may be monitored during active tests.</p></div>
  <div class="card"><h2>4. Payments &amp; Subscriptions</h2><p>Subscription purchases and coupon redemptions are processed securely through Razorpay. StudyHack does not collect or store your credit/debit card numbers, UPI PINs, or net-banking credentials.</p></div>
  <div class="card"><h2>5. Push Notifications</h2><p>With your permission, we send push notifications for scheduled live tests, KEA counselling updates, new study materials, announcements, and account updates. You can manage notification permissions anytime in your device settings.</p></div>
  <div class="card"><h2>6. Data Security &amp; Account Deletion</h2><p>We use encrypted HTTPS communication and token-based authentication to safeguard your data. You may request account or data deletion anytime via the Feedback section in the app or by emailing <a href="mailto:studyhacksupport@gmail.com">studyhacksupport@gmail.com</a> (or visiting our <a href="/account-deletion">Account Deletion</a> page).</p></div>
  <div class="card"><h2>7. Contact Us</h2><p>If you have questions about this Privacy Policy, please reach out via the Feedback / Doubts section inside the StudyHack app.</p></div>
</body>
</html>`);
  });

  app.get('/account-deletion', (_req, res) => {
    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>StudyHack — Request Account &amp; Data Deletion</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 720px; margin: 0 auto; padding: 28px 16px 48px; color: #0f172a; background: #f1f5f9; line-height: 1.6; }
    .hero { background: #0f172a; color: #fff; padding: 24px; border-radius: 18px; margin-bottom: 18px; }
    .hero h1 { margin: 0 0 6px; font-size: 22px; }
    .hero p { margin: 0; font-size: 13.5px; color: #cbd5e1; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 22px; margin-bottom: 16px; }
    label { display: block; font-size: 12px; font-weight: 700; text-transform: uppercase; color: #334155; margin-bottom: 6px; letter-spacing: 0.4px; }
    input, textarea { width: 100%; box-sizing: border-box; padding: 11px 13px; border: 1px solid #cbd5e1; border-radius: 10px; font-size: 14px; background: #f8fafc; color: #0f172a; margin-bottom: 14px; font-family: inherit; }
    button { width: 100%; padding: 13px; border: none; border-radius: 10px; background: #dc2626; color: #fff; font-size: 15px; font-weight: 700; cursor: pointer; }
    button:disabled { opacity: 0.6; cursor: not-allowed; }
    .msg { padding: 12px 14px; border-radius: 10px; font-size: 13.5px; font-weight: 600; margin-bottom: 14px; display: none; }
    .msg.ok { display: block; background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; }
    .msg.err { display: block; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; }
    ul { padding-left: 20px; margin: 8px 0 0; color: #475569; font-size: 13.5px; }
  </style>
</head>
<body>
  <div class="hero">
    <h1>StudyHack — Account &amp; Data Deletion Request</h1>
    <p>Submit a request below to permanently delete your StudyHack account and associated personal data.</p>
  </div>

  <div class="card">
    <div id="statusMsg" class="msg"></div>
    <form id="delForm">
      <label for="email">Registered Email Address *</label>
      <input id="email" type="email" required placeholder="Enter your registered StudyHack email" />

      <label for="name">Full Name (Optional)</label>
      <input id="name" type="text" placeholder="Enter your name" />

      <label for="reason">Reason for Deletion (Optional)</label>
      <textarea id="reason" rows="3" placeholder="Tell us why you want to delete your account..."></textarea>

      <button id="submitBtn" type="submit">Submit Account Deletion Request</button>
    </form>
  </div>

  <div class="card">
    <strong style="font-size:14px;">What happens after you submit:</strong>
    <ul>
      <li>Your request is queued for administrator verification and approval.</li>
      <li>Once approved, your profile (name, email), test results, study progress, payment/access records, and feedback messages are permanently deleted within 7 business days.</li>
    </ul>
  </div>

  <script>
    (function () {
      var params = new URLSearchParams(window.location.search);
      var prefillEmail = params.get('email');
      if (prefillEmail) document.getElementById('email').value = prefillEmail;

      var form = document.getElementById('delForm');
      var btn = document.getElementById('submitBtn');
      var msgEl = document.getElementById('statusMsg');

      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        msgEl.className = 'msg';
        msgEl.textContent = '';
        btn.disabled = true;
        btn.textContent = 'Submitting...';
        try {
          var res = await fetch('/api/auth/account-deletion-request', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: document.getElementById('email').value.trim(),
              name: document.getElementById('name').value.trim(),
              reason: document.getElementById('reason').value.trim(),
            }),
          });
          var data = await res.json().catch(function () { return {}; });
          if (!res.ok) {
            throw new Error(data.message || 'Failed to submit deletion request.');
          }
          msgEl.className = 'msg ok';
          msgEl.textContent = data.message || 'Your account deletion request has been submitted.';
          form.reset();
        } catch (err) {
          msgEl.className = 'msg err';
          msgEl.textContent = err.message || 'Something went wrong.';
        } finally {
          btn.disabled = false;
          btn.textContent = 'Submit Account Deletion Request';
        }
      });
    })();
  </script>
</body>
</html>`);
  });

  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/student', studentRouter);
  app.use('/api/counseling', counselingRouter);
  app.use('/api/doubts', doubtRouter);

  app.use(errorHandler);

  return app;
}

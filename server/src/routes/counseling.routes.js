import { Router } from 'express';
import { clearKeaNotificationsCache, deleteNotification, getDeadlines, getNotifications, readNotification, savePushToken } from '../controllers/counseling.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { processHtmlData, runScraper } from '../services/counseling/scraper.js';

export const counselingRouter = Router();

counselingRouter.get('/notifications', getNotifications);
counselingRouter.post('/notifications/:id/read', requireAuth, readNotification);
counselingRouter.delete('/notifications/:id', requireAuth, deleteNotification);
counselingRouter.get('/deadlines', getDeadlines);
counselingRouter.post('/push-token', requireAuth, savePushToken);
counselingRouter.post('/refresh', requireAuth, async (req, res, next) => {
  try {
    await runScraper();
    clearKeaNotificationsCache();
    return res.json({ ok: true, message: 'KEA ugcet2027 checked for updates.' });
  } catch (err) {
    return next(err);
  }
});
counselingRouter.post('/sync-html', requireAuth, async (req, res, next) => {
  try {
    const html = typeof req.body?.html === 'string' ? req.body.html : '';
    if (html.length < 500) {
      return res.status(400).json({ message: 'Valid KEA HTML required' });
    }
    const result = await processHtmlData(html);
    clearKeaNotificationsCache();
    return res.json({ ok: true, ...result });
  } catch (err) {
    return next(err);
  }
});

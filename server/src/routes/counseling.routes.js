import { Router } from 'express';
import { deleteNotification, getDeadlines, getNotifications, readNotification, savePushToken } from '../controllers/counseling.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { runScraper } from '../services/counseling/scraper.js';

export const counselingRouter = Router();

counselingRouter.get('/notifications', requireAuth, getNotifications);
counselingRouter.post('/notifications/:id/read', requireAuth, readNotification);
counselingRouter.delete('/notifications/:id', requireAuth, deleteNotification);
counselingRouter.get('/deadlines', requireAuth, getDeadlines);
counselingRouter.post('/push-token', requireAuth, savePushToken);
counselingRouter.post('/refresh', requireAuth, async (req, res, next) => {
  try {
    await runScraper();
    return res.json({ ok: true, message: 'KEA ugcet2027 checked for updates.' });
  } catch (err) {
    return next(err);
  }
});

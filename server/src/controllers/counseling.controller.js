import { CounsellingNotification, Deadline, ExpoPushToken } from '../models/counseling.js';
import { createCoalescedCache } from '../utils/cache.js';

const _keaCache = createCoalescedCache(100);
export function clearKeaNotificationsCache() {
    _keaCache.clear();
}

export async function getNotifications(req, res, next) {
    try {
        const { category, type } = req.query;
        let filter = { sourceUrl: { $not: /ugcet2026/i } };
        if (category) filter.category = category;
        if (type) filter.notificationType = type;

        const cacheKey = `kea:${category || 'all'}:${type || 'all'}`;
        const notifications = await _keaCache.getOrSet(cacheKey, 15000, async () => {
            let list = await CounsellingNotification.find(filter)
                .sort({ uploadDate: -1, created_at: -1 })
                .limit(200)
                .lean();

            if (list.length === 0 && !category && !type) {
                try {
                    const { runScraper } = await import('../services/counseling/scraper.js');
                    await runScraper();
                    list = await CounsellingNotification.find(filter)
                        .sort({ uploadDate: -1, created_at: -1 })
                        .limit(200)
                        .lean();
                } catch (_) { }
            }
            return list;
        });

        return res.json({ notifications });
    } catch (err) {
        return next(err);
    }
}

export async function readNotification(req, res, next) {
    try {
        const { id } = req.params;
        await CounsellingNotification.findByIdAndUpdate(id, { isRead: true });
        return res.json({ success: true });
    } catch (err) {
        return next(err);
    }
}

export async function deleteNotification(req, res, next) {
    try {
        const { id } = req.params;
        await CounsellingNotification.findByIdAndDelete(id);
        return res.json({ success: true });
    } catch (err) {
        return next(err);
    }
}

export async function getDeadlines(req, res, next) {
    try {
        const deadlines = await Deadline.find({ date: { $gte: new Date() } })
            .sort({ date: 1 })
            .lean();
        return res.json({ deadlines });
    } catch (err) {
        return next(err);
    }
}

export async function savePushToken(req, res, next) {
    try {
        const { token, deviceType } = req.body;
        const userId = req.user?.sub || req.user?.id;
        if (!userId) return res.status(401).json({ message: 'User not authenticated' });
        if (!token) return res.status(400).json({ message: 'Token is required' });

        await ExpoPushToken.findOneAndUpdate(
            { expoPushToken: token },
            { userId: String(userId), deviceType, created_at: new Date() },
            { upsert: true, new: true }
        );

        return res.json({ success: true });
    } catch (err) {
        return next(err);
    }
}

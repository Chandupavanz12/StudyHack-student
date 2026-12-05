import { CounsellingNotification, Deadline, ExpoPushToken } from '../models/counseling.js';

export async function getNotifications(req, res, next) {
    try {
        const { category, type } = req.query;
        let filter = { sourceUrl: { $not: /ugcet2026/i } };
        if (category) filter.category = category;
        if (type) filter.notificationType = type;

        let notifications = await CounsellingNotification.find(filter)
            .sort({ uploadDate: -1, created_at: -1 })
            .limit(200)
            .lean();

        if (notifications.length === 0 && !category && !type) {
            try {
                const { runScraper } = await import('../services/counseling/scraper.js');
                await runScraper();
                notifications = await CounsellingNotification.find(filter)
                    .sort({ uploadDate: -1, created_at: -1 })
                    .limit(200)
                    .lean();
            } catch (_) { }
        }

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
            { userId, deviceType, created_at: new Date() },
            { upsert: true, new: true }
        );

        return res.json({ success: true });
    } catch (err) {
        return next(err);
    }
}

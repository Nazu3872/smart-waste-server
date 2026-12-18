import { Router } from "express";
import { Types } from "mongoose";
import { ApiError, ok, paginated, parsePagination } from "../lib/http.js";
import { requireAuth } from "../middleware/auth.js";
import { NotificationModel } from "../models/Notification.js";

export const notificationsRouter = Router();
notificationsRouter.use(requireAuth);

// GET /api/notifications?unread=true&page=&limit=
notificationsRouter.get("/", async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query as Record<string, unknown>, 10, 50);
  const filter: Record<string, unknown> = { user: req.user!.id };
  if (String(req.query.unread || "") === "true") filter.isRead = false;

  const [items, total, unreadCount] = await Promise.all([
    NotificationModel.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    NotificationModel.countDocuments(filter),
    NotificationModel.countDocuments({ user: req.user!.id, isRead: false }),
  ]);

  res.json({ success: true, ...paginated(items, total, page, limit), unreadCount });
});

// PATCH /api/notifications/:id/read
notificationsRouter.patch("/:id/read", async (req, res) => {
  const { id } = req.params;
  if (!Types.ObjectId.isValid(id)) throw new ApiError(404, "Notification not found");
  const updated = await NotificationModel.findOneAndUpdate(
    { _id: id, user: req.user!.id },
    { $set: { isRead: true } },
    { new: true }
  ).lean();
  if (!updated) throw new ApiError(404, "Notification not found");
  ok(res, updated);
});

// POST /api/notifications/read-all
notificationsRouter.post("/read-all", async (req, res) => {
  await NotificationModel.updateMany({ user: req.user!.id, isRead: false }, { $set: { isRead: true } });
  ok(res, { message: "All notifications marked as read" });
});

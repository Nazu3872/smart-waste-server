import type { Types } from "mongoose";
import { NotificationModel } from "../models/Notification.js";
import { UserModel } from "../models/User.js";
import type { NotificationType } from "./constants.js";

/** Creates an in-app notification for a single user. Never throws (notifications must not break business flows). */
export async function notify(
  userId: string | Types.ObjectId,
  type: NotificationType,
  title: string,
  message: string,
  link?: string
) {
  try {
    await NotificationModel.create({ user: userId, type, title, message, link });
  } catch (err) {
    console.error("[notify] failed:", (err as Error).message);
  }
}

/** Notifies every active admin. */
export async function notifyAdmins(type: NotificationType, title: string, message: string, link?: string) {
  try {
    const admins = await UserModel.find({ role: "admin", isActive: { $ne: false } }, { _id: 1 }).lean();
    await Promise.all(admins.map((a) => notify(a._id, type, title, message, link)));
  } catch (err) {
    console.error("[notifyAdmins] failed:", (err as Error).message);
  }
}

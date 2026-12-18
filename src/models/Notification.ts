import { Schema, model, type InferSchemaType } from "mongoose";
import { NOTIFICATION_TYPES } from "../lib/constants.js";

const notificationSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    link: { type: String },
    isRead: { type: Boolean, default: false, index: true },
  },
  { collection: "notifications", timestamps: true }
);

notificationSchema.index({ user: 1, createdAt: -1 });

export type Notification = InferSchemaType<typeof notificationSchema>;
export const NotificationModel = model<Notification>("Notification", notificationSchema);

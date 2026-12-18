import { Schema, model, type InferSchemaType } from "mongoose";
import { PAYMENT_STATUSES, REQUEST_STATUSES } from "../lib/constants.js";

const recyclingSchema = new Schema(
  {
    recyclableWeight: { type: Number, min: 0 },
    nonRecyclableWeight: { type: Number, min: 0 },
    recyclingCenter: { type: Schema.Types.ObjectId, ref: "RecyclingCenter" },
    recyclingCenterName: { type: String },
    notes: { type: String, default: "" },
    status: { type: String, enum: ["PENDING", "PROCESSED"], default: "PENDING" },
    processedAt: { type: Date },
    processedBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { _id: false }
);

const requestItemSchema = new Schema({
  category: { type: Schema.Types.ObjectId, ref: "Category", required: true },
  categoryName: { type: String, required: true },
  image: { type: String },
  estimatedWeight: { type: Number, required: true, min: 0.01 },
  unitPrice: { type: Number, required: true, min: 0 }, // snapshot of pricePerKg at submit time
  description: { type: String, default: "" },
  wasteImage: { type: String },
  wasteImagePublicId: { type: String },
  actualWeight: { type: Number, min: 0 },
  recycling: { type: recyclingSchema, default: () => ({ status: "PENDING", notes: "" }) },
});

const statusHistorySchema = new Schema(
  {
    status: { type: String, enum: REQUEST_STATUSES, required: true },
    at: { type: Date, default: Date.now },
    by: { type: Schema.Types.ObjectId, ref: "User" },
    note: { type: String },
  },
  { _id: false }
);

const collectionRequestSchema = new Schema(
  {
    requestNumber: { type: String, required: true, unique: true, index: true },
    customer: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    items: {
      type: [requestItemSchema],
      validate: [(v: unknown[]) => Array.isArray(v) && v.length > 0, "At least one waste category is required"],
    },
    pickup: {
      address: { type: String, required: true },
      area: { type: Schema.Types.ObjectId, ref: "ServiceArea", required: true },
      areaName: { type: String, required: true },
      city: { type: String, required: true },
      preferredDate: { type: Date, required: true },
      preferredTimeSlot: { type: String, required: true },
      instructions: { type: String, default: "" },
    },
    status: { type: String, enum: REQUEST_STATUSES, default: "REQUESTED", index: true },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: "UNPAID", index: true },
    estimatedFee: { type: Number, required: true, min: 0 },
    finalFee: { type: Number, min: 0 },
    assignedOperator: { type: Schema.Types.ObjectId, ref: "User", index: true },
    schedule: {
      date: { type: Date },
      timeSlot: { type: String },
      confirmedAt: { type: Date },
    },
    rejectionReason: { type: String },
    cancellation: {
      by: { type: String, enum: ["customer", "admin"] },
      reason: { type: String },
      at: { type: Date },
    },
    collection: {
      date: { type: Date },
      notes: { type: String },
      proofImage: { type: String },
      proofImagePublicId: { type: String },
      collectedAt: { type: Date },
      collectedBy: { type: Schema.Types.ObjectId, ref: "User" },
    },
    statusHistory: { type: [statusHistorySchema], default: [] },
  },
  { collection: "collectionrequests", timestamps: true }
);

collectionRequestSchema.index({ customer: 1, createdAt: -1 });
collectionRequestSchema.index({ assignedOperator: 1, status: 1 });
collectionRequestSchema.index({ createdAt: -1 });

export type CollectionRequest = InferSchemaType<typeof collectionRequestSchema>;
export const CollectionRequestModel = model<CollectionRequest>("CollectionRequest", collectionRequestSchema);

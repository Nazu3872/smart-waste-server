import { Schema, model, type InferSchemaType } from "mongoose";

const paymentSchema = new Schema(
  {
    request: { type: Schema.Types.ObjectId, ref: "CollectionRequest", required: true, index: true },
    requestNumber: { type: String, required: true },
    customer: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: "BDT" },
    gateway: { type: String, enum: ["stripe"], default: "stripe" },
    transactionId: { type: String, required: true, unique: true },
    gatewayTransactionId: { type: String },
    gatewayValidationId: { type: String },
    sessionKey: { type: String },
    method: { type: String },
    status: { type: String, enum: ["PENDING", "PAID", "FAILED", "CANCELLED"], default: "PENDING", index: true },
    paidAt: { type: Date },
    failureReason: { type: String },
    gatewayResponse: { type: Schema.Types.Mixed },
  },
  { collection: "payments", timestamps: true }
);

// A collection request can only ever have ONE successful payment.
paymentSchema.index({ request: 1 }, { unique: true, partialFilterExpression: { status: "PAID" } });
paymentSchema.index({ customer: 1, createdAt: -1 });

export type Payment = InferSchemaType<typeof paymentSchema>;
export const PaymentModel = model<Payment>("Payment", paymentSchema);

import { Schema, model, type InferSchemaType } from "mongoose";

const recyclingCenterSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    city: { type: String, default: "", trim: true, maxlength: 100 },
    description: { type: String, default: "", trim: true, maxlength: 500 },
    isActive: { type: Boolean, default: true, index: true },
  },
  { collection: "recyclingcenters", timestamps: true }
);

export type RecyclingCenter = InferSchemaType<typeof recyclingCenterSchema>;
export const RecyclingCenterModel = model<RecyclingCenter>("RecyclingCenter", recyclingCenterSchema);

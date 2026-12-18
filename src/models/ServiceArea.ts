import { Schema, model, type InferSchemaType } from "mongoose";

const serviceAreaSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    city: { type: String, required: true, trim: true, maxlength: 100 },
    description: { type: String, default: "", trim: true, maxlength: 500 },
    isActive: { type: Boolean, default: true, index: true },
  },
  { collection: "serviceareas", timestamps: true }
);

export type ServiceArea = InferSchemaType<typeof serviceAreaSchema>;
export const ServiceAreaModel = model<ServiceArea>("ServiceArea", serviceAreaSchema);

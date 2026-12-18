import { Schema, model, type InferSchemaType } from "mongoose";

const categorySchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, required: true, trim: true, maxlength: 1000 },
    image: { type: String, required: true, trim: true },
    imagePublicId: { type: String },
    pricePerKg: { type: Number, required: true, min: 0 },
    acceptedExamples: { type: [String], default: [] },
    isActive: { type: Boolean, default: true, index: true },
  },
  { collection: "categories", timestamps: true }
);

export type Category = InferSchemaType<typeof categorySchema>;
export const CategoryModel = model<Category>("Category", categorySchema);

import { Schema, model, Document } from 'mongoose';

/** A way of looking at the data in Explore. It holds which devices and times to show, never any readings. */
export interface ISavedView extends Document {
  orgId: Schema.Types.ObjectId;
  ownerId: Schema.Types.ObjectId;
  name: string;
  /** False: only the owner sees it. True: everyone in the workspace can open it; only the owner can change it. */
  shared: boolean;
  state: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const SavedViewSchema = new Schema<ISavedView>({
  orgId: { type: Schema.Types.ObjectId, required: true, ref: 'Organization' },
  ownerId: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
  name: { type: String, required: true, maxlength: 80 },
  shared: { type: Boolean, default: false },
  state: { type: Schema.Types.Mixed, required: true },
}, { timestamps: true, minimize: false });

SavedViewSchema.index({ orgId: 1, ownerId: 1 });
SavedViewSchema.index({ orgId: 1, shared: 1 });

export const SavedView = model<ISavedView>('SavedView', SavedViewSchema);

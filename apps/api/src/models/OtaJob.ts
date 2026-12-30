import mongoose, { Schema, Document } from 'mongoose';

/** A rollout. Its progress is never stored: it is counted from the version each device reports. */
export interface IOtaJob extends Document {
  orgId: mongoose.Types.ObjectId;
  name: string;
  firmwareId: mongoose.Types.ObjectId;
  firmwareVersion: string;
  category?: string;
  /** Empty = every device of the category. */
  deviceIds: mongoose.Types.ObjectId[];
  stoppedAt?: Date;
  startedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const OtaJobSchema = new Schema<IOtaJob>({
  orgId:           { type: Schema.Types.ObjectId, required: true, ref: 'Organization', index: true },
  name:            { type: String, required: true },
  firmwareId:      { type: Schema.Types.ObjectId, required: true, ref: 'Firmware' },
  firmwareVersion: { type: String, required: true },
  category:        { type: String },
  deviceIds:       [{ type: Schema.Types.ObjectId, ref: 'Device' }],
  stoppedAt:       { type: Date },
  startedAt:       { type: Date, default: Date.now },
}, { timestamps: true });

export const OtaJob = mongoose.model<IOtaJob>('OtaJob', OtaJobSchema);

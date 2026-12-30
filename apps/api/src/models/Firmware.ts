import mongoose, { Schema, Document } from 'mongoose';

export interface IFirmware extends Document {
  orgId: mongoose.Types.ObjectId;
  name: string;
  version: string;
  category: string;
  size: string;
  status: 'active' | 'deprecated' | 'archived' | 'ready';
  changelog?: string;
  /** Devices this version is offered to. Empty = every device of the category. */
  deviceIds: mongoose.Types.ObjectId[];
  fileUrl?: string;
  checksum?: string;
  sha256?: string;
  uploadedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const FirmwareSchema = new Schema<IFirmware>({
  orgId:      { type: Schema.Types.ObjectId, required: true, ref: 'Organization' },
  name:       { type: String, required: true },
  version:    { type: String, required: true },
  category:   { type: String, required: true, default: 'custom' },
  size:       { type: String, default: '0 KB' },
  status:     { type: String, enum: ['active', 'deprecated', 'archived', 'ready'], default: 'ready' },
  changelog:  { type: String },
  deviceIds:  [{ type: Schema.Types.ObjectId, ref: 'Device' }],
  fileUrl:    { type: String },
  checksum:   { type: String },
  sha256:     { type: String },
  uploadedAt: { type: Date, default: Date.now },
}, { timestamps: true });

export const Firmware = mongoose.model<IFirmware>('Firmware', FirmwareSchema);

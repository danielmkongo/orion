import { Schema, model } from 'mongoose';

/**
 * A stretch of fast samples: up to 4096 values per parameter at one steady speed, kept as 32-bit floats.
 * `e` holds the average, lowest and highest of 64 slices, so a zoomed-out graph never reads the samples.
 * Never deleted by the platform on its own, like every other reading.
 */
export interface WaveField { b: Buffer; e: Buffer; min: number; max: number; sum: number; sq: number; c: number; last: number | null }

const WaveSchema = new Schema({
  deviceId: { type: Schema.Types.ObjectId, required: true },
  orgId: { type: Schema.Types.ObjectId, required: true, index: true },
  /** First sample and end, in the device's stored time, milliseconds with a fraction. */
  t0: { type: Number, required: true },
  t1: { type: Number, required: true },
  /** Length in milliseconds and samples per second. */
  dur: { type: Number, required: true },
  rate: { type: Number, required: true },
  n: { type: Number, required: true },
  /** Parameter names joined, so a block sent twice is recognised. */
  k: { type: String, required: true },
  fields: { type: Schema.Types.Mixed, required: true },
}, { versionKey: false });

WaveSchema.index({ deviceId: 1, t0: 1, k: 1 }, { unique: true });

export const Wave = model('Wave', WaveSchema);

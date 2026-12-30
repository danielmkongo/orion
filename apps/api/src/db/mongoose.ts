import mongoose from 'mongoose';
import { config } from '../config/index.js';

export async function connectMongoDB(): Promise<void> {
  await mongoose.connect(config.mongoUri, {
    serverSelectionTimeoutMS: 5000,
  });
  console.log('[db] MongoDB connected');
  await keepReadings().catch(err => console.error('[db] could not switch off the old automatic deletion of readings:', err.message));
}

/** Until December 2026 a database index deleted every reading after 90 days. Databases made before then still carry it. */
export async function keepReadings(): Promise<void> {
  const readings = mongoose.connection.collection('telemetries');
  const indexes = await readings.indexes().catch(() => []); // a new database has no readings yet
  for (const i of indexes) {
    if (i.expireAfterSeconds == null || !i.name) continue;
    await readings.dropIndex(i.name);
    console.log('[db] readings are no longer deleted after a time');
  }
}

export async function disconnectMongoDB(): Promise<void> {
  await mongoose.disconnect();
}

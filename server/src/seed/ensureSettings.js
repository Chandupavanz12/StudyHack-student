import { Plan, Settings } from '../models/index.js';

export async function ensureSettings() {
  await Settings.updateOne({ id: 1 }, { $setOnInsert: { id: 1 } }, { upsert: true });

  // Clean up any legacy Plan docs inserted without a numeric id (prevents id_1 dup key: { id: null })
  await Plan.deleteMany({ id: null }).catch(() => {});

  const row = await Settings.findOne({ id: 1 }).lean();
  return row;
}

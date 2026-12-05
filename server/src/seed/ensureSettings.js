import { Plan, Settings } from '../models/index.js';

export async function ensureSettings() {
  await Settings.updateOne({ id: 1 }, { $setOnInsert: { id: 1 } }, { upsert: true });

  // Clean up any legacy Plan docs inserted without a numeric id (prevents id_1 dup key: { id: null })
  await Plan.deleteMany({ id: null }).catch(() => {});

  const planCount = await Plan.countDocuments().catch(() => 0);
  if (planCount === 0) {
    const defaultPlans = [
      { code: 'combo', name: 'Combo Plan', price_paise: 99900, duration_days: 365, access_modules: ['all'], status: 'active' },
      { code: 'pyq', name: 'PYQ Access', price_paise: 49900, duration_days: 365, access_modules: ['pyqs'], status: 'active' },
      { code: 'materials', name: 'Study Materials', price_paise: 49900, duration_days: 365, access_modules: ['materials'], status: 'active' },
    ];
    for (const p of defaultPlans) {
      try {
        await new Plan(p).save();
      } catch (_) {}
    }
  }

  const row = await Settings.findOne({ id: 1 }).lean();
  return row;
}

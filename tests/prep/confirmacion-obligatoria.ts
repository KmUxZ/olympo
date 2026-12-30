// SOLO base TEMPORAL: la empresa de prueba le pide confirmación al cliente, como la que activa quien opera OLYMPO.
const { db } = await import('../../apps/server/src/db/db.ts');
await db.query(`INSERT INTO hermes_settings (company_id, confirmation_mode) SELECT company_id, 'obligatoria' FROM core_users WHERE email = 'admin@demo.olympo.test'
  ON CONFLICT (company_id) DO UPDATE SET confirmation_mode = 'obligatoria'`);
console.log('confirmación obligatoria activada');
await db.close();

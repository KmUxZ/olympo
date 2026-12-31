// SOLO base TEMPORAL: pedidos y chats inventados para probar la conexión con Claude y Codex. Llevan a propósito nombres,
// celulares, direcciones y palabras de clientes en todas las casillas donde podrían colarse.
const { db } = await import('../../apps/server/src/db/db.ts');
const { hashToken } = await import('../../apps/server/src/core/security.ts');
const demo = (await db.query(`SELECT id, company_id FROM core_users WHERE email = 'admin@demo.olympo.test'`)).rows[0];
const other = (await db.query(`INSERT INTO core_companies (name, timezone, products) VALUES ('Empresa Ajena', 'America/Bogota', '["argos","hermes","athena"]') RETURNING id`)).rows[0].id;

const order = async (company: string, code: string, o: Record<string, unknown>) => {
  const row = { customer_name: 'Marina Quintero', phone: '573004440911', address: 'Calle 45 # 12-30 apto 501', city: 'Cali', total: 90000, status: 'confirmado', ...o };
  const keys = Object.keys(row);
  return (await db.query(`INSERT INTO hermes_orders (company_id, code, confirmed_at, ${keys.join(', ')}) VALUES ($1, $2, now() - interval '3 hours', ${keys.map((_, i) => `$${i + 3}`).join(', ')}) RETURNING id`, [company, code, ...Object.values(row)])).rows[0].id;
};
const op = (await db.query(`INSERT INTO hermes_operators (company_id, name) VALUES ($1, 'Operador Uno') RETURNING id`, [demo.company_id])).rows[0].id;
await order(demo.company_id, 'H-900001', { guide_state: 'fallida', guide_error: 'La transportadora no llega a esa ciudad. (INTERRAPIDISIMO no tiene cobertura en la casa de Marina Quintero)' });
await order(demo.company_id, 'H-900002', { guide_state: 'incierta', guide_error: '' });
await order(demo.company_id, 'H-900003', { guide_state: 'fallida', guide_error: 'Falla rara con el celular 300 444 0911 de Marina' });
await order(demo.company_id, 'H-900004', { guide_state: 'creando' });
await order(demo.company_id, 'H-900005', { status: 'entregado', tracking_number: '240069693781', carrier: 'INTER RAPIDISIMO', city: '11001000/BOGOTÁ/CUNDINAMARCA', operator_id: op, store_name: 'Tienda Norte 3004440911' });
await order(demo.company_id, 'H-900006', { status: 'entregado', tracking_number: '240069693782', carrier: 'Interrapidísimo', city: 'Bogotá', operator_id: op });
await order(demo.company_id, 'H-900007', { status: 'devuelto', return_guide: '14167999001', tracking_number: '240069693783', carrier: 'ENVIA', city: 'Carrera 7 # 80-12 barrio Lagos' });
await order(demo.company_id, 'H-900008', { status: 'por_confirmar', city: 'Marina Quintero', attention: true, attention_reason: 'Posible duplicado: este teléfono ya tiene abierto el pedido H-900001 de Marina Quintero' });
await order(demo.company_id, 'H-900009', { status: 'despachado', tracking_number: '240069693784', carrier: 'TCC', attention: true, attention_reason: 'Dice Marina que la llamen al 3004440911' });
const late = await order(demo.company_id, 'H-900010', { status: 'novedad', tracking_number: '240069693785', carrier: 'TCC' });
await db.query(`INSERT INTO hermes_incidents (company_id, order_id, type, description, status) VALUES ($1, $2, 'direccion', 'Marina Quintero no vive en Calle 45', 'por_gestionar')`, [demo.company_id, late]);
await db.query(`INSERT INTO hermes_messages (company_id, order_id, phone, direction, body, created_at) VALUES ($1, $2, '573004440911', 'in', 'Soy Marina, llamen al 300 444 0911', now() + interval '1 second')`, [demo.company_id, late]);
await order(other, 'H-777777', { tracking_number: '240069690000', guide_state: 'fallida', guide_error: 'No se reconoce la ciudad «X»', attention: true, attention_reason: 'Cliente de riesgo: ajeno' });

const chat = async (company: string, line: string, reason: string, sale: boolean) => {
  const id = (await db.query(`INSERT INTO athena_conversations (company_id, line_id, phone, customer_name, is_live, status, attention, handoff_reason, order_code) VALUES ($1, $2, '573004440911', 'Marina Quintero', true, $3, $4, $5, $6) RETURNING id`,
    [company, line, reason ? 'humano' : 'bot', Boolean(reason), reason, sale ? 'FORM' : ''])).rows[0].id;
  await db.query(`INSERT INTO athena_messages (company_id, conversation_id, role, body, meta) VALUES ($1, $2, 'athena', 'Hola Marina, ¿te lo envío a Calle 45?', '{"cost": 0.25, "timing": {"total": 9000}}')`, [company, id]);
  if (sale) await db.query(`INSERT INTO athena_messages (company_id, conversation_id, role, body) VALUES ($1, $2, 'sistema', 'Athena registró la venta de Marina Quintero')`, [company, id]);
};
const line = async (company: string, name: string) => (await db.query(`INSERT INTO athena_lines (company_id, name, pancake_page_id) VALUES ($1, $2, $3) RETURNING id`, [company, name, `prueba_${name}`])).rows[0].id;
const l1 = await line(demo.company_id, 'Línea Moda'), l2 = await line(demo.company_id, 'Línea Hogar'), lx = await line(other, 'Línea Ajena');
await chat(demo.company_id, l1, '', true);
await chat(demo.company_id, l1, 'Reclamo de un cliente que ya compró: Marina dice que le llegó roto', false);
await chat(demo.company_id, l2, 'Marina Quintero quiere que la llamen al 3004440911', false);
await chat(demo.company_id, l2, 'El cliente mandó un audio: escúchalo y respóndele', true);
await chat(other, lx, 'Reclamo ajeno', true);

// Claves que no deben servir: una vencida y la de alguien que ya no es administrador.
const seller = (await db.query(`SELECT id FROM core_users WHERE email = 'vendedora1@demo.olympo.test'`)).rows[0].id;
for (const [token, by, ends] of [['olympo_mcp_vencida', demo.id, '-1 hour'], ['olympo_mcp_de_vendedora', seller, '30 days']]) {
  await db.query(`INSERT INTO core_mcp_keys (company_id, created_by, name, token_hash, hint, expires_at) VALUES ($1, $2, 'Prueba', $3, '…', now() + $4::interval)`, [demo.company_id, by, hashToken(token), ends]);
}
console.log('datos de la conexión MCP creados');
await db.close();

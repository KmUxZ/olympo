// Lista de pruebas. `api`: se arranca un servidor de prueba y la prueba le habla por HTTP.
// `directo`: la prueba usa el código del servidor sin arrancarlo, contra la base temporal.
export const SUITES = [
  // ── Núcleo y seguridad ──
  { name: 'seguridad', kind: 'api', file: 'sec.mjs', what: 'Acceso sin sesión, permisos, aislamiento entre empresas, CSRF, inyección, fuerza bruta', prep: [{ file: 'sec-setup.ts', args: ['{secreto}'] }], args: ['{credenciales}', '{secreto}'] },
  { name: 'seguridad-ip', kind: 'api', file: 'sec-ip.mjs', what: 'El límite por IP no se evade falsificando cabeceras (modo producción)', env: { NODE_ENV: 'production' }, args: [] },
  { name: 'plataforma', kind: 'api', file: 'platform.mjs', what: 'Panel de plataforma: empresas, planes, soporte', platform: true },
  { name: 'flujo', kind: 'api', file: 'flow.mjs', what: 'Recorrido de extremo a extremo de la API' },
  { name: 'ajustes', kind: 'api', file: 'settings.mjs', what: 'Ajustes de la empresa' },

  // ── Argos ──
  { name: 'turno', kind: 'api', file: 'shift.mjs', what: 'Un turno completo desde la extensión' },
  { name: 'consentimiento', kind: 'api', file: 'consent.mjs', what: 'Aviso de qué se registra' },
  { name: 'extension', kind: 'api', file: 'ext.mjs', what: 'Descarga de la extensión', env: { RENDER_EXTERNAL_URL: 'https://olympo-prueba.onrender.com' } },
  { name: 'modulos', kind: 'api', file: 'modules.mjs', what: 'Alarmas, reportes, agenda, mensajes, acompañamiento y calidad' },
  { name: 'sin-senal', kind: 'api', file: 'gap.mjs', what: 'Turnos que se quedan sin señal', prep: [{ file: 'gap-prep.ts' }] },
  { name: 'horarios', kind: 'api', file: 'roster.mjs', what: 'Horarios y asistencia' },
  { name: 'intensidad', kind: 'directo', file: 'intensidad.ts', what: 'Intensidad: segundos de teclado o ratón sobre el tiempo trabajado' },

  // ── Hermes ──
  { name: 'hermes', kind: 'api', file: 'hermes.mjs', what: 'Pedidos: confirmación, despacho, novedades, entrega' },
  { name: 'vendedora', kind: 'api', file: 'seller.mjs', what: 'Lo que puede hacer una vendedora con sus pedidos' },
  { name: 'validar', kind: 'api', file: 'validate.mjs', what: 'Validación de dirección, teléfono y duplicados al crear' },
  { name: 'importar', kind: 'api', file: 'import.mjs', what: 'Importación de pedidos en lote' },
  { name: 'importar-hoja', kind: 'directo', file: 'import-hoja.ts', what: 'Lectura de hojas de otras plataformas: títulos, comillas y saltos de línea' },
  { name: 'chats', kind: 'api', file: 'chats.mjs', what: 'Bandeja de conversaciones de Hermes' },
  { name: 'etapas-hoko', kind: 'api', file: 'etapas.mjs', what: 'Filtro de Chats por la etapa de la guía en Hoko' },
  { name: 'modo-confirmacion', kind: 'api', file: 'modo.mjs', what: 'Confirmación obligatoria, informativa o sin mensaje' },
  { name: 'operadores', kind: 'api', file: 'operators.mjs', what: 'Operadores logísticos y subida de guías' },
  { name: 'hoko', kind: 'api', file: 'hoko.mjs', what: 'Avisos de guía de Hoko' },
  { name: 'logigho', kind: 'api', file: 'logigho.mjs', what: 'Guías creadas por LogiGho: conectar, generar, consultar y anular', env: { LOGIGHO_TRACK_HOURS: '0.001' } },
  { name: 'guia-pdf', kind: 'api', file: 'pdf.mjs', what: 'Enlace al PDF de la guía y cuenta de Hoko' },
  { name: 'guia-foto', kind: 'api', file: 'guia-foto.mjs', what: 'La guía llega como foto en el chat; si no se puede, llega el enlace', env: { HOKO_PDF_TEST_ORIGIN: 'http://127.0.0.1:4191' } },
  { name: 'oficina', kind: 'api', file: 'office2.mjs', what: 'Bandeja de pedidos en oficina' },
  { name: 'descarga-hoko', kind: 'api', file: 'export.mjs', what: 'Archivo de carga masiva para Hoko' },
  { name: 'pancake', kind: 'api', file: 'pancake2.mjs', what: 'WhatsApp por Pancake: cola, plantillas, lectura de respuestas' },
  { name: 'sin-pancake', kind: 'api', file: 'nopancake.mjs', what: 'Comportamiento sin canal conectado' },
  { name: 'oficina-avisos', kind: 'directo', file: 'office.ts', what: 'Recordatorios de paquetes en oficina' },
  { name: 'sin-respuesta', kind: 'directo', file: 'silence.ts', what: 'Qué pasa cuando el cliente no responde' },
  { name: 'guias-pendientes', kind: 'directo', file: 'backfill.ts', what: 'Puesta al día y recuperación de guías' },
  { name: 'cortesias', kind: 'directo', file: 'courtesy.ts', what: 'Mensajes de cortesía que no se contestan' },
  { name: 'direcciones', kind: 'directo', file: 'address.ts', what: 'Validador de direcciones' },
  { name: 'direcciones-pegadas', kind: 'directo', file: 'addr-glue.ts', what: 'Direcciones con la vía pegada al número' },

  // ── Athena ──
  { name: 'athena', kind: 'api', file: 'athena.mjs', what: 'Conversaciones, catálogo y paso a una persona (sin IA)' },
  { name: 'athena-ia', kind: 'api', file: 'athena.mjs', what: 'Venta completa con una IA simulada', env: { ANTHROPIC_API_KEY: 'sk-ant-prueba-local', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200' }, args: ['{credenciales}', 'ia'] },
  { name: 'athena-formulario', kind: 'api', file: 'athena-form.mjs', what: 'Athena registra la venta en el formulario de Google', env: { ANTHROPIC_API_KEY: 'sk-ant-prueba-local', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200', ATHENA_FORM_RETRY_MS: '50' } },
  { name: 'athena-sombra', kind: 'api', file: 'athena-sombra.mjs', what: 'Modo sombra: lee Pancake y prepara respuestas sin enviar nada', env: { ANTHROPIC_API_KEY: 'sk-ant-prueba-local', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200', ATHENA_CHOOSING_WAIT_MS: '9000', ATHENA_CHOOSING_TEXT_WAIT_MS: '1500' } },
  { name: 'athena-vivo', kind: 'api', file: 'athena-vivo.mjs', what: 'Athena en vivo: responde por Pancake, envía fotos, registra la venta y se aparta si entra una persona', env: { ANTHROPIC_API_KEY: 'sk-ant-prueba-local', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200', ATHENA_FOLLOWUP_UNIT_MS: '1000' } },
  { name: 'athena-lineas', kind: 'api', file: 'athena-lineas.mjs', what: 'Athena con varias líneas: cada una con su página, productos y bienvenida, sin tocar a los clientes de Hermes', env: { ANTHROPIC_API_KEY: 'sk-ant-prueba-local', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200', ATHENA_STALE_SECONDS: '2', ATHENA_WEBHOOK_WAIT_MS: '300' } },
  { name: 'athena-meta', kind: 'api', file: 'athena-meta.mjs', what: 'Anuncios de Meta: Athena sabe de qué producto es cada anuncio, sugiere y crea borradores', env: { ANTHROPIC_API_KEY: 'sk-ant-prueba-local', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200', ATHENA_STALE_SECONDS: '2', ATHENA_WEBHOOK_WAIT_MS: '300' } },
  { name: 'athena-barrido', kind: 'api', file: 'athena-barrido.mjs', what: 'Athena · barrido por turnos: retoma los chats que quedaron esperando respuesta', env: { ANTHROPIC_API_KEY: 'sk-ant-prueba-local', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200', ATHENA_WEBHOOK_WAIT_MS: '300', ATHENA_SWEEP_MIN_WAIT_MS: '8000' } },
  { name: 'athena-aprendizajes', kind: 'api', file: 'athena-aprendizajes.mjs', what: 'Athena aprende del vendedor: propone lecciones y aplica solo las aprobadas', env: { ANTHROPIC_API_KEY: 'sk-ant-prueba-local', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4200', ATHENA_LEARN_QUIET_MS: '0' } },
  { name: 'athena-anuncios-previos', kind: 'api', file: 'athena-anuncios-previos.mjs', what: 'Athena: al conectar una línea lee los anuncios de los últimos 7 días' },
  { name: 'tope-diario', kind: 'directo', file: 'tope-diario.ts', what: 'Athena: el tope de chats por día cuenta desde la medianoche de Colombia' },
  { name: 'barrido-horas', kind: 'directo', file: 'barrido-horas.ts', what: 'Barrido por turnos: a qué hora le toca a cada línea' },
  { name: 'pedido-no-se-pasa', kind: 'directo', file: 'pedido-no-se-pasa.ts', what: 'Athena registra el pedido listo en vez de pasarlo a una persona' },
  { name: 'solo-gracias', kind: 'directo', file: 'solo-gracias.ts', what: 'Athena no repite la despedida cuando el cliente solo vuelve a agradecer' },
  { name: 'producto-vendido', kind: 'directo', file: 'producto-vendido.ts', what: 'La venta se registra con el producto que pidió el cliente, no con uno parecido' },
  { name: 'formulario-limpio', kind: 'directo', file: 'formulario-limpio.ts', what: 'Al formulario no van observaciones en la dirección ni prendas por confirmar en el pedido' },
  { name: 'meta-anuncios', kind: 'directo', file: 'meta-anuncios.ts', what: 'Anuncios de Meta: enlace corto, cruce con el anuncio y respuesta de la IA' },
  { name: 'catalogo', kind: 'api', file: 'products.mjs', what: 'Productos contratados por empresa', platform: true },
  { name: 'ciudades', kind: 'directo', file: 'ciudades.ts', what: 'Ciudad del cliente → opción exacta del Excel de ventas' },
  { name: 'formularios', kind: 'directo', file: 'gforms.ts', what: 'Formularios de Google y separación de direcciones' },

  // ── Zeus ──
  { name: 'zeus', kind: 'api', file: 'zeus.mjs', what: 'Clientes, segmentos, recompra y seguimientos', platform: true, prep: [{ file: 'zeus-prep.ts' }] },
];

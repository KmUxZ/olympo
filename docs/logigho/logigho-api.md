# LogiGho: guía de la API de pedidos

> Archivo generado por Logi Connect, el portal de LogiGho. Guárdalo en `docs/logigho/logigho-api.md` de tu proyecto, junto con `openapi.json` (el contrato exacto). Todo es producción real.

## Dos cosas que no debes confundir

- En `GET /v1/pedidos/{id}`, `estado` es el ciclo de vida de la solicitud (creado, anulado…), no el seguimiento de la transportadora. En la lista `GET /v1/pedidos`, `Estado` es el estado del pedido en la plataforma.
- Nunca registres datos personales de los destinatarios (nombre, teléfono, dirección, documento, correo). El `traceId` sí se puede registrar.

## Qué es Logi Connect

Para qué sirve y qué puedes lograr.

Logi Connect es el lugar donde conectas tu propia tienda o tu sistema (tu ERP, tu CRM, tu página web) con LogiGho, para que los envíos se creen solos, sin entrar a la plataforma a digitar cada pedido.

No necesitas saber programar. Tu IA (Claude Code, Codex, Gemini u otra) escribe la conexión por ti; tú solo respondes sus preguntas con palabras normales.

- Crear envíos desde tu sistema, con o sin contraentrega.
- Consultar el estado de cada pedido (creado, anulado…).
- Descargar la etiqueta para imprimirla.
- Anular un envío que todavía no salió.

## Cómo empezar

Tres pasos hasta tu primer envío.

1. Crea tu aplicación: ponle un nombre, elige tus tiendas y descarga tu kit (un archivo de llaves y uno de instrucciones).
2. Conecta tu IA. Abre tu IA en la carpeta de tu proyecto, pega el mensaje que copiaste y responde sus preguntas.
3. Crea tu primer pedido. Todo es real: la IA te pedirá tu «sí» antes de crearlo y te recomendará anularlo para comprobar que todo funciona.

> El archivo de llaves es como una contraseña: no lo compartas ni lo subas a GitHub.

Detalles técnicos:

- Credenciales de cliente (OAuth): variables LOGIGHO_CLIENT_ID, LOGIGHO_CLIENT_SECRET, LOGIGHO_API_KEY, LOGIGHO_TOKEN_URL y LOGIGHO_API_URL.
- La API es REST con JSON y se autentica con un token que se pide con esas credenciales.

## Contraentrega

Cobrar al destinatario cuando recibe el paquete.

La contraentrega es cobrar el pago cuando el destinatario recibe el paquete. En el pedido indicas si cobras o no y cuánto.

- Si cobras, el valor debe ser mayor que cero y en pesos enteros, sin decimales.
- Si no cobras, déjalo vacío o en cero.
- Lo que cobras puede ser distinto del valor declarado: el declarado es lo que vale el paquete para el seguro; el cobro es lo que paga quien lo recibe.
- No todas las transportadoras tienen los mismos límites: míralos en «Reglas por transportadora».

Detalles técnicos:

- Campos: aplicaRecaudo (booleano, obligatorio) y totalRecaudo (entero).
- aplicaRecaudo true exige totalRecaudo > 0; false exige totalRecaudo ausente o 0.

## Etiquetas

Descargar la etiqueta para pegarla en el paquete.

Cuando la guía queda creada, puedes descargar su etiqueta. A veces la transportadora tarda unos segundos en tenerla lista: te avisamos «Estamos preparando tu etiqueta» y vuelves a mirar en unos 15 segundos.

- La etiqueta viene en el formato que elegiste al crear el pedido.
- Si la guía no quedó creada, no hay etiqueta.
- Guarda el PDF: no cambia.

Detalles técnicos:

- GET /v1/guias/{numeroGuia}/etiqueta. Responde 202 con Retry-After mientras no esté lista.

## Anular un envío

Cuándo se puede y qué pasa con tu cupo.

Solo se puede anular si la transportadora todavía no recibió el paquete. Al anular, el valor de la guía vuelve a tu cupo. Anular dos veces no es un problema: la segunda también dice «anulado».

> Si la transportadora ya recibió el paquete, ya no se puede anular desde aquí: habla con la transportadora o con soporte.

Detalles técnicos:

- POST /v1/pedidos/{id}/anulacion. Si no se puede responde 409 PEDIDO_NO_ANULABLE con un campo «motivo».

## Errores explicados

Qué significa cada problema y qué hacer.

Cuando algo falla, LogiGho responde con un código. Aquí lo traducimos: qué pasó, qué hacer y si tu sistema puede volver a intentarlo solo.

| HTTP | Código | Qué pasó | Qué hacer | ¿Reintentar? |
|---|---|---|---|---|
| 400 | `VALIDACION` | Falta un dato del envío o alguno no tiene el formato o el largo que acepta la transportadora. | Revisa el campo que se marca, corrígelo y envía de nuevo. El mensaje dice el máximo permitido. | No, hasta corregir |
| 400 | `RECAUDO_INVALIDO` | El valor a cobrar al destinatario no es válido: es negativo, trae decimales, es exagerado, o no coincide con si cobras o no contraentrega. | Si cobras contraentrega, el valor debe ser mayor que cero y sin decimales. Si no cobras, déjalo vacío o en cero. | No, hasta corregir |
| 400 | `RECAUDO_DISTINTO_DECLARADO` | La transportadora exige que el valor a cobrar sea igual al valor asegurado. (Hoy está apagado; casi nunca lo verás.) | Pon el mismo valor en el recaudo y en el valor declarado. | No, hasta corregir |
| 400 | `CAMPO_NO_PERMITIDO` | Enviaste un dato que LogiGho no acepta o que LogiGho llena por ti (por ejemplo el seguro). | Quita ese dato del envío. | No, hasta corregir |
| 400 | `CONTRAENTREGA_NO_DISPONIBLE` | Esa transportadora no ofrece contraentrega. | Elige otra transportadora o envía sin contraentrega. | No |
| 401 | `NO_AUTENTICADO` | Tu llave de acceso expiró o no se envió. | Pide una llave de acceso nueva con tus credenciales. Si tu sistema ya lo hace solo, no tienes que hacer nada. | Sí, con una llave nueva |
| 403 | `CLIENTE_NO_REGISTRADO` | Tu cuenta aún no está habilitada para usar la conexión. | Escribe a LogiGho para que la activen. | No |
| 403 | `CLIENTE_BLOQUEADO` | Tu cuenta está bloqueada. | Habla con LogiGho. | No |
| 403 | `USUARIO_NO_REGISTRADO` | La persona en cuyo nombre se hizo la llamada no está habilitada para la conexión. | Escribe a LogiGho para que la habiliten. | No |
| 403 | `USUARIO_BLOQUEADO` | La persona en cuyo nombre se hizo la llamada fue dada de baja. | Habla con LogiGho. | No |
| 403 | `SCOPE_INSUFICIENTE` | Esta aplicación no tiene permiso para esta acción (por ejemplo, solo puede consultar y quiso crear). | Crea una aplicación con el permiso necesario, como «Operar todo». | No |
| 403 | `IP_NO_PERMITIDA` | La llamada salió de una dirección de internet que tu cuenta no tiene permitida. | Llama desde el servidor de siempre o pide a LogiGho que agregue la nueva dirección. | No |
| 403 | `ACTUA_COMO_REQUERIDO` | Falta indicar en nombre de qué persona se hace la llamada. | Es un ajuste de la conexión: avísale a LogiGho, reintentar no ayuda. | No |
| 403 | `ACTUA_COMO_NO_AUTORIZADO` | Esta conexión no puede actuar en nombre de otra persona. | Quita ese dato de la llamada o pide a LogiGho que lo habilite. | No |
| 403 | `TIENDA_NO_PERMITIDA` | Esa tienda no está asignada a tu aplicación. | Usa una de tus tiendas asignadas o pide a LogiGho que te asigne otra. | No |
| 403 | `TRANSPORTADORA_NO_PERMITIDA` | Tu cuenta no tiene habilitada esa transportadora. | Elige otra o pide a LogiGho que la habilite. | No |
| 403 | `PRODUCTO_NO_PERMITIDO` | Uno de los productos no está disponible para esa tienda. | Revisa los productos del pedido. | No |
| 403 | `CUPO_SUSPENDIDO` | Tu cupo para crear envíos está suspendido. | Mira «Cobros y cupo» y habla con LogiGho para reactivarlo. | No |
| 403 | `TIENDA_BLOQUEADA` | Esa tienda está bloqueada para crear envíos por la conexión. | Usa otra de tus tiendas o habla con LogiGho. | No |
| 404 | `PEDIDO_NO_ENCONTRADO` | No encontramos ese pedido (o no es de tu cuenta). | Revisa el número o identificador. | No |
| 404 | `GUIA_NO_ENCONTRADA` | No encontramos una guía con ese número. | Revisa el número de guía. | No |
| 409 | `SOLICITUD_EN_CURSO` | Ese mismo pedido se está procesando ahora mismo. | Espera unos segundos y consulta el pedido; no lo mandes de nuevo con otra clave. | Sí, consultando |
| 409 | `PEDIDO_NO_ANULABLE` | No se puede anular. El motivo viene aparte. | Según el motivo (mira la tabla de motivos). | No |
| 409 | `REFERENCIA_AMBIGUA` | Ese número de guía corresponde a más de un pedido tuyo (de transportadoras distintas) y no adivinamos cuál anular. | Anula usando el id del pedido (solicitudId) en vez del número de guía. | No |
| 409 | `GUIA_NO_DISPONIBLE` | Esa guía aún no tiene etiqueta porque no quedó creada. | Revisa el estado del pedido. | No |
| 413 | `VALIDACION` | El envío es demasiado grande (el código es el mismo de un dato inválido; lo distingue el número 413). | Manda menos información o divide en varios envíos. | No |
| 422 | `CIUDAD_SIN_COBERTURA` | La transportadora no llega a esa ciudad. | Cambia de transportadora o revisa la ciudad (código DANE de 8 dígitos). | No |
| 422 | `CUPO_INSUFICIENTE` | No te alcanza el cupo para este envío. | Mira tu cupo en «Cobros y cupo» y pide más cupo o recarga. | No, hasta tener cupo |
| 422 | `CUPO_TARIFA_NO_RESUELTA` | No pudimos calcular el costo de este envío (falta una tarifa o un trayecto para esa ruta). | Prueba otra transportadora o escríbenos desde Soporte técnico con el código del error que aparece en el mensaje (traceId). | No |
| 422 | `IDEMPOTENCY_CONFLICTO` | Usaste la misma clave de pedido con datos distintos. | Usa una clave nueva para un pedido nuevo; para repetir un intento, manda exactamente los mismos datos. | No |
| 422 | `TRANSPORTADORA_RECHAZO` | La transportadora no aceptó el envío (el mensaje trae un resumen del motivo). | Corrige lo que indica (datos, valores, dirección) o prueba otra transportadora. | No, hasta corregir |
| 422 | `PRODUCTOS_REQUERIDOS` | Esta tienda necesita indicar los productos del pedido. | Agrega los productos. | No |
| 422 | `PRODUCTOS_DE_VARIOS_PROVEEDORES` | Los productos son de proveedores distintos. | Separa el pedido por proveedor. | No |
| 422 | `ORIGEN_NO_CONFIGURADO` | La tienda no tiene dirección de origen configurada. | Pide a LogiGho que la configure o indica el origen en el pedido. | No |
| 422 | `ETIQUETA_FORMATO_NO_DISPONIBLE` | La etiqueta de esta guía existe en otro formato (sticker o mediana). | Pide el formato que se eligió al crear el pedido. | No |
| 429 | `LIMITE_DIARIO_ALCANZADO` | Llegaste al máximo de envíos de hoy. | Espera a mañana o pide a LogiGho subir el límite. | Sí, más tarde |
| 503 | `TRANSPORTADORA_NO_DISPONIBLE` | La transportadora no responde o está con fallas. | Intenta de nuevo en unos minutos. Tu pedido no se duplica. | Sí |
| 503 | `CUPO_NO_DISPONIBLE` | No pudimos calcular tu cupo en este momento. | Intenta de nuevo en un momento. | Sí |
| 500 | `CAMPOS_NO_CONFIGURADOS` | La consulta de pedidos no está bien configurada de nuestro lado. | No es tu culpa: escríbenos desde Soporte técnico. | No |
| 500 | `ERROR_INTERNO` | Algo falló de nuestro lado. | Intenta de nuevo con la misma clave de pedido; si sigue, escríbenos con el código del error que aparece en el mensaje (traceId). | Sí, con la misma clave |
| 503 | `CONSULTA_DEMORADA` | La búsqueda fue muy grande y se demoró demasiado. | Acota la búsqueda: menos días o más filtros. | Sí, con una búsqueda más pequeña |

### Cuando no se puede anular

El 409 `PEDIDO_NO_ANULABLE` trae un campo `motivo`:

| Motivo | Qué pasó | Qué hacer |
|---|---|---|
| `NoCreada` | El pedido nunca llegó a tener guía (falló o fue rechazado). | No hay nada que anular. |
| `EnProceso` | La guía todavía se está creando. | Espera a que termine y vuelve a intentar. |
| `EstadoNoAnulable` | La transportadora ya recibió o movió el paquete (o no pudimos saber su estado). | Ya no se puede anular desde aquí; habla con la transportadora o con soporte. |
| `AnuladaEnTransportadoraSinConfirmarEnLogiGho` | La transportadora sí anuló la guía, pero el pedido cambió en LogiGho al mismo tiempo; lo revisamos a mano. | No lo intentes de nuevo: escríbenos desde Soporte técnico. |
| `TransportadoraNoAnulo` | La transportadora no aceptó la anulación. | Intenta más tarde o pide ayuda a soporte. |

### Estados de un pedido

| Estado | Qué significa |
|---|---|
| `RECIBIDA` | Recibimos tu pedido y lo estamos preparando. |
| `CREANDO` | Estamos pidiéndole la guía a la transportadora. |
| `CREADA` | Listo: la guía ya existe y puedes descargar la etiqueta. |
| `FALLIDA` | No se pudo crear. Aquí está el motivo; no se cobró cupo. |
| `INCIERTA` | La transportadora no respondió a tiempo y no sabemos si creó la guía. LogiGho lo revisa; no lo mandes de nuevo. |
| `ANULADA` | El pedido fue anulado y el cupo se liberó. |

## Reglas por transportadora

Límites y rarezas de cada una.

Cada transportadora tiene sus propios límites. Estas son las reglas, dichas de forma simple.

Si una transportadora no confirmó un límite, LogiGho no lo inventa: lo prueba en la práctica. Si tu envío es rechazado, te decimos el motivo y qué cambiar.

### Para todas

- **Valor declarado:** Mínimo 45 000 pesos, en número entero.
- **Peso:** Se factura el peso entero más cercano, mínimo 1 kg. Al enviarlo puedes usar hasta 2 decimales.
- **Contraentrega (recaudo):** Es independiente del valor declarado: lo que se cobra al destinatario, en pesos enteros.
- **Textos largos:** Si te pasas del máximo, LogiGho lo rechaza y te dice cuál es el máximo. Nunca recorta por su cuenta.
- **Productos:** Hasta 18 líneas por pedido.
- **Ciudad:** Se escribe con el código DANE de 8 dígitos. Si traes 5, se completa con 000.
- **Documento del destinatario:** Es obligatorio para todas y no puede ser 0.
- **Medidas:** Largo, ancho y alto de al menos 1 cm.
- **Seguro:** Lo pone LogiGho siempre; tu sistema no lo envía.
- **Anulación:** Solo si la transportadora aún no ha recibido el paquete.

### Interrapidisimo

- **Reclamar en oficina:** Está disponible.
- **Peso:** Se cobra el mayor entre lo que pesa y lo que ocupa (alto × ancho × largo / 6000), según su documentación. (se confirma en la práctica)
- **Contraentrega:** Sí. A Inter le llega el recaudo como su «valor declarado», así que el valor asegurado queda igual a lo que se cobra. Si queda por debajo de su mínimo, puede rechazarlo. (se confirma en la práctica)
- **Anulación:** Se anula en LogiGho, solo si la guía no ha sido admitida ni recogida. La ventana exacta se confirma en la práctica. (se confirma en la práctica)

### Envía

- **Peso:** De 1 a 8 kg.
- **Valor declarado:** Máximo 9 999 999 pesos.
- **Contraentrega:** Sí. El valor a cobrar puede ser de máximo 999 999 pesos.
- **Nombre del destinatario:** Nombres y apellidos juntos, máximo 50 letras.
- **Dirección:** Máximo 100 caracteres.
- **Qué contiene el paquete y observaciones:** Máximo 50 caracteres cada uno.
- **Etiqueta:** Puede tardar o llegar en otro formato. (se confirma en la práctica)
- **Si no responde:** El pedido queda «incierto» y LogiGho lo resuelve a mano.
- **Anulación:** Se anula en LogiGho si aún no hay recolección.

### TCC

- **Nombre del destinatario:** Nombres y apellidos juntos, máximo 60 letras.
- **Documento:** Hasta 10 dígitos.
- **Dirección:** Máximo 50 caracteres.
- **Qué contiene el paquete y observaciones:** Máximo 250 caracteres cada uno.
- **Contraentrega:** Sí; va incluida en el despacho. Los detalles de cuenta y comisión se confirman en la práctica. (se confirma en la práctica)
- **Remitente:** Usa a tu asesor y, si no hay, el nombre de tu tienda como contacto.
- **Anulación:** Se anula en LogiGho si no han recogido el paquete. La anulación directa con TCC está apagada hasta probarla. (se confirma en la práctica)

### Servientrega

- **Qué contiene el paquete:** Máximo 50 caracteres.
- **Observaciones:** Máximo 60 caracteres.
- **Contraentrega:** Sí. La forma de pago exacta se confirma en la práctica. (se confirma en la práctica)
- **Consulta de estado:** Su sistema de rastreo atiende de 8:00 a. m. a 8:00 p. m.; fuera de ese horario anular puede fallar con «transportadora no disponible». (se confirma en la práctica)
- **Si no responde:** El pedido queda «incierto».
- **Anulación:** Se anula en LogiGho si aún no está en procesamiento. (se confirma en la práctica)

## Referencia técnica

Todo lo de esta sección sale del mismo contrato que `openapi.json`; si dudas de un detalle exacto, manda `openapi.json`.

### Direcciones

- API (producción): `https://api.logigho.com`
- Token: `https://auth.logigho.com/oauth2/token`

### Autenticación

1. Pide un token con las credenciales de tu aplicación (`LOGIGHO_CLIENT_ID` y `LOGIGHO_CLIENT_SECRET`): `POST` a la dirección del token, autenticación básica con el id y la llave secreta, cuerpo como formulario con `grant_type=client_credentials` (y, si hace falta, `scope`). La respuesta trae `access_token` y `expires_in` (segundos).
2. Reutiliza el token hasta que venza; ante un 401, pide uno nuevo.
3. En cada llamada al API envía DOS cabeceras: `Authorization: Bearer <token>` y `x-api-key: <LOGIGHO_API_KEY>`. La llave de uso la exige el API Gateway además del token; sin ella la llamada no llega.
4. Permisos: `guias:crear` (crear), `guias:leer` (consultar, listar, etiqueta y ver el saldo con `/v1/cupo`) y `guias:anular` (anular). `/v1/cupo` y `/v1/cupo/movimientos` exigen el scope `cupo:leer`: toda aplicación con permiso de consulta lo tiene; si pides el token indicando `scope`, inclúyelo. Una aplicación con menos permisos recibe 403 SCOPE_INSUFICIENTE.
5. Dinero: siempre enteros planos en pesos (`300000`), sin `$`, puntos ni decimales.

### Operaciones

### GET `/v1/tiendas`

**Ver tus tiendas.** Las tiendas que tu aplicación puede usar y las transportadoras de cada una. Es lo primero que conviene llamar. Permiso: guias:leer.

Requiere: token `Authorization: Bearer`; permiso `guias:leer`; cabecera `x-api-key`.

Respuestas:

| Código | Qué significa |
|---|---|
| 200 | Tus tiendas. |
| 401 | NO_AUTENTICADO: el token no se envió, venció o no es válido. Pide uno nuevo. |
| 403 | Sin permiso: CLIENTE_NO_REGISTRADO, CLIENTE_BLOQUEADO, SCOPE_INSUFICIENTE, TIENDA_NO_PERMITIDA, TRANSPORTADORA_NO_PERMITIDA o PRODUCTO_NO_PERMITIDO (campo `codigo`). |

#### Respuesta RespuestaTiendas

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `tiendas` | lista de Tienda | Sí |  |

#### `tiendas` (Tienda)

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `idTienda` | integer | Sí | El número que se manda como `tiendaId` al crear un pedido. |
| `nombre` | string | Sí |  |
| `transportadoras` | lista de string | Sí | Las transportadoras habilitadas para esta tienda. |

### GET `/v1/transportadoras`

**Ver tus transportadoras.** Las transportadoras habilitadas para tu aplicación. Permiso: guias:leer.

Requiere: token `Authorization: Bearer`; permiso `guias:leer`; cabecera `x-api-key`.

Respuestas:

| Código | Qué significa |
|---|---|
| 200 | Tus transportadoras. |
| 401 | NO_AUTENTICADO: el token no se envió, venció o no es válido. Pide uno nuevo. |
| 403 | Sin permiso: CLIENTE_NO_REGISTRADO, CLIENTE_BLOQUEADO, SCOPE_INSUFICIENTE, TIENDA_NO_PERMITIDA, TRANSPORTADORA_NO_PERMITIDA o PRODUCTO_NO_PERMITIDO (campo `codigo`). |

#### Respuesta RespuestaTransportadoras

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `transportadoras` | lista de string | Sí | Las transportadoras que tu aplicación puede usar. |

### GET `/v1/pedidos`

**Listar pedidos.** Los pedidos de las tiendas de tu cuenta, paginados. Los parámetros son tolerantes: lo inválido se ignora, nunca da 400. Un pedido recién aceptado puede no aparecer aún: usa `GET /v1/pedidos/{id}`. El `Estado` de cada fila es el estado del pedido en la plataforma LogiGho. Permiso: guias:leer.

Requiere: token `Authorization: Bearer`; permiso `guias:leer`; cabecera `x-api-key`.

| Parámetro | Dónde | Obligatorio | Tipo y reglas |
|---|---|---|---|
| `page` | consulta | No | integer. mínimo 1; por defecto `1`. Número de página, desde 1. |
| `pageSize` | consulta | No | integer. mínimo 1; máximo 500; por defecto `100`. Pedidos por página (máximo 500). |
| `fechaDesde` | consulta | No | string (date). Fecha inicial, formato AAAA-MM-DD. |
| `fechaHasta` | consulta | No | string (date). Fecha final, formato AAAA-MM-DD (incluida). |
| `estado` | consulta | No | string. Filtra por el estado que trae el pedido en la lista. |
| `numeroGuia` | consulta | No | string. Número de guía. |
| `transportadora` | consulta | No | string. Filtra por transportadora. |
| `telefono` | consulta | No | string. Teléfono del destinatario (dato personal: no lo registres en logs). |
| `idTienda` | consulta | No | string. Una de tus tiendas. |
| `nombreTienda` | consulta | No | string. Nombre de una de tus tiendas. |

Respuestas:

| Código | Qué significa |
|---|---|
| 200 | Una página de pedidos. |
| 401 | NO_AUTENTICADO: el token no se envió, venció o no es válido. Pide uno nuevo. |
| 403 | Sin permiso: CLIENTE_NO_REGISTRADO, CLIENTE_BLOQUEADO, SCOPE_INSUFICIENTE, TIENDA_NO_PERMITIDA, TRANSPORTADORA_NO_PERMITIDA o PRODUCTO_NO_PERMITIDO (campo `codigo`). |
| 500 | CAMPOS_NO_CONFIGURADOS: error de configuración de LogiGho; contacta a soporte. |
| 503 | CONSULTA_DEMORADA: la búsqueda fue muy grande. Acótala (menos días o más filtros). |

#### Respuesta ListaPedidos

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `Error` | boolean | Sí |  |
| `Mensaje` | string o null | No |  |
| `NumeroPaginas` | integer | Sí |  |
| `TotalRegistros` | integer | Sí |  |
| `Resultado` | lista de object | Sí | Los pedidos de la página. Los campos que trae cada uno los define LogiGho. |

### POST `/v1/pedidos`

**Crear un pedido (una guía).** Crea un pedido con o sin contraentrega. Puede responder 201 (la guía ya quedó creada), 202 (se está procesando: consulta `GET /v1/pedidos/{id}` con pausas y tope de intentos) o 200 (repetiste la misma `Idempotency-Key` con el mismo cuerpo: es el mismo pedido). Permiso: guias:crear.

Requiere: token `Authorization: Bearer`; permiso `guias:crear`; cabecera `x-api-key`.

| Parámetro | Dónde | Obligatorio | Tipo y reglas |
|---|---|---|---|
| `Idempotency-Key` | cabecera | Sí | string. hasta 255 caracteres. Un identificador único por pedido de tu sistema (máximo 255 caracteres, sin caracteres de control). Guárdalo y reutilízalo para reintentar el MISMO pedido; con otro cuerpo responde 422 IDEMPOTENCY_CONFLICTO. |

Cuerpo (`application/json`, obligatorio): Un objeto JSON con UN pedido. Máximo 64 KB.

#### Campos del cuerpo

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `referencia` | string | No | hasta 100 caracteres. Tu número de pedido, solo para tu control. LogiGho la valida pero no la guarda. |
| `tiendaId` | integer | Sí | mínimo 1; máximo 2147483647. Una de las tiendas asignadas a tu aplicación (403 TIENDA_NO_PERMITIDA si no). |
| `transportadora` | string: INTERRAPIDISIMO \| ENVIA \| TCC \| SERVIENTREGA | Sí | Debe estar habilitada para tu cuenta (403 TRANSPORTADORA_NO_PERMITIDA si no). Nunca se cambia por otra. |
| `destinatario` | objeto Destinatario | Sí |  |
| `peso` | number | Sí | mayor que 0. Kilos, hasta 2 decimales. Se factura el peso entero más cercano, mínimo 1 kg. Envía: peso facturable de 1 a 8 kg. |
| `largo` | number | Sí | mínimo 1. Centímetros, mínimo 1. |
| `ancho` | number | Sí | mínimo 1. Centímetros, mínimo 1. |
| `alto` | number | Sí | mínimo 1. Centímetros, mínimo 1. |
| `valorDeclarado` | integer | Sí | mínimo 45000; máximo 2147483647. Pesos colombianos, entero plano (45000, no «$ 45.000»). Mínimo 45000 para todas. Envía: máximo 9999999. Inter: máximo 7117500. |
| `aplicaRecaudo` | boolean | Sí | Contraentrega. Obligatorio. `true` exige `totalRecaudo` mayor que 0; `false` exige `totalRecaudo` ausente o 0. Un texto como "true" es TIPO_INVALIDO. |
| `totalRecaudo` | integer | No | mínimo 0; máximo 2147483647; por defecto `0`. Lo que se cobra al destinatario, en pesos enteros. Independiente del `valorDeclarado`. Envía: máximo 999999. Inter con contraentrega: debe estar entre 45000 y 7117500 (viaja a Inter como su valor declarado). |
| `tipoEntrega` | integer: 1 \| 2 | No | por defecto `1`. 1 = en la dirección. 2 = reclamar en oficina (solo Inter). |
| `diceContener` | string | No | hasta 500 caracteres. Qué lleva el paquete. Si falta y hay `productos`, LogiGho lo arma con «nombre (n unidades)». Máximos por transportadora: TCC 250, Envía 50, Servientrega 50 (400 VALIDACION si te pasas; no recorta). |
| `observaciones` | string | No | hasta 1000 caracteres. Máximos por transportadora: TCC 250, Envía 50, Servientrega 60. |
| `productos` | lista de LineaProducto | No | hasta 18 elementos. Hasta 18 líneas, sin repetir `idProducto` y todos del mismo proveedor. Obligatorio en tiendas Dropshipping (422 PRODUCTOS_REQUERIDOS). |
| `tipoEtiqueta` | string: Sticker \| Mediana | No | por defecto `"Sticker"`. Formato de la etiqueta; después solo se puede pedir ese formato. |
| `asesor` | string | No | hasta 100 caracteres; por defecto `""`. Nombre de quien atiende. TCC lo usa como contacto del remitente y, si falta, usa el nombre de la tienda. |
| `origen` | objeto Origen | No | Opcional: de dónde sale el paquete si no es el origen de la tienda. `ciudad` y `direccion` van juntas o ninguna. Sin origen configurado y sin este campo: 422 ORIGEN_NO_CONFIGURADO. |
| `datosAdicionales` | object | No | Hoy ninguna clave está permitida: cualquier clave responde 400 CAMPO_NO_PERMITIDO. |

#### `destinatario` (Destinatario)

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `nombres` | string | Sí | hasta 100 caracteres. Envía: nombres + espacio + apellidos, máximo 50. TCC: máximo 60. |
| `apellidos` | string | Sí | hasta 100 caracteres |
| `tipoDocumento` | string: CC \| CE \| NIT \| PAS \| TI | No | Si falta, se asume CC. |
| `numeroDocumento` | string | Sí | formato `^[0-9]{1,30}$`. Solo dígitos, máximo 30 (TCC: máximo 10). Obligatorio y no puede ser 0. |
| `telefono` | string | Sí | Celular de 10 dígitos (3XXXXXXXXX) o fijo de 7 o 10. Admite +57, espacios y guiones; se normaliza. |
| `correo` | string | No | hasta 200 caracteres. Opcional. |
| `direccion` | string | Sí | hasta 300 caracteres. TCC: máximo 50. Envía: máximo 100. |
| `ciudad` | string | Sí | formato `^([0-9]{5}\|[0-9]{8})$`. Código DANE de 8 dígitos (uno de 5 se completa con 000). Debe tener cobertura de la transportadora (422 CIUDAD_SIN_COBERTURA). |

#### `productos` (LineaProducto)

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `idProducto` | integer | Sí | mínimo 1. Id del producto en el catálogo de LogiGho (403 PRODUCTO_NO_PERMITIDO si no es usable por la tienda). |
| `cantidad` | integer | Sí | mínimo 1 |
| `precioUnitario` | integer | Sí | mínimo 0; máximo 2147483647. Pesos enteros, 0 o más. Obligatorio en `POST /v1/pedidos`. |

#### `origen` (Origen)

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `ciudad` | string | No | formato `^([0-9]{5}\|[0-9]{8})$`. Código DANE de 8 dígitos. |
| `direccion` | string | No | hasta 300 caracteres |
| `telefono` | string | No | Opcional: celular de 10 dígitos o fijo de 7 o 10. |

Ejemplo, Con contraentrega y 2 productos:

```json
{
  "referencia": "ORD-10045",
  "tiendaId": 9001,
  "transportadora": "INTERRAPIDISIMO",
  "destinatario": {
    "nombres": "Ana Maria",
    "apellidos": "Prueba Local",
    "tipoDocumento": "CC",
    "numeroDocumento": "1020304050",
    "telefono": "3001234567",
    "direccion": "Calle 10 # 20-30 Apto 502",
    "ciudad": "05001000"
  },
  "peso": 2,
  "largo": 20,
  "ancho": 15,
  "alto": 10,
  "valorDeclarado": 60000,
  "aplicaRecaudo": true,
  "totalRecaudo": 85000,
  "tipoEntrega": 1,
  "diceContener": "Camiseta (2 unidades), Gorra (1 unidad)",
  "observaciones": "Entregar en porteria",
  "productos": [
    {
      "idProducto": 9901,
      "cantidad": 2,
      "precioUnitario": 15000
    },
    {
      "idProducto": 9902,
      "cantidad": 1,
      "precioUnitario": 30000
    }
  ],
  "tipoEtiqueta": "Sticker",
  "asesor": "Carlos Ruiz",
  "origen": {
    "ciudad": "11001000",
    "direccion": "Carrera 7 # 12-34 Bodega 3",
    "telefono": "3109876543"
  }
}
```

Ejemplo, Sin contraentrega:

```json
{
  "tiendaId": 9001,
  "transportadora": "ENVIA",
  "destinatario": {
    "nombres": "Luis",
    "apellidos": "Gomez",
    "numeroDocumento": "1020304050",
    "telefono": "3151112233",
    "direccion": "Carrera 50 # 10-20",
    "ciudad": "05001000"
  },
  "peso": 1.5,
  "largo": 20,
  "ancho": 15,
  "alto": 10,
  "valorDeclarado": 60000,
  "aplicaRecaudo": false,
  "productos": [
    {
      "idProducto": 9901,
      "cantidad": 1,
      "precioUnitario": 60000
    }
  ]
}
```

Respuestas:

| Código | Qué significa |
|---|---|
| 200 | La misma `Idempotency-Key` con el mismo cuerpo: devuelve el pedido ya creado. |
| 201 | Guía creada. |
| 202 | Aceptado y en proceso. Consulta el pedido más tarde. |
| 400 | Solicitud inválida: VALIDACION, RECAUDO_INVALIDO, CAMPO_NO_PERMITIDO o CONTRAENTREGA_NO_DISPONIBLE. Trae `errores[]` con cada campo. Corrige y envía de nuevo. |
| 401 | NO_AUTENTICADO: el token no se envió, venció o no es válido. Pide uno nuevo. |
| 403 | Sin permiso: CLIENTE_NO_REGISTRADO, CLIENTE_BLOQUEADO, SCOPE_INSUFICIENTE, TIENDA_NO_PERMITIDA, TRANSPORTADORA_NO_PERMITIDA o PRODUCTO_NO_PERMITIDO (campo `codigo`). |
| 409 | SOLICITUD_EN_CURSO: ese pedido se está procesando; consúltalo, no lo mandes con otra clave. |
| 413 | El cuerpo pasa de 64 KB. |
| 422 | Regla de negocio o rechazo: CIUDAD_SIN_COBERTURA, PRODUCTOS_REQUERIDOS, PRODUCTOS_DE_VARIOS_PROVEEDORES, ORIGEN_NO_CONFIGURADO, CUPO_INSUFICIENTE, IDEMPOTENCY_CONFLICTO o TRANSPORTADORA_RECHAZO. |
| 429 | LIMITE_DIARIO_ALCANZADO: llegaste al máximo de envíos del día. |
| 503 | TRANSPORTADORA_NO_DISPONIBLE o CUPO_NO_DISPONIBLE. Reintenta con espera creciente y la MISMA `Idempotency-Key`. |

#### Respuesta Pedido

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `solicitudId` | string | Sí | Identificador del pedido. Úsalo en `GET /v1/pedidos/{id}` y en la anulación. |
| `estado` | string: RECIBIDA \| CREANDO \| CREADA \| FALLIDA \| INCIERTA \| ANULADA | Sí | RECIBIDA: aceptado, en preparación. CREANDO: pidiendo la guía a la transportadora. CREADA: la guía existe. FALLIDA: no se pudo crear (ver `motivo`). INCIERTA: la transportadora no respondió a tiempo y no se sabe si creó la guía; LogiGho lo revisa, no lo reenvíes. ANULADA. |
| `transportadora` | string: INTERRAPIDISIMO \| ENVIA \| TCC \| SERVIENTREGA | Sí |  |
| `tiendaId` | integer | Sí |  |
| `numeroGuia` | string o null | No | Solo cuando el estado es CREADA o ANULADA con guía. |
| `totalRecaudo` | integer | Sí | Lo que se cobra al destinatario (0 si no hay contraentrega). |
| `recibidaEn` | string (date-time) | Sí |  |
| `creadaEn` | string o null (date-time) | No |  |
| `motivo` | string o null | No | Solo en FALLIDA: por qué la transportadora no la creó. |
| `urlGuia` | string o null | No | Dirección del PDF de la etiqueta. Aparece cuando la guía existe; no abre mientras `etiquetaLista` sea false. |
| `etiquetaLista` | boolean | No | true cuando el PDF de la etiqueta ya está disponible. |

### GET `/v1/pedidos/{id}`

**Consultar un pedido.** El estado de un pedido tuyo. Uno de otra cuenta responde igual que uno que no existe. Permiso: guias:leer.

Requiere: token `Authorization: Bearer`; permiso `guias:leer`; cabecera `x-api-key`.

| Parámetro | Dónde | Obligatorio | Tipo y reglas |
|---|---|---|---|
| `id` | ruta | Sí | string. El `solicitudId` que devolvió la creación. |

Respuestas:

| Código | Qué significa |
|---|---|
| 200 | El pedido. |
| 401 | NO_AUTENTICADO: el token no se envió, venció o no es válido. Pide uno nuevo. |
| 403 | Sin permiso: CLIENTE_NO_REGISTRADO, CLIENTE_BLOQUEADO, SCOPE_INSUFICIENTE, TIENDA_NO_PERMITIDA, TRANSPORTADORA_NO_PERMITIDA o PRODUCTO_NO_PERMITIDO (campo `codigo`). |
| 404 | PEDIDO_NO_ENCONTRADO. |

### POST `/v1/pedidos/{id}/anulacion`

**Anular un pedido.** Solo se puede si la transportadora todavía no recibió el paquete. Anular dos veces responde 200 igual que la primera. Si la transportadora no ofrece anulación por servicio, el pedido queda anulado solo en LogiGho y la respuesta lo dice (`anuladaEnTransportadora: false`). Permiso: guias:anular.

Requiere: token `Authorization: Bearer`; permiso `guias:anular`; cabecera `x-api-key`.

| Parámetro | Dónde | Obligatorio | Tipo y reglas |
|---|---|---|---|
| `id` | ruta | Sí | string. El `solicitudId` que devolvió la creación. |

Cuerpo (`application/json`, opcional): Opcional. Sin cuerpo, `{}` o un comentario vacío = sin comentario. Máximo 4 KB.

#### Campos del cuerpo

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `comentario` | string | No | hasta 250 caracteres. Motivo de la anulación, hasta 250 caracteres. |

Respuestas:

| Código | Qué significa |
|---|---|
| 200 | Pedido anulado (o ya lo estaba). |
| 400 | VALIDACION: el cuerpo no es un objeto JSON válido o el comentario pasa de 250 caracteres. |
| 401 | NO_AUTENTICADO: el token no se envió, venció o no es válido. Pide uno nuevo. |
| 403 | Sin permiso: CLIENTE_NO_REGISTRADO, CLIENTE_BLOQUEADO, SCOPE_INSUFICIENTE, TIENDA_NO_PERMITIDA, TRANSPORTADORA_NO_PERMITIDA o PRODUCTO_NO_PERMITIDO (campo `codigo`). |
| 404 | PEDIDO_NO_ENCONTRADO. |
| 409 | PEDIDO_NO_ANULABLE: trae `motivo` (NoCreada, EnProceso, EstadoNoAnulable, TransportadoraNoAnulo o AnuladaEnTransportadoraSinConfirmarEnLogiGho). REFERENCIA_AMBIGUA: el número de guía corresponde a varios pedidos; anula con el id del pedido. |
| 503 | TRANSPORTADORA_NO_DISPONIBLE: no respondió la consulta de estado; intenta en unos minutos. |

#### Respuesta Anulacion

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `solicitudId` | string | Sí |  |
| `estado` | string: ANULADA | Sí |  |
| `anuladaEnTransportadora` | boolean | Sí | Si es false, el pedido quedó anulado solo en LogiGho y, si la guía ya está en la transportadora, hay que anularla allá por su canal. |
| `mensaje` | string | Sí |  |

### GET `/v1/guias/{numero}/etiqueta`

**Obtener la etiqueta de una guía.** La etiqueta se genera en segundo plano después de crear la guía, en el formato elegido al crear el pedido. 200 con la dirección del PDF si ya está; 202 si todavía no (espera lo que diga `Retry-After`, unos 15 segundos, y vuelve a preguntar). Permiso: guias:leer.

Requiere: token `Authorization: Bearer`; permiso `guias:leer`; cabecera `x-api-key`.

| Parámetro | Dónde | Obligatorio | Tipo y reglas |
|---|---|---|---|
| `numero` | ruta | Sí | string. El `numeroGuia` del pedido. |
| `formato` | consulta | No | string: sticker \| mediana. Opcional. Solo se acepta el formato con el que se creó la guía. |

Respuestas:

| Código | Qué significa |
|---|---|
| 200 | Etiqueta lista. |
| 202 | Se está preparando. |
| 400 | VALIDACION: `formato` debe ser sticker o mediana. |
| 401 | NO_AUTENTICADO: el token no se envió, venció o no es válido. Pide uno nuevo. |
| 403 | Sin permiso: CLIENTE_NO_REGISTRADO, CLIENTE_BLOQUEADO, SCOPE_INSUFICIENTE, TIENDA_NO_PERMITIDA, TRANSPORTADORA_NO_PERMITIDA o PRODUCTO_NO_PERMITIDO (campo `codigo`). |
| 404 | GUIA_NO_ENCONTRADA. |
| 409 | GUIA_NO_DISPONIBLE: solo las guías CREADA tienen etiqueta. |
| 422 | ETIQUETA_FORMATO_NO_DISPONIBLE: la etiqueta existe en el otro formato. |

#### Respuesta EtiquetaLista

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `numeroGuia` | string | Sí |  |
| `formato` | string: sticker \| mediana | Sí |  |
| `estado` | string: LISTA | Sí |  |
| `url` | string | Sí | Dirección del PDF de la etiqueta. |

#### Respuesta EtiquetaPendiente

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `numeroGuia` | string | Sí |  |
| `formato` | string: sticker \| mediana | Sí |  |
| `estado` | string: PENDIENTE | Sí |  |

### GET `/v1/cupo`

**Consultar tu saldo.** El saldo de tus tiendas: lo que puedes usar hoy para crear guías. `saldoDisponible = saldoWallet + cupo − sinLiquidar − reservado`. `sinLiquidar` es lo que la tienda generó por fuera de la API y todavía no se liquida; `reservado` es lo apartado por guías de la API que la transportadora aún confirma. Solo salen tus tiendas; una ajena responde igual que una que no existe. Permiso: guias:leer (incluye cupo:leer).

Requiere: token `Authorization: Bearer`; permiso `cupo:leer`; cabecera `x-api-key`.

| Parámetro | Dónde | Obligatorio | Tipo y reglas |
|---|---|---|---|
| `tiendaId` | consulta | No | integer. Opcional. Un número de tienda; sin él salen todas tus tiendas. |

Respuestas:

| Código | Qué significa |
|---|---|
| 200 | El saldo de cada tienda. |
| 400 | VALIDACION: `tiendaId` debe ser un número. |
| 401 | NO_AUTENTICADO: el token no se envió, venció o no es válido. Pide uno nuevo. |
| 403 | Sin permiso: CLIENTE_NO_REGISTRADO, CLIENTE_BLOQUEADO, SCOPE_INSUFICIENTE, TIENDA_NO_PERMITIDA, TRANSPORTADORA_NO_PERMITIDA o PRODUCTO_NO_PERMITIDO (campo `codigo`). |
| 404 | TIENDA_NO_ENCONTRADA: esa tienda no existe para tu cuenta o aún no tiene cupo para la API. |

#### Respuesta RespuestaCupo

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `tiendas` | lista de CupoTienda | Sí |  |

#### `tiendas` (CupoTienda)

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `tiendaId` | integer | Sí |  |
| `nombre` | string | Sí |  |
| `saldoWallet` | integer | Sí | El dinero que la tienda tiene en su wallet. |
| `cupo` | integer | Sí | Crédito que LogiGho da a la tienda para seguir enviando aunque el saldo no alcance. |
| `sinLiquidar` | integer | Sí | Lo generado por fuera de la API que todavía no se liquida. Se descuenta. |
| `reservado` | integer | Sí | Lo apartado por guías de la API que la transportadora aún confirma. |
| `saldoDisponible` | integer | Sí | Lo que puedes usar hoy para crear guías. |

### GET `/v1/cupo/movimientos`

**Ver los movimientos del saldo.** Los movimientos que mueven el saldo de una tienda (reservas, cobros, liberaciones), de los más nuevos a los más viejos, sin datos personales. Se pagina con cursor: manda `siguienteCursor` como `cursor` para pedir la página que sigue. Permiso: guias:leer (incluye cupo:leer).

Requiere: token `Authorization: Bearer`; permiso `cupo:leer`; cabecera `x-api-key`.

| Parámetro | Dónde | Obligatorio | Tipo y reglas |
|---|---|---|---|
| `tiendaId` | consulta | Sí | integer. El número de tu tienda. |
| `cursor` | consulta | No | string. El `siguienteCursor` de la página anterior. |
| `limite` | consulta | No | integer. mínimo 1; máximo 100; por defecto `50`. Cuántos movimientos por página (1 a 100). |

Respuestas:

| Código | Qué significa |
|---|---|
| 200 | Una página de movimientos. |
| 400 | VALIDACION: `tiendaId` obligatorio y numérico, `limite` de 1 a 100 o `cursor` inválido. |
| 401 | NO_AUTENTICADO: el token no se envió, venció o no es válido. Pide uno nuevo. |
| 403 | Sin permiso: CLIENTE_NO_REGISTRADO, CLIENTE_BLOQUEADO, SCOPE_INSUFICIENTE, TIENDA_NO_PERMITIDA, TRANSPORTADORA_NO_PERMITIDA o PRODUCTO_NO_PERMITIDO (campo `codigo`). |
| 404 | TIENDA_NO_ENCONTRADA. |
| 503 | CONSULTA_DEMORADA: reintenta con un `limite` menor. |

#### Respuesta RespuestaMovimientosCupo

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `tiendaId` | integer | Sí |  |
| `movimientos` | lista de MovimientoCupo | Sí |  |
| `siguienteCursor` | string o null | No | Mándalo como `cursor` para la página que sigue. Si es nulo, no hay más. |

#### `movimientos` (MovimientoCupo)

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `id` | string | Sí |  |
| `fecha` | string (date-time) | Sí |  |
| `tipo` | string | Sí | Qué pasó con el saldo (por ejemplo una reserva, un cobro o una liberación). |
| `monto` | integer | Sí | Pesos enteros; negativo resta del saldo y positivo suma. |
| `solicitudId` | string o null | No |  |
| `numeroGuia` | string o null | No |  |
| `origen` | string o null | No |  |
| `reservadoDespues` | integer o null | No | Lo reservado después de este movimiento. |
| `disponibleDespues` | integer o null | No | El saldo disponible después de este movimiento. |
| `motivo` | string o null | No |  |

### POST `/oauth2/token`

**Pedir el token de acceso.** Credenciales de cliente (OAuth 2.0 client_credentials): usa el id y la llave secreta de tu aplicación como autenticación básica y el cuerpo como formulario. El token se reutiliza hasta que venza; ante un 401 pide uno nuevo. Esta dirección NO es la del API.

Requiere: token `Authorization: Bearer` (no aplica: aquí se pide); autenticación básica con el id y la llave secreta.

Cuerpo (`application/x-www-form-urlencoded`, obligatorio):

#### Campos del cuerpo

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `grant_type` | string: client_credentials | Sí |  |
| `scope` | string | No | Permisos que pides, separados por espacio (por ejemplo los de «Permisos»). Pide solo los que tu aplicación tiene. |

Respuestas:

| Código | Qué significa |
|---|---|
| 200 | Token emitido. |
| 400 | Solicitud de token inválida. |
| 401 | Id o llave secreta incorrectos. |

#### Respuesta Token

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `access_token` | string | Sí | Va en `Authorization: Bearer`. Nunca lo escribas en logs. |
| `token_type` | string | No |  |
| `expires_in` | integer | Sí | Segundos de vigencia. Reutilízalo hasta que venza. |

### Campos de los errores

#### Problema (application/problem+json)

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `title` | string | No |  |
| `status` | integer | No |  |
| `detail` | string | No | Explicación para una persona. |
| `codigo` | string | Sí | Código estable, por ejemplo VALIDACION o CUPO_INSUFICIENTE. |
| `traceId` | string | Sí | Guárdalo: es lo que pide soporte para ubicar la llamada. |
| `errores` | lista de ErrorCampo | No | Solo en 400 de validación: todos los campos con problema, juntos. |
| `motivo` | string | No | Solo en 409 PEDIDO_NO_ANULABLE: NoCreada, EnProceso, EstadoNoAnulable, TransportadoraNoAnulo o AnuladaEnTransportadoraSinConfirmarEnLogiGho. |
| `solicitudId` | string | No | En 409 SOLICITUD_EN_CURSO y en 422 TRANSPORTADORA_RECHAZO. |

#### Cada elemento de `errores`

| Campo | Tipo | Obligatorio | Reglas |
|---|---|---|---|
| `campo` | string | Sí | Ruta del campo, por ejemplo `productos[1].precioUnitario`. |
| `codigo` | string: CAMPO_REQUERIDO \| VALOR_INVALIDO \| TIPO_INVALIDO \| CAMPO_NO_PERMITIDO \| RECAUDO_INVALIDO | Sí |  |
| `mensaje` | string | Sí |  |

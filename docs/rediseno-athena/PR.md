# Athena: rediseño de Catálogo y Ajustes

Rama `rediseno-catalogo-ajustes-athena` → `desarrollo`. No se despliega a producción sin aprobación.

## Qué cambió

**Catálogo de Athena**
- Tres pestañas: Productos (por defecto), Anuncios y Respuestas frecuentes. La pestaña queda en la dirección (`?tab=anuncios&producto=…`).
- Productos: buscador, filtro por estado y «Añadir producto». Cada fila muestra nombre, precio, oferta resumida y el interruptor «Athena lo ofrece».
- El nombre abre la ficha: panel lateral en escritorio, pantalla completa en celular. Ahí están descripción, ofertas, fotos, videos, páginas, líneas, anuncios asociados y mensaje de bienvenida.
- Ya no hay «Editar» ni «Quitar» por fila. «Quitar producto» está dentro de la ficha y pide confirmación con el nombre del producto.
- Al cerrar la ficha se conservan la búsqueda, el filtro y la posición de la lista.
- La lista de anuncios solo se pide al entrar a su pestaña. El contador de anuncios de un producto abre esa pestaña ya filtrada.
- Se conservan la búsqueda y asignación de anuncios, la conexión con Meta y las preguntas frecuentes.

**Ajustes de Athena**
- Cuatro secciones desplegables con resumen cuando están cerradas: Cómo responde, Pedidos y envíos, Líneas de WhatsApp y Consumo de IA.
- Una línea caída o un fallo se ve arriba de la pantalla y en la etiqueta de la sección aunque esté cerrada.
- Las operaciones poco frecuentes (consultar ahora, leer anuncios de 7 días, barrer, dirección de avisos, quitar línea) quedaron en «Herramientas de la línea».
- «Guardar» en cualquier sección envía el formulario completo, así que respeta los cambios pendientes de las otras, y lo avisa: «También se guardan los cambios pendientes de «…»».

**Vista del administrador**
- Selector «Vista completa / Vista compacta» (solo administrador; recuerda la elección).
- La vista completa agrega al catálogo las columnas Página, Sale en y Contenido, y un «Ver detalle» desplegable por producto. En anuncios agrega Línea y Último chat. En Ajustes abre Líneas por defecto y muestra el desglose de tiempos.

**Código**
- Una sola implementación del formulario de producto (`catalog/ProductSheet.tsx`), de sus validaciones y de las llamadas a la API para ambas vistas.
- `Catalog.tsx` y `Settings.tsx` se partieron en piezas: `catalog/` (types, ProductsTab, ProductSheet, AdsTab, FaqTab, media, meta) y `settings/` (types, Lines, cards). `view.tsx` decide la vista.
- `components/ui.tsx`: `Modal`/`FormModal` con modo lateral y nuevo componente `Section`.
- Prueba nueva `tests/api/athena-permisos.mjs` (suite `athena-permisos`).

## Permisos

No se cambió ningún permiso ni se creó ningún rol. Lo que el servidor permite hoy, y que la prueba nueva deja fijado:

| | Vendedor | Supervisor | Administrador |
|---|---|---|---|
| Ver catálogo, anuncios, ajustes y líneas | No (403) | Sí | Sí |
| Crear, editar, encender y quitar productos, fotos, videos y preguntas | No | Sí | Sí |
| Asignar anuncios, revisar Meta, consultar y barrer una línea | No | Sí | Sí |
| Guardar ajustes, retomas y avisos | No | No | Sí |
| Crear, editar y quitar líneas; sombra y en vivo; leer anuncios de 7 días | No | No | Sí |
| Conectar o desconectar Meta | No | No | Sí |

## Flujos verificados

Con datos de prueba en un servidor local (empresa de demostración, 12 productos, 4 preguntas, 3 líneas ficticias).

- Supervisor: filtra y busca, abre un producto, edita la oferta, guarda y vuelve a la misma posición con la búsqueda y el filtro intactos. Escritorio y celular.
- Supervisor: abre Ajustes, ve las cuatro secciones con su resumen y el aviso de línea caída; los campos están en solo lectura y sin botón de guardar.
- Administrador: «Ajustes → Pedidos y envíos → Envío en Bogotá → Guardar» con un cambio pendiente en «Cómo responde»: se guardan los dos.
- Administrador: vista completa del catálogo, «Ver detalle», contador de anuncios → pestaña Anuncios filtrada, «Agregar línea» y «Herramientas de la línea».
- Vendedor: no ve Athena en el menú; por dirección directa no carga ni el catálogo ni los ajustes; la API responde 403 a lecturas y escrituras.
- Otra empresa: recibe 404 al pedir un producto o una pregunta ajenos y solo ve sus propios ajustes (prueba automática).
- Tema claro y oscuro en ambos roles; sin desbordes horizontales en celular (375 px).

Comprobaciones: tipos sin errores, compilación correcta, y las suites `athena-permisos` (21), `athena` (22), `athena-lineas` (77) y `athena-meta` (46) en verde.

## Capturas

| | Escritorio | Celular |
|---|---|---|
| Supervisor · catálogo | ![](supervisor-catalogo-oscuro-escritorio.jpg) | ![](supervisor-catalogo-claro-celular.jpg) |
| Supervisor · ficha | ![](supervisor-ficha-oscuro-escritorio.jpg) | ![](supervisor-ficha-claro-celular.jpg) |
| Supervisor · ajustes | ![](supervisor-ajustes-oscuro-escritorio.jpg) | ![](supervisor-ajustes-oscuro-celular.jpg) |
| Supervisor · Pedidos y envíos | | ![](supervisor-pedidos-y-envios-oscuro-celular.jpg) |
| Administrador · catálogo completo | ![](admin-catalogo-completo-claro-escritorio.jpg) ![](admin-catalogo-completo-oscuro-escritorio.jpg) | ![](admin-catalogo-oscuro-celular.jpg) |
| Administrador · anuncios filtrados | ![](admin-anuncios-filtrados-claro-escritorio.jpg) | |
| Administrador · ajustes | ![](admin-ajustes-claro-escritorio.jpg) | |
| Administrador · guardar envío de Bogotá | ![](admin-guardar-envio-bogota-oscuro-escritorio.jpg) | |

## Pendiente o por decidir

- **El supervisor no puede guardar ningún ajuste de Athena.** Hoy el servidor solo se lo permite al administrador, y se pidió no tocar permisos. Por eso la tarea de referencia «Envío en Bogotá → Guardar» solo la puede hacer el administrador; el supervisor ve los ajustes en solo lectura con un aviso. Si el jefe de cada empresa debe poder cambiar el envío, es un cambio de permisos aparte.
- **No encontré las maquetas** en el repositorio. La distribución sigue la descripción escrita.
- «Consultar ahora» y «Barrer ahora» ahora le aparecen al supervisor en las herramientas de la línea, porque el servidor ya se lo permitía; antes la pantalla no se los mostraba.
- Corregido de paso: el tope diario de una línea se recortaba a 500 en la pantalla y el servidor acepta hasta 5.000.
- No verificado en el navegador: subir fotos y videos desde la ficha nueva, la conexión real con Meta, la pestaña Respuestas frecuentes más allá de la prueba automática, y «Barrer ahora» (las líneas de prueba no están en vivo). No se probó con datos reales ni en un celular físico.
- La captura de la ficha en escritorio es anterior a los últimos ajustes de estilo para celular; el contenido es el mismo.

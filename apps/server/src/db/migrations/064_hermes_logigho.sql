-- Hermes · LogiGho: el operador que crea la guía desde el pedido (por API), al lado de Hoko.
-- Las llaves de la aplicación van en el operador: api_email = identificador, api_password = secreto (cifrado).
ALTER TABLE hermes_operators ADD COLUMN api_key    text;   -- llave de la API (cifrada)
ALTER TABLE hermes_operators ADD COLUMN api_config jsonb;  -- tienda, transportadora, medidas y producto con que sale cada guía

-- Documento del destinatario: LogiGho lo exige para crear la guía.
ALTER TABLE hermes_orders ADD COLUMN customer_document text NOT NULL DEFAULT '';
-- Cómo va la creación de la guía en el operador: '' | creando | creada | fallida | incierta | anulada
ALTER TABLE hermes_orders ADD COLUMN guide_state      text NOT NULL DEFAULT '';
ALTER TABLE hermes_orders ADD COLUMN guide_error      text NOT NULL DEFAULT '';
ALTER TABLE hermes_orders ADD COLUMN guide_attempt    integer NOT NULL DEFAULT 0;   -- sube cuando una guía falla o se anula: el siguiente intento es un pedido nuevo para el operador
ALTER TABLE hermes_orders ADD COLUMN guide_checked_at timestamptz;                  -- última consulta al operador por este pedido
ALTER TABLE hermes_orders ADD COLUMN guide_platform   text NOT NULL DEFAULT '';     -- último estado del pedido en la plataforma del operador
CREATE INDEX hermes_orders_guide_state_idx ON hermes_orders (guide_state, guide_checked_at) WHERE guide_state <> '';

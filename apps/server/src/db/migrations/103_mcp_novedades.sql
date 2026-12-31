-- Conexión con Claude · qué ve cada clave: «general» (cantidades y motivos, sin datos de clientes) o «novedades»
-- (solo las novedades de entrega, con los datos del cliente). Las claves que ya existen siguen siendo generales.
ALTER TABLE core_mcp_keys ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'general' CHECK (scope IN ('general', 'novedades'));

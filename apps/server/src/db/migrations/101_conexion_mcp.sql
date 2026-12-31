-- Conexión con Claude y Codex (MCP): solo lectura, por empresa y apagada al principio. La enciende quien opera OLYMPO.
ALTER TABLE core_companies ADD COLUMN IF NOT EXISTS mcp_enabled boolean NOT NULL DEFAULT false;

-- Claves de acceso: cada una vale para una sola empresa. De la clave solo se guarda el hash y el final, para reconocerla.
CREATE TABLE core_mcp_keys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES core_companies(id),
  created_by    uuid NOT NULL REFERENCES core_users(id),   -- si deja de ser administrador, la clave deja de servir
  name          text NOT NULL,
  token_hash    text NOT NULL UNIQUE,
  hint          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
CREATE INDEX core_mcp_keys_company ON core_mcp_keys (company_id, created_at DESC);

-- Registro de uso: qué consulta se hizo y con qué clave. Ni lo que se preguntó ni lo que se respondió.
CREATE TABLE core_mcp_calls (
  id          bigserial PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES core_companies(id),
  key_id      uuid NOT NULL REFERENCES core_mcp_keys(id),
  tool        text NOT NULL,
  ok          boolean NOT NULL,
  ms          integer NOT NULL,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX core_mcp_calls_company ON core_mcp_calls (company_id, at DESC);

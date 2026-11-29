-- Athena · modo sombra: lee las conversaciones reales de una página de Pancake y prepara la respuesta que daría, sin enviarla.
ALTER TABLE athena_settings ADD COLUMN pancake_page_id text NOT NULL DEFAULT '';
ALTER TABLE athena_settings ADD COLUMN pancake_token text;                       -- token de la página, cifrado
ALTER TABLE athena_settings ADD COLUMN shadow_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE athena_settings ADD COLUMN shadow_since timestamptz;                 -- desde cuándo está encendida: lo anterior no se lee
ALTER TABLE athena_settings ADD COLUMN shadow_cursor timestamptz;                -- hasta cuándo ya se consultó
ALTER TABLE athena_settings ADD COLUMN shadow_checked_at timestamptz;
ALTER TABLE athena_settings ADD COLUMN shadow_status text NOT NULL DEFAULT '';
ALTER TABLE athena_settings ADD COLUMN shadow_daily_limit integer NOT NULL DEFAULT 50;  -- conversaciones nuevas por día
ALTER TABLE athena_conversations ADD COLUMN is_shadow boolean NOT NULL DEFAULT false;
ALTER TABLE athena_conversations ADD COLUMN external_id text;                    -- identificador de la conversación en Pancake
CREATE UNIQUE INDEX athena_conversations_external ON athena_conversations (company_id, external_id) WHERE external_id IS NOT NULL;
ALTER TABLE athena_messages ADD COLUMN external_id text;                         -- identificador del mensaje en Pancake
CREATE UNIQUE INDEX athena_messages_external ON athena_messages (company_id, external_id) WHERE external_id IS NOT NULL;

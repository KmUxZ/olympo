-- Hermes · guías cargadas fuera de Hermes que se le mandan al cliente con su foto (PDF + Excel de la carga).
-- WhatsApp toma la foto de un enlace: la clave es al azar y la foto se borra a los 15 días.
CREATE TABLE hermes_guide_photos (
  token       text PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES core_companies(id),
  guide       text NOT NULL,
  jpeg        bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hermes_guide_photos_fecha ON hermes_guide_photos (created_at);
-- La misma guía no se puede poner en cola dos veces (doble clic o dos personas a la vez). Una fallida sí se reintenta.
CREATE UNIQUE INDEX hermes_messages_guia_directa ON hermes_messages (company_id, (delivery->>'guide')) WHERE delivery->>'guide' IS NOT NULL AND status <> 'fallido';

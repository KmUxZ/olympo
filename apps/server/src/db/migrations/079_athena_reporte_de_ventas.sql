-- Athena · reporte de ventas del día en el grupo de Telegram.

-- Lo que reportan los vendedores, pegado en el grupo con /ventas («VENTAS THE BASIC: 5»). Solo cantidades por página.
CREATE TABLE IF NOT EXISTS athena_sales_report_notes (
  chat_id     text NOT NULL,
  message_id  bigint NOT NULL,
  sent_at     timestamptz NOT NULL,
  body        text NOT NULL,
  PRIMARY KEY (chat_id, message_id)
);

-- Horas en que ya salió el reporte automático («2026-12-09 17»), para que un reinicio del servidor no lo repita.
CREATE TABLE IF NOT EXISTS athena_sales_report_sent (
  slot     text PRIMARY KEY,
  sent_at  timestamptz NOT NULL DEFAULT now()
);

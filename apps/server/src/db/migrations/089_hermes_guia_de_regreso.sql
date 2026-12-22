-- Hermes · devoluciones: la transportadora suele devolver el paquete con otro número de guía. Se guarda para reconocerlo al escanear.
ALTER TABLE hermes_orders ADD COLUMN return_guide text NOT NULL DEFAULT '';
ALTER TABLE hermes_orders ADD COLUMN return_guide_checked_at timestamptz;
CREATE INDEX hermes_orders_return_guide ON hermes_orders (company_id, return_guide) WHERE return_guide <> '';

-- Paquetes escaneados que no coinciden con ningún pedido de Hermes: quedan anotados para revisarlos.
CREATE TABLE hermes_return_unknown (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES core_companies(id) ON DELETE CASCADE,
  code        text NOT NULL,
  scanned_by  text NOT NULL DEFAULT '',
  scanned_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

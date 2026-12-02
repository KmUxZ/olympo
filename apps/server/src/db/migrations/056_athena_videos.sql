-- Athena · videos de cada producto (hasta 2), para enviarlos en el chat junto con las fotos.
-- Pancake recibe videos de hasta 15 MB por archivo y WhatsApp de hasta 16 MB: ese es el tope.
CREATE TABLE athena_videos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES core_companies(id),
  product_id  uuid NOT NULL REFERENCES athena_products(id) ON DELETE CASCADE,
  mime        text NOT NULL,
  data        text NOT NULL,          -- video en base64, tal como se subió
  size        integer NOT NULL,       -- tamaño en bytes
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX athena_videos_product ON athena_videos (product_id, created_at);

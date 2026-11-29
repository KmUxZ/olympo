-- Athena · costo de envío que se suma al valor de los productos, y fotos de cada producto para enviarlas en el chat.
ALTER TABLE athena_settings ADD COLUMN shipping_cost integer NOT NULL DEFAULT 0;
CREATE TABLE athena_images (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES core_companies(id),
  product_id  uuid NOT NULL REFERENCES athena_products(id) ON DELETE CASCADE,
  mime        text NOT NULL,
  data        text NOT NULL,          -- imagen en base64 (ya reducida en el navegador)
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX athena_images_product ON athena_images (product_id, created_at);

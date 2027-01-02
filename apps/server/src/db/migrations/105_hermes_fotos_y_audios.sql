-- Hermes · fotos y audios en el chat del pedido.
-- media: [{ type: 'audio' | 'image' | 'video', url }] lo que mandó el cliente (el archivo vive en Pancake), o [{ type: 'image', id }] la foto que mandó el equipo.
ALTER TABLE hermes_messages ADD COLUMN media jsonb;
CREATE TABLE hermes_chat_images (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES core_companies(id) ON DELETE CASCADE,
  order_id    uuid NOT NULL REFERENCES hermes_orders(id) ON DELETE CASCADE,
  mime        text NOT NULL,
  data        text NOT NULL,          -- imagen en base64 (ya reducida en el navegador)
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX hermes_chat_images_order ON hermes_chat_images (order_id);

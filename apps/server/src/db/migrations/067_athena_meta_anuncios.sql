-- Athena · conexión con Meta (solo lectura de anuncios) para saber de qué producto es cada anuncio sin asignarlo a mano.

-- Una conexión por empresa: el token de Meta (cifrado) con permiso para leer sus cuentas publicitarias.
CREATE TABLE athena_meta (
  company_id    uuid PRIMARY KEY REFERENCES core_companies(id),
  token         text NOT NULL,                         -- cifrado
  user_name     text NOT NULL DEFAULT '',              -- a nombre de quién quedó el permiso en Meta
  accounts      integer NOT NULL DEFAULT 0,            -- cuentas publicitarias que se alcanzan a leer
  expires_at    timestamptz,                           -- cuándo vence el permiso (si Meta lo dice)
  auto_assign   boolean NOT NULL DEFAULT true,         -- asignar solos los anuncios nuevos
  status        text NOT NULL DEFAULT '',              -- último resultado, en palabras
  failing_since timestamptz,                           -- desde cuándo Meta rechaza el permiso
  synced_at     timestamptz,
  connected_at  timestamptz NOT NULL DEFAULT now()
);

-- Los anuncios publicados en las cuentas: el texto, la página y la publicación de cada uno. Se usan para reconocer
-- el enlace corto (fb.me) por el que escribe el cliente.
CREATE TABLE athena_meta_creatives (
  company_id   uuid NOT NULL REFERENCES core_companies(id),
  creative_id  text NOT NULL,
  account_id   text NOT NULL DEFAULT '',
  page_id      text NOT NULL DEFAULT '',
  story_id     text NOT NULL DEFAULT '',               -- la publicación del anuncio, sin el número de la página
  body         text NOT NULL DEFAULT '',
  title        text NOT NULL DEFAULT '',
  seen_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, creative_id)
);
CREATE INDEX athena_meta_creatives_story ON athena_meta_creatives (company_id, right(story_id, 6));

-- Nombre de cada página de Facebook que publica anuncios, y el otro número con el que aparece en los enlaces.
CREATE TABLE athena_meta_pages (
  company_id  uuid NOT NULL REFERENCES core_companies(id),
  page_id     text NOT NULL,
  name        text NOT NULL DEFAULT '',
  alias_id    text NOT NULL DEFAULT '',                -- el número de la página en los enlaces (puede ser otro)
  PRIMARY KEY (company_id, page_id)
);

-- Lo que se averiguó de cada anuncio y lo que se decidió con él.
CREATE TABLE athena_ad_info (
  company_id   uuid NOT NULL REFERENCES core_companies(id),
  link         text NOT NULL,
  page_name    text NOT NULL DEFAULT '',
  body         text NOT NULL DEFAULT '',
  -- leido: se encontró el anuncio · sin_texto: solo se sabe la página · no_encontrado · error (se reintenta)
  status       text NOT NULL DEFAULT 'error',
  -- auto: Athena lo asignó sola · sugerido: lo deja para que alguien acepte · nuevo: creó un borrador de producto · nada
  decision     text NOT NULL DEFAULT '',
  product_id   uuid REFERENCES athena_products(id) ON DELETE SET NULL,
  page         text NOT NULL DEFAULT '',
  confidence   text NOT NULL DEFAULT '',
  reason       text NOT NULL DEFAULT '',
  tries        integer NOT NULL DEFAULT 0,
  checked_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, link)
);

-- Productos creados como borrador a partir de un anuncio de algo que no estaba en el catálogo.
ALTER TABLE athena_products ADD COLUMN origin text NOT NULL DEFAULT '';

-- A qué publicación de Facebook lleva cada enlace de anuncio (fb.me/…). Sirve para encontrar un anuncio en el catálogo
-- pegando el enlace de compartir del video o de la publicación (facebook.com/share/…), que es distinto al del clic.
CREATE TABLE IF NOT EXISTS athena_ad_links (
  company_id  uuid NOT NULL REFERENCES core_companies(id),
  link        text NOT NULL,
  page_id     text NOT NULL DEFAULT '',
  story_id    text NOT NULL,
  resolved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, link)
);
CREATE INDEX IF NOT EXISTS athena_ad_links_story ON athena_ad_links (company_id, story_id);

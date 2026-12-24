-- «Asignar sin dudar» encendido solo para Kroma, a pedido de Samu (24 dic 2026). Las demás empresas siguen como estaban.
-- Se apaga o se enciende en Athena → Catálogo y respuestas → Anuncios. En una base sin esa empresa no hace nada.
UPDATE athena_settings SET ads_sure = true WHERE company_id = 'c5878eaf-4ab1-405b-b1a1-4e77fb9e207d';

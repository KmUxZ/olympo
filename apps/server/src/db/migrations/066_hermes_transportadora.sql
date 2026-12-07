-- Hermes · transportadora con la que debe salir cada pedido, como viene en la hoja importada
-- (columna «TRANSPORTADORA MAYOR EFECTIVIDAD» de la hoja de LogiGho). Código de LogiGho: INTERRAPIDISIMO, ENVIA, TCC, SERVIENTREGA;
-- si la hoja trae otra cosa, queda el texto tal cual y la guía pide elegirla.
ALTER TABLE hermes_orders ADD COLUMN wanted_carrier text NOT NULL DEFAULT '';

-- Hermes · las guías quietas tienen su propia bandeja: salen de «Te toca», donde quedan los clientes y lo demás por atender.
-- Solo se quita el aviso que puso la guía quieta; si el cliente escribió después, el motivo es otro y no se toca.
UPDATE hermes_orders SET attention = false, attention_reason = '', updated_at = now()
 WHERE attention AND attention_reason LIKE 'La guía lleva % sin moverse: llamar a %';
CREATE INDEX hermes_orders_guia_quieta ON hermes_orders (company_id, guide_platform_at) WHERE status IN ('despachado', 'en_reparto') AND guide_platform <> '';

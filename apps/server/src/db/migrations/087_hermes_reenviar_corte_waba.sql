-- Hermes · una sola vez: vuelve a poner en cola los mensajes que Pancake rechazó con «waba_1999667» en el corte
-- del 16 de diciembre (8:41–8:49 pm), salvo los que el pedido ya recibió después con la misma plantilla.
UPDATE hermes_messages m SET status = 'en_cola', attempts = 0, error = '', next_attempt_at = now()
 WHERE m.status = 'fallido' AND m.error LIKE '%waba_1999667%'
   AND NOT EXISTS (SELECT 1 FROM hermes_messages x WHERE x.order_id = m.order_id AND x.template = m.template
                    AND x.status = 'enviado' AND x.created_at > m.created_at);

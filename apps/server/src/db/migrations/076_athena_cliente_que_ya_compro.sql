-- Cuándo se le confirmó a este cliente su último pedido (lo cerró un vendedor en el chat o lo registró Athena) antes de la
-- conversación de ahora. Con eso Athena sabe que no es un cliente nuevo y no le vuelve a vender cuando escribe por su pedido.
ALTER TABLE athena_conversations ADD COLUMN IF NOT EXISTS prior_sale_at timestamptz;

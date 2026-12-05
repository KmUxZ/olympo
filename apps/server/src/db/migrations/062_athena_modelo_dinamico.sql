-- Athena · modelo dinámico: el modelo económico atiende todo y, solo en los turnos difíciles, ese mensaje lo responde uno más capaz.
ALTER TABLE athena_settings ADD COLUMN boost_enabled boolean NOT NULL DEFAULT false;   -- apagado hasta que la empresa lo encienda
ALTER TABLE athena_settings ADD COLUMN boost_daily_limit int NOT NULL DEFAULT 50;      -- tope de turnos al día con el modelo más capaz

// Athena · modelo dinámico. El modelo económico responde todo; en un turno difícil ese mensaje lo responde uno más capaz
// y el siguiente vuelve al económico. Solo aplica si la empresa lo encendió y su modelo base es el económico.
import { complaintByWords } from './brain.ts';

export const BASE_MODEL = 'claude-haiku-5-5';
export const BOOST_MODEL = 'claude-sonnet-5-5';

export interface BoostSignals {
  /** Lo último que escribió el cliente en este turno. */
  customerText: string;
  /** Veces seguidas que guardar_datos devolvió que algo falta o está mal en esta conversación. */
  dataTrouble: number;
}

/** El modelo de este turno y, si subió, por qué. */
export function pickModel(base: string, enabled: boolean, s: BoostSignals): { model: string; boost?: string } {
  if (!enabled || base !== BASE_MODEL) return { model: base };
  if (s.customerText && complaintByWords(s.customerText).complaint) return { model: BOOST_MODEL, boost: 'cliente molesto' };
  if (s.dataTrouble >= 2) return { model: BOOST_MODEL, boost: 'datos del pedido enredados' };
  return { model: base };
}

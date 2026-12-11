// Athena · qué vista ve cada rol en Catálogo y Ajustes.
// El supervisor (el jefe de la empresa) ve la compacta. El administrador ve la completa y puede pasar a la compacta
// para ver lo mismo que su cliente. La vista solo cambia la presentación: los permisos los decide el servidor.
import { useState } from 'react';
import { useAuth } from '../../auth';

const KEY = 'olympo.athena.vista';

export function useAthenaView(): { full: boolean; isAdmin: boolean; setFull: (full: boolean) => void } {
  const { me } = useAuth();
  const isAdmin = me?.user.role === 'admin';
  const [full, setFullState] = useState<boolean>(() => {
    try { return localStorage.getItem(KEY) !== 'compacta'; } catch { return true; }
  });
  const setFull = (v: boolean) => {
    setFullState(v);
    try { localStorage.setItem(KEY, v ? 'completa' : 'compacta'); } catch { /* sin almacenamiento */ }
  };
  return { full: isAdmin && full, isAdmin, setFull };
}

/** Selector de vista: solo lo ve el administrador. */
export function ViewSwitch({ full, setFull }: { full: boolean; setFull: (full: boolean) => void }) {
  return (
    <div className="chips view-switch" role="group" aria-label="Vista">
      <button type="button" aria-pressed={full} onClick={() => setFull(true)}>Vista completa</button>
      <button type="button" aria-pressed={!full} onClick={() => setFull(false)}>Vista compacta</button>
    </div>
  );
}

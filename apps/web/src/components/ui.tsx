import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent, ReactNode } from 'react';
import type { ApiError } from '../lib/api';
import { useNow } from '../lib/api';
import { ago, fmtTimeSec, LIVE_STATE, MINUTE_STATE, pesosDigits, withDots } from '../lib/format';
import { Emblem, PRODUCT_INFO } from './brand';

export function PageHead({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children && <div className="actions">{children}</div>}
    </div>
  );
}

/** Número que cuenta hasta su valor al aparecer y cada vez que cambia. */
function CountUp({ value }: { value: number }) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      from.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    const origin = from.current;
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 800);
      setShown(Math.round(origin + (value - origin) * (1 - Math.pow(1 - t, 3))));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      from.current = value;
    };
  }, [value]);
  return <>{shown.toLocaleString('es-CO')}</>;
}

/** Fondo del encabezado en el tema Olimpo: una constelación que se dibuja, la cumbre y la niebla. Decorativo. */
function HeroArt() {
  return (
    <div className="hero-art" aria-hidden="true">
      <svg className="hero-stars" viewBox="330 0 670 260" preserveAspectRatio="xMaxYMin slice">
        <path d="M420 44 L492 70 L548 38 L610 82 L668 56" />
        <path d="M492 70 L510 128 L574 150" />
        <circle cx="420" cy="44" r="2.2" /><circle cx="492" cy="70" r="2.8" /><circle cx="548" cy="38" r="2" /><circle cx="610" cy="82" r="2.6" /><circle cx="668" cy="56" r="2" /><circle cx="510" cy="128" r="2" /><circle cx="574" cy="150" r="2.4" />
        <circle cx="760" cy="30" r="1.4" /><circle cx="860" cy="64" r="1.6" /><circle cx="930" cy="26" r="1.2" /><circle cx="350" cy="110" r="1.3" />
      </svg>
      <svg className="hero-peak" viewBox="0 0 620 200" preserveAspectRatio="xMaxYMax slice">
        <defs>
          <linearGradient id="olimpo-far" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style={{ stopColor: 'var(--peak-far)', stopOpacity: 0.9 }} /><stop offset="1" style={{ stopColor: 'var(--peak-fade)', stopOpacity: 0 }} /></linearGradient>
          <linearGradient id="olimpo-near" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style={{ stopColor: 'var(--metal-hi)', stopOpacity: 0.7 }} /><stop offset=".25" style={{ stopColor: 'var(--peak-near)', stopOpacity: 0.8 }} /><stop offset="1" style={{ stopColor: 'var(--peak-fade)', stopOpacity: 0 }} /></linearGradient>
        </defs>
        <path d="M0 200 L120 120 L190 150 L290 70 L360 128 L440 96 L620 200Z" fill="url(#olimpo-far)" />
        <path d="M210 200 L400 40 L452 84 L486 62 L620 170 L620 200Z" fill="url(#olimpo-near)" />
        <path d="M400 40 L452 84 L486 62" fill="none" style={{ stroke: 'var(--metal-hi)' }} strokeOpacity=".6" strokeWidth="1" />
      </svg>
      <div className="hero-mist" />
    </div>
  );
}

/** Cabecera de pantalla con la identidad de Argos: título, acciones y hasta tres o cuatro indicadores clave. */
export function PageHero({ title, subtitle, kpis = [], children, tone }: { title: string; subtitle?: string; kpis?: { label: string; value: ReactNode }[]; children?: ReactNode; /** color del producto: Hermes usa el azul */ tone?: 'hermes' | 'athena' | 'zeus' }) {
  return (
    <section className={`hero compact ${tone ?? ''}`} aria-label={title}>
      <HeroArt />
      <div className="hero-main">
        <span className="hero-eyebrow"><Emblem product={tone ?? 'argos'} />{PRODUCT_INFO[tone ?? 'argos'].name} · {PRODUCT_INFO[tone ?? 'argos'].tagline}</span>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
        {children && <div className="hero-actions">{children}</div>}
      </div>
      {kpis.length > 0 && (
        <div className="hero-kpis">
          {kpis.map((k) => (
            <div className="hero-kpi" key={k.label}><b>{typeof k.value === 'number' ? <CountUp value={k.value} /> : k.value}</b><span>{k.label}</span></div>
          ))}
        </div>
      )}
    </section>
  );
}

export function Badge({ tone = '', children }: { tone?: string; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function StatePill({ state }: { state: string }) {
  const s = LIVE_STATE[state] ?? { label: state, tone: '', help: '' };
  return (
    <span className={`badge ${s.tone}`} title={s.help}>
      {s.label}
    </span>
  );
}

/**
 * Casilla de pesos: «99900» y «99.900» son lo mismo. Una casilla numérica del navegador toma el punto como decimal
 * y guardaba 170 al escribir «170.000». Entrega solo dígitos; el mínimo y el máximo se aplican al salir de la casilla.
 */
export function PesosInput({ value, onChange, min = 0, max = 100_000_000, required, placeholder, style, label }: {
  value: string | number | null | undefined; onChange: (digits: string) => void; min?: number; max?: number;
  required?: boolean; placeholder?: string; style?: CSSProperties; label?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const after = useRef<number | null>(null);
  const [, redraw] = useState(0);
  const digits = typeof value === 'number' ? String(Math.round(value)) : pesosDigits(value ?? '');
  const shown = withDots(digits);
  // Al poner los puntos, el cursor se queda junto a la cifra que se estaba editando.
  useLayoutEffect(() => {
    if (after.current === null || !ref.current) return;
    let pos = shown.length;
    for (let left = after.current; pos > 0 && left > 0; pos--) if (shown[pos - 1] !== '.') left--;
    if (shown[pos - 1] === '.') pos--;
    ref.current.setSelectionRange(pos, pos);
    after.current = null;
  });
  return (
    <input ref={ref} type="text" inputMode="numeric" autoComplete="off" aria-label={label} required={required} placeholder={placeholder} style={style} value={shown}
      onChange={(e) => {
        const text = e.target.value;
        after.current = text.slice(e.target.selectionStart ?? text.length).replace(/\D/g, '').length;
        redraw((n) => n + 1);
        onChange(pesosDigits(text).slice(0, 12));
      }}
      onBlur={() => { if (digits) { const n = Math.min(max, Math.max(min, Number(digits))); if (String(n) !== digits) onChange(String(n)); } }} />
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      {label}
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function ErrorNote({ error }: { error?: ApiError | string | null }) {
  if (!error) return null;
  return (
    <div className="alert danger" role="alert">
      {typeof error === 'string' ? error : error.message}
    </div>
  );
}

/**
 * Indicador de vigencia de los datos. Si la última actualización falló o es antigua,
 * lo dice de forma explícita en lugar de mostrar datos viejos como si fueran actuales.
 */
export function Freshness({ updatedAt, error, staleAfterMs = 45_000 }: { updatedAt?: number; error?: ApiError; staleAfterMs?: number }) {
  const now = useNow(5000);
  if (!updatedAt) return error ? <span className="fresh stale">No se pudieron cargar los datos</span> : null;
  const stale = Boolean(error) || now - updatedAt > staleAfterMs;
  return (
    <span className={`fresh ${stale ? 'stale' : ''}`} role="status">
      {stale ? `Datos desactualizados · última actualización ${fmtTimeSec(updatedAt)}` : `Actualizado ${ago(updatedAt, now)}`}
    </span>
  );
}

/** `side`: en vez de un cuadro centrado, una ficha que entra por la derecha y ocupa toda la pantalla en celular. */
export function Modal({ title, onClose, children, footer, wide, side }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; side?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // La ficha lateral deja la lista de atrás quieta: al cerrarla, la página sigue exactamente donde estaba.
    const y = window.scrollY;
    const overflow = document.body.style.overflow;
    if (side) document.body.style.overflow = 'hidden';
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button')?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (side) document.body.style.overflow = overflow;
      previous?.focus({ preventScroll: true });
      if (side) window.scrollTo(0, y);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className={`overlay ${side ? 'side' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''} ${side ? 'sheet' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="btn ghost" onClick={onClose} aria-label="Cerrar">
            Cerrar
          </button>
        </div>
        {children}
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** Formulario dentro de un modal: gestiona envío, estado de carga y error. */
export function FormModal({ title, submitLabel = 'Guardar', onClose, onSubmit, children, wide, side, footerStart }: { title: string; submitLabel?: string; onClose: () => void; onSubmit: () => Promise<void>; children: ReactNode; wide?: boolean; side?: boolean; /** Acción secundaria al inicio del pie, por ejemplo «Quitar». */ footerStart?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title={title} onClose={onClose} wide={wide} side={side}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <ErrorNote error={error} />
          {children}
        </div>
        <div className="modal-foot">
          {footerStart && <span className="modal-foot-start">{footerStart}</span>}
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Guardando…' : submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Loading() {
  return (
    <div className="skeleton" role="status" aria-label="Cargando…">
      <i /><i /><i /><i /><i />
    </div>
  );
}

export function Timeline({ segments }: { segments: { start: string; end: string; state: string }[] }) {
  if (!segments.length) return <div className="muted small">Aún no hay minutos registrados.</div>;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="timeline" role="img" aria-label="Línea de tiempo del turno">
        {segments.map((s, i) => {
          const minutes = Math.max(1, (new Date(s.end).getTime() - new Date(s.start).getTime()) / 60000);
          return <i key={i} className={`seg-${s.state}`} style={{ flex: minutes }} title={`${MINUTE_STATE[s.state]} · ${Math.round(minutes)} min`} />;
        })}
      </div>
      <div className="legend">
        {Object.entries(MINUTE_STATE).map(([key, label]) => (
          <span key={key}>
            <i className={`seg-${key}`} />
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * Sección plegable con un resumen que se lee estando cerrada.
 * El contenido se monta la primera vez que se abre (así no se piden datos que nadie mira) y después se conserva,
 * para no perder lo que se haya escrito al cerrarla.
 */
export function Section({ title, summary, badge, defaultOpen = false, id, children }: { title: string; summary?: ReactNode; badge?: ReactNode; defaultOpen?: boolean; id?: string; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const [mounted, setMounted] = useState(defaultOpen);
  return (
    <details className="card section" id={id} open={open} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; setOpen(o); if (o) setMounted(true); }}>
      <summary>
        <span className="section-title"><strong>{title}</strong>{!open && summary && <span className="section-summary">{summary}</span>}</span>
        {badge}
      </summary>
      {mounted && <div className="card-pad stack">{children}</div>}
    </details>
  );
}

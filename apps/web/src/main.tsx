import { StrictMode, Suspense, lazy, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import type { Role } from './auth';
import { Layout } from './Layout';
import { ChangePassword, Login } from './pages/Login';
import { Splash } from './components/brand';
import { api } from './lib/api';
import '@fontsource-variable/montserrat/wght.css';
import './styles/base.css';
import './styles/olimpo.css';
import './styles/premium.css';
import { applyTheme, preferredTheme } from './lib/theme';

// Cada pantalla se descarga cuando se abre: así la primera carga trae solo el marco y la pantalla de entrada.
const Dashboard = lazy(() => import('./pages/Dashboard').then((m) => ({ default: m.Dashboard })));
const Shifts = lazy(() => import('./pages/Shifts').then((m) => ({ default: m.Shifts })));
const MyShift = lazy(() => import('./pages/MyShift').then((m) => ({ default: m.MyShift })));
const Incidents = lazy(() => import('./pages/Incidents').then((m) => ({ default: m.Incidents })));
const Lines = lazy(() => import('./pages/Lines').then((m) => ({ default: m.Lines })));
const Users = lazy(() => import('./pages/Users').then((m) => ({ default: m.Users })));
const Audit = lazy(() => import('./pages/Audit').then((m) => ({ default: m.Audit })));
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));
const Privacy = lazy(() => import('./pages/Privacy').then((m) => ({ default: m.Privacy })));
const Platform = lazy(() => import('./pages/Platform').then((m) => ({ default: m.Platform })));
const Alarms = lazy(() => import('./pages/Alarms').then((m) => ({ default: m.Alarms })));
const Reports = lazy(() => import('./pages/Reports').then((m) => ({ default: m.Reports })));
const Agenda = lazy(() => import('./pages/Agenda').then((m) => ({ default: m.Agenda })));
const Messages = lazy(() => import('./pages/Messages').then((m) => ({ default: m.Messages })));
const Coaching = lazy(() => import('./pages/Coaching').then((m) => ({ default: m.Coaching })));
const Quality = lazy(() => import('./pages/Quality').then((m) => ({ default: m.Quality })));
const HermesOrders = lazy(() => import('./pages/hermes/Orders').then((m) => ({ default: m.HermesOrders })));
const HermesChats = lazy(() => import('./pages/hermes/Chats').then((m) => ({ default: m.HermesChats })));
const HermesBlocked = lazy(() => import('./pages/hermes/Blocked').then((m) => ({ default: m.HermesBlocked })));
const HermesIncidents = lazy(() => import('./pages/hermes/Incidents').then((m) => ({ default: m.HermesIncidents })));
const HermesReturns = lazy(() => import('./pages/hermes/Returns').then((m) => ({ default: m.HermesReturns })));
const HermesOffice = lazy(() => import('./pages/hermes/Office').then((m) => ({ default: m.HermesOffice })));
const HermesPanel = lazy(() => import('./pages/hermes/Panel').then((m) => ({ default: m.HermesPanel })));
const AthenaChats = lazy(() => import('./pages/athena/Chats').then((m) => ({ default: m.AthenaChats })));
const AthenaCatalog = lazy(() => import('./pages/athena/Catalog').then((m) => ({ default: m.AthenaCatalog })));
const AthenaSettings = lazy(() => import('./pages/athena/Settings').then((m) => ({ default: m.AthenaSettings })));
const AthenaLearning = lazy(() => import('./pages/athena/Learning').then((m) => ({ default: m.AthenaLearning })));
const AthenaAudit = lazy(() => import('./pages/athena/Audit').then((m) => ({ default: m.AthenaAudit })));
const AthenaMyChats = lazy(() => import('./pages/athena/MyChats').then((m) => ({ default: m.AthenaMyChats })));
const ZeusCustomers = lazy(() => import('./pages/zeus/Customers').then((m) => ({ default: m.ZeusCustomers })));
const ZeusRepurchase = lazy(() => import('./pages/zeus/Repurchase').then((m) => ({ default: m.ZeusRepurchase })));
const ZeusFollowups = lazy(() => import('./pages/zeus/Followups').then((m) => ({ default: m.ZeusFollowups })));
const InstallGuide = lazy(() => import('./pages/InstallGuide').then((m) => ({ default: m.InstallGuide })));

applyTheme(preferredTheme());

/**
 * Puerta de entrada de las vendedoras: sin la extensión conectada, Argos no puede registrar su turno,
 * así que primero ven la guía de instalación. Se abre sola cuando la extensión inicia sesión.
 */
function ExtensionGate({ active, children }: { active: boolean; children: React.ReactNode }) {
  const [state, setState] = useState<'checking' | 'needed' | 'open'>(active ? 'checking' : 'open');
  useEffect(() => {
    if (!active) return setState('open');
    if (sessionStorage.getItem('argos.guia.omitida') === '1') return setState('open');
    api<{ connected: boolean }>('GET', '/api/argos/extension/status').then((s) => setState(s.connected ? 'open' : 'needed')).catch(() => setState('open'));
  }, [active]);
  if (state === 'checking') return <Splash />;
  if (state === 'needed') {
    return (
      <InstallGuide
        gate
        onDone={() => {
          try { sessionStorage.setItem('argos.guia.omitida', '1'); } catch { /* sin almacenamiento: se entra igual */ }
          setState('open');
        }}
      />
    );
  }
  return <>{children}</>;
}

function Only({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  const { me } = useAuth();
  // El servidor aplica los permisos; esto solo evita mostrar pantallas que responderían "sin permiso".
  return me && roles.includes(me.user.role) ? <>{children}</> : <Navigate to="/" replace />;
}

function App() {
  const { me, loading } = useAuth();
  if (loading) return <Splash />;
  if (!me) return <Login />;
  if (me.user.mustChangePassword) return <ChangePassword forced />;
  // Cada empresa ve solo los productos que tiene contratados.
  const has = (p: string) => me.company.products.includes(p);
  const home = has('argos') ? (me.user.role === 'seller' ? '/mi-turno' : '/dashboard') : has('hermes') ? '/hermes/pedidos' : has('athena') ? (me.user.role === 'seller' ? '/mis-chats' : '/athena/conversaciones') : '/usuarios';
  return (
    <ExtensionGate active={me.user.role === 'seller' && has('argos') && !me.support}>
    <Routes>
      <Route element={<Layout />}>
        {has('argos') && (
          <>
            <Route path="/dashboard" element={<Only roles={['admin', 'supervisor']}><Dashboard /></Only>} />
            <Route path="/mi-turno" element={<MyShift />} />
            <Route path="/novedades" element={<Incidents />} />
            <Route path="/turnos" element={<Only roles={['admin', 'supervisor']}><Shifts /></Only>} />
            <Route path="/lineas" element={<Only roles={['admin', 'supervisor']}><Lines /></Only>} />
            <Route path="/configuracion" element={<Only roles={['admin']}><Settings /></Only>} />
            <Route path="/agenda" element={<Agenda />} />
            <Route path="/mensajes" element={<Messages />} />
            <Route path="/acompanamiento" element={<Coaching />} />
            <Route path="/calidad" element={<Quality />} />
            <Route path="/reportes" element={<Only roles={['admin', 'supervisor']}><Reports /></Only>} />
            <Route path="/alarmas" element={<Only roles={['admin', 'supervisor']}><Alarms /></Only>} />
            <Route path="/que-se-registra" element={<Privacy />} />
            <Route path="/instalar-extension" element={<InstallGuide />} />
          </>
        )}
        {has('hermes') && (
          <>
            <Route path="/hermes/chats" element={<Only roles={['admin', 'supervisor']}><HermesChats /></Only>} />
            <Route path="/hermes/pedidos" element={<HermesOrders />} />
            <Route path="/hermes/novedades" element={<Only roles={['admin', 'supervisor']}><HermesIncidents /></Only>} />
            <Route path="/hermes/devoluciones" element={<Only roles={['admin', 'supervisor']}><HermesReturns /></Only>} />
            <Route path="/hermes/oficina" element={<Only roles={['admin', 'supervisor']}><HermesOffice /></Only>} />
            <Route path="/hermes/bloqueados" element={<Only roles={['admin', 'supervisor']}><HermesBlocked /></Only>} />
            <Route path="/hermes/panel" element={<Only roles={['admin', 'supervisor']}><HermesPanel /></Only>} />
          </>
        )}
        {has('athena') && (
          <>
            <Route path="/athena/conversaciones" element={<Only roles={['admin', 'supervisor']}><AthenaChats /></Only>} />
            <Route path="/athena/catalogo" element={<Only roles={['admin', 'supervisor']}><AthenaCatalog /></Only>} />
            <Route path="/athena/aprendizajes" element={<Only roles={['admin', 'supervisor']}><AthenaLearning /></Only>} />
            <Route path="/athena/auditoria" element={<Only roles={['admin', 'supervisor']}><AthenaAudit /></Only>} />
            <Route path="/athena/ajustes" element={<Only roles={['admin', 'supervisor']}><AthenaSettings /></Only>} />
            <Route path="/mis-chats" element={<Only roles={['seller']}><AthenaMyChats /></Only>} />
          </>
        )}
        {has('zeus') && (
          <>
            <Route path="/zeus" element={<Navigate to={me.user.role === 'seller' ? '/zeus/seguimientos' : '/zeus/clientes'} replace />} />
            <Route path="/zeus/clientes" element={<Only roles={['admin', 'supervisor']}><ZeusCustomers /></Only>} />
            <Route path="/zeus/recompra" element={<Only roles={['admin', 'supervisor']}><ZeusRepurchase /></Only>} />
            <Route path="/zeus/seguimientos" element={<ZeusFollowups />} />
          </>
        )}
        <Route path="/usuarios" element={<Only roles={['admin']}><Users /></Only>} />
        <Route path="/auditoria" element={<Only roles={['admin']}><Audit /></Only>} />
        {me.user.isPlatformAdmin && <Route path="/plataforma" element={<Platform />} />}
        <Route path="*" element={<Navigate to={home} replace />} />
      </Route>
    </Routes>
    </ExtensionGate>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        {/* Lo que carga fuera del marco (la guía de instalación) espera aquí. */}
        <Suspense fallback={<Splash />}><App /></Suspense>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);

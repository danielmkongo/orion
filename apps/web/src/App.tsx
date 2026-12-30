import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '@/store/auth.store';
import { PWAInstallPrompt } from '@/components/ui/PWAInstallPrompt';
import { AppLayout, PageLoading } from '@/components/layout/AppLayout';
import { LoginPage } from '@/pages/LoginPage';

/** Each page is its own download, so signing in does not wait for the map or the page builder. */
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) =>
  lazy(() => load().then(m => ({ default: m[name] })));

const RegisterPage = page(() => import('@/pages/RegisterPage'), 'RegisterPage');
const DashboardPage = page(() => import('@/pages/DashboardPage'), 'DashboardPage');
const DevicesPage = page(() => import('@/pages/DevicesPage'), 'DevicesPage');
const DeviceDetailPage = page(() => import('@/pages/DeviceDetailPage'), 'DeviceDetailPage');
const MapPage = page(() => import('@/pages/MapPage'), 'MapPage');
const AlertsPage = page(() => import('@/pages/AlertsPage'), 'AlertsPage');
const ControlPage = page(() => import('@/pages/ControlPage'), 'ControlPage');
const RulesPage = page(() => import('@/pages/RulesPage'), 'RulesPage');
const OtaPage = page(() => import('@/pages/OtaPage'), 'OtaPage');
const UsersPage = page(() => import('@/pages/UsersPage'), 'UsersPage');
const SettingsPage = page(() => import('@/pages/SettingsPage'), 'SettingsPage');
const ReportsPage = page(() => import('@/pages/ReportsPage'), 'ReportsPage');
const ExplorePage = page(() => import('@/pages/ExplorePage'), 'ExplorePage');
const AnalyticsPage = page(() => import('@/pages/AnalyticsPage'), 'AnalyticsPage');
const ShareViewPage = page(() => import('@/pages/ShareViewPage'), 'ShareViewPage');
const PagesPage = page(() => import('@/pages/PagesPage'), 'PagesPage');
const PageBuilderPage = page(() => import('@/pages/PageBuilderPage'), 'PageBuilderPage');
const PagePreviewPage = page(() => import('@/pages/PagePreviewPage'), 'PagePreviewPage');
const OverseerPage = page(() => import('@/pages/OverseerPage'), 'OverseerPage');

function Guard({ signedIn, children }: { signedIn: boolean; children: ReactNode }) {
  const isAuthenticated = useAuthStore(s => s.isAuthenticated);
  if (isAuthenticated !== signedIn) return <Navigate to={signedIn ? '/login' : '/dashboard'} replace />;
  return <>{children}</>;
}

/** The server enforces this too; here it only avoids showing an empty page. */
function OverseerOnly({ children }: { children: ReactNode }) {
  const allowed = useAuthStore(s => s.user?.isPlatformAdmin);
  if (allowed === undefined) return <PageLoading />; // still asking the server
  return allowed ? <>{children}</> : <Navigate to="/dashboard" replace />;
}

/** Telemetry became Explore; links and bookmarks made before keep working. */
function OldTelemetry() {
  return <Navigate to={`/explore${useLocation().search}`} replace />;
}

function AdminOnly({ children }: { children: ReactNode }) {
  const role = useAuthStore(s => s.user?.role);
  return role === 'admin' || role === 'super_admin' ? <>{children}</> : <Navigate to="/dashboard" replace />;
}

export default function App() {
  return (
    <>
      <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/login" element={<Guard signedIn={false}><LoginPage /></Guard>} />
          <Route path="/register" element={<Guard signedIn={false}><RegisterPage /></Guard>} />
          <Route path="/s/:token" element={<ShareViewPage />} />

          <Route path="/" element={<Guard signedIn><AppLayout /></Guard>}>
            <Route index element={<Navigate to="/dashboard" replace />} />
            <Route path="dashboard" element={<DashboardPage />} />
            <Route path="devices" element={<DevicesPage />} />
            <Route path="devices/:id" element={<DeviceDetailPage />} />
            <Route path="map" element={<MapPage />} />
            <Route path="explore" element={<ExplorePage />} />
            <Route path="telemetry" element={<OldTelemetry />} />
            <Route path="alerts" element={<AlertsPage />} />
            <Route path="control" element={<ControlPage />} />
            <Route path="rules" element={<RulesPage />} />
            <Route path="ota" element={<OtaPage />} />
            <Route path="reports" element={<ReportsPage />} />
            <Route path="analytics" element={<AnalyticsPage />} />
            <Route path="users" element={<AdminOnly><UsersPage /></AdminOnly>} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="pages" element={<PagesPage />} />
            <Route path="pages/:id" element={<PageBuilderPage />} />
            <Route path="pages/:id/preview" element={<PagePreviewPage />} />
            <Route path="overseer" element={<OverseerOnly><OverseerPage /></OverseerOnly>} />
          </Route>

          <Route path="*" element={<Navigate to="/dashboard" replace />} />
        </Routes>
      </Suspense>
      <PWAInstallPrompt />
    </>
  );
}

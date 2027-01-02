import { lazy, Suspense, useEffect } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { useAuth } from "./auth/useAuth";
import RequireAuth from "./auth/RequireAuth";
import {
  loadAppShell,
  loadDashboard,
  loadFeatureSeoPage,
  loadJobEditor,
  loadLanding,
  loadMcpDocs,
  loadNewJob,
} from "./lib/routePreload";

const AppShell = lazy(loadAppShell);
const Billing = lazy(() => import("./pages/Billing"));
const Dashboard = lazy(loadDashboard);
const FeatureSeoPage = lazy(loadFeatureSeoPage);
const ForgotPassword = lazy(() => import("./pages/ForgotPassword"));
const JobEditor = lazy(loadJobEditor);
const Landing = lazy(loadLanding);
const Login = lazy(() => import("./pages/Login"));
const McpDocs = lazy(loadMcpDocs);
const NewJob = lazy(loadNewJob);
const Privacy = lazy(() => import("./pages/Privacy"));
const Refund = lazy(() => import("./pages/Refund"));
const Register = lazy(() => import("./pages/Register"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
const Settings = lazy(() => import("./pages/Settings"));
const Terms = lazy(() => import("./pages/Terms"));

function PageLoader() {
  return (
    <div className="grid min-h-screen place-items-center bg-surface">
      <span className="spinner" role="status" aria-label="Loading" />
    </div>
  );
}

function HomeRoute() {
  const { me, isLoading } = useAuth();

  // Warm the home route chunk in parallel with auth resolution to avoid serial waterfalls.
  useEffect(() => {
    if (!isLoading) return;
    void loadLanding();
    void loadAppShell();
    void loadDashboard();
  }, [isLoading]);

  if (isLoading) {
    return <PageLoader />;
  }

  return me ? <AppShell /> : <Landing />;
}

export default function AppRoutes() {
  return (
    <Suspense fallback={<PageLoader />}>
      <Routes>
        <Route path="/landing" element={<Landing />} />
        <Route
          path="/podcast-audio-enhancer"
          element={<FeatureSeoPage slug="podcast-audio-enhancer" />}
        />
        <Route
          path="/noise-reduction"
          element={<FeatureSeoPage slug="noise-reduction" />}
        />
        <Route
          path="/audio-enhancement"
          element={<FeatureSeoPage slug="audio-enhancement" />}
        />
        <Route
          path="/arabic-transcription"
          element={<FeatureSeoPage slug="arabic-transcription" />}
        />
        <Route path="/mcp" element={<McpDocs />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/refund" element={<Refund />} />
        <Route path="/login/*" element={<Login />} />
        <Route path="/register/*" element={<Register />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/" element={<HomeRoute />}>
          <Route index element={<Dashboard />} />
        </Route>
        <Route
          element={
            <RequireAuth>
              <AppShell />
            </RequireAuth>
          }
        >
          <Route path="new" element={<NewJob />} />
          <Route path="jobs/:id" element={<JobEditor />} />
          <Route path="billing" element={<Billing />} />
          <Route path="settings" element={<Settings />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

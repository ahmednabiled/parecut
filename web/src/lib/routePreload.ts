export const loadAppShell = () => import("../components/AppShell");
export const loadDashboard = () => import("../pages/Dashboard");
export const loadJobEditor = () => import("../pages/JobEditor");
export const loadLanding = () => import("../pages/Landing");
export const loadMcpDocs = () => import("../pages/McpDocs");
export const loadNewJob = () => import("../pages/NewJob");

export function prefetchJobEditor(): void {
  void loadJobEditor();
}

export function prefetchMcpDocs(): void {
  void loadMcpDocs();
}

export function prefetchNewJob(): void {
  void loadNewJob();
}

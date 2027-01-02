import { DurableObject } from "cloudflare:workers";

interface ContainerPort {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

interface ContainerHandle {
  running: boolean;
  images: { base: unknown };
  start(options: {
    image: unknown;
    instance?: string;
    enableInternet?: boolean;
    env?: Record<string, string>;
  }): void;
  setInactivityTimeout(ms: number): Promise<void>;
  getTcpPort(port: number): ContainerPort;
  monitor(): Promise<void>;
}

interface DurableObjectStateWithContainer extends DurableObjectState {
  container?: ContainerHandle;
}

interface Env {
  PARECUT_CONTAINER: DurableObjectNamespace;
  CF_VERSION_METADATA?: { id?: string };
  PARECUT_APP_ENV: string;
  PARECUT_PUBLIC_BASE_URL: string;
  PARECUT_TRUST_PROXY_HEADERS: string;
  PARECUT_STORAGE_BACKEND: string;
  PARECUT_R2_BUCKET: string;
  PARECUT_R2_REGION: string;
  PARECUT_PIPELINE_RUNNER: string;
  PARECUT_EMAIL_FROM: string;
  PARECUT_SEED_DEMO?: string;
  PARECUT_SECRET_KEY?: string;
  PARECUT_DATABASE_URL?: string;
  PARECUT_R2_ACCOUNT_ID?: string;
  PARECUT_R2_ACCESS_KEY_ID?: string;
  PARECUT_R2_SECRET_ACCESS_KEY?: string;
  PARECUT_R2_ENDPOINT_URL?: string;
  PARECUT_RUNPOD_API_KEY?: string;
  PARECUT_RUNPOD_AUDIO_ENDPOINT_ID?: string;
  PARECUT_RUNPOD_SEPARATE_ENDPOINT_ID?: string;
  PARECUT_CLERK_PUBLISHABLE_KEY?: string;
  PARECUT_CLERK_SECRET_KEY?: string;
  PARECUT_RESEND_API_KEY?: string;
  PARECUT_PADDLE_ENVIRONMENT?: string;
  PARECUT_PADDLE_CLIENT_TOKEN?: string;
  PARECUT_PADDLE_WEBHOOK_SECRET?: string;
  PARECUT_PADDLE_PRICE_PACK_2?: string;
  PARECUT_PADDLE_PRICE_PACK_5?: string;
  PARECUT_PADDLE_PRICE_PACK_10?: string;
  PARECUT_PADDLE_PRICE_PACK_25?: string;
  PARECUT_PADDLE_PRICE_PACK_50?: string;
  PARECUT_PADDLE_PRICE_PACK_100?: string;
  PARECUT_DEEPSEEK_API_KEY?: string;
  PARECUT_DEEPSEEK_BASE_URL?: string;
  PARECUT_DEEPSEEK_MODEL?: string;
}

const PORT = 8000;
const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000;

const FORWARDED_ENV_KEYS: ReadonlyArray<keyof Env> = [
  "PARECUT_APP_ENV",
  "PARECUT_PUBLIC_BASE_URL",
  "PARECUT_TRUST_PROXY_HEADERS",
  "PARECUT_STORAGE_BACKEND",
  "PARECUT_R2_BUCKET",
  "PARECUT_R2_REGION",
  "PARECUT_PIPELINE_RUNNER",
  "PARECUT_EMAIL_FROM",
  "PARECUT_SEED_DEMO",
  "PARECUT_SECRET_KEY",
  "PARECUT_DATABASE_URL",
  "PARECUT_R2_ACCOUNT_ID",
  "PARECUT_R2_ACCESS_KEY_ID",
  "PARECUT_R2_SECRET_ACCESS_KEY",
  "PARECUT_R2_ENDPOINT_URL",
  "PARECUT_RUNPOD_API_KEY",
  "PARECUT_RUNPOD_AUDIO_ENDPOINT_ID",
  "PARECUT_RUNPOD_SEPARATE_ENDPOINT_ID",
  "PARECUT_CLERK_PUBLISHABLE_KEY",
  "PARECUT_CLERK_SECRET_KEY",
  "PARECUT_RESEND_API_KEY",
  "PARECUT_PADDLE_ENVIRONMENT",
  "PARECUT_PADDLE_CLIENT_TOKEN",
  "PARECUT_PADDLE_WEBHOOK_SECRET",
  "PARECUT_PADDLE_PRICE_PACK_2",
  "PARECUT_PADDLE_PRICE_PACK_5",
  "PARECUT_PADDLE_PRICE_PACK_10",
  "PARECUT_PADDLE_PRICE_PACK_25",
  "PARECUT_PADDLE_PRICE_PACK_50",
  "PARECUT_PADDLE_PRICE_PACK_100",
  "PARECUT_DEEPSEEK_API_KEY",
  "PARECUT_DEEPSEEK_BASE_URL",
  "PARECUT_DEEPSEEK_MODEL",
];

function collectContainerEnv(env: Env): Record<string, string> {
  const result: Record<string, string> = { PORT: String(PORT) };
  for (const key of FORWARDED_ENV_KEYS) {
    const value = env[key];
    if (typeof value === "string" && value.length > 0) {
      result[key] = value;
    }
  }
  return result;
}

export class ParecutContainer extends DurableObject<Env> {
  private starting: Promise<void> | undefined;
  private monitoring: Promise<void> | undefined;

  constructor(ctx: DurableObjectStateWithContainer, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(() =>
        container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS),
      );
      this.observeExit();
    }
  }

  async fetch(request: Request): Promise<Response> {
    this.starting ??= this.startAndWaitForPort().finally(() => {
      this.starting = undefined;
    });
    await this.starting;

    const incomingUrl = new URL(request.url);
    const targetUrl = new URL(request.url);
    targetUrl.protocol = "http:";
    targetUrl.host = "container";

    const headers = new Headers(request.headers);
    headers.set("x-forwarded-proto", incomingUrl.protocol.replace(":", ""));
    headers.set("x-forwarded-host", incomingUrl.host);
    headers.delete("host");

    const forwarded = new Request(targetUrl, {
      method: request.method,
      headers,
      body:
        request.method === "GET" || request.method === "HEAD"
          ? undefined
          : request.body,
      redirect: "manual",
    });

    const container = (this.ctx as DurableObjectStateWithContainer).container!;
    return container.getTcpPort(PORT).fetch(forwarded);
  }

  private async startAndWaitForPort(): Promise<void> {
    const container = (this.ctx as DurableObjectStateWithContainer).container!;
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: "standard-1",
        enableInternet: true,
        env: collectContainerEnv(this.env),
      });
    }
    this.observeExit();
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    const port = container.getTcpPort(PORT);
    for (let attempt = 0; attempt < 350; attempt++) {
      try {
        const response = await port.fetch("http://container/api/health", {
          signal: AbortSignal.timeout(1500),
        });
        await response.body?.cancel();
        if (response.ok) return;
      } catch {
        // Container is still running alembic migrations / booting uvicorn.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Parecut container did not become ready on port 8000");
  }

  private observeExit(): void {
    if (this.monitoring) return;
    const container = (this.ctx as DurableObjectStateWithContainer).container!;
    this.monitoring = container
      .monitor()
      .then(() => console.log("Parecut container exited"))
      .catch((error: unknown) =>
        console.error("Parecut container exited with error:", error),
      )
      .finally(() => {
        this.monitoring = undefined;
      });
    this.ctx.waitUntil(this.monitoring);
  }
}

const SEO_STATIC_FILES = new Set([
  "/favicon.png",
  "/robots.txt",
  "/sitemap.xml",
  "/llms.txt",
  "/site.webmanifest",
]);

const SEO_PUBLIC_ROUTES = new Set([
  "/",
  "/podcast-audio-enhancer",
  "/noise-reduction",
  "/audio-enhancement",
  "/arabic-transcription",
  "/mcp",
  "/terms",
  "/privacy",
  "/refund",
  "/landing",
]);

function normalizePathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname || "/";
}

function isEdgeCacheableRequest(request: Request, url: URL): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return false;
  }
  // Never cache Range/partial requests or authenticated API traffic at the edge.
  if (request.headers.has("range")) {
    return false;
  }
  const path = url.pathname;
  if (
    path.startsWith("/assets/") ||
    path.startsWith("/brand/") ||
    SEO_STATIC_FILES.has(path) ||
    path === "/api/auth/config" ||
    (path.startsWith("/media/") && !path.endsWith(".mp4"))
  ) {
    return true;
  }
  // Public SPA shell HTML routes are identical for all users; auth is client-side.
  if (!path.startsWith("/api/") && !path.startsWith("/media/")) {
    return true;
  }
  return false;
}

function edgeCacheTtlSeconds(pathname: string): number {
  if (pathname.startsWith("/assets/")) return 31_536_000;
  if (
    pathname.startsWith("/brand/") ||
    pathname.startsWith("/media/") ||
    pathname === "/favicon.png"
  ) {
    return 604_800;
  }
  if (SEO_STATIC_FILES.has(pathname)) return 3600;
  if (pathname === "/api/auth/config") return 300;
  return 300;
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === "www.parecut.com") {
      url.hostname = "parecut.com";
      return Response.redirect(url.toString(), 301);
    }

    const versionTag = env.CF_VERSION_METADATA?.id ?? "v1";
    const cacheable = isEdgeCacheableRequest(request, url);
    let cacheKey: Request | null = null;
    const edgeCache =
      cacheable && typeof caches !== "undefined" ? caches.default : null;

    const isStaticOrApi =
      url.pathname.startsWith("/assets/") ||
      url.pathname.startsWith("/brand/") ||
      url.pathname.startsWith("/media/") ||
      url.pathname === "/api/auth/config" ||
      url.pathname.includes(".");
    const isSpaHtml = cacheable && !isStaticOrApi;

    if (edgeCache) {
      const keyedUrl = new URL(url.toString());
      // Keep separate edge cache entries per public SEO route so route-specific
      // server-injected titles, canonicals, and JSON-LD stay exact, while
      // collapsing private/dynamic app routes onto one shared SPA entry.
      if (isSpaHtml) {
        const normalized = normalizePathname(url.pathname);
        keyedUrl.pathname = SEO_PUBLIC_ROUTES.has(normalized)
          ? normalized
          : "/__spa_index__";
        keyedUrl.search = "";
      }
      const acceptEncoding = (request.headers.get("accept-encoding") || "").toLowerCase();
      keyedUrl.searchParams.set("__v", versionTag);
      keyedUrl.searchParams.set("__e", acceptEncoding.includes("gzip") ? "gz" : "raw");
      cacheKey = new Request(keyedUrl.toString(), { method: "GET" });

      try {
        const cached = await edgeCache.match(cacheKey);
        if (cached) {
          const hitHeaders = new Headers(cached.headers);
          hitHeaders.set("x-parecut-cache", "HIT");
          // Keep SPA HTML revalidating at the browser while Cloudflare edge caches per deploy version.
          if (isSpaHtml) {
            hitHeaders.set("cache-control", "no-cache");
          }
          if (request.method === "HEAD") {
            return new Response(null, {
              status: cached.status,
              statusText: cached.statusText,
              headers: hitHeaders,
            });
          }
          return new Response(cached.body, {
            status: cached.status,
            statusText: cached.statusText,
            headers: hitHeaders,
          });
        }
      } catch {
        // Fall through to origin container if edge cache lookup fails.
      }
    }

    const id = env.PARECUT_CONTAINER.idFromName(`parecut-prod-${versionTag}`);
    const stub = env.PARECUT_CONTAINER.get(id);
    const response = await stub.fetch(request);

    if (
      edgeCache &&
      cacheKey &&
      request.method === "GET" &&
      response.status === 200 &&
      !response.headers.has("set-cookie")
    ) {
      const ttl = edgeCacheTtlSeconds(url.pathname);
      const cacheHeaders = new Headers(response.headers);
      cacheHeaders.set("cache-control", `public, max-age=${ttl}`);
      cacheHeaders.delete("vary");
      const toCache = new Response(response.clone().body, {
        status: response.status,
        statusText: response.statusText,
        headers: cacheHeaders,
      });
      ctx.waitUntil(
        edgeCache.put(cacheKey, toCache).catch(() => undefined),
      );
    }

    if (isSpaHtml && response.status === 200) {
      const browserHeaders = new Headers(response.headers);
      browserHeaders.set("cache-control", "no-cache");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: browserHeaders,
      });
    }

    return response;
  },
};

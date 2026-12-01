# Deploying Parecut Behind Cloudflare (Dockerized API + SPA + R2 + RunPod)

Parecut's web/API container runs FastAPI, serves the built React SPA (`web/dist`), invokes `ffmpeg`/`ffprobe` for waveform peaks and media metadata, and holds live SSE streams and RunPod pollers in-process. Because Cloudflare Workers cannot run `ffmpeg` or long-lived Python worker pools natively, the recommended production topology is:

- **Cloudflare DNS & Proxy** in front of your custom domain (`https://parecut.app` or `https://app.parecut.app`)
- **Cloudflare R2** for media uploads, stems, transcripts, and peak caches
- **Dockerized API + SPA** (`Dockerfile` at repo root) on Fly.io, Railway, Render, or a VPS (`--workers 1`)
- **Managed PostgreSQL** (Neon, Supabase, Railway, or Fly Postgres)
- **RunPod Serverless** (`parecut-audio`) for GPU audio inference

---

## 1. Cloudflare R2 Storage

1. In the **Cloudflare Dashboard → R2 Object Storage**, create a private bucket (for example, `parecut-prod`).
2. Create an **R2 API Token** with **Object Read & Write** permissions scoped to `parecut-prod`.
3. Note the values for your app environment:
   - `PARECUT_STORAGE_BACKEND=r2`
   - `PARECUT_R2_BUCKET=parecut-prod`
   - `PARECUT_R2_ACCOUNT_ID=<your-account-id>`
   - `PARECUT_R2_ENDPOINT_URL=https://<your-account-id>.r2.cloudflarestorage.com`
   - `PARECUT_R2_ACCESS_KEY_ID=<token-access-key>`
   - `PARECUT_R2_SECRET_ACCESS_KEY=<token-secret-key>`
   - `PARECUT_R2_REGION=auto`

---

## 2. Managed PostgreSQL

Provision a PostgreSQL database and copy the connection string.

- `app/db.py` and `alembic/env.py` automatically normalize `postgres://` and `postgresql://` URLs to `postgresql+asyncpg://`.
- The root `Dockerfile` installs the `postgres` extra (`asyncpg`) and runs `uv run alembic upgrade head` on container boot before starting `uvicorn`.

---

## 3. RunPod Serverless Checklist (`parecut-audio`)

In your **RunPod Console → Serverless → `parecut-audio` → Manage → Edit endpoint**:

1. **Container Disk**: Set to at least **15–20 GB** (the worker writes temporary 48 kHz WAVs across denoise, dereverb, enhance, and stem separation stages; 5 GB can fill up on long recordings).
2. **Environment Variables**:
   - `PARECUT_WORKER_PROGRESS=1` *(enables live stage percentage updates over SSE)*
   - `PARECUT_GPU_STAGES=noise_reduction,enhance,separate_music` *(optional; already the worker default)*
3. **Timeouts**:
   - Execution timeout: `14400` (matches `PARECUT_RUNPOD_JOB_TIMEOUT_SECONDS=14400`)
   - FlashBoot: enabled
4. **Account Billing & Security**:
   - Enable **MFA** on your RunPod account.
   - Enable **Auto-Pay** or keep sufficient balance so active jobs do not fail.

---

## 4. Deploy the Web/API Container (`Dockerfile`)

Deploy the root `Dockerfile` to a single-instance container host (Fly.io, Railway, Render, or Docker on a VPS).

> **Important:** Keep **`--workers 1` and 1 replica** while SSE events (`InMemoryEventBroker`), rate limiting (`RateLimiter`), and RunPod pollers run in-process. The root `Dockerfile` already enforces `--workers 1`.

Set the following production environment variables:

```env
PARECUT_APP_ENV=prod
PARECUT_SECRET_KEY=<32+ random characters, e.g. openssl rand -hex 32>
PARECUT_PUBLIC_BASE_URL=https://app.parecut.app
PARECUT_TRUST_PROXY_HEADERS=true
PARECUT_SEED_DEMO=false

PARECUT_DATABASE_URL=postgresql://...
PARECUT_STORAGE_BACKEND=r2
PARECUT_R2_ACCOUNT_ID=...
PARECUT_R2_ACCESS_KEY_ID=...
PARECUT_R2_SECRET_ACCESS_KEY=...
PARECUT_R2_BUCKET=parecut-prod
PARECUT_R2_ENDPOINT_URL=https://<account-id>.r2.cloudflarestorage.com
PARECUT_R2_REGION=auto

PARECUT_PIPELINE_RUNNER=runpod
PARECUT_RUNPOD_API_KEY=...
PARECUT_RUNPOD_AUDIO_ENDPOINT_ID=...

PARECUT_SIGNUP_BONUS_MINUTES=100
```

### Verify container health after deploy

- `GET https://app.parecut.app/api/health` → `{"status":"ok"}`
- `GET https://app.parecut.app/api/ready` → `{"status":"ready"}`

---

## 5. Cloudflare DNS, SSL/TLS & Upload Limits

1. **DNS**: Point your domain/subdomain (e.g. `app.parecut.app`) to your container host (`CNAME` or `A` record) with **Proxied (orange cloud)** enabled.
2. **SSL/TLS**: Set **SSL/TLS → Overview** to **Full (strict)** so traffic between Cloudflare and your origin is encrypted end-to-end.
3. **SSE Live Progress (`/api/jobs/{id}/events`)**:
   - Cloudflare proxies `text/event-stream` automatically; FastAPI/sse-starlette emits a keepalive ping every 15 seconds (`ping=15`) so Cloudflare does not time out idle connections.
   - Ensure you do **not** create Cache Rules that cache `/api/*`.
4. **Upload Body Size Limit (Important)**:
   - Cloudflare's **Free and Pro** plans enforce a **100 MB maximum HTTP request body** on proxied (`orange cloud`) traffic.
   - Because browser uploads currently `PUT` to `/api/uploads/{token}`, keep one of these two configurations:
     - **Option A (Simplest with Cloudflare Proxy)**: Set `PARECUT_MAX_UPLOAD_BYTES=104857600` (100 MB) in production so users get a clear validation message instead of a Cloudflare `413` error.
     - **Option B (Up to 2 GB uploads)**: Turn off Cloudflare Proxy (**DNS only / grey cloud**) for the app subdomain (letting your origin host terminate TLS directly), or switch browser uploads to direct presigned R2 URLs with R2 CORS configured.

---

## 6. Google OAuth & Password Reset Email

### Google OAuth

1. Open **Google Cloud Console → APIs & Services → Credentials** and create an **OAuth 2.0 Client ID** (Web application).
2. Add your Authorized JavaScript origin:
   - `https://app.parecut.app`
3. Add your Authorized Redirect URI:
   - `https://app.parecut.app/api/auth/google/callback`
4. Set in production environment:
   - `PARECUT_GOOGLE_CLIENT_ID=...`
   - `PARECUT_GOOGLE_CLIENT_SECRET=...`

Once both are set, **Continue with Google** automatically appears on `/login` and `/register`.

### Password Reset Emails (Resend)

1. Verify your sending domain in **Resend** and create an API key.
2. Set in production environment:
   - `PARECUT_RESEND_API_KEY=re_...`
   - `PARECUT_EMAIL_FROM=Parecut <no-reply@parecut.app>`

Without `PARECUT_RESEND_API_KEY`, reset links are logged to server stdout (`LogEmailSender`), which is intended for local dev only.

import { SignIn } from "@clerk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, apiFetch } from "../api/client";
import type { AuthConfig, SessionUser } from "../api/types";
import { useAuth } from "../auth/useAuth";
import AuthLayout from "../components/AuthLayout";
import Icon from "../components/Icon";

export default function Login() {
  const { clerkEnabled } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const rawNext = params.get("next");
  const next =
    rawNext && rawNext.startsWith("/") && !rawNext.startsWith("//")
      ? rawNext
      : "/";
  const oauthError = params.get("error");
  const bannerError =
    error ?? (oauthError === "oauth_denied" ? "Google sign-in was canceled." : null);

  const authConfigQuery = useQuery<AuthConfig>({
    queryKey: ["auth-config"],
    queryFn: () => apiFetch<AuthConfig>("/api/auth/config"),
    retry: false,
    staleTime: 60_000,
  });

  const googleEnabled = authConfigQuery.data?.google_enabled ?? false;
  const demoEnabled = authConfigQuery.data?.demo_enabled ?? false;

  async function loginWith(targetEmail: string, targetPassword: string) {
    setError(null);
    setPending(true);
    try {
      const data = await apiFetch<SessionUser>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: targetEmail.trim(),
          password: targetPassword,
        }),
      });
      queryClient.setQueryData(["me"], data);
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
      navigate(next, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Unable to sign in. Try again.");
    } finally {
      setPending(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!email.trim()) {
      setError("Enter your email address.");
      return;
    }
    if (!password) {
      setError("Enter your password.");
      return;
    }
    void loginWith(email, password);
  }

  function signInDemo() {
    setEmail("demo@parecut.app");
    setPassword("parecut-demo");
    void loginWith("demo@parecut.app", "parecut-demo");
  }

  if (clerkEnabled) {
    return (
      <AuthLayout
        title="Sign in to Parecut"
        subtitle="Your jobs, stems, and cut specifications are waiting."
      >
        <div className="flex justify-center">
          <SignIn
            routing="path"
            path="/login"
            signUpUrl="/register"
            fallbackRedirectUrl={next}
          />
        </div>
        {demoEnabled ? (
          <div className="mt-6 border-t border-outline-variant pt-5">
            {bannerError ? (
              <p
                role="alert"
                className="mb-3 rounded-lg border border-error/25 bg-error-container px-3.5 py-2.5 text-[13px] text-on-error-container"
              >
                {bannerError}
              </p>
            ) : null}
            <button
              type="button"
              disabled={pending}
              onClick={signInDemo}
              className="inline-flex h-10 w-full items-center justify-center rounded-full border border-outline px-5 text-[13px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high disabled:opacity-50"
            >
              {pending ? "Signing in..." : "Use demo account"}
            </button>
          </div>
        ) : null}
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Sign in to Parecut"
      subtitle="Your jobs, stems, and cut specifications are waiting."
    >
      {googleEnabled ? (
        <div className="mb-6">
          <a
            href={`/api/auth/google/start?next=${encodeURIComponent(next)}`}
            className="inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-[20px] border border-outline px-6 text-sm font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className="size-4 shrink-0 fill-current"
            >
              <path d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27 3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10 5.35 0 9.25-3.67 9.25-9.09 0-1.15-.15-1.81-.15-1.81z" />
            </svg>
            Continue with Google
          </a>
          <div className="mt-6 flex items-center gap-3">
            <span className="h-px flex-1 bg-outline-variant" />
            <span className="text-[12px] text-on-surface-variant">or</span>
            <span className="h-px flex-1 bg-outline-variant" />
          </div>
        </div>
      ) : null}

      <form onSubmit={submit} className="space-y-5" noValidate>
        <div>
          <label
            htmlFor="email"
            className="mb-2 block text-[13px] font-medium text-on-surface-variant"
          >
            Email
          </label>
          <input
            id="email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="h-12 w-full rounded border border-outline bg-surface-container-lowest/70 px-4 text-[15px] text-on-surface transition-[border-color,background-color] duration-150 ease-standard hover:border-on-surface-variant focus:border-on-surface"
          />
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <label
              htmlFor="password"
              className="block text-[13px] font-medium text-on-surface-variant"
            >
              Password
            </label>
            <Link
              to="/forgot-password"
              className="text-[12px] text-on-surface-variant underline decoration-outline-variant underline-offset-4 transition-colors duration-150 ease-standard hover:text-on-surface hover:decoration-on-surface"
            >
              Forgot password?
            </Link>
          </div>
          <div className="relative">
            <input
              id="password"
              type={showPassword ? "text" : "password"}
              required
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="h-12 w-full rounded border border-outline bg-surface-container-lowest/70 pl-4 pr-11 text-[15px] text-on-surface transition-[border-color,background-color] duration-150 ease-standard hover:border-on-surface-variant focus:border-on-surface"
            />
            <button
              type="button"
              onClick={() => setShowPassword((current) => !current)}
              aria-label={showPassword ? "Hide characters" : "Show characters"}
              className="absolute right-2 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-full text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              <Icon
                name={showPassword ? "visibility_off" : "visibility"}
                size={18}
              />
            </button>
          </div>
        </div>

        {bannerError ? (
          <p
            role="alert"
            className="rounded-lg border border-error/25 bg-error-container px-4 py-3 text-sm text-on-error-container"
          >
            {bannerError}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={pending}
          className="h-11 w-full rounded-[20px] bg-primary px-6 text-sm font-semibold text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? "Signing in…" : "Sign in"}
        </button>

        {demoEnabled ? (
          <button
            type="button"
            disabled={pending}
            onClick={signInDemo}
            className="h-11 w-full rounded-[20px] border border-outline px-6 text-sm font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high disabled:cursor-not-allowed disabled:opacity-50"
          >
            Use demo account
          </button>
        ) : null}
      </form>

      <p className="mt-7 text-sm text-on-surface-variant">
        New to Parecut?{" "}
        <Link
          to="/register"
          className="font-medium text-on-surface underline decoration-outline underline-offset-4 transition-colors duration-150 ease-standard hover:decoration-on-surface"
        >
          Create an account
        </Link>
      </p>
    </AuthLayout>
  );
}

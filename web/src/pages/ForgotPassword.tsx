import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ApiError, apiFetch } from "../api/client";
import AuthLayout from "../components/AuthLayout";

export default function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || !trimmed.includes("@")) {
      setError("Enter a valid email address.");
      return;
    }
    setError(null);
    setSent(null);
    setPending(true);
    try {
      const res = await apiFetch<{ detail: string }>("/api/auth/forgot-password", {
        method: "POST",
        body: JSON.stringify({ email: trimmed }),
      });
      setSent(res.detail);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to send reset link. Try again.",
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthLayout
      title="Reset your password"
      subtitle="Enter your account email and we will send a time-limited reset link."
    >
      <form onSubmit={submit} className="space-y-5" noValidate>
        <div>
          <label
            htmlFor="reset-email"
            className="mb-2 block text-[13px] font-medium text-on-surface-variant"
          >
            Email
          </label>
          <input
            id="reset-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className="h-12 w-full rounded border border-outline bg-transparent px-4 text-[15px] text-on-surface transition-[border-color,background-color] duration-150 ease-standard hover:border-on-surface-variant focus:border-on-surface"
          />
        </div>

        {sent ? (
          <p
            role="status"
            className="rounded-lg border border-outline-variant bg-surface-container-high px-4 py-3 text-sm text-on-surface"
          >
            {sent}
          </p>
        ) : null}

        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-error/25 bg-error-container px-4 py-3 text-sm text-on-error-container"
          >
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={pending}
          className="h-11 w-full rounded-[20px] bg-primary px-6 text-sm font-semibold text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? "Sending link…" : "Send reset link"}
        </button>
      </form>

      <p className="mt-7 text-sm text-on-surface-variant">
        Remembered it?{" "}
        <Link
          to="/login"
          className="font-medium text-on-surface underline decoration-outline underline-offset-4 transition-colors duration-150 ease-standard hover:decoration-on-surface"
        >
          Back to sign in
        </Link>
      </p>
    </AuthLayout>
  );
}

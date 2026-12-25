import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ApiError, apiFetch } from "../api/client";
import type { CheckoutResponse, ProfileResponse, TopUpPack } from "../api/types";
import { useAuth } from "../auth/useAuth";
import CreditAmount from "../components/CreditAmount";
import { formatCredits } from "../lib/credits";
import { openPaddleOverlay } from "../lib/paddle";

const PACK_ESTIMATES: Record<string, string> = {
  pack_2: "~6 full 10-min videos",
  pack_5: "~16 full 10-min videos",
  pack_10: "~35 full 10-min videos",
  pack_25: "~90 full 10-min videos",
  pack_50: "~190 full 10-min videos",
  pack_100: "~400 full 10-min videos",
};

const EFFECT_RATES = [
  { name: "Noise reduction (DeepFilterNet3)", value: "1", suffix: "/ min" },
  { name: "Music separation (Demucs)", value: "2", suffix: "/ min" },
  { name: "Speaker separation (Nemotron diarization)", value: "2", suffix: "/ min" },
  {
    name: "Transcribe & rough cut (WhisperX / Arabic dialect)",
    value: "2–3",
    suffix: "/ min (1–2 langs)",
  },
  {
    name: "AI enhancement (Sidon 48 kHz + Condenser voicing)",
    value: "3–4",
    suffix: "/ min (with De-Reverb)",
  },
];

const REASON_LABELS: Record<string, string> = {
  signup_bonus: "Welcome bonus",
  job_reserve: "Effect reserved",
  job_settle: "Job settled",
  job_refund: "Failed job refund",
  credit_topup: "Credit top-up",
};

function formatLedgerReason(reason: string): string {
  if (reason.startsWith("paddle_topup:")) return "Credit top-up (Paddle)";
  if (reason.startsWith("paddle_refund:")) return "Credit refund (Paddle)";
  return REASON_LABELS[reason] ?? reason;
}

const DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatDate(value: string): string {
  return DATE_FORMATTER.format(new Date(value));
}

export default function Billing() {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const profileQuery = useQuery<ProfileResponse>({
    queryKey: ["profile"],
    queryFn: () => apiFetch<ProfileResponse>("/api/profile"),
  });

  const packsQuery = useQuery<TopUpPack[]>({
    queryKey: ["billing-packs"],
    queryFn: () => apiFetch<TopUpPack[]>("/api/billing/packs"),
  });

  const checkoutMutation = useMutation({
    mutationFn: (packId: string) =>
      apiFetch<CheckoutResponse>("/api/billing/checkout", {
        method: "POST",
        body: JSON.stringify({ pack_id: packId }),
      }),
    onSuccess: async (res) => {
      setError(null);
      if (
        res.status === "ready" &&
        res.provider === "paddle" &&
        res.client_token &&
        res.price_id
      ) {
        try {
          setNotice(null);
          await openPaddleOverlay({
            environment:
              res.environment === "sandbox" ? "sandbox" : "production",
            clientToken: res.client_token,
            priceId: res.price_id,
            customerEmail: res.customer_email,
            customData: res.custom_data,
            onCompleted: () => {
              setNotice(
                "Payment complete! Your credits are being added to your balance.",
              );
              const refresh = () => {
                void queryClient.invalidateQueries({ queryKey: ["profile"] });
                void queryClient.invalidateQueries({ queryKey: ["me"] });
              };
              refresh();
              window.setTimeout(refresh, 2500);
            },
          });
          return;
        } catch (err) {
          setError(
            err instanceof Error
              ? err.message
              : "Unable to open Paddle checkout. Try again.",
          );
          return;
        }
      }
      setNotice(res.message);
    },
    onError: (err) => {
      setNotice(null);
      setError(
        err instanceof ApiError
          ? err.message
          : "Unable to start checkout. Try again.",
      );
    },
  });

  const balance =
    profileQuery.data?.profile.credit_balance_minutes ??
    me?.profile.credit_balance_minutes ??
    0;
  const ledger = profileQuery.data?.ledger ?? [];
  const packs = packsQuery.data ?? [];

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[32px] font-semibold leading-10 tracking-[-0.02em]">
            Credits &amp; Top-Up
          </h1>
          <p className="mt-2 max-w-[56ch] text-[15px] leading-6 text-on-surface-variant">
            Pay-as-you-go processing credits. Top-up packs never expire and
            failed runs are refunded automatically.
          </p>
        </div>
        <Link
          to="/"
          className="text-sm text-on-surface-variant underline decoration-outline underline-offset-4 transition-colors duration-150 ease-standard hover:text-on-surface hover:decoration-on-surface"
        >
          Back to dashboard
        </Link>
      </div>

      <section className="mt-8 rounded-xl border border-outline-variant bg-surface-container p-6">
        <p className="text-[13px] text-on-surface-variant">Available balance</p>
        <p className="mt-2 font-mono text-[40px] font-medium leading-none tracking-[-0.03em]">
          {formatCredits(balance)}
          <span className="ml-2 font-sans text-sm font-normal tracking-normal text-on-surface-variant">
            credits
          </span>
        </p>
        <p className="mt-3 text-[13px] text-on-surface-variant">
          100 credits = $0.50 base value (200 credits per $1). Every effect
          shows its exact credit cost before running.
        </p>
      </section>

      {notice ? (
        <p
          role="status"
          className="mt-6 rounded-lg border border-outline-variant bg-surface-container-high px-4 py-3 text-sm text-on-surface"
        >
          {notice}
        </p>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="mt-6 rounded-lg border border-error/25 bg-error-container px-4 py-3 text-sm text-on-error-container"
        >
          {error}
        </p>
      ) : null}

      <section className="mt-10">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[22px] font-medium leading-7 tracking-[-0.01em]">
            Top-up packs
          </h2>
          <span className="text-[12px] text-on-surface-variant">
            One-time · Never expire
          </span>
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {packs.map((pack) => {
            const perCredit = (pack.price_usd / pack.credits).toFixed(4);
            const busy =
              checkoutMutation.isPending &&
              checkoutMutation.variables === pack.id;
            const featured = pack.id === "pack_10";
            const estimate =
              PACK_ESTIMATES[pack.id] ??
              `~${Math.round(pack.credits / 60)} full 10-min videos`;
            return (
              <article
                key={pack.id}
                className={`flex flex-col justify-between rounded-xl border p-5 transition-colors duration-150 ease-standard ${
                  featured
                    ? "border-outline bg-surface-container-high"
                    : "border-outline-variant bg-surface-container hover:border-outline/70"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-2xl font-semibold text-on-surface">
                      ${pack.price_usd}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {featured ? (
                        <span className="rounded-lg border border-outline px-2 py-0.5 text-[11px] font-medium text-on-surface">
                          Popular
                        </span>
                      ) : null}
                      {pack.bonus_percent > 0 ? (
                        <span className="rounded-lg bg-primary px-2 py-0.5 font-mono text-[11px] font-medium text-on-primary">
                          +{pack.bonus_percent}% bonus
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <p className="mt-3 font-mono text-lg text-on-surface">
                    {pack.credits.toLocaleString()} credits
                  </p>
                  <p className="mt-1 font-mono text-[12px] text-on-surface-variant">
                    ${perCredit} / credit
                  </p>
                  <p className="mt-2 text-[12px] text-on-surface-variant">
                    {estimate}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={checkoutMutation.isPending}
                  onClick={() => checkoutMutation.mutate(pack.id)}
                  className={`mt-5 h-10 w-full rounded-[20px] px-4 text-sm transition-colors duration-150 ease-standard disabled:cursor-not-allowed disabled:opacity-50 ${
                    featured
                      ? "bg-primary font-semibold text-on-primary hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
                      : "border border-outline font-medium text-on-surface hover:bg-surface-container-high"
                  }`}
                >
                  {busy ? "Preparing…" : `Buy $${pack.price_usd} pack`}
                </button>
              </article>
            );
          })}
        </div>
      </section>

      <div className="mt-10 grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-outline-variant bg-surface-container p-6">
          <h2 className="text-[16px] font-medium text-on-surface">
            Compute-weighted rates
          </h2>
          <p className="mt-1 text-[13px] text-on-surface-variant">
            Audio duration rounds up to whole minutes (1 minute minimum).
          </p>
          <dl className="mt-4 divide-y divide-outline-variant">
            {EFFECT_RATES.map((item) => (
              <div
                key={item.name}
                className="flex flex-wrap items-baseline justify-between gap-2 py-3 text-[13px]"
              >
                <dt className="text-on-surface">{item.name}</dt>
                <dd className="font-mono text-on-surface-variant">
                <CreditAmount value={item.value} suffix={item.suffix} size={13} />
              </dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="rounded-xl border border-outline-variant bg-surface-container p-6">
          <h2 className="text-[16px] font-medium text-on-surface">
            Recent credit activity
          </h2>
          {ledger.length === 0 ? (
            <p className="mt-4 text-[13px] text-on-surface-variant">
              No credit transactions yet.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-outline-variant">
              {ledger.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-center justify-between gap-3 py-3 text-[13px]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-on-surface">
                      {formatLedgerReason(entry.reason)}
                    </p>
                    <p className="font-mono text-[11px] text-on-surface-variant">
                      {formatDate(entry.created_at)}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 font-mono text-[13px] ${
                      entry.delta_minutes > 0
                        ? "text-on-surface"
                        : "text-on-surface-variant"
                    }`}
                  >
                    {entry.delta_minutes > 0 ? "+" : ""}
                    <CreditAmount
                      value={formatCredits(entry.delta_minutes)}
                      size={13}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

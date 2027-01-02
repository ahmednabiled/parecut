import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { usePageSeo } from "../lib/seo";
import Icon from "./Icon";

export default function LegalLayout({
  title,
  updatedAt,
  children,
}: {
  title: string;
  updatedAt: string;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  usePageSeo({
    title: `${title} | Parecut`,
    description: `${title} for Parecut AI audio enhancement, podcast noise reduction, and rough-cut preparation.`,
    canonicalPath: pathname || "/",
  });

  return (
    <div className="min-h-screen bg-surface text-on-surface antialiased">
      <header className="sticky top-0 z-30 border-b border-outline-variant/60 bg-surface/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between gap-4 px-6">
          <Link to="/" className="shrink-0">
            <img
              src="/brand/login-logo.png"
              alt="Parecut"
              width={572}
              height={600}
              decoding="async"
              className="h-9 w-auto"
            />
          </Link>
          <Link
            to="/"
            className="inline-flex h-9 items-center gap-1.5 rounded-full border border-outline px-4 text-[13px] font-medium text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
          >
            <Icon name="arrow_back" size={15} />
            Back to Parecut
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-6 py-14 sm:py-20">
        <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-on-surface-variant">
          Last updated · {updatedAt}
        </p>
        <h1 className="mt-3 text-[34px] font-semibold leading-[1.1] tracking-[-0.025em] sm:text-[44px]">
          {title}
        </h1>

        <div className="mt-10 space-y-8 text-[15px] leading-[1.7] text-on-surface-variant [&_h2]:mb-3 [&_h2]:text-[19px] [&_h2]:font-medium [&_h2]:text-on-surface [&_li]:ml-5 [&_li]:list-disc [&_strong]:font-medium [&_strong]:text-on-surface [&_ul]:mt-2 [&_ul]:space-y-1.5">
          {children}
        </div>
      </main>

      <footer className="border-t border-outline-variant/60 bg-surface">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-[13px] text-on-surface-variant">
          <div className="flex items-center gap-4">
            <Link
              to="/"
              className="font-mono text-[12px] tracking-[0.22em] text-on-surface"
            >
              PARECUT
            </Link>
            <a
              href="mailto:hello@parecut.com"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              hello@parecut.com
            </a>
          </div>
          <nav
            aria-label="Legal navigation"
            className="flex flex-wrap items-center gap-5"
          >
            <Link
              to="/terms"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              Terms
            </Link>
            <Link
              to="/privacy"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              Privacy
            </Link>
            <Link
              to="/refund"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              Refund Policy
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}

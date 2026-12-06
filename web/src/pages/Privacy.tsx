import LegalLayout from "../components/LegalLayout";

export default function Privacy() {
  return (
    <LegalLayout title="Privacy Policy" updatedAt="December 2026">
      <section>
        <h2>1. Overview</h2>
        <p>
          This Privacy Policy explains how Parecut (<strong>parecut.com</strong>
          ) collects, uses, and protects your information when you use our web
          application and AI audio processing services.
        </p>
      </section>

      <section>
        <h2>2. Information We Collect</h2>
        <ul>
          <li>
            <strong>Account information:</strong> Your email address, display
            name, and authentication identifiers managed via our authentication
            provider (Clerk).
          </li>
          <li>
            <strong>Project media &amp; outputs:</strong> Audio and video files
            you upload, plus the stems, waveforms, transcripts, and rough-cut
            files generated for your projects.
          </li>
          <li>
            <strong>Billing &amp; usage records:</strong> Credit balance,
            per-effect credit ledger entries, and transaction identifiers
            returned by Paddle. We never see or store your full credit card or
            PayPal credentials.
          </li>
          <li>
            <strong>Technical logs:</strong> Standard server request logs,
            error diagnostics, and session cookies required for security and
            rate limiting.
          </li>
        </ul>
      </section>

      <section>
        <h2>3. How We Use Your Information</h2>
        <ul>
          <li>
            Authenticate your account and maintain your active projects and
            credit balance.
          </li>
          <li>
            Process your uploaded audio/video files on GPU workers to produce
            denoised tracks, enhanced dialogue, stems, and transcripts.
          </li>
          <li>
            Fulfill credit pack purchases, handle automatic failure refunds, and
            provide customer support.
          </li>
          <li>
            Protect the service against abuse, fraud, and unauthorized access.
          </li>
        </ul>
      </section>

      <section>
        <h2>4. Third-Party Subprocessors</h2>
        <p>
          We rely on a focused set of infrastructure partners to operate
          Parecut:
        </p>
        <ul>
          <li>
            <strong>Cloudflare (R2, CDN, DNS):</strong> Encrypted object storage
            for project files and global edge delivery.
          </li>
          <li>
            <strong>RunPod:</strong> On-demand GPU compute for audio separation,
            enhancement, and transcription jobs.
          </li>
          <li>
            <strong>Clerk:</strong> User authentication and session management.
          </li>
          <li>
            <strong>Paddle:</strong> Merchant of Record payment processing,
            invoicing, and tax compliance.
          </li>
        </ul>
      </section>

      <section>
        <h2>5. Data Retention &amp; Deletion</h2>
        <p>
          Your uploaded media and generated outputs remain in your workspace so
          you can preview and download them. You can delete any project directly
          from the dashboard at any time, which removes its associated media
          files from storage. To request full account deletion or a copy of
          your data, email{" "}
          <a
            href="mailto:hello@parecut.com"
            className="text-on-surface underline decoration-outline underline-offset-4 hover:decoration-on-surface"
          >
            hello@parecut.com
          </a>
          .
        </p>
      </section>

      <section>
        <h2>6. Cookies</h2>
        <p>
          We use strictly necessary session and authentication cookies to keep
          you signed in and secure API requests. We do not sell personal data or
          run third-party ad-tracking cookies.
        </p>
      </section>

      <section>
        <h2>7. Contact</h2>
        <p>
          If you have any privacy questions or data requests, contact us at{" "}
          <a
            href="mailto:hello@parecut.com"
            className="text-on-surface underline decoration-outline underline-offset-4 hover:decoration-on-surface"
          >
            hello@parecut.com
          </a>
          .
        </p>
      </section>
    </LegalLayout>
  );
}

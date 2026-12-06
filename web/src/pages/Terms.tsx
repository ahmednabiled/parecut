import { Link } from "react-router-dom";
import LegalLayout from "../components/LegalLayout";

export default function Terms() {
  return (
    <LegalLayout title="Terms of Service" updatedAt="December 2026">
      <section>
        <h2>1. Agreement to Terms</h2>
        <p>
          By accessing or using Parecut (<strong>parecut.com</strong>), you agree
          to be bound by these Terms of Service. If you are using Parecut on
          behalf of a studio, agency, or organization, you represent that you
          have authority to bind that entity to these terms.
        </p>
      </section>

      <section>
        <h2>2. Description of Service</h2>
        <p>
          Parecut provides cloud-based AI audio engineering and rough-cut
          preparation tools, including noise reduction, voice enhancement, music
          and speaker stem separation, dialectal Arabic and English
          transcription, and editable rough-cut specifications (
          <code className="font-mono text-[13px] text-on-surface">
            ROUGH-CUT.md
          </code>
          ).
        </p>
      </section>

      <section>
        <h2>3. Accounts and Eligibility</h2>
        <p>
          You must provide accurate account information and keep your login
          credentials secure. You are responsible for all activity under your
          account. We may suspend or terminate accounts that violate these terms
          or abuse the service.
        </p>
      </section>

      <section>
        <h2>4. Pay-As-You-Go Credits &amp; Billing</h2>
        <p>
          Parecut operates on prepaid credit packs rather than recurring
          subscriptions. Credits are consumed only when you run an audio or
          transcription effect, calculated per rounded-up minute of audio.
        </p>
        <ul>
          <li>
            <strong>Merchant of Record:</strong> Our order process is conducted
            by our online reseller <strong>Paddle.com</strong>. Paddle.com is
            the Merchant of Record for all orders, handles customer service
            inquiries related to payments, and manages tax/VAT collection and
            returns.
          </li>
          <li>
            <strong>Automatic failure refunds:</strong> Credits are reserved
            when an effect starts and automatically refunded to your Parecut
            balance if a processing run fails.
          </li>
          <li>
            <strong>Credit expiration:</strong> Purchased credit packs do not
            expire while your account remains active.
          </li>
          <li>
            <strong>Refunds:</strong> Refunds are governed by our{" "}
            <Link
              to="/refund"
              className="text-on-surface underline decoration-outline underline-offset-4 hover:decoration-on-surface"
            >
              Refund Policy
            </Link>
            .
          </li>
        </ul>
      </section>

      <section>
        <h2>5. Your Content &amp; Ownership</h2>
        <p>
          You retain full ownership of all audio, video, transcripts, and
          exports you upload to or generate with Parecut. You grant Parecut a
          limited, temporary license solely to store, transcode, and process
          your files to deliver the requested outputs. We do not sell your media
          or use your private project files to train third-party AI models.
        </p>
      </section>

      <section>
        <h2>6. Acceptable Use</h2>
        <p>You agree not to use Parecut to:</p>
        <ul>
          <li>
            Upload content you do not have the legal right to process or
            distribute.
          </li>
          <li>
            Attempt to reverse-engineer, bypass rate limits, probe
            infrastructure, or disrupt service availability.
          </li>
          <li>
            Create abusive, unlawful, or non-consensual synthetic media or
            impersonations.
          </li>
        </ul>
      </section>

      <section>
        <h2>7. Service Availability &amp; Disclaimers</h2>
        <p>
          Parecut is provided &ldquo;as is&rdquo; and &ldquo;as available.&rdquo;
          While we strive for high uptime and studio-grade audio quality, AI
          transcription and separation results may vary depending on recording
          conditions. Always review generated cuts and exports before final
          publication.
        </p>
      </section>

      <section>
        <h2>8. Limitation of Liability</h2>
        <p>
          To the maximum extent permitted by law, Parecut and its operators
          shall not be liable for any indirect, incidental, special, or
          consequential damages, or loss of data or profits. Our aggregate
          liability for any claim arising from the service shall not exceed the
          amount you paid to Parecut in the twelve (12) months preceding the
          claim.
        </p>
      </section>

      <section>
        <h2>9. Changes &amp; Contact</h2>
        <p>
          We may update these Terms from time to time by posting a revised
          version on this page. Questions about these Terms can be sent to{" "}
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

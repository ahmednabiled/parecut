import LegalLayout from "../components/LegalLayout";

export default function Refund() {
  return (
    <LegalLayout title="Refund Policy" updatedAt="December 2026">
      <section>
        <h2>1. 14-Day Refund Window</h2>
        <p>
          All purchases on Parecut are processed by our Merchant of Record,{" "}
          <strong>Paddle.com</strong>. You may request a full refund within{" "}
          <strong>14 days</strong> of purchase for any credit pack that has not
          been used, in accordance with Paddle&rsquo;s Buyer Terms and
          applicable consumer protection laws.
        </p>
      </section>

      <section>
        <h2>2. Partially Used Credit Packs</h2>
        <p>
          Because Parecut incurs real-time GPU compute costs when audio
          processing or transcription runs execute, credits that have already
          been consumed on completed jobs are generally non-refundable. If you
          experienced a quality defect, billing error, or accidental purchase,
          reach out within 14 days and we will review your request fairly.
        </p>
      </section>

      <section>
        <h2>3. Automatic Refunds for Failed Jobs</h2>
        <p>
          If any Parecut effect (denoise, enhance, stem separation, or
          transcription) fails to complete due to a processing error, the
          reserved credits are{" "}
          <strong>automatically refunded to your Parecut credit balance</strong>{" "}
          immediately—no support ticket required.
        </p>
      </section>

      <section>
        <h2>4. How to Request a Refund</h2>
        <p>
          To request a refund, email{" "}
          <a
            href="mailto:hello@parecut.com"
            className="text-on-surface underline decoration-outline underline-offset-4 hover:decoration-on-surface"
          >
            hello@parecut.com
          </a>{" "}
          with your account email and Paddle order/invoice ID (or use the
          support link on your Paddle receipt). Approved refunds are issued back
          to your original payment method (card, PayPal, Apple Pay, or Google
          Pay) through Paddle and typically appear within 5–10 business days
          depending on your payment provider.
        </p>
      </section>
    </LegalLayout>
  );
}

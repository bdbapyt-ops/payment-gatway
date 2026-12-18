import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { api, asItems, asObject, displayValue } from "./api";
import { getStatus, poishaToBdt, safeSuccessUrl } from "./utils";

type CheckoutState = {
  data: unknown;
  status: string;
  successUrl: unknown;
  loading: boolean;
  error: string;
};

function isTerminalFailure(status: string) {
  return ["FAILED", "EXPIRED", "REJECTED", "CANCELLED"].includes(status);
}

function statusTitle(status: string) {
  if (status === "SMS_MATCHED") return "Payment Successful";
  if (status === "NOT_MATCHED") return "Transaction ID not matched";
  if (status === "PENDING_REVIEW") return "Payment under review";
  if (isTerminalFailure(status)) return "Payment not completed";
  return "Waiting for payment";
}

function receiverNumber(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  const account = asObject(value);
  return typeof account.number === "string" ? account.number : "";
}

export default function Checkout() {
  const { paymentId = "" } = useParams();
  const [checkout, setCheckout] = useState<CheckoutState>({
    data: null,
    status: "",
    successUrl: null,
    loading: true,
    error: "",
  });
  const [provider, setProvider] = useState("");
  const [trxId, setTrxId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [copyMessage, setCopyMessage] = useState("");

  const load = useCallback(async () => {
    setCheckout((previous) => ({ ...previous, loading: previous.data === null, error: "" }));
    try {
      const data = await api.checkout(paymentId);
      const payload = asObject(data);
      const status = getStatus(payload.status);
      setCheckout((previous) => ({
        ...previous,
        data,
        status: status || previous.status,
        successUrl: status === "SMS_MATCHED" ? payload.successUrl ?? null : previous.successUrl,
        loading: false,
        error: "",
      }));
    } catch (reason) {
      setCheckout((previous) => ({
        ...previous,
        loading: false,
        error: reason instanceof Error ? reason.message : "Unable to load payment.",
      }));
    }
  }, [paymentId]);

  const poll = useCallback(async () => {
    try {
      const response = await api.checkoutStatus(paymentId);
      const payload = asObject(response);
      const reportedStatus = getStatus(payload.status) || getStatus(response);
      setCheckout((previous) => {
        const status =
          previous.status === "NOT_MATCHED" && reportedStatus === "PENDING"
            ? previous.status
            : reportedStatus || previous.status;
        return {
          ...previous,
          status,
          successUrl: reportedStatus === "SMS_MATCHED" ? payload.successUrl ?? null : previous.successUrl,
          data: { ...asObject(previous.data), ...payload },
          error: "",
        };
      });
    } catch (reason) {
      setCheckout((previous) => ({
        ...previous,
        error: reason instanceof Error ? reason.message : "Unable to check payment status.",
      }));
    }
  }, [paymentId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!paymentId || !checkout.data || checkout.status === "SMS_MATCHED" || isTerminalFailure(checkout.status)) return;
    const intervalId = window.setInterval(() => void poll(), 3000);
    return () => window.clearInterval(intervalId);
  }, [paymentId, checkout.data, checkout.status, poll]);

  const payment = asObject(checkout.data);
  const methods = asItems(payment.methods).map(asObject);
  const providers = useMemo(
    () => Array.from(new Set(methods.map((method) => String(method.provider ?? "")).filter(Boolean))),
    [checkout.data],
  );
  useEffect(() => {
    if (providers.length && !providers.includes(provider)) setProvider(providers[0]);
  }, [provider, providers]);

  const selectedMethod = methods.find((method) => method.provider === provider);
  const selectedReceiver = receiverNumber(selectedMethod?.receiverAccount);
  const amountBdt = poishaToBdt(payment.amountPoisha);
  const successUrl = checkout.status === "SMS_MATCHED"
    ? safeSuccessUrl(checkout.successUrl, window.location.origin)
    : null;

  async function copyNumber() {
    if (!selectedReceiver) return;
    try {
      await navigator.clipboard.writeText(selectedReceiver);
      setCopyMessage("Receiver number copied.");
    } catch {
      setCopyMessage("Copy was unavailable. Select and copy the receiver number manually.");
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitError("");
    setSubmitting(true);
    try {
      const result = await api.submitCheckout(paymentId, provider, trxId.trim());
      const submitStatus = getStatus(asObject(result).status) || getStatus(result);
      if (submitStatus) {
        setCheckout((previous) => ({
          ...previous,
          status: submitStatus,
          successUrl: submitStatus === "SMS_MATCHED" ? asObject(result).successUrl ?? null : previous.successUrl,
        }));
      }
      setTrxId("");
      await poll();
    } catch (reason) {
      setSubmitError(reason instanceof Error ? reason.message : "Could not submit transaction ID.");
    } finally {
      setSubmitting(false);
    }
  }

  const showSubmissionForm =
    checkout.status !== "SMS_MATCHED" &&
    checkout.status !== "PENDING_REVIEW" &&
    !isTerminalFailure(checkout.status);

  return (
    <main className="checkout-page">
      <div className="checkout-brand"><span className="brand-mark">P</span><strong>Secure checkout</strong></div>
      <section className="checkout-card">
        {checkout.loading && <div role="status" className="state-inline">Loading payment details…</div>}
        {checkout.error && !checkout.data && (
          <div className="alert" role="alert">
            {checkout.error}<button className="text-button" onClick={() => void load()}>Try again</button>
          </div>
        )}
        {Boolean(checkout.data) && (
          <>
            <p className="eyebrow">PAYMENT REQUEST</p>
            <h1>{typeof payment.merchantName === "string" ? payment.merchantName : "Complete your payment"}</h1>
            <div className="checkout-amount">
              <span>Exact amount due</span>
              <strong>BDT {amountBdt}</strong>
            </div>
            <div
              className={`checkout-status ${checkout.status === "NOT_MATCHED" || isTerminalFailure(checkout.status) ? "failed" : checkout.status === "SMS_MATCHED" ? "matched" : ""}`}
              role="status"
            >
              <strong>{statusTitle(checkout.status)}</strong>
              <span>{checkout.status || "Status will update automatically."}</span>
              {checkout.status === "NOT_MATCHED" && <span>Check the transaction ID or provider, then submit again.</span>}
              {checkout.status === "PENDING_REVIEW" && <span>Your payment was received and is awaiting review.</span>}
              {checkout.error && <span className="status-note">Status refresh issue: {checkout.error}</span>}
            </div>

            {checkout.status === "SMS_MATCHED" ? (
              <section className="checkout-section payment-success" aria-labelledby="success-heading">
                <h2 id="success-heading">Payment Successful</h2>
                <dl className="payment-summary">
                  <div><dt>Amount</dt><dd>BDT {amountBdt}</dd></div>
                  <div><dt>Transaction ID</dt><dd>{displayValue(payment.trxId)}</dd></div>
                  <div><dt>Provider</dt><dd>{displayValue(payment.provider)}</dd></div>
                  <div><dt>Order ID</dt><dd>{displayValue(payment.orderId)}</dd></div>
                  <div><dt>Payment ID</dt><dd>{displayValue(payment.paymentId ?? paymentId)}</dd></div>
                </dl>
                <p className="muted">
                  Matched to an authorized device&apos;s incoming Money Received SMS candidate; this is not provider-side verification.
                </p>
                {successUrl ? (
                  <button className="button primary full" onClick={() => window.location.assign(successUrl)}>
                    Continue
                  </button>
                ) : (
                  <p className="muted">The server did not provide a valid success URL.</p>
                )}
              </section>
            ) : (
              <>
                {providers.length > 0 && (
                  <section className="checkout-section">
                    <h2>Choose payment provider</h2>
                    <label htmlFor="checkout-provider">Provider</label>
                    <select id="checkout-provider" value={provider} onChange={(event) => { setProvider(event.target.value); setCopyMessage(""); }}>
                      {providers.map((item) => <option key={item} value={item}>{item}</option>)}
                    </select>
                    {selectedReceiver && (
                      <div className="receiver-copy-row">
                        <div><span>Receiver number</span><strong>{selectedReceiver}</strong></div>
                        <button type="button" className="button secondary" onClick={() => void copyNumber()}>Copy number</button>
                      </div>
                    )}
                    {selectedReceiver && (
                      <p className="muted">
                        Open {provider}, choose Send Money, send the exact amount shown above to this receiver number, then enter the transaction ID from the confirmation SMS.
                      </p>
                    )}
                    {copyMessage && <p className="muted" role="status">{copyMessage}</p>}
                  </section>
                )}

                {showSubmissionForm && (
                  <form className="stack checkout-form" onSubmit={submit}>
                    <label htmlFor="trx-id">Transaction ID (TrxID)</label>
                    <input
                      id="trx-id"
                      name="trxId"
                      required
                      autoComplete="off"
                      value={trxId}
                      onChange={(event) => setTrxId(event.target.value)}
                    />
                    <p className="muted">Only enter the transaction ID. Never provide your PIN, password, or one-time code.</p>
                    {submitError && <p className="alert" role="alert">{submitError}</p>}
                    <button className="button primary full" disabled={submitting || !provider}>
                      {submitting ? "Checking payment…" : checkout.status === "NOT_MATCHED" ? "Retry transaction ID" : "Submit transaction ID"}
                    </button>
                  </form>
                )}
              </>
            )}
          </>
        )}
      </section>
      <p className="checkout-footer">Payment details and status are provided by the merchant's payment server.</p>
    </main>
  );
}

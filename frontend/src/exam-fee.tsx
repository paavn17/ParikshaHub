import { useEffect, useState } from "react";
import { CandidateSeat } from "./seat-allocation";

type Fee = {
  status: "not_submitted" | "unpaid" | "pending" | "paid" | "waived";
  amountPaise: number;
};

const feeUrl = "/api/applications/fee";
const rupees = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", maximumFractionDigits: 0,
});

async function feeResponse(response: Response): Promise<Fee> {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) {
    throw new Error(body?.error ?? "Could not check your exam fee. Try again.");
  }
  return body;
}

export function ExamFee() {
  const [fee, setFee] = useState<Fee>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (fee?.status && fee.status !== "pending") return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function readStatus() {
      try {
        const current = await feeResponse(await fetch(feeUrl, { signal: controller.signal }));
        if (controller.signal.aborted) return;
        setFee(current);
        setError("");
        if (current.status === "pending") timer = setTimeout(readStatus, 2000);
      } catch {
        if (!controller.signal.aborted) setError("Could not check your exam fee. Try again.");
      }
    }

    void readStatus();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [fee?.status, refresh]);

  async function pay() {
    setBusy(true);
    setError("");
    try {
      const current = await feeResponse(await fetch(feeUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }));
      setFee(current);
      if (current.status === "pending") setRefresh((value) => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not start payment. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const amount = fee && rupees.format(fee.amountPaise / 100);
  const canPay = fee?.status === "unpaid" || fee?.status === "pending";

  return (
    <>
      <section className="panel application-panel" aria-labelledby="fee-title">
        <h2 id="fee-title">Exam fee</h2>
        {!fee && !error && <p role="status">Checking your exam fee…</p>}
        {fee?.status === "unpaid" && <p>This is a simulated payment. No money will be charged.</p>}
        {fee?.status === "pending" && <p role="status">Payment pending. Waiting for gateway confirmation.</p>}
        {fee?.status === "paid" && <p role="status">Payment confirmed. {amount} paid.</p>}
        {fee?.status === "waived" && <p role="status">Fee waived. No payment required.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {canPay && <button type="button" onClick={pay} disabled={busy}>
          {busy ? "Processing payment…" : fee.status === "pending" ? "Retry payment" : `Pay ${amount}`}
        </button>}
        {error && !canPay && <button type="button" onClick={() => setRefresh((value) => value + 1)}>
          Check fee status
        </button>}
      </section>
      {(fee?.status === "paid" || fee?.status === "waived") && <CandidateSeat />}
    </>
  );
}

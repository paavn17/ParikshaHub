import { useEffect, useState } from "react";

const admitCardApi = "/api/applications/admit-cards";
type Batch = { queuedAt: string | null; finishedAt: string | null; failedCount: number | null };
type CardStatus = "waiting" | "queued" | "ready" | "failed";

async function readJson<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${admitCardApi}/${path}`, options);
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error ?? "Could not load admit card details.");
  return body;
}

export function AdmitCardAdmin() {
  const [batch, setBatch] = useState<Batch | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function readBatch() {
      try {
        const result = await readJson<{ batch: Batch | null }>("batch", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setBatch(result.batch);
        setError("");
        if (result.batch && !result.batch.finishedAt) timer = setTimeout(readBatch, 1500);
      } catch {
        if (!controller.signal.aborted) setError("Could not check the admit card batch.");
      }
    }

    void readBatch();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [refresh]);

  async function generate() {
    setBusy(true);
    setError("");
    try {
      const result = await readJson<{ batch: Batch }>("batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      setBatch(result.batch);
      setRefresh((value) => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not start admit card generation.");
    } finally {
      setBusy(false);
    }
  }

  const running = batch && !batch.finishedAt;

  return (
    <section className="panel application-panel" aria-labelledby="admit-admin-title">
      <h2 id="admit-admin-title">Admit cards</h2>
      {batch === null && <p>Generate cards after seat allocation.</p>}
      {running && <p role="status">{batch.queuedAt ? "Generating admit cards…" : "Admit card batch queued…"}</p>}
      {batch?.finishedAt && <p role="status">{batch.failedCount
        ? `Admit card generation finished with ${batch.failedCount} failed. Run generation again to retry.`
        : "Admit card generation complete."}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <button type="button" onClick={generate} disabled={busy || Boolean(running && !error)}>
        Generate admit cards
      </button>
    </section>
  );
}

export function CandidateAdmitCard() {
  const [status, setStatus] = useState<CardStatus>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function checkCard() {
      try {
        const result = await readJson<{ status: CardStatus }>("me", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setStatus(result.status);
        setError("");
        if (result.status === "waiting" || result.status === "queued") timer = setTimeout(checkCard, 4000);
      } catch {
        if (!controller.signal.aborted) setError("Could not check your admit card. Refresh to try again.");
      }
    }

    void checkCard();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  return (
    <section className="panel application-panel" aria-labelledby="admit-card-title">
      <h2 id="admit-card-title">Admit card</h2>
      {error && <p className="error" role="alert">{error}</p>}
      {!error && status === undefined && <p role="status">Checking your admit card…</p>}
      {status === "waiting" && <p role="status">Waiting for the exam board to generate your card.</p>}
      {status === "queued" && <p role="status">Your admit card is being generated.</p>}
      {status === "failed" && <p role="status">Your admit card could not be generated. Check that your photo opens and try again after the exam board runs generation.</p>}
      {status === "ready" && <a href={`${admitCardApi}/me/download`}>Download admit card PDF</a>}
    </section>
  );
}

export function VerifyAdmitCard({ id }: { id: string }) {
  const [message, setMessage] = useState("Checking admit card…");

  useEffect(() => {
    const controller = new AbortController();
    void readJson<{ valid: boolean }>(`verify/${encodeURIComponent(id)}`, { signal: controller.signal })
      .then(({ valid }) => setMessage(valid ? "Valid admit card" : "Invalid admit card"))
      .catch(() => {
        if (!controller.signal.aborted) setMessage("Could not verify this card. Try again.");
      });
    return () => controller.abort();
  }, [id]);

  return (
    <main>
      <h1>ParikshaHub</h1>
      <section className="panel">
        <h2>Admit card verification</h2>
        <p role="status">{message}</p>
      </section>
    </main>
  );
}

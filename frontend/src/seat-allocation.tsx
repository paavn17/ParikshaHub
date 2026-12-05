import { useEffect, useState } from "react";
import { CandidateScore } from "./scoring";
import { CandidateAdmitCard } from "./admit-card";

const url = "/api/applications/allocation";

type Run = { status: "queued" | "completed" | "failed"; eligibleCount: number | null; unassignedCount: number | null };
type Assignment = { centre: string; district: number; shift: number; seatNumber: number; groundFloor: boolean; scribe: boolean };

async function requestAllocation<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${url}/${path}`, options);
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error ?? "Could not load seat allocation.");
  return body;
}

export function AllocationAdmin() {
  const [run, setRun] = useState<Run | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function readRun() {
      try {
        const result = await requestAllocation<{ run: Run | null }>("run", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setRun(result.run);
        setError("");
        if (result.run?.status === "queued") timer = setTimeout(readRun, 1500);
      } catch {
        if (!controller.signal.aborted) setError("Could not check the allocation run.");
      }
    }

    void readRun();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [refresh]);

  async function start() {
    setBusy(true);
    setError("");
    try {
      const result = await requestAllocation<{ run: Run }>("run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      setRun(result.run);
      setRefresh((value) => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not start seat allocation.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel application-panel" aria-labelledby="allocation-admin-title">
      <h2 id="allocation-admin-title">Seat allocation</h2>
      {run === null && <p>Allocation has not been run yet.</p>}
      {run?.status === "queued" && <p role="status">Allocation queued or running…</p>}
      {run?.status === "completed" && <p role="status">Seats assigned to {run.eligibleCount} eligible candidates.</p>}
      {run?.status === "failed" && <p className="error" role="alert">
        No suitable seats for {run.unassignedCount} of {run.eligibleCount} eligible candidates. Previous assignments remain available.
      </p>}
      {error && <p className="error" role="alert">{error}</p>}
      <button type="button" onClick={start} disabled={busy || (run?.status === "queued" && !error)}>
        Run allocation
      </button>
    </section>
  );
}

export function CandidateSeat() {
  const [assignment, setAssignment] = useState<Assignment | null>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function readAssignment() {
      try {
        const result = await requestAllocation<{ assignment: Assignment | null }>("me", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setAssignment(result.assignment);
        setError("");
        if (!result.assignment) timer = setTimeout(readAssignment, 5000);
      } catch {
        if (!controller.signal.aborted) setError("Could not load your seat assignment. Refresh to try again.");
      }
    }

    void readAssignment();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  return (
    <>
      <section className="panel application-panel" aria-labelledby="seat-title">
        <h2 id="seat-title">Exam seat</h2>
        {error && <p className="error" role="alert">{error}</p>}
        {!error && assignment === undefined && <p role="status">Checking your seat…</p>}
        {!error && assignment === null && <p role="status">Waiting for the exam board to assign your seat.</p>}
        {assignment && (
          <dl>
            <dt>District</dt>
            <dd>District {String(assignment.district).padStart(2, "0")}</dd>
            <dt>Centre</dt>
            <dd>{assignment.centre}</dd>
            <dt>Shift</dt>
            <dd>Shift {assignment.shift}</dd>
            <dt>Seat number</dt>
            <dd>{assignment.seatNumber}</dd>
            {assignment.groundFloor && <><dt>Accessibility</dt><dd>Ground-floor seat</dd></>}
            {assignment.scribe && <><dt>Scribe</dt><dd>Reserved</dd></>}
          </dl>
        )}
      </section>
      {assignment && (
        <>
          <CandidateAdmitCard />
          <CandidateScore />
        </>
      )}
    </>
  );
}

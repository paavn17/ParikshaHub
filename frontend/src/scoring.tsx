import { type FormEvent, useEffect, useState } from "react";

const scoringApi = "/api/applications/scoring";
type Question = { accepted: string[]; dropped: boolean };
type Key = { shift: number; version: number; questions: Question[] };
type Publication = { runId: number; releaseAt: string; released: boolean };
type AdminState = {
  keys: Key[];
  sheetCount: number;
  run: { finishedAt: string | null; resultCount: number | null } | null;
  publication: Publication | null;
};
type Edit = { number: string; accepted: string; dropped: boolean };
type Mark = { keyVersion: number; rawQuarters: number; normalisedCents: number; wrongCount: number; rank: number };
type Result = Mark & {
  previous: Mark | null;
  changes: { question: number; answer: string | null; accepted: string[]; dropped: boolean; before: number; after: number }[];
};

async function scoringRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${scoringApi}/${path}`, options);
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error ?? "Could not load scoring details.");
  return body;
}

function post(payload: object): RequestInit {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) };
}

const initialEdit: Edit = { number: "12", accepted: "", dropped: false };

export function ScoringAdmin() {
  const [state, setState] = useState<AdminState>();
  const [shift, setShift] = useState(1);
  const [edits, setEdits] = useState<Edit[]>([{ ...initialEdit }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [message, setMessage] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const current = await scoringRequest<AdminState>("admin", { signal: controller.signal });
        if (!controller.signal.aborted) { setState(current); setLoadError(""); }
      } catch {
        if (!controller.signal.aborted) setLoadError("Could not check the scoring service.");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 3000);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [refresh]);

  const key = state?.keys.find((version) => version.shift === shift);

  function editAt(index: number, patch: Partial<Edit>) {
    setEdits((rows) => rows.map((row, position) => position === index ? { ...row, ...patch } : row));
  }

  async function submit(path: string, payload: object, success: string) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await scoringRequest(path, post(payload));
      setMessage(success);
      setRefresh((count) => count + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not start scoring.");
    } finally {
      setBusy(false);
    }
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!key) return;
    await submit(`keys/${shift}/revisions`, {
      expectedVersion: key.version,
      changes: edits.map((edit) => ({
        question: Number(edit.number),
        accepted: edit.dropped ? [] : [...new Set(edit.accepted.toUpperCase().split(/[\s,]+/).filter(Boolean))],
        dropped: edit.dropped,
      })),
    }, "Revised answer key published. Re-scoring queued.");
  }

  const running = Boolean(state?.run && !state.run.finishedAt);
  const locked = Boolean(state?.publication);
  return (
    <>
      <section className="panel application-panel" aria-labelledby="scoring-admin-title">
        <h2 id="scoring-admin-title">Answer keys and scoring</h2>
        {state && <p>{state.sheetCount} answer sheets ready to score.</p>}
        {running && <p role="status">Scoring queued or running…</p>}
        {state?.run?.finishedAt && <p role="status">Scoring completed for {state.run.resultCount} candidates.</p>}
        {loadError && <p className="error" role="alert">{loadError}</p>}
        <button type="button" disabled={busy || running || locked || !state?.sheetCount}
          onClick={() => void submit("runs", {}, "Scoring queued.")}>Calculate current scores</button>

        {locked ? <p>The final answer keys and scoring run are locked.</p> : (
          <form className="application-panel" onSubmit={publish}>
            <label htmlFor="key-shift">Exam shift</label>
            <select id="key-shift" value={shift} disabled={busy} onChange={(event) => {
              setShift(Number(event.target.value));
              setEdits([{ ...initialEdit }]);
            }}>
              {[1, 2, 3].map((number) => <option key={number} value={number}>Shift {number}</option>)}
            </select>
            {key && <p className="hint">Current key version {key.version}</p>}

            {edits.map((edit, index) => {
              const current = key?.questions[Number(edit.number) - 1];
              return (
                <fieldset key={index} disabled={busy}>
                  <label htmlFor={`key-question-${index}`}>Question number</label>
                  <input id={`key-question-${index}`} type="number" min={1} max={150} required value={edit.number}
                    onChange={(event) => editAt(index, { number: event.target.value })} />
                  {current && <p className="hint">{current.dropped ? "Currently dropped" : `Currently accepts ${current.accepted.join(", ")}`}</p>}
                  <label htmlFor={`key-answers-${index}`}>Accepted answers</label>
                  <input id={`key-answers-${index}`} placeholder="For example, B, C" maxLength={12}
                    disabled={edit.dropped} required={!edit.dropped} value={edit.accepted}
                    onChange={(event) => editAt(index, { accepted: event.target.value })} />
                  <label className="scoring-check"><input type="checkbox" checked={edit.dropped}
                    onChange={(event) => editAt(index, { dropped: event.target.checked })} /> Drop this question</label>
                  {edits.length > 1 && <button type="button" className="text-button"
                    onClick={() => setEdits((rows) => rows.filter((_row, position) => position !== index))}>
                    Remove correction
                  </button>}
                </fieldset>
              );
            })}
            <button className="text-button" type="button" disabled={busy || edits.length === 150}
              onClick={() => setEdits((rows) => [...rows, { number: "", accepted: "", dropped: false }])}>
              Add another correction
            </button>
            <button type="submit" disabled={busy || !key}>Publish revised key</button>
          </form>
        )}
        {message && <p role="status">{message}</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
      <FinalPublication state={state} onScheduled={() => setRefresh((count) => count + 1)} />
    </>
  );
}

const marks = (value: number) => value.toFixed(2);
const releaseTime = (value: string) => new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
}).format(new Date(value)) + " IST";

export function CandidateScore() {
  const [data, setData] = useState<{ result: Result | null; publication: Publication | null }>();
  const result = data?.result;
  const publication = data?.publication;
  const released = publication?.released === true;
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      let nextCheck: number | null = 5000;
      try {
        const current = await scoringRequest<{ result: Result | null; publication: Publication | null }>(
          "me", { signal: controller.signal },
        );
        if (!controller.signal.aborted) {
          setData(current);
          setError("");
          if (current.publication?.released) nextCheck = null;
          else if (current.publication) {
            const remaining = Date.parse(current.publication.releaseAt) - Date.now();
            if (remaining > 0) nextCheck = Math.min(5000, Math.max(200, remaining));
          }
        }
      } catch {
        if (!controller.signal.aborted) setError("Could not check your score.");
      } finally {
        if (!controller.signal.aborted && nextCheck !== null) timer = setTimeout(load, nextCheck);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, []);

  return (
    <section className="panel application-panel" aria-labelledby="candidate-score-title">
      <h2 id="candidate-score-title">{publication ? "Final result" : "Provisional score"}</h2>
      {error && <p className="error" role="alert">{error}</p>}
      {!error && !result && <p role="status">{publication && !released
        ? `Final results release at ${releaseTime(publication.releaseAt)}.`
        : result === null ? "Your result is not available." : "Checking your score…"}</p>}
      {result && (
        <>
          <dl>
            <dt>Answer key version</dt><dd>{result.keyVersion}</dd>
            <dt>Raw marks</dt><dd>{marks(result.rawQuarters / 4)}</dd>
            <dt>Normalised marks</dt><dd>{marks(result.normalisedCents / 100)}</dd>
            <dt>{released ? "Final rank" : "Provisional rank"}</dt><dd>{result.rank}</dd>
          </dl>
          {result.previous && (
            <>
              <h3>Changes since the previous score</h3>
              <p>Raw marks went from {marks(result.previous.rawQuarters / 4)} to {marks(result.rawQuarters / 4)}.</p>
              <p>Normalised marks went from {marks(result.previous.normalisedCents / 100)} to {marks(result.normalisedCents / 100)}.</p>
              {result.normalisedCents !== result.previous.normalisedCents && (
                <p>Normalised marks were recalculated using the scored candidates across all shifts.</p>
              )}
              {result.changes.length > 0 && <ul>{result.changes.map((change) => (
                <li key={change.question}>
                  Question {change.question} {change.dropped ? "was dropped" : `now accepts ${change.accepted.join(", ")}`}.
                  {" "}Your {change.answer ? `answer ${change.answer}` : "blank answer"} went from {marks(change.before)} to {marks(change.after)} marks.
                </li>
              ))}</ul>}
            </>
          )}
        </>
      )}
    </section>
  );
}

function FinalPublication({ state, onScheduled }: { state?: AdminState; onScheduled: () => void }) {
  const [time, setTime] = useState("");
  const [busy, setBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState("");
  const [meritError, setMeritError] = useState("");
  const [after, setAfter] = useState(0);
  const [page, setPage] = useState<{ candidates: (Mark & { candidateId: string })[]; next: number | null }>();
  const publication = state?.publication;
  const released = publication?.released === true;
  const scored = Boolean(state?.run?.finishedAt && state.run.resultCount);

  useEffect(() => {
    if (!released) return;
    const controller = new AbortController();
    async function load() {
      try {
        const result = await scoringRequest<NonNullable<typeof page>>(
          `publication/merit?after=${after}`, { signal: controller.signal },
        );
        if (!controller.signal.aborted) { setPage(result); setMeritError(""); }
      } catch {
        if (!controller.signal.aborted) setMeritError("Could not load the merit list. Refresh to try again.");
      }
    }
    void load();
    return () => controller.abort();
  }, [released, after]);

  async function schedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setScheduleError("");
    try {
      const releaseAt = new Date(`${time}+05:30`);
      if (!Number.isFinite(releaseAt.getTime())) throw new Error("Enter a valid release time.");
      await scoringRequest("publication", post({ releaseAt: releaseAt.toISOString() }));
      onScheduled();
    } catch (error) {
      setScheduleError(error instanceof Error ? error.message : "Could not schedule final results.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel application-panel" aria-labelledby="final-publication-title">
      <h2 id="final-publication-title">Final result publication</h2>
      {publication ? (
        <p role="status">{publication.released ? "Final results published" : "Final results scheduled"} for {releaseTime(publication.releaseAt)}.</p>
      ) : (
        <form onSubmit={schedule}>
          <p className="hint">{scored
            ? "Scheduling confirms the current keys and closes scan intake."
            : "Complete scoring before scheduling final results."}</p>
          <label htmlFor="result-release">Release date and time (IST)</label>
          <input id="result-release" type="datetime-local" value={time} required disabled={busy}
            onChange={(event) => setTime(event.target.value)} />
          <button type="submit" disabled={busy || !scored}>Confirm keys and schedule</button>
          {scheduleError && <p className="error" role="alert">{scheduleError}</p>}
        </form>
      )}
      {released && (
        <>
          <h3>Published merit list</h3>
          {meritError && <p className="error" role="alert">{meritError}</p>}
          {!page && !meritError && <p role="status">Loading the merit list…</p>}
          {page && (
            <>
              <table className="merit-list">
                <thead><tr><th scope="col">Rank</th><th scope="col">Candidate</th>
                  <th scope="col">Raw</th><th scope="col">Normalised</th></tr></thead>
                <tbody>{page.candidates.map((candidate) => (
                  <tr key={candidate.candidateId}>
                    <td>{candidate.rank}</td>
                    <td><code title={candidate.candidateId}>{candidate.candidateId.slice(0, 8)}</code></td>
                    <td>{marks(candidate.rawQuarters / 4)}</td>
                    <td>{marks(candidate.normalisedCents / 100)}</td>
                  </tr>
                ))}</tbody>
              </table>
              {after > 0 && <button className="text-button" type="button" onClick={() => { setPage(undefined); setAfter(0); }}>
                First page
              </button>}
              {page.next !== null && <button className="text-button" type="button" onClick={() => { setPage(undefined); setAfter(page.next!); }}>
                Next page
              </button>}
            </>
          )}
        </>
      )}
    </section>
  );
}

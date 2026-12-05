import { type FormEvent, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AdmitCardAdmin, VerifyAdmitCard } from "./admit-card";
import { CandidateApplication } from "./candidate-application";
import { ScoringAdmin } from "./scoring";
import { AllocationAdmin } from "./seat-allocation";
import "./style.css";

type Account = { id: string; email: string; role: "candidate" | "exam_admin" };
type Mode = "login" | "signup";

const authUrl = "/api/applications/auth";

async function authRequest(endpoint: string, options?: RequestInit) {
  const response = await fetch(`${authUrl}/${endpoint}`, options);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error ?? "Could not reach the authentication service. Try again.");
  }
  return response;
}

function post(body: object): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

function App() {
  const [mode, setMode] = useState<Mode>("login");
  const [account, setAccount] = useState<Account | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();

    async function restoreSession() {
      try {
        const response = await fetch(`${authUrl}/me`, { signal: controller.signal });
        if (response.ok) {
          const body = await response.json();
          setAccount(body.account);
        } else if (response.status !== 401) {
          setError("Could not check your session. Try logging in.");
        }
      } catch {
        if (!controller.signal.aborted) setError("Could not check your session. Try logging in.");
      } finally {
        if (!controller.signal.aborted) setCheckingSession(false);
      }
    }

    void restoreSession();
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");

    try {
      const response = await authRequest(mode, post({
        email: form.get("email"),
        password: form.get("password"),
      }));
      const body = await response.json();
      setAccount(body.account);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not submit the form. Try again.");
    } finally {
      setPending(false);
    }
  }

  async function logout() {
    setPending(true);
    setError("");
    try {
      await authRequest("logout", post({}));
      setAccount(null);
      setMode("login");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not log out. Try again.");
    } finally {
      setPending(false);
    }
  }

  const isSignup = mode === "signup";

  return (
    <main>
      <h1>ParikshaHub</h1>
      <section className="panel" aria-busy={checkingSession || pending}>
        {checkingSession ? (
          <p role="status">Checking your session…</p>
        ) : account ? (
          <>
            <h2>{account.role === "exam_admin" ? "Exam admin" : "Candidate account"}</h2>
            <p className="account-email">{account.email}</p>
            {error && <p className="error" role="alert">{error}</p>}
            <button type="button" onClick={logout} disabled={pending}>Log out</button>
          </>
        ) : (
          <>
            <h2>{isSignup ? "Create a candidate account" : "Log in"}</h2>
            <form key={mode} onSubmit={submit}>
              <label htmlFor="email">Email</label>
              <input id="email" name="email" type="email" autoComplete="username" maxLength={254} required />

              <label htmlFor="password">Password</label>
              <input id="password" name="password" type="password"
                autoComplete={isSignup ? "new-password" : "current-password"}
                minLength={isSignup ? 12 : undefined} maxLength={128}
                aria-describedby={isSignup ? "password-hint" : undefined} required />
              {isSignup && <p id="password-hint" className="hint">Use at least 12 characters.</p>}

              {error && <p className="error" role="alert">{error}</p>}
              <button type="submit" disabled={pending}>
                {pending ? "Submitting…" : isSignup ? "Create account" : "Log in"}
              </button>
            </form>
            <button type="button" className="text-button" disabled={pending} onClick={() => {
              setMode(isSignup ? "login" : "signup");
              setError("");
            }}>
              {isSignup ? "Back to login" : "Create a candidate account"}
            </button>
          </>
        )}
      </section>
      {account?.role === "candidate" && <CandidateApplication key={account.id} />}
      {account?.role === "exam_admin" && (
        <>
          <AllocationAdmin />
          <AdmitCardAdmin />
          <ScoringAdmin />
        </>
      )}
    </main>
  );
}

const verificationId = window.location.pathname.match(/^\/verify-admit-card\/([0-9a-f-]+)\/?$/i)?.[1];
createRoot(document.getElementById("root")!).render(
  verificationId ? <VerifyAdmitCard id={verificationId} /> : <App />,
);

import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import express, { type ErrorRequestHandler, type Request, type Response } from "express";
import { hashPassword, verifyPassword } from "./passwords.js";
import { accounts, sessions } from "./schema.js";

const sessionAge = 24 * 60 * 60 * 1000;
const publicColumns = { id: accounts.id, email: accounts.email, role: accounts.role };

type AuthDatabase = NodePgDatabase;
type PublicAccount = Pick<typeof accounts.$inferSelect, keyof typeof publicColumns>;
export type AccountLookup = (request: Request) => Promise<PublicAccount | undefined>;

function validPassword(password: unknown): password is string {
  return typeof password === "string" && password.length >= 12 && password.length <= 128;
}

function readCredentials(body: { email?: unknown; password?: unknown } | undefined) {
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = body?.password;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) || !validPassword(password)) {
    return null;
  }

  return { email, password };
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

async function createSession(database: Pick<AuthDatabase, "insert">, accountId: string) {
  const token = randomBytes(32).toString("base64url");
  await database.insert(sessions).values({
    tokenHash: tokenHash(token),
    accountId,
    expiresAt: new Date(Date.now() + sessionAge),
  });
  return token;
}

export async function seedDemoAccounts(
  database: AuthDatabase,
  passwords: { exam_admin?: string; candidate?: string; waived_candidate?: string },
) {
  const demoAccounts = [
    { email: "admin@parikshahub.test", role: "exam_admin", password: passwords.exam_admin },
    { email: "candidate@parikshahub.test", role: "candidate", password: passwords.candidate },
    {
      email: "waived-candidate@parikshahub.test",
      role: "candidate",
      password: passwords.waived_candidate,
      examFeeWaiverEligible: true,
    },
  ] as const;
  const rows: (typeof accounts.$inferInsert)[] = [];

  for (const { password, ...account } of demoAccounts) {
    if (!password) continue;
    if (!validPassword(password)) {
      throw new Error(`The demo password for ${account.role} must have 12 to 128 characters`);
    }
    rows.push({ ...account, passwordHash: await hashPassword(password) });
  }

  if (rows.length > 0) {
    await database.insert(accounts).values(rows).onConflictDoNothing({ target: accounts.email });
  }
}

export function createAuthRouter(database: AuthDatabase, secureCookies: boolean) {
  const router = express.Router();
  const cookieName = secureCookies ? "__Host-pariksha_session" : "pariksha_session";
  const cookieOptions = { httpOnly: true, secure: secureCookies, sameSite: "strict", path: "/" } as const;

  function readSession(request: Request) {
    const sessionCookie = request.headers.cookie?.split(";").find((part) => {
      return part.trimStart().startsWith(`${cookieName}=`);
    });
    const token = sessionCookie?.trim().slice(cookieName.length + 1);
    return token && /^[\w-]{43}$/.test(token) ? tokenHash(token) : undefined;
  }

  function sendSession(response: Response, account: PublicAccount, token: string, status: number) {
    response.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionAge });
    response.status(status).json({ account });
  }

  router.use((request, response, next) => {
    response.set("Cache-Control", "no-store");
    if (request.method === "POST" && !request.is("application/json")) {
      response.status(415).json({ error: "Send a JSON request." });
      return;
    }
    next();
  });
  router.use(express.json({ limit: "2kb" }));

  router.post("/signup", async (request, response) => {
    const credentials = readCredentials(request.body);
    if (!credentials) {
      response.status(400).json({ error: "Enter a valid email and a password of 12 to 128 characters." });
      return;
    }

    const passwordHash = await hashPassword(credentials.password);
    const result = await database.transaction(async (transaction) => {
      const [account] = await transaction.insert(accounts).values({
        email: credentials.email,
        passwordHash,
        role: "candidate",
      }).onConflictDoNothing({ target: accounts.email }).returning(publicColumns);

      if (!account) return null;
      return { account, token: await createSession(transaction, account.id) };
    });

    if (!result) {
      response.status(409).json({ error: "An account already uses that email. Log in instead." });
      return;
    }

    sendSession(response, result.account, result.token, 201);
  });

  router.post("/login", async (request, response) => {
    const credentials = readCredentials(request.body);
    if (!credentials) {
      response.status(401).json({ error: "Email or password is incorrect." });
      return;
    }

    const [account] = await database.select({ ...publicColumns, passwordHash: accounts.passwordHash })
      .from(accounts).where(eq(accounts.email, credentials.email));
    const matches = await verifyPassword(credentials.password, account?.passwordHash);
    if (!account || !matches) {
      response.status(401).json({ error: "Email or password is incorrect." });
      return;
    }

    const { id, email, role } = account;
    sendSession(response, { id, email, role }, await createSession(database, id), 200);
  });

  const getAccount: AccountLookup = async (request) => {
    const hash = readSession(request);
    const [account] = hash
      ? await database.select(publicColumns).from(sessions)
        .innerJoin(accounts, eq(accounts.id, sessions.accountId))
        .where(and(eq(sessions.tokenHash, hash), gt(sessions.expiresAt, new Date())))
      : [];
    return account;
  };

  router.get("/me", async (request, response) => {
    const account = await getAccount(request);
    if (!account) {
      response.status(401).json({ error: "Log in to continue." });
      return;
    }
    response.json({ account });
  });

  router.post("/logout", async (request, response) => {
    const hash = readSession(request);
    if (hash) await database.delete(sessions).where(eq(sessions.tokenHash, hash));
    response.clearCookie(cookieName, cookieOptions).status(204).end();
  });

  const handleError: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error.type === "entity.parse.failed" || error.type === "entity.too.large") {
      response.status(error.status).json({ error: "Invalid request body." });
      return;
    }
    console.error("Authentication request failed", error instanceof Error ? error.name : "Unknown error");
    response.status(500).json({ error: "Authentication is temporarily unavailable." });
  };
  router.use(handleError);

  return { router, getAccount };
}

import { eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import express, { type ErrorRequestHandler, type Request } from "express";
import multer from "multer";
import type { AccountLookup } from "./auth.js";
import { createPhotoStorage, photoContentType } from "./photo-storage.js";
import { candidateApplications } from "./schema.js";

const districts = Array.from({ length: 30 }, (_, index) => ({
  id: index + 1,
  name: `District ${String(index + 1).padStart(2, "0")}`,
}));
const publicFields = {
  fullName: candidateApplications.fullName,
  dateOfBirth: candidateApplications.dateOfBirth,
  firstDistrict: candidateApplications.firstDistrict,
  secondDistrict: candidateApplications.secondDistrict,
  thirdDistrict: candidateApplications.thirdDistrict,
  needsGroundFloor: candidateApplications.needsGroundFloor,
  needsScribe: candidateApplications.needsScribe,
  submittedAt: candidateApplications.submittedAt,
};

function validBirthDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.valueOf())
    && date.toISOString().slice(0, 10) === value
    && value >= "0001-01-01"
    && value <= new Date().toISOString().slice(0, 10);
}

function readApplication(body: Record<string, unknown> | undefined) {
  const fullName = typeof body?.fullName === "string" ? body.fullName.trim() : "";
  if (!fullName || fullName.length > 120 || fullName.includes("\u0000")) {
    return { error: "Enter your full name, using up to 120 characters." };
  }

  const dateOfBirth = body?.dateOfBirth;
  if (!validBirthDate(dateOfBirth)) return { error: "Enter a valid date of birth." };

  const preferences = [body?.firstDistrict, body?.secondDistrict, body?.thirdDistrict];
  const districtIds = preferences.map((value) => {
    return typeof value === "string" && /^\d{1,2}$/.test(value) ? Number(value) : 0;
  });
  if (districtIds.some((id) => id < 1 || id > districts.length) || new Set(districtIds).size !== 3) {
    return { error: "Choose three different districts in order of preference." };
  }

  return {
    values: {
      fullName,
      dateOfBirth,
      firstDistrict: districtIds[0],
      secondDistrict: districtIds[1],
      thirdDistrict: districtIds[2],
      needsGroundFloor: body?.needsGroundFloor === "true",
      needsScribe: body?.needsScribe === "true",
    },
  };
}

export function createCandidateApplicationRouter(
  database: NodePgDatabase,
  getAccount: AccountLookup,
  photos: ReturnType<typeof createPhotoStorage>,
) {
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 7, fieldSize: 512 },
  }).single("photo");

  router.use(async (request, response, next) => {
    response.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const account = await getAccount(request);
    if (!account) {
      response.status(401).json({ error: "Log in to continue." });
      return;
    }
    if (account.role !== "candidate") {
      response.status(403).json({ error: "Only candidates can access an application." });
      return;
    }
    response.locals.accountId = account.id;
    next();
  });

  router.get("/", async (_request, response) => {
    const [application] = await database.select(publicFields).from(candidateApplications)
      .where(eq(candidateApplications.accountId, response.locals.accountId));
    response.json({ application: application ?? null, districts });
  });

  router.put("/", (request, response, next) => {
    if (!request.is("multipart/form-data")) {
      response.status(415).json({ error: "Submit the application as form data." });
      return;
    }
    upload(request, response, (error: unknown) => {
      if (!error) {
        next();
        return;
      }
      const tooLarge = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
      response.status(tooLarge ? 413 : 400).json({
        error: tooLarge ? "Choose a photo smaller than 2 MB." : "The application form could not be read.",
      });
    });
  }, async (request: Request, response) => {
    const form = readApplication(request.body);
    if (!form.values) {
      response.status(400).json({ error: form.error });
      return;
    }

    const accountId: string = response.locals.accountId;
    if (!request.file) {
      const [application] = await database.update(candidateApplications).set(form.values)
        .where(eq(candidateApplications.accountId, accountId)).returning(publicFields);
      if (!application) {
        response.status(400).json({ error: "Upload a photo to submit your application." });
        return;
      }
      response.json({ application });
      return;
    }

    const photoType = photoContentType(request.file.buffer);
    if (!photoType) {
      response.status(400).json({ error: "Upload a JPEG or PNG photo." });
      return;
    }

    const photoKey = await photos.save(accountId, request.file.buffer, photoType);
    const changes = { ...form.values, photoKey, photoType };
    const [application] = await database.insert(candidateApplications).values({ accountId, ...changes })
      .onConflictDoUpdate({ target: candidateApplications.accountId, set: changes }).returning(publicFields);
    response.json({ application });
  });

  router.get("/photo", async (_request, response) => {
    const [photo] = await database.select({
      key: candidateApplications.photoKey,
      type: candidateApplications.photoType,
    }).from(candidateApplications).where(eq(candidateApplications.accountId, response.locals.accountId));
    if (!photo) {
      response.status(404).json({ error: "Submit your application to see your photo." });
      return;
    }
    response.type(photo.type).send(await photos.read(photo.key));
  });

  const handleError: ErrorRequestHandler = (error, _request, response, _next) => {
    console.error("Candidate application failed", error instanceof Error ? error.name : "Unknown error");
    response.status(500).json({ error: "The application service is temporarily unavailable. Try again." });
  };
  router.use(handleError);

  return router;
}

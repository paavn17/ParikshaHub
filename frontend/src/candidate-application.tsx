import { type FormEvent, useEffect, useState } from "react";
import { ExamFee } from "./exam-fee";

const applicationUrl = "/api/applications/application";
const preferences = [
  { field: "firstDistrict", label: "First district preference" },
  { field: "secondDistrict", label: "Second district preference" },
  { field: "thirdDistrict", label: "Third district preference" },
] as const;

type Application = {
  fullName: string;
  dateOfBirth: string;
  firstDistrict: number;
  secondDistrict: number;
  thirdDistrict: number;
  needsGroundFloor: boolean;
  needsScribe: boolean;
  submittedAt: string;
};
type District = { id: number; name: string };
type ApplicationPage = { application: Application | null; districts: District[] };

export function CandidateApplication() {
  const [page, setPage] = useState<ApplicationPage | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [photoVersion, setPhotoVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    async function loadApplication() {
      try {
        const response = await fetch(applicationUrl, { signal: controller.signal });
        if (!response.ok) throw new Error("Could not load your application. Refresh to try again.");
        setPage(await response.json());
      } catch {
        if (!controller.signal.aborted) setError("Could not load your application. Refresh to try again.");
      }
    }

    void loadApplication();
    return () => controller.abort();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setSaving(true);
    setError("");
    setSaved(false);

    try {
      const response = await fetch(applicationUrl, { method: "PUT", body: fields });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "Could not save your application. Try again.");

      setPage((current) => current && { ...current, application: body.application });
      const photo = form.elements.namedItem("photo");
      if (photo instanceof HTMLInputElement && photo.files?.length) {
        photo.value = "";
        setPhotoVersion((current) => current + 1);
      }
      setSaved(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save your application. Try again.");
    } finally {
      setSaving(false);
    }
  }

  const application = page?.application;

  return (
    <>
      <section className="panel application-panel" aria-labelledby="application-title">
        <h2 id="application-title">Exam application</h2>
        {!page && !error && <p role="status">Loading your application…</p>}
        {!page && error && <p className="error" role="alert">{error}</p>}
        {page && (
          <form onSubmit={save}>
            <fieldset disabled={saving}>
              <label htmlFor="fullName">Full name</label>
              <input id="fullName" name="fullName" autoComplete="name" defaultValue={application?.fullName}
                maxLength={120} required />
              <label htmlFor="dateOfBirth">Date of birth</label>
              <input id="dateOfBirth" name="dateOfBirth" type="date" autoComplete="bday"
                defaultValue={application?.dateOfBirth} required />
            </fieldset>

            <fieldset disabled={saving}>
              <legend>District preferences</legend>
              {preferences.map(({ field, label }) => (
                <div className="district-option" key={field}>
                  <label htmlFor={field}>{label}</label>
                  <select id={field} name={field} defaultValue={application?.[field] ?? ""} required>
                    <option value="" disabled>Select a district</option>
                    {page.districts.map((district) => (
                      <option key={district.id} value={district.id}>{district.name}</option>
                    ))}
                  </select>
                </div>
              ))}
            </fieldset>

            <fieldset disabled={saving} className="accessibility-options">
              <legend>Accessibility needs</legend>
              <label><input type="checkbox" name="needsGroundFloor" value="true"
                defaultChecked={application?.needsGroundFloor} /> Ground-floor seat</label>
              <label><input type="checkbox" name="needsScribe" value="true"
                defaultChecked={application?.needsScribe} /> Scribe</label>
            </fieldset>

            <fieldset disabled={saving}>
              {application && <img className="application-photo" alt="Your current application photo"
                src={`${applicationUrl}/photo?v=${photoVersion}`} />}
              <label htmlFor="photo">{application ? "Replace photo" : "Application photo"}</label>
              <input id="photo" name="photo" type="file" accept="image/jpeg,image/png"
                aria-describedby="photo-hint" required={!application} />
              <p id="photo-hint" className="hint">JPEG or PNG, up to 2 MB.</p>
            </fieldset>

            {error && <p className="error" role="alert">{error}</p>}
            {saved && <p className="hint" role="status">Application saved.</p>}
            <button type="submit" disabled={saving}>
              {saving ? "Saving…" : application ? "Save changes" : "Submit application"}
            </button>
          </form>
        )}
      </section>
      {application && <ExamFee />}
    </>
  );
}

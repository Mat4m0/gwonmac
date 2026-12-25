/**
 * The restart-required graphics isolation profile, persisted in its own file
 * beside settings.json.
 */
import {
  DIAGNOSTIC_PROFILES,
  type DiagnosticProfile,
} from "../../shared/contracts.js";
import { diagnosticProfilePolicy } from "../../shared/diagnostic-profile.js";
import { writeAtomicJson } from "./atomic-file.js";
import { errorCode, ValidationError } from "../../shared/errors.js";
import { readJsonDocument, setAside } from "./json-document.js";

export function isDiagnosticProfile(value: unknown): value is DiagnosticProfile {
  return typeof value === "string"
    && DIAGNOSTIC_PROFILES.includes(value as DiagnosticProfile);
}

export function parseDiagnosticProfile(value: unknown): DiagnosticProfile {
  if (!isDiagnosticProfile(value)) {
    throw new ValidationError("invalid diagnostic profile");
  }
  return value;
}

function parseStored(value: unknown): DiagnosticProfile {
  if (!value || typeof value !== "object" || Reflect.get(value, "formatVersion") !== 1) {
    throw new ValidationError("invalid diagnostic profile document");
  }
  return parseDiagnosticProfile(Reflect.get(value, "profile"));
}

export async function loadDiagnosticProfile(file: string): Promise<DiagnosticProfile> {
  try {
    return await readJsonDocument<DiagnosticProfile>(file, {
      parse: parseStored,
      empty: "standard",
      damaged: setAside<DiagnosticProfile>(file, "standard"),
    });
  } catch (error) {
    // A file that cannot be read right now must not stop the client start.
    console.error("Diagnostic profile could not be read", errorCode(error));
    return "standard";
  }
}

/** Ends a saved profile that runs the official client, because it keeps every Feature off. */
export async function leaveOfficialClientProfile(file: string): Promise<void> {
  if (diagnosticProfilePolicy(await loadDiagnosticProfile(file)).officialClient) {
    await saveDiagnosticProfile(file, "standard");
  }
}

export async function saveDiagnosticProfile(
  file: string,
  profile: DiagnosticProfile,
): Promise<DiagnosticProfile> {
  await writeAtomicJson(file, { formatVersion: 1, profile });
  return profile;
}

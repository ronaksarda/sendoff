import fs from "node:fs";
import path from "node:path";

export type WorkModePref = "remote_only" | "remote_or_hybrid" | "onsite_ok";
export type EmploymentType = "internship" | "full_time" | "contract";
export type EmailTone = "warm" | "direct" | "formal";

export interface UserPreferences {
  rolesInclude: string[];
  rolesExclude: string[];
  workMode: WorkModePref;
  allowedCountries: string[];
  allowedCities: string[];
  employmentTypes: EmploymentType[];
  minStipendUsd: number;
  allowUnpaid: boolean;
  stackMustHave: string[];
  stackNiceToHave: string[];
  stackAvoid: string[];
  dreamCompanies: string[];
  avoidCompanies: string[];
  authorizedCountries: string[];
  needsSponsorship: boolean;
  tone: EmailTone;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  rolesInclude: ["software", "intern", "engineer", "developer", "backend"],
  rolesExclude: ["senior", "staff", "principal", "director", "vp"],
  workMode: "remote_only",
  allowedCountries: ["US", "IN"],
  allowedCities: [],
  employmentTypes: ["internship", "full_time"],
  minStipendUsd: 0,
  allowUnpaid: false,
  stackMustHave: [],
  stackNiceToHave: ["typescript", "node", "react", "python", "sqlite"],
  stackAvoid: [],
  dreamCompanies: [],
  avoidCompanies: [],
  authorizedCountries: ["US", "IN"],
  needsSponsorship: false,
  tone: "direct",
};

const PREFS_PATH = path.resolve("data/live/preferences.json");

export function loadPreferences(filePath = PREFS_PATH): UserPreferences {
  if (!fs.existsSync(filePath)) return { ...DEFAULT_PREFERENCES };
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<UserPreferences>;
    return { ...DEFAULT_PREFERENCES, ...parsed };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function savePreferences(
  prefs: UserPreferences,
  filePath = PREFS_PATH,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(prefs, null, 2), "utf8");
}

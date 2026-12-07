"use client";

import { call } from "@/lib/tutor/profile";

export type LearningMode = "online" | "home" | "hybrid";

export type StudentProfileInput = {
  phone: string;
  parentName: string;
  curriculum: "IB" | "IGCSE";
  grade: string;
  /**
   * `YYYY-MM-DD`, or `""` when it has never been given.
   *
   * A string and not a `Date`: this is the value of an `<input type="date">` on
   * the way out and a `@db.Date` column on the way in, and neither end has a
   * time of day. Turning it into a `Date` in the browser would attach the
   * viewer's zone to it, and that is the one thing that can move somebody's
   * age across the boundary `minorConsentGate` decides on.
   */
  dateOfBirth: string;
  school: string;
  subjects: string[];
  city: string;
  learningModes: LearningMode[];
  goals: string;
};

export type StudentProfileView = { profile: (StudentProfileInput & { status: string }) | null };

/** Upload a profile photo; returns its URL, already saved on the account. */
export async function uploadStudentPhoto(file: File): Promise<string> {
  const form = new FormData();
  form.append("photo", file);
  const res = await fetch("/api/profile/photo/", { method: "POST", body: form, credentials: "include" });
  const body = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;
  if (!res.ok || !body?.url) throw new Error(body?.error ?? "Could not upload the photo.");
  return body.url;
}

export function fetchMyStudentProfile(): Promise<StudentProfileView> {
  return call<StudentProfileView>("/api/backend/student-profile/me/");
}

export function saveMyStudentProfile(input: StudentProfileInput): Promise<StudentProfileView> {
  return call<StudentProfileView>("/api/backend/student-profile/", { method: "PUT", body: JSON.stringify(input) });
}

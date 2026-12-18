"use client";

import { createContext, useContext } from "react";

import { profileFor, type SubjectProfile } from "@/lib/resources/subjects";

/** The suite's subject, for parts deep in a question (the maths keys) that change with it. */
const SubjectContext = createContext<string | null>(null);

export const SubjectProvider = SubjectContext.Provider;

export function useSubject(): SubjectProfile {
  return profileFor(useContext(SubjectContext));
}

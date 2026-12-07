import path from "node:path";

/** Where private uploads (resumes, ID scans) live: outside `public/`, never served statically. */
export const PRIVATE_ROOT = path.join(process.cwd(), "storage", "private");

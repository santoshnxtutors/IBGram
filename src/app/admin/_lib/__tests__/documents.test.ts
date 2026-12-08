import { promises as fs } from "node:fs";
import path from "node:path";

import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The private-document route's security boundary.
 *
 * `resolveStorageKey` is the whole file: the key arrives as URL path segments,
 * so a traversal through it reads any file the Node process can open — the
 * deploy key, the .env, /etc/passwd. Two further properties matter and neither
 * is visible from the UI:
 *
 *   1. **The content type comes from the extension, never from the database.**
 *      The stored mimeType was filled in by the uploader's own browser, and a
 *      chosen `text/html` served from our origin is stored XSS.
 *   2. **The filename is sanitised before it reaches a header.** A quote closes
 *      Content-Disposition's quoted-string and a CRLF starts a header of the
 *      attacker's choosing.
 */

const calls: string[] = [];
const documentViewRows: Array<Record<string, unknown>> = [];
const activityLogRows: Array<Record<string, unknown>> = [];
let documentViewThrows = false;
/** False reproduces the cutover window: an owner signs in before a StaffMember row exists. */
let staffMemberExists = true;

// The real access gate runs in these specs. Spying on `getStaffContext` would
// not work — `recordDocumentView` resolves it through access.ts's own
// module-local binding — so the gate's dependencies are mocked instead, the
// same approach reveal.test.ts takes.
vi.mock("../admin-auth", () => ({
  getAdminSession: vi.fn(async () => ({
    username: "asha",
    email: "asha@ibgram.com",
    // A User row exists, so the env owner's cookie must carry a live Session
    // row's sid like everyone else's (access.ts refuses one without).
    sid: "sid-1",
    role: "owner",
    permissions: [],
    issuedAt: 1,
    expiresAt: 9_999_999_999_999,
  })),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    session: {
      findUnique: vi.fn(async () => ({ userId: "user-1", revokedAt: null, expiresAt: new Date(9_999_999_999_999) })),
    },
    user: {
      findFirst: vi.fn(async () => ({
        id: "user-1",
        username: "asha",
        email: "asha@ibgram.com",
        staffMember: staffMemberExists
          ? { id: "staff-1", level: "owner", status: "active", grants: [], scopes: [] }
          : null,
      })),
    },
    tutorVerification: {
      findFirst: vi.fn(async ({ where }: { where: { storageKey: string } }) => {
        calls.push(`verification:${where.storageKey}`);
        return where.storageKey === VERIFICATION_KEY
          ? { id: "ver-1", tutorId: "tutor-1", status: "pending" }
          : null;
      }),
    },
    documentView: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        calls.push("write:documentView");
        if (documentViewThrows) throw new Error("connection terminated");
        documentViewRows.push(data);
        return data;
      }),
    },
    activityLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        calls.push("write:activityLog");
        activityLogRows.push(data);
        return data;
      }),
    },
  },
}));

import {
  DocumentViewNotLoggedError,
  FALLBACK_MIME_TYPE,
  PRIVATE_ROOT,
  findVerificationByKey,
  mimeTypeForKey,
  readDocument,
  recordDocumentView,
  resolveStorageKey,
  sanitiseFilenameForHeader,
} from "../documents";

const VERIFICATION_KEY = "tutor-verifications/tutor-1/id-front.png";

/** Everything this file writes lives under one directory it then removes. */
const SANDBOX = "__documents-test__";
const sandboxDir = path.join(PRIVATE_ROOT, SANDBOX);
/** Deliberately OUTSIDE the private root — the thing a traversal would reach. */
const outsideFile = path.join(PRIVATE_ROOT, "..", "__documents-test-outside__.txt");

/**
 * Windows refuses to create a file symlink without developer mode or admin
 * rights. Probed rather than assumed so the symlink spec skips loudly instead
 * of failing for an unrelated reason.
 */
let symlinkWorks = false;
try {
  await fs.mkdir(sandboxDir, { recursive: true });
  await fs.writeFile(outsideFile, "a secret that must never be served");
  const probe = path.join(sandboxDir, "probe.link");
  await fs.symlink(outsideFile, probe);
  await fs.unlink(probe);
  symlinkWorks = true;
} catch {
  symlinkWorks = false;
}

beforeAll(async () => {
  await fs.mkdir(path.join(sandboxDir, "resumes"), { recursive: true });
  await fs.writeFile(path.join(sandboxDir, "resumes", "Divij_Sharma_Resume.docx"), "docx bytes");
  // The content type must come from ".png", not from these bytes and not from a
  // database column — this file is HTML in everything but its name.
  await fs.writeFile(path.join(sandboxDir, "resumes", "evil.png"), "<script>alert(1)</script>");
  if (symlinkWorks) {
    await fs.symlink(outsideFile, path.join(sandboxDir, "escape.pdf"));
  }
});

afterAll(async () => {
  await fs.rm(sandboxDir, { recursive: true, force: true });
  await fs.rm(outsideFile, { force: true });
});

beforeEach(() => {
  calls.length = 0;
  documentViewRows.length = 0;
  activityLogRows.length = 0;
  documentViewThrows = false;
  staffMemberExists = true;
});

describe("resolveStorageKey", () => {
  it("resolves a key our own upload naming produces", () => {
    const key = "job-applications/resumes/1780743364399-aa3def20-5f84-Divij_Sharma_Resume.docx";
    const resolved = resolveStorageKey(key);
    expect(resolved).toBe(path.join(PRIVATE_ROOT, ...key.split("/")));
    // The point of the whole function: the result is inside the private root.
    expect(path.relative(PRIVATE_ROOT, resolved!).startsWith("..")).toBe(false);
  });

  it.each([
    ["dot-dot traversal", "../../etc/passwd"],
    ["dot-dot mid-path", "job-applications/../../etc/passwd"],
    ["dot-dot as the last segment", "job-applications/resumes/.."],
    ["a bare dot-dot", ".."],
    ["a bare dot", "."],
    ["a single-dot segment", "job-applications/./resumes/a.pdf"],
    ["an already-decoded percent traversal", "..%2f..%2fetc%2fpasswd"],
    ["a percent-encoded dot-dot", "%2e%2e/%2e%2e/etc/passwd"],
    ["any literal percent at all", "job-applications/resumes/a%20b.pdf"],
    ["a posix absolute path", "/etc/passwd"],
    ["an absolute path to the root", "/"],
    ["a windows drive path", "C:/Windows/win.ini"],
    ["a backslash separator", "job-applications\\resumes\\a.pdf"],
    ["a backslash traversal", "job-applications\\..\\..\\.env"],
    ["a null byte truncating the extension", "job-applications/resumes/a.pdf\u0000.png"],
    ["a bare null byte", "\u0000"],
    ["an empty key", ""],
    ["a doubled separator", "job-applications//resumes/a.pdf"],
    ["a trailing separator", "job-applications/resumes/"],
    ["a leading separator", "/job-applications/resumes/a.pdf"],
    ["a symlink-shaped sibling name", "..secrets/a.pdf"],
    ["a space in a segment", "job applications/resumes/a.pdf"],
    ["a non-ascii segment", "job-applications/resumes/r\u00e9sum\u00e9.pdf"],
    ["a tilde home reference", "~/.ssh/id_rsa"],
    ["a shell-expanded variable", "$HOME/.env"],
    ["a colon-separated stream name", "job-applications/resumes/a.pdf:Zone.Identifier"],
  ])("rejects %s", (_label, key) => {
    expect(resolveStorageKey(key)).toBeNull();
  });

  it("rejects a key longer than anything we generate", () => {
    expect(resolveStorageKey(`job-applications/${"a".repeat(2000)}.pdf`)).toBeNull();
  });

  it("rejects a non-string key, because the segments come from a URL", () => {
    expect(resolveStorageKey(undefined as unknown as string)).toBeNull();
    expect(resolveStorageKey(null as unknown as string)).toBeNull();
    expect(resolveStorageKey(42 as unknown as string)).toBeNull();
  });

  it("never returns the private root itself", () => {
    // A key that resolved to the directory would make readDocument stat a
    // directory rather than refusing outright.
    for (const key of [".", "./", "a/..", "a/b/../.."]) {
      expect(resolveStorageKey(key)).toBeNull();
    }
  });
});

describe("mimeTypeForKey", () => {
  it.each([
    ["a.pdf", "application/pdf"],
    ["a.PDF", "application/pdf"],
    ["a.png", "image/png"],
    ["a.jpg", "image/jpeg"],
    ["a.jpeg", "image/jpeg"],
    ["a.JPEG", "image/jpeg"],
    ["a.webp", "image/webp"],
    ["a.doc", "application/msword"],
    [
      "a.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
  ])("maps %s from the allow-list", (key, expected) => {
    expect(mimeTypeForKey(key)).toBe(expected);
  });

  it.each([
    ["an html file", "a.html"],
    ["an svg, which can carry script", "a.svg"],
    ["an executable", "a.exe"],
    ["a shell script", "a.sh"],
    ["no extension at all", "resume"],
    ["a dotfile", ".env"],
  ])("falls back to octet-stream for %s", (_label, key) => {
    expect(mimeTypeForKey(key)).toBe(FALLBACK_MIME_TYPE);
  });

  it("does not read through to Object.prototype for a prototype-shaped extension", () => {
    // A plain `record[ext]` hands back a function here instead of undefined.
    expect(mimeTypeForKey("a.__proto__")).toBe(FALLBACK_MIME_TYPE);
    expect(mimeTypeForKey("a.constructor")).toBe(FALLBACK_MIME_TYPE);
    expect(mimeTypeForKey("a.toString")).toBe(FALLBACK_MIME_TYPE);
    expect(typeof mimeTypeForKey("a.valueOf")).toBe("string");
  });
});

describe("sanitiseFilenameForHeader", () => {
  it("strips the quote that would close the header's quoted-string", () => {
    expect(sanitiseFilenameForHeader('he said "hi".pdf')).toBe("he said hi.pdf");
  });

  it("strips the backslash that would escape a quote", () => {
    expect(sanitiseFilenameForHeader('a\\".pdf')).toBe("a.pdf");
  });

  it("strips CR and LF, so a crafted name cannot inject a header", () => {
    const injected = sanitiseFilenameForHeader('a.pdf"\r\nSet-Cookie: admin=1\r\n\r\n<html>');
    expect(injected).not.toMatch(/[\r\n"]/);
    expect(injected).toBe("a.pdfSet-Cookie: admin=1<html>");
  });

  it("strips other control characters", () => {
    expect(sanitiseFilenameForHeader("a\u0000b\u0008c\u007f.pdf")).toBe("abc.pdf");
  });

  it("strips non-ascii, which a header cannot carry raw", () => {
    expect(sanitiseFilenameForHeader("r\u00e9sum\u00e9.pdf")).toBe("rsum.pdf");
    expect(sanitiseFilenameForHeader("\u5c65\u6b74\u66f8.pdf")).toBe(".pdf");
  });

  it("falls back rather than emitting an empty filename", () => {
    expect(sanitiseFilenameForHeader('"""')).toBe("document");
    expect(sanitiseFilenameForHeader("   ")).toBe("document");
    expect(sanitiseFilenameForHeader("")).toBe("document");
    expect(sanitiseFilenameForHeader(undefined as unknown as string)).toBe("document");
  });
});

describe("readDocument", () => {
  it("reads a real file under the private root", async () => {
    const document = await readDocument(`${SANDBOX}/resumes/Divij_Sharma_Resume.docx`);
    expect(document).not.toBeNull();
    expect(document!.body.toString()).toBe("docx bytes");
    expect(document!.sizeBytes).toBe(Buffer.byteLength("docx bytes"));
    expect(document!.mimeType).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(document!.filename).toBe("Divij_Sharma_Resume.docx");
  });

  it("types the response from the extension, not from the bytes", async () => {
    const document = await readDocument(`${SANDBOX}/resumes/evil.png`);
    expect(document!.body.toString()).toContain("<script>");
    expect(document!.mimeType).toBe("image/png");
  });

  it("returns null for a file that is not there", async () => {
    expect(await readDocument(`${SANDBOX}/resumes/nope.pdf`)).toBeNull();
  });

  it("returns null for a directory", async () => {
    expect(await readDocument(`${SANDBOX}/resumes`)).toBeNull();
  });

  it("returns null for a traversal, even though the target file exists", async () => {
    // Proves the refusal is the key check and not merely a missing file.
    await expect(fs.readFile(outsideFile, "utf8")).resolves.toContain("secret");
    expect(await readDocument("../__documents-test-outside__.txt")).toBeNull();
    expect(await readDocument(`${SANDBOX}/../../__documents-test-outside__.txt`)).toBeNull();
  });

  it.skipIf(!symlinkWorks)("returns null for a symlink pointing outside the root", async () => {
    // Every segment of this key is ordinary; only the resolved target escapes.
    expect(resolveStorageKey(`${SANDBOX}/escape.pdf`)).not.toBeNull();
    expect(await readDocument(`${SANDBOX}/escape.pdf`)).toBeNull();
  });
});

describe("findVerificationByKey", () => {
  it("does not query at all for a key that could never be stored", async () => {
    expect(await findVerificationByKey("../../etc/passwd")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("finds the verification a key belongs to", async () => {
    expect(await findVerificationByKey(VERIFICATION_KEY)).toEqual({
      id: "ver-1",
      tutorId: "tutor-1",
      status: "pending",
    });
  });

  it("returns null for a key with no verification row", async () => {
    expect(await findVerificationByKey("job-applications/resumes/a.pdf")).toBeNull();
  });
});

describe("recordDocumentView", () => {
  it("writes a DocumentView for a verification document", async () => {
    await recordDocumentView({
      verificationId: "ver-1",
      key: VERIFICATION_KEY,
      reason: "Checking the passport against the degree certificate",
    });
    expect(documentViewRows).toHaveLength(1);
    expect(documentViewRows[0]).toMatchObject({
      verificationId: "ver-1",
      staffId: "staff-1",
      staffLabel: "asha",
      reason: "Checking the passport against the degree certificate",
    });
    expect(activityLogRows).toHaveLength(0);
  });

  it("stores no reason rather than an empty one", async () => {
    await recordDocumentView({ verificationId: "ver-1", key: VERIFICATION_KEY, reason: "   " });
    expect(documentViewRows[0]!.reason).toBeNull();
  });

  it("records a job-application resume on ActivityLog, which has no verification FK", async () => {
    await recordDocumentView({
      verificationId: null,
      key: "job-applications/resumes/a.pdf",
    });
    expect(documentViewRows).toHaveLength(0);
    expect(activityLogRows).toHaveLength(1);
    expect(activityLogRows[0]).toMatchObject({
      staffId: "staff-1",
      userId: "user-1",
      path: "/admin/api/documents/job-applications/resumes/a.pdf",
      entityType: "PrivateDocument",
      entityId: "job-applications/resumes/a.pdf",
    });
  });

  it("throws when the view cannot be logged, so the route refuses the read", async () => {
    documentViewThrows = true;
    await expect(
      recordDocumentView({ verificationId: "ver-1", key: VERIFICATION_KEY }),
    ).rejects.toBeInstanceOf(DocumentViewNotLoggedError);
    expect(calls).toContain("write:documentView");
    expect(documentViewRows).toHaveLength(0);
  });

  it("still names the actor during the cutover, when the staff id is an env: placeholder", async () => {
    // Neither ActivityLog column declares a relation, so there is no foreign
    // key forcing these to null — and nulling them would let the one account
    // that holds every capability read resumes with no actor on the log line.
    staffMemberExists = false;
    // The cutover fallback admits the ADMIN_USERNAME account only.
    vi.stubEnv("ADMIN_USERNAME", "asha");
    vi.resetModules();
    const fresh = await import("../documents");
    await fresh.recordDocumentView({ verificationId: null, key: "job-applications/resumes/a.pdf" });
    expect(activityLogRows[0]).toMatchObject({ staffId: "env:asha", userId: "user-1" });
    vi.resetModules();
    vi.unstubAllEnvs();
  });

  it("throws when there is no signed-in staff member", async () => {
    // A fresh module graph: getStaffContext is memoised with React `cache`, so
    // flipping the session mock in place would be read straight out of it.
    vi.resetModules();
    vi.doMock("../admin-auth", () => ({ getAdminSession: vi.fn(async () => null) }));
    const fresh = await import("../documents");
    await expect(
      fresh.recordDocumentView({ verificationId: "ver-1", key: VERIFICATION_KEY }),
    ).rejects.toBeInstanceOf(fresh.DocumentViewNotLoggedError);
    vi.doUnmock("../admin-auth");
    vi.resetModules();
  });
});

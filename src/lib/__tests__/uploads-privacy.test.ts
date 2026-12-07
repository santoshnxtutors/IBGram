import { describe, expect, it } from "vitest";

import { PRIVATE_UPLOAD_ROOTS, isPrivateUpload, uploadKeyOf } from "../uploads-privacy";

/**
 * G11: tutor and job application materials must not be publicly readable.
 *
 * Measured on the live database before this existed: 30 `JobApplication` rows,
 * 29 carrying a `resumeUrl`, every one of them pointing at
 * `/uploads/tutor-applications/resumes/...` — served statically by Next with
 * no authentication, and also by `/api/media`, which had none either.
 *
 * These are real people's CVs, and the same folders hold identity documents.
 * Every assertion below is about a concrete file shape that exists in that
 * tree today.
 */

describe("what is private", () => {
  it("covers the whole application tree, not just the resumes folder", () => {
    /**
     * The failure a narrower rule would have had. A loose file sits directly in
     * `job-applications/` today — `1780742920360-...-Divij_Sharma_Resume.docx`
     * — so a rule scoped only to the `resumes` subfolder would have left
     * somebody's CV served to anyone with the URL.
     */
    expect(isPrivateUpload("/uploads/job-applications/resumes/cv.pdf")).toBe(true);
    expect(isPrivateUpload("/uploads/job-applications/1780742920360-x-Divij_Sharma_Resume.docx")).toBe(true);
    expect(isPrivateUpload("/uploads/tutor-applications/resumes/cv.pdf")).toBe(true);
  });

  it("treats an applicant's photo as private too", () => {
    // Somebody who applied and was turned down should not have their picture
    // served forever from a URL they cannot revoke. A PUBLISHED tutor's photo
    // is a different thing and lives elsewhere — see the next test.
    expect(isPrivateUpload("/uploads/tutor-applications/photos/face.jpg")).toBe(true);
    expect(isPrivateUpload("/uploads/job-applications/photos/face.jpg")).toBe(true);
  });

  it("leaves genuinely public assets alone", () => {
    /**
     * The regression that would be noticed loudest: blog images and published
     * tutor photos are meant to be seen, are referenced from public pages, and
     * are cached hard. Breaking them to fix a resume leak would be trading one
     * outage for another.
     */
    for (const key of [
      "/uploads/blog/ib-math-aa-hl-7-hero.webp",
      "/uploads/blog-og/ib-math-aa-hl-7-og.webp",
      "/uploads/tutors/mprx15og-8f91fc14-gourav.jpg",
      "/uploads/tutor-photos/lmemvksq-3ef913106fc7.jpg",
    ]) {
      expect(isPrivateUpload(key), `${key} was made private`).toBe(false);
    }
  });

  it("decides the same way whatever shape the URL was stored in", () => {
    /**
     * Four eras of path shape are in this database. The rule must not depend on
     * which one a row happens to carry, or the oldest rows — the ones most
     * likely to hold documents nobody is watching — stay exposed.
     */
    for (const shape of [
      "/uploads/tutor-applications/resumes/cv.pdf",
      "/api/media/tutor-applications/resumes/cv.pdf",
      "tutor-applications/resumes/cv.pdf",
      "uploads/tutor-applications/resumes/cv.pdf",
      "https://www.ibgram.com/uploads/tutor-applications/resumes/cv.pdf",
      "https://www.ibgram.com/api/media/tutor-applications/resumes/cv.pdf",
      "/uploads/tutor-applications/resumes/cv.pdf?v=2",
    ]) {
      expect(isPrivateUpload(shape), `${shape} read as public`).toBe(true);
    }
  });
});

describe("failing closed", () => {
  it("treats anything unparseable as private", () => {
    /**
     * The opposite of the choice made for availability-shaped questions
     * elsewhere in this codebase, and deliberately so. A false positive here
     * is one file that does not render and somebody notices in minutes. A
     * false negative is somebody's passport, and it is unrecoverable the
     * moment it is fetched. Those costs are not comparable, so the default is
     * not symmetrical either.
     */
    for (const junk of ["", "   ", null, undefined, "/uploads/", "/api/media/"]) {
      expect(isPrivateUpload(junk as string), `${junk} was treated as public`).toBe(true);
    }
  });

  it("refuses a traversal key rather than cleaning it up", () => {
    // "Normalise it and carry on" is how a traversal guard becomes a traversal
    // bug. `uploadKeyOf` returns null, and null is private.
    for (const nasty of [
      "/uploads/../../.env",
      "/api/media/tutor-applications/../../../etc/passwd",
      "tutor-applications/./resumes/cv.pdf",
    ]) {
      expect(uploadKeyOf(nasty), `${nasty} produced a key`).toBeNull();
      expect(isPrivateUpload(nasty)).toBe(true);
    }
  });

  it("does not claim authority over an external URL", () => {
    // A Cloudinary asset is not governed by this rule, and saying "private"
    // about it would break every image it serves. It has no `/uploads/` or
    // `/api/media/` prefix, so it normalises to a key whose root is not in the
    // private list.
    expect(isPrivateUpload("https://res.cloudinary.com/demo/image/upload/v1/blog/x.jpg")).toBe(false);
  });
});

describe("the list itself", () => {
  it("names both application trees", () => {
    expect([...PRIVATE_UPLOAD_ROOTS].sort()).toEqual(["job-applications", "tutor-applications"]);
  });

  it("is an allow-list of PRIVATE roots, so a new folder is public by default", () => {
    /**
     * Stated as a test because the alternative design — listing the public
     * roots — would silently break every existing caller the day somebody adds
     * a folder. The cost of this direction is that a future sensitive folder
     * must be added here deliberately, which is why the list is exported and
     * this test exists to be read.
     */
    expect(isPrivateUpload("/uploads/some-new-folder/file.png")).toBe(false);
  });

  it("honours a caller-supplied list, so a route can be stricter", () => {
    expect(isPrivateUpload("/uploads/blog/x.webp", ["blog"])).toBe(true);
  });
});

describe("percent-encoding must not defeat the gate", () => {
  /**
   * This shipped broken, and it was an unauthenticated disclosure bug rather
   * than a theoretical one.
   *
   * `request.nextUrl.pathname` is NOT percent-decoded — WHATWG `URL`
   * preserves `%XX`. So `/uploads/tutor%2Dapplications/resumes/cv.pdf` has a
   * first segment of `tutor%2Dapplications`, which matched no private root.
   * The guard ran, answered "public", and Next's static file check then
   * matched the DECODED path and served a real person's CV with no session.
   *
   * It is invisible locally: the decoded-variant lookup in Next's filesystem
   * checker is gated on `!dev`, so `next dev` 404s the encoded URL and only
   * production serves it.
   */

  it("sees through an encoded hyphen", () => {
    // %2D is "-". The whole bypass in one character.
    expect(isPrivateUpload("/uploads/tutor%2Dapplications/resumes/cv.pdf")).toBe(true);
    expect(isPrivateUpload("/uploads/job%2Dapplications/resumes/cv.pdf")).toBe(true);
  });

  it("sees through an encoded leading letter", () => {
    expect(isPrivateUpload("/uploads/%74utor-applications/resumes/cv.pdf")).toBe(true);
  });

  it("sees through an encoded separator", () => {
    // %2F is "/". Without decoding, the root reads as one long segment.
    expect(isPrivateUpload("/uploads/tutor-applications%2Fresumes%2Fcv.pdf")).toBe(true);
  });

  it("is not fooled by the case of the escape", () => {
    expect(isPrivateUpload("/uploads/tutor%2dapplications/resumes/cv.pdf")).toBe(true);
  });

  it("catches an encoded traversal", () => {
    // %2e is ".". Decoding first is what lets the traversal guard see it.
    expect(uploadKeyOf("/uploads/%2e%2e/%2e%2e/.env")).toBeNull();
    expect(isPrivateUpload("/uploads/%2e%2e/%2e%2e/.env")).toBe(true);
  });

  it("treats a malformed escape as private rather than guessing", () => {
    // A lone % throws in decodeURIComponent. Failing closed costs one broken
    // image; failing open costs somebody's passport.
    expect(uploadKeyOf("/uploads/tutor-applications/%E0%A4%A.pdf")).toBeNull();
    expect(isPrivateUpload("/uploads/%zz/cv.pdf")).toBe(true);
  });

  it("normalises a backslash, which Windows treats as a separator", () => {
    /**
     * `split("/")` does not treat `\` as a separator but `path.join` on
     * Windows does, so a backslashed key read as public and still resolved to
     * the private file. Production is Linux, so this was not live — but it
     * defeated the same function and the fix is the same normalisation.
     */
    expect(isPrivateUpload("/api/media/tutor-applications%5Cresumes%5Ccv.pdf")).toBe(true);
    expect(uploadKeyOf("tutor-applications\\resumes\\cv.pdf")).toBe("tutor-applications/resumes/cv.pdf");
  });

  it("still lets genuinely public assets through after decoding", () => {
    // The regression this fix could plausibly cause: over-blocking.
    expect(isPrivateUpload("/uploads/blog/ib%2Dmath%2Dhero.webp")).toBe(false);
    expect(isPrivateUpload("/uploads/tutors/mprx15og%2D8f91fc14%2Dgourav.jpg")).toBe(false);
  });
});

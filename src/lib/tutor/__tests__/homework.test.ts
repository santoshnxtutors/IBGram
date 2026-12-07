import { describe, expect, it } from "vitest";

import { HOMEWORK_FILE_MAX_BYTES, fileProblem, homeworkFolder, parseFiles, readFiles } from "../homework";

/**
 * The rules tracked homework's files live by — teacherplan T3, studentplan S2.
 *
 * Mostly security tests. The attachment list reaches the server as JSON in a
 * hidden field, so every entry is a claim the browser made, and the lists are
 * rendered as links: the tutor's to the student, the student's to the tutor.
 * What is pinned is that a form can only ever save files that were uploaded
 * for THAT homework, by the person saving it.
 */

const SESSION = "cls_session1";
const SET = homeworkFolder.set(SESSION);
/** Our Cloudinary account, as the server reads it from CLOUDINARY_CLOUD_NAME. */
const CLOUD = "ibgram-cloud";

const stored = (folder: string, name = "worksheet.pdf") => ({
  url: `/api/media/${folder}/lz3k9-ab12cd34-${name}`,
  name,
  mime: "application/pdf",
  size: 120_000,
});

const json = (value: unknown) => JSON.stringify(value);

describe("parseFiles — what a form may save", () => {
  it("keeps files uploaded for this homework, from disk or from our Cloudinary account", () => {
    // No folder in the Cloudinary URL on purpose: an account in dynamic
    // folder mode files uploads without one, and that must not refuse them.
    const cloud = {
      url: `https://res.cloudinary.com/${CLOUD}/image/upload/v1733000000/a1b2c3d4.jpg`,
      name: "page1.jpg",
      mime: "image/jpeg",
      size: 2_400_000,
    };
    const result = parseFiles(json([stored(SET), cloud]), SET, CLOUD);

    expect(result).toEqual({ files: [stored(SET), cloud] });
  });

  it("refuses a Cloudinary file from any other account, or when we have none", () => {
    const theirs = { ...stored(SET), url: "https://res.cloudinary.com/someone-else/raw/upload/v1/worksheet.pdf" };
    const ours = { ...stored(SET), url: `https://res.cloudinary.com/${CLOUD}/raw/upload/v1/worksheet.pdf` };

    expect(parseFiles(json([theirs]), SET, CLOUD)).toEqual({ error: expect.any(String) });
    // Without Cloudinary configured, storeUpload never returns such a URL.
    expect(parseFiles(json([ours]), SET, undefined)).toEqual({ error: expect.any(String) });
  });

  it("treats an empty field as no files, not as a broken one", () => {
    // A form with nothing attached sends "" or "[]"; neither is an error.
    expect(parseFiles("", SET)).toEqual({ files: [] });
    expect(parseFiles("[]", SET)).toEqual({ files: [] });
  });

  it("refuses a file uploaded for another class", () => {
    // The folder is the whole ownership check. A tutor who edits the hidden
    // field to name another class's worksheet must not get it attached here.
    const result = parseFiles(json([stored(homeworkFolder.set("cls_other"))]), SET);

    expect(result).toEqual({ error: expect.stringMatching(/not uploaded for this homework/) });
  });

  it("refuses another student's hand-in, even for the same homework", () => {
    // Two students, one homework: each hands in from their own folder, so a
    // copied URL is someone else's work and is refused rather than submitted.
    const mine = homeworkFolder.handedIn("hw_1", "stu_me");
    const theirs = homeworkFolder.handedIn("hw_1", "stu_them");

    expect(parseFiles(json([stored(theirs)]), mine)).toEqual({ error: expect.any(String) });
    expect(parseFiles(json([stored(mine)]), mine)).toEqual({ files: [stored(mine)] });
  });

  it("refuses links that were never uploaded here, whatever they claim to be", () => {
    // Each of these would render as a link on the other person's screen.
    for (const url of [
      "javascript:alert(1)",
      "https://example.com/homework/set/cls_session1/x.pdf",
      `https://res.cloudinary.com.evil.example/${CLOUD}/image/upload/x.pdf`,
      `http://res.cloudinary.com/${CLOUD}/image/upload/x.pdf`,
      `/api/media/${SET}/../../tutor-applications/resumes/cv.pdf`,
      `/api/media/${SET}`,
    ]) {
      expect(parseFiles(json([{ ...stored(SET), url }]), SET, CLOUD), url).toEqual({ error: expect.any(String) });
    }
  });

  it("refuses a list that is not a list, or is too long", () => {
    expect(parseFiles("{not json", SET)).toEqual({ error: expect.stringMatching(/could not be read/) });
    expect(parseFiles(json({ url: stored(SET).url }), SET)).toEqual({ error: expect.stringMatching(/could not be read/) });
    expect(parseFiles(json(Array.from({ length: 6 }, (_, at) => stored(SET, `p${at}.pdf`))), SET)).toEqual({
      error: "Attach at most 5 files.",
    });
  });
});

describe("readFiles — what is shown from a stored row", () => {
  it("drops a malformed entry instead of failing the whole list", () => {
    // A hand-edited row must not take the student's homework list down, and
    // must never put a script URL on the page.
    const good = stored(SET);
    expect(readFiles([good, { url: "javascript:alert(1)", name: "x", mime: "", size: 1 }, null, "x", { url: good.url }])).toEqual([
      good,
    ]);
    expect(readFiles({ not: "a list" })).toEqual([]);
  });
});

describe("fileProblem — what a picker may upload", () => {
  it("takes the files homework is actually made of", () => {
    for (const name of ["answers.pdf", "page 1.JPG", "IMG_0042.heic", "essay.docx", "data.xlsx", "slides.pptx"]) {
      expect(fileProblem({ name, size: 1_000 }), name).toBeNull();
    }
  });

  it("refuses anything a browser would run on our own origin", () => {
    // Uploads are served from our domain, so an HTML or SVG file is a page in
    // the viewer's session. An allow-list cannot forget one of these.
    for (const name of ["page.html", "drawing.svg", "run.js", "setup.exe", "notes.pdf.html", "no-extension"]) {
      expect(fileProblem({ name, size: 1_000 }), name).not.toBeNull();
    }
  });

  it("refuses an empty file and one over the limit", () => {
    expect(fileProblem({ name: "blank.pdf", size: 0 })).toMatch(/empty/);
    expect(fileProblem({ name: "scan.pdf", size: HOMEWORK_FILE_MAX_BYTES + 1 })).toMatch(/over 20 MB/);
    expect(fileProblem({ name: "scan.pdf", size: HOMEWORK_FILE_MAX_BYTES })).toBeNull();
  });
});

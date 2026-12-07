import { describe, expect, it } from "vitest";

import {
  HEAVY_BYTES,
  HEAVY_WIDTH,
  UNFILED,
  altVerdict,
  folderOfKey,
  formatBytes,
  isListableAsset,
  usageLabel,
  usageTotal,
  weightVerdict,
} from "../assets";

/**
 * The media library's rules.
 *
 * `isListableAsset` is the one that matters. `public/uploads` holds real
 * people's CVs and identity documents under `tutor-applications/` and
 * `job-applications/`, an `Asset` row can point at one, and a library that
 * rendered every row as a thumbnail would put somebody's passport on a page
 * and into a preview `<img src>`. These cases are the measured shapes those
 * rows take, taken from `uploads-privacy.ts`.
 */

describe("isListableAsset", () => {
  it("lists an ordinary upload", () => {
    expect(isListableAsset({ key: "general/hero.png", url: "/api/media/general/hero.png" })).toBe(true);
    expect(isListableAsset({ key: "blog/2026/cover.webp", url: "/api/media/blog/2026/cover.webp" })).toBe(true);
  });

  it("lists a published tutor photo, which is public on purpose", () => {
    expect(isListableAsset({ key: "tutors/priya.jpg", url: "/api/media/tutors/priya.jpg" })).toBe(true);
    expect(isListableAsset({ key: "tutor-photos/priya.jpg", url: "/api/media/tutor-photos/priya.jpg" })).toBe(true);
  });

  it("refuses a tutor or job application document, whatever shape it is stored in", () => {
    const cases: Array<{ key: string; url: string }> = [
      { key: "tutor-applications/resumes/cv.pdf", url: "/api/media/tutor-applications/resumes/cv.pdf" },
      { key: "job-applications/Divij_Sharma_Resume.docx", url: "/uploads/job-applications/Divij_Sharma_Resume.docx" },
      // The whole tree, not just resumes/ — an applicant's photo is not a
      // published profile photo.
      { key: "tutor-applications/photos/face.jpg", url: "/api/media/tutor-applications/photos/face.jpg" },
    ];
    for (const asset of cases) expect(isListableAsset(asset), asset.key).toBe(false);
  });

  it("refuses when only ONE of key and url is private", () => {
    // The two columns are written independently and older rows disagree with
    // themselves. Either being private has to be enough.
    expect(isListableAsset({ key: "general/hero.png", url: "/uploads/tutor-applications/resumes/cv.pdf" })).toBe(false);
    expect(isListableAsset({ key: "job-applications/cv.pdf", url: "/api/media/general/hero.png" })).toBe(false);
  });

  it("refuses a percent-encoded private path, which once defeated the guard in production only", () => {
    expect(
      isListableAsset({
        key: "tutor%2Dapplications/resumes/cv.pdf",
        url: "/api/media/tutor%2Dapplications/resumes/cv.pdf",
      }),
    ).toBe(false);
  });

  it("refuses a backslashed private path", () => {
    expect(
      isListableAsset({ key: "tutor-applications\\resumes\\cv.pdf", url: "/api/media/general/ok.png" }),
    ).toBe(false);
  });

  it("fails closed on an unreadable key", () => {
    expect(isListableAsset({ key: "", url: "" })).toBe(false);
    expect(isListableAsset({ key: null, url: null })).toBe(false);
    expect(isListableAsset({ key: "../../etc/passwd", url: "/api/media/general/ok.png" })).toBe(false);
  });
});

describe("folderOfKey", () => {
  it("takes the first segment of a local key", () => {
    expect(folderOfKey("general/hero.png")).toBe("general");
    expect(folderOfKey("blog/2026/cover.webp")).toBe("blog");
  });

  it("strips Cloudinary's account prefix, which nobody chose", () => {
    expect(folderOfKey("ibgram/general/hero")).toBe("general");
  });

  it("calls a bare filename unfiled rather than inventing a folder from it", () => {
    expect(folderOfKey("hero.png")).toBe(UNFILED);
    expect(folderOfKey("ibgram/hero")).toBe(UNFILED);
    expect(folderOfKey("")).toBe(UNFILED);
    expect(folderOfKey(null)).toBe(UNFILED);
  });

  it("normalises a leading slash and a backslash separator", () => {
    expect(folderOfKey("/general/hero.png")).toBe("general");
    expect(folderOfKey("general\\hero.png")).toBe("general");
  });
});

describe("altVerdict", () => {
  it("wants alt text on every image, SVG included", () => {
    expect(altVerdict({ mimeType: "image/png", altText: null })).toBe("missing");
    expect(altVerdict({ mimeType: "image/svg+xml", altText: "" })).toBe("missing");
    expect(altVerdict({ mimeType: "image/webp", altText: "   " })).toBe("missing");
    expect(altVerdict({ mimeType: "image/jpeg", altText: "A tutor at a whiteboard" })).toBe("ok");
  });

  it("does not count a PDF as a defect nobody can fix", () => {
    expect(altVerdict({ mimeType: "application/pdf", altText: null })).toBe("not-an-image");
  });
});

describe("formatBytes", () => {
  it("picks the unit a person would use", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.00 MB");
  });

  it("does not render nonsense for a missing size", () => {
    expect(formatBytes(Number.NaN)).toBe("—");
    expect(formatBytes(-1)).toBe("—");
  });
});

describe("usage summary", () => {
  it("names what points at the asset, with a count above one", () => {
    expect(usageLabel({ "Blog cover": 1, Homepage: 3 })).toBe("Blog cover, Homepage (3)");
    expect(usageTotal({ "Blog cover": 1, Homepage: 3 })).toBe(4);
  });

  it("says unreferenced rather than showing an empty cell", () => {
    expect(usageLabel({})).toBe("Unreferenced");
    expect(usageTotal({})).toBe(0);
  });
});

describe("weightVerdict", () => {
  it("flags an image that is too many bytes or too many pixels", () => {
    expect(weightVerdict({ mimeType: "image/jpeg", sizeBytes: HEAVY_BYTES + 1, width: 800 })).toBe("heavy");
    expect(weightVerdict({ mimeType: "image/png", sizeBytes: 1000, width: HEAVY_WIDTH + 1 })).toBe("heavy");
  });

  it("leaves an image that is within both budgets alone", () => {
    expect(weightVerdict({ mimeType: "image/webp", sizeBytes: HEAVY_BYTES, width: HEAVY_WIDTH })).toBe("ok");
    expect(weightVerdict({ mimeType: "image/jpeg", sizeBytes: 50_000, width: null })).toBe("ok");
  });

  it("exempts SVG, where pixel width means nothing", () => {
    expect(weightVerdict({ mimeType: "image/svg+xml", sizeBytes: HEAVY_BYTES * 10, width: 9000 })).toBe(
      "not-an-image",
    );
  });

  it("says nothing about a PDF, which is a download and not page weight", () => {
    expect(weightVerdict({ mimeType: "application/pdf", sizeBytes: HEAVY_BYTES * 10, width: null })).toBe(
      "not-an-image",
    );
  });
});

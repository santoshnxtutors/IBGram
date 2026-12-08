import { z } from "zod";

export const adminLoginSchema = z.object({
  username: z.string().trim().min(1, "Username is required."),
  password: z.string().min(1, "Password is required."),
  remember: z.boolean().optional().default(false),
});

// Every rule carries its own message: without one, bundled zod answers
// "Invalid input" for all of them and the wizard cannot say which box is wrong.
const generatorText = (label: string) => z.string({ message: `${label} must be text.` }).trim();
const generatorList = (label: string) =>
  z.array(z.string({ message: `Each of ${label} must be text.` }), { message: `${label} must be a list.` });

export const adminGeneratorSchema = z.object({
  pageType: z.enum(["city", "area", "sector", "society", "school", "subject", "programme"], {
    message: "Choose a page type: city, area, sector, society, school, subject or programme.",
  }),
  curriculum: z.enum(["IB", "IGCSE", "Both"], { message: "Choose a curriculum: IB, IGCSE or Both." }).default("IB"),
  cityName: generatorText("City").min(2, "City is required."),
  localityName: generatorText("Locality").optional().default(""),
  serviceFocus: generatorText("Service focus").min(3, "Service focus is required."),
  primaryKeyword: generatorText("Primary keyword").min(3, "Primary keyword is required."),
  area: generatorText("Area").optional().default(""),
  sector: generatorText("Sector").optional().default(""),
  society: generatorText("Society").optional().default(""),
  school: generatorText("School").optional().default(""),
  subject: generatorText("Subject").optional().default(""),
  programme: generatorText("Programme").optional().default(""),
  nearbyAreas: generatorList("Nearby areas").default([]),
  nearbySectors: generatorList("Nearby sectors").default([]),
  nearbySocieties: generatorList("Nearby societies").default([]),
  nearbySchools: generatorList("Nearby schools").default([]),
  tutorAvailabilityNotes: generatorText("Tutor availability notes").optional().default(""),
  proofNotes: generatorText("Proof notes").optional().default(""),
  ctaFocus: generatorText("CTA focus").optional().default("Book a free academic consultation"),
  tone: generatorText("Tone").optional().default("premium, helpful, parent-facing"),
  indexPreference: z
    .enum(["auto", "index", "noindex"], { message: "Index preference is auto, index or noindex." })
    .default("auto"),
});

export const adminInternalLinkSchema = z.object({
  sourcePageId: z.string().min(1),
  targetPageId: z.string().min(1),
  targetUrl: z.string().min(1),
  anchorText: z.string().min(2),
  linkType: z.enum(["breadcrumb", "contextual", "card", "footer", "related", "cta"]).default("contextual"),
  priority: z.enum(["high", "medium", "low"]).default("medium"),
  followStatus: z.enum(["follow", "nofollow"]).default("follow"),
});

export const adminTutorLocationSchema = z.object({
  name: z.string().min(2),
  primaryCity: z.string().min(2),
  curriculums: z.enum(["IB", "IGCSE", "Both"]),
  availableCities: z.array(z.string()).min(1),
  teachingModes: z.array(z.enum(["home", "online", "hybrid"])).min(1),
});

export const adminSettingsSchema = z.object({
  siteName: z.string().min(2),
  productionDomain: z.string().url(),
  organizationName: z.string().min(2),
  contactEmail: z.string().email(),
  defaultRobotsBehavior: z.enum(["index", "noindex"]),
});

export const adminPageEditorSchema = z.object({
  title: z.string().min(3),
  slug: z.string().min(1),
  url: z.string().min(1),
  pageType: z.string().min(1),
  curriculum: z.enum(["IB", "IGCSE", "Both"]),
  metaTitle: z.string().min(10),
  metaDescription: z.string().min(40),
  h1: z.string().min(5),
  canonicalUrl: z.string().min(1),
  status: z.enum(["published", "draft", "review", "paused", "archived"]),
  indexFlag: z.enum(["index", "noindex"]),
});

export const adminPermissionSchema = z.enum([
  "dashboard:read",
  "pages:read",
  "pages:write",
  "pages:publish",
  "generator:use",
  "tutors:write",
  "locations:write",
  "seo:write",
  "assets:write",
  "imports:write",
  "settings:write",
  "users:manage",
]);

export const adminUserCreateSchema = z.object({
  name: z.string().trim().min(2, "Name is required."),
  email: z.string().trim().email("Valid email is required."),
  username: z.string().trim().min(3, "Username is required."),
  password: z.string().min(8, "Password must be at least 8 characters."),
  role: z.enum(["admin", "editor", "viewer"]).default("viewer"),
  permissions: z.array(adminPermissionSchema).default([]),
  status: z.enum(["active", "disabled"]).default("active"),
});

export const adminUserUpdateSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(2).optional(),
  role: z.enum(["admin", "editor", "viewer"]).optional(),
  permissions: z.array(adminPermissionSchema).optional(),
  status: z.enum(["active", "disabled"]).optional(),
});

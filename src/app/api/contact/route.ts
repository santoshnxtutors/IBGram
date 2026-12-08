import type { NextRequest } from "next/server";
import { z } from "zod";
import { AUTOMATION_PARENT_HEADER, parentRunIdFrom } from "@/lib/automation/types";
import { clientIp } from "@/lib/client-ip";
import { prisma } from "@/lib/db";
import { ingestLead } from "@/lib/leads/ingest";
import { sharedLimit } from "@/lib/rate-limit-shared";

export const dynamic = "force-dynamic";

/**
 * Every accepted enquiry becomes a routed Lead with an SLA clock, so a script
 * posting varied text would bury real families on the staff desks. A family
 * sends one or two; five an hour per address is generous.
 */
const tooManyEnquiries = sharedLimit("contact", 5, 60 * 60_000);

const contactSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(160),
  // Optional: the quick-query modal asks for a phone number instead.
  email: z
    .string()
    .trim()
    .max(240)
    .optional()
    .nullable()
    .refine((v) => !v || /^\S+@\S+\.\S+$/.test(v), "A valid email is required"),
  phone: z.string().trim().max(40).optional().nullable(),
  inquiryType: z.string().trim().max(120).optional().nullable(),
  message: z.string().trim().min(1, "Message is required").max(5000),
  // Honeypot: bots fill hidden fields. Real users leave it empty. Accept any
  // value here so we can silently swallow bot submissions below (a hard reject
  // would teach bots to skip the field).
  company: z.string().max(200).optional().nullable(),
  sourcePage: z.string().trim().max(300).optional().nullable(),
});

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  const parsed = contactSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid submission" }, { status: 400 });
  }

  // Honeypot tripped — pretend success so bots don't retry, but store nothing.
  if (parsed.data.company) {
    return Response.json({ ok: true });
  }

  // Not the first X-Forwarded-For entry: the client writes that one.
  const ip = clientIp(request.headers);
  if (await tooManyEnquiries(ip)) {
    return Response.json(
      { error: "Too many messages from this connection. Please try again in an hour, or email us directly." },
      { status: 429 },
    );
  }
  const ipAddress = ip === "unknown" ? null : ip;
  const userAgent = request.headers.get("user-agent")?.slice(0, 400) || null;

  try {
    const created = await prisma.contactLead.create({
      data: {
        name: parsed.data.name,
        email: parsed.data.email || "",
        phone: parsed.data.phone || null,
        inquiryType: parsed.data.inquiryType || null,
        message: parsed.data.message,
        sourcePage: parsed.data.sourcePage || null,
        ipAddress,
        userAgent,
      },
      select: { id: true },
    });

    /**
     * Route it onto somebody's desk before replying.
     *
     * Awaited rather than fired and forgotten: on a serverless invocation the
     * process can be frozen the moment the response is returned, so a
     * detached promise is a lead that is sometimes never routed — and
     * "sometimes" is the hardest kind of bug to find later. The work is four
     * small indexed queries, well inside the five seconds the phase asks for.
     *
     * `ingestLead` never throws: it returns an unrouted result instead. The
     * enquiry is already saved above, and failing the submission because the
     * ROUTER had a bad day would turn a staffing problem into a lost customer.
     */
    await ingestLead({
      sourceType: "ContactLead",
      sourceId: created.id,
      source: parsed.data.sourcePage || null,
      subject: parsed.data.inquiryType || null,
      // Set when an automation webhook posted this form, so a rule that keeps
      // re-creating leads is stopped by the hop guard. Format-checked; a forged
      // id can only make this enquiry's own rules stop sooner.
      parentRunId: parentRunIdFrom(request.headers.get(AUTOMATION_PARENT_HEADER)),
    });

    return Response.json({ ok: true });
  } catch {
    return Response.json({ error: "Could not send your message. Please try again or email us directly." }, { status: 500 });
  }
}

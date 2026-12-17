import { prisma } from "@/lib/db";

import { AdminShell } from "../_components/AdminShell";
import {
  AdminCard,
  AdminDataTable,
  AdminEmptyState,
  AdminMetricCard,
  AdminPageHeader,
} from "../_components/AdminPrimitives";
import { requireCapability } from "../_lib/access";
import { ResourcesNav } from "./ResourcesNav";
import {
  ResourcesAdminClient,
  type AdminProduct,
  type AdminGrant,
} from "./ResourcesAdminClient";

export const dynamic = "force-dynamic";

/**
 * /admin/resources: the shelf (price, status, order), imports, access by
 * hand, and the money it took. Content is written as JSON and imported here
 * or with `scripts/resources/import.ts`; it never lives in the repository.
 */

const DAY = 86_400_000;
const when = (date: Date) =>
  date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  });

/** Everything the page shows, read in one go. A plain function, so the page itself stays pure. */
async function load(seeMoney: boolean, editAccess: boolean) {
  const since = new Date(Date.now() - 30 * DAY);
  const [products, counts, grants, live, sittings, paid, orders] =
    await Promise.all([
      prisma.resProduct.findMany({
        orderBy: [{ position: "asc" }, { title: "asc" }],
        select: {
          id: true,
          slug: true,
          kind: true,
          title: true,
          status: true,
          priceUsd: true,
          accessDays: true,
          position: true,
          updatedAt: true,
        },
      }),
      prisma.resQuestion.groupBy({
        by: ["productId"],
        where: { status: "published" },
        _count: { _all: true },
      }),
      // Grantee emails only for staff who manage access; the rest never receive them, not even hidden.
      editAccess
        ? prisma.resAccess.findMany({
            orderBy: { createdAt: "desc" },
            take: 40,
            select: {
              id: true,
              scope: true,
              source: true,
              validUntil: true,
              revokedAt: true,
              note: true,
              createdAt: true,
              user: { select: { email: true } },
            },
          })
        : Promise.resolve([]),
      prisma.resAccess.count({
        where: {
          revokedAt: null,
          OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }],
        },
      }),
      prisma.resAttempt.count({ where: { createdAt: { gte: since } } }),
      seeMoney
        ? prisma.resOrder.groupBy({
            by: ["currency"],
            where: { status: "paid", paidAt: { gte: since } },
            _sum: { amount: true },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      seeMoney
        ? prisma.resOrder.findMany({
            orderBy: { createdAt: "desc" },
            take: 40,
            select: {
              id: true,
              gatewayOrderId: true,
              currency: true,
              amount: true,
              status: true,
              createdAt: true,
              user: { select: { email: true } },
              product: { select: { title: true } },
              invoices: { select: { id: true, number: true }, take: 1 },
            },
          })
        : Promise.resolve([]),
    ]);

  const questionCount = new Map(
    counts.map((c) => [c.productId, c._count._all]),
  );
  const rows: AdminProduct[] = products.map((p) => ({
    id: p.id,
    slug: p.slug,
    kind: p.kind,
    title: p.title,
    status: p.status === "published" ? "published" : "draft",
    priceUsd: Number(p.priceUsd),
    accessDays: p.accessDays,
    position: p.position,
    questions: questionCount.get(p.id) ?? 0,
  }));
  const grantRows: AdminGrant[] = grants.map((g) => ({
    id: g.id,
    email: g.user.email,
    scope: g.scope,
    source: g.source,
    until: g.validUntil ? when(g.validUntil) : "No end",
    revoked: Boolean(g.revokedAt),
    note: g.note,
    at: when(g.createdAt),
  }));
  const paidCount = paid.reduce((n, row) => n + row._count._all, 0);
  const revenue = paid
    .map(
      (row) =>
        `${row.currency} ${Number(row._sum.amount ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`,
    )
    .join(" · ");
  return { rows, grantRows, live, sittings, paidCount, revenue, orders };
}

export default async function AdminResourcesPage() {
  const ctx = await requireCapability("content.edit");
  const seeMoney = ctx.capabilities.has("money.view");
  const editAccess = ctx.capabilities.has("students.edit");

  const data = await load(seeMoney, editAccess).catch((error: unknown) =>
    error instanceof Error ? error.message : String(error),
  );
  if (typeof data === "string") {
    return (
      <AdminShell>
        <AdminPageHeader eyebrow="Content" title="Resources" />
        <AdminCard>
          <AdminEmptyState title="Resources could not load" detail={data} />
        </AdminCard>
      </AdminShell>
    );
  }
  const { rows, grantRows, live, sittings, paidCount, revenue, orders } = data;

  return (
    <AdminShell>
      <AdminPageHeader
        eyebrow="Content"
        title="Resources"
        description="Mock papers, practice tests, question banks, toolkits and planners sold at /resources/. Edit prices and status here; import content as JSON."
      />
      <ResourcesNav active="overview" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <AdminMetricCard
          label="Published"
          value={rows.filter((r) => r.status === "published").length}
          detail={`${rows.length} in all`}
        />
        <AdminMetricCard
          label="Live access"
          value={live}
          detail="Grants not expired or revoked"
        />
        <AdminMetricCard
          label="Sittings, 30 days"
          value={sittings}
          detail="Papers, rungs, rounds and puzzles"
        />
        {seeMoney && (
          <AdminMetricCard
            label="Paid orders, 30 days"
            value={paidCount}
            detail={revenue || "No sales yet"}
          />
        )}
      </div>

      <ResourcesAdminClient
        products={rows}
        grants={grantRows}
        canPublish={ctx.capabilities.has("content.publish")}
        canEditAccess={editAccess}
      />

      {seeMoney && (
        <AdminCard>
          <h2
            className="mb-3 text-base font-bold"
            style={{ color: "var(--ac-ink)" }}
          >
            Recent orders
          </h2>
          <AdminDataTable
            columns={[
              "When",
              "Buyer",
              "Resource",
              "Amount",
              "Status",
              "Invoice",
              "Razorpay order",
            ]}
            rows={orders.map((o) => [
              when(o.createdAt),
              o.user?.email ?? "(account deleted)",
              o.product.title.split(":")[0],
              `${o.currency} ${Number(o.amount).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`,
              o.status,
              o.invoices[0] ? (
                <a key={`${o.id}-inv`} href={`/admin/invoices/${o.invoices[0].id}`} className="font-semibold underline underline-offset-2">
                  {o.invoices[0].number}
                </a>
              ) : (
                "—"
              ),
              <code key={o.id} className="text-xs">
                {o.gatewayOrderId}
              </code>,
            ])}
            empty="No orders yet"
          />
          <p className="mt-3 text-xs" style={{ color: "var(--ac-ink-3)" }}>
            Every paid order gets an invoice in the main numbered run (it lists
            in Invoices and on the student&apos;s Payments page) and is posted
            to the money ledger as IBGram revenue.
          </p>
        </AdminCard>
      )}
    </AdminShell>
  );
}

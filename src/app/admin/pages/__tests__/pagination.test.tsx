import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../_components/AdminShell", () => ({ AdminShell: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("../../_lib/access", () => ({ requireCapability: async () => ({}) }));
vi.mock("../../_lib/admin-data", () => ({
  getPages: async () =>
    Array.from({ length: 250 }, (_, i) => ({
      id: `p${i}`,
      title: `Page ${i}`,
      url: `/p/${i}/`,
      pageType: "area",
      curriculum: "IB",
      status: "published",
      indexFlag: "index",
      seoScore: 80,
      wordCount: 1,
      internalLinksCount: 0,
      hasSchema: true,
      lastUpdated: "today",
    })),
}));

import AdminPagesPage from "../page";

describe("the admin pages list", () => {
  it("renders one hundred rows at a time and keeps the filter in the pager", async () => {
    render(await AdminPagesPage({ searchParams: Promise.resolve({ page: "2", status: "published" }) }));
    expect(screen.queryByText("Page 99")).not.toBeInTheDocument();
    expect(screen.getByText("Page 100")).toBeInTheDocument();
    expect(screen.queryByText("Page 200")).not.toBeInTheDocument();
    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute("href", "/admin/pages?status=published&page=3");
  });
});

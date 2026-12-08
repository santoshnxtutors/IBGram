// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NotWhileViewing, ViewingAsProvider } from "../ViewingAs";

/**
 * Under view-as the browser's `/api` requests would be answered as the staff
 * member, so none may leave. Whether a ticket is honoured at all (forged,
 * expired) is `viewAsSession()`'s job, pinned in impersonation-view.test.ts;
 * when it is not, the layout passes `user={null}`.
 */

const target = {
  id: "u-target",
  email: "t@example.com",
  username: "target",
  firstName: "Tara",
  lastName: null,
  avatarUrl: null,
  accountType: "student",
  roles: [],
  permissions: [],
};

const realFetch = window.fetch;
afterEach(() => {
  cleanup();
  window.fetch = realFetch;
});

function Asks({ url, method, onAnswer }: { url: string; method?: string; onAnswer: (res: Response) => void }) {
  useEffect(() => {
    void fetch(url, { method }).then(onAnswer);
  }, [url, method, onAnswer]);
  return null;
}

async function ask(user: typeof target | null, url: string, method?: string) {
  const network = vi.fn(async () => Response.json({ staff: "own data" }));
  window.fetch = network as unknown as typeof fetch;
  const answer = await new Promise<Response>((resolve) => {
    render(
      <ViewingAsProvider user={user}>
        <Asks url={url} method={method} onAnswer={resolve} />
      </ViewingAsProvider>,
    );
  });
  return { network, status: answer.status, body: await answer.json() };
}

describe("the browser while viewing as someone", () => {
  it("refuses a child's first /api read and write without sending either", async () => {
    for (const [url, method] of [["/api/chat/conversations/"], ["/api/account/delete/", "POST"]] as const) {
      const { network, status } = await ask(target, url, method);
      expect(status).toBe(403);
      expect(network).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it("answers /api/auth/me with the person being viewed", async () => {
    const { network, body } = await ask(target, "/api/auth/me/");
    expect(body.data.user.id).toBe("u-target");
    expect(network).not.toHaveBeenCalled();
  });

  it("leaves an ordinary request, or one whose ticket was not honoured, alone", async () => {
    const { network, body } = await ask(null, "/api/auth/me/");
    expect(network).toHaveBeenCalledOnce();
    expect(body).toEqual({ staff: "own data" });
  });

  it("says a panel is not shown instead of mounting it", () => {
    render(
      <ViewingAsProvider user={target}>
        <NotWhileViewing what="Chat">the panel</NotWhileViewing>
      </ViewingAsProvider>,
    );
    expect(screen.getByText(/Chat: not shown while viewing as/)).toBeTruthy();
    expect(screen.queryByText("the panel")).toBeNull();
  });
});

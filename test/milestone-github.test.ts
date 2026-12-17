import { beforeEach, describe, expect, it, vi } from "vitest";
import { countGitHubProjects } from "@/lib/milestone-github";

const request = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/github-request", () => ({ githubRequest: request }));

describe("milestone GitHub project count", () => {
  beforeEach(() => {
    request.mockReset();
  });

  it("paginates and deduplicates owned and contributed repositories", async () => {
    request.mockImplementation((_url, options: RequestInit) => {
      const { query, variables } = JSON.parse(String(options.body));
      const owned = query.includes("repositories(");
      const ids = owned
        ? variables.after
          ? ["repo2"]
          : ["repo1"]
        : ["repo1", "repo3"];
      const next = owned && !variables.after;
      return Response.json({
        data: {
          user: {
            [owned ? "repositories" : "repositoriesContributedTo"]: {
              nodes: ids.map((id) => ({ id })),
              pageInfo: {
                hasNextPage: next,
                endCursor: next ? "next-page" : null,
              },
            },
          },
        },
      });
    });
    expect(
      await countGitHubProjects("alice", "test", new AbortController().signal)
    ).toBe(3);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("rejects GraphQL errors instead of returning zero", async () => {
    request.mockImplementation(async () =>
      Response.json({ errors: [{ message: "Unavailable" }] })
    );
    await expect(
      countGitHubProjects("alice", "test", new AbortController().signal)
    ).rejects.toThrow("incomplete project data");
  });
});

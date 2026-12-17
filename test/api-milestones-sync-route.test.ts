import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/milestones/sync/route";
import { GitHubRateLimitError } from "@/lib/github-rate-limit";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  resolve: vi.fn(),
  from: vi.fn(),
  activity: vi.fn(),
  projects: vi.fn(),
  streakDates: vi.fn(),
  streakSettings: vi.fn(),
}));
vi.mock("@/lib/server-session", () => ({ getServerSession: mocks.session }));
vi.mock("@/lib/resolve-user", () => ({ resolveAppUser: mocks.resolve }));
vi.mock("@/lib/supabase", () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock("@/lib/goals-sync", () => ({
  createGoalActivityCounter: () => mocks.activity,
}));
vi.mock("@/lib/milestone-github", () => ({
  SYNC_CATEGORIES: ["commits", "streak", "projects"],
  countGitHubProjects: mocks.projects,
}));
vi.mock("@/lib/streak-data", () => ({
  loadStreakSettings: mocks.streakSettings,
  fetchCommitStreakDates: mocks.streakDates,
}));

function query(rows: unknown[]) {
  const read = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockResolvedValue({ data: rows, error: null }),
  };
  const update = {
    update: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    select: vi.fn().mockResolvedValue({ data: [{ id: "m" }], error: null }),
  };
  mocks.from.mockReturnValueOnce(read).mockReturnValue(update);
  return { read, update };
}

const row = {
  id: "m",
  category: "commits",
  target_value: 10,
  current_value: 2,
  last_synced_at: null,
};

describe("POST /api/milestones/sync", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.session.mockResolvedValue({
      githubId: "123",
      githubLogin: "alice",
      accessToken: "test",
    });
    mocks.resolve.mockResolvedValue({ id: "owner" });
    mocks.activity.mockResolvedValue(20);
    mocks.streakSettings.mockResolvedValue({
      timeZone: "UTC",
      freezeDates: new Set(),
    });
  });

  it("requires a signed-in GitHub session before reading milestones", async () => {
    mocks.session.mockResolvedValue(null);
    expect((await POST()).status).toBe(401);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("syncs only opted-in owned milestones and caps progress at the target", async () => {
    const { read, update } = query([row]);
    const response = await POST();
    expect(await response.json()).toEqual({ synced: 1 });
    expect(read.eq).toHaveBeenCalledWith("user_id", "owner");
    expect(read.eq).toHaveBeenCalledWith("auto_sync", true);
    expect(read.in).toHaveBeenCalledWith("category", [
      "commits",
      "streak",
      "projects",
    ]);
    expect(update.update).toHaveBeenCalledWith({
      current_value: 10,
      last_synced_at: expect.any(String),
    });
    expect(update.eq).toHaveBeenCalledWith("user_id", "owner");
    expect(update.eq).toHaveBeenCalledWith("auto_sync", true);
    expect(update.is).toHaveBeenCalledWith("last_synced_at", null);
  });

  it("does not write any milestone if a required GitHub count fails", async () => {
    const { update } = query([row, { ...row, id: "p", category: "projects" }]);
    mocks.projects.mockRejectedValue(new Error("GitHub failed"));
    expect((await POST()).status).toBe(502);
    expect(update.update).not.toHaveBeenCalled();
  });

  it("preserves progress when streak data is incomplete", async () => {
    const { update } = query([{ ...row, category: "streak" }]);
    mocks.streakDates.mockResolvedValue(
      Object.assign(new Set(), { complete: false })
    );
    expect((await POST()).status).toBe(502);
    expect(update.update).not.toHaveBeenCalled();
  });

  it("returns the GitHub rate limit without recording progress", async () => {
    const { update } = query([row]);
    mocks.activity.mockRejectedValue(new GitHubRateLimitError(null));
    expect((await POST()).status).toBe(429);
    expect(update.update).not.toHaveBeenCalled();
  });

  it("does not call GitHub when nobody opted in", async () => {
    query([]);
    expect(await (await POST()).json()).toEqual({ synced: 0 });
    expect(mocks.activity).not.toHaveBeenCalled();
    expect(mocks.projects).not.toHaveBeenCalled();
  });
});

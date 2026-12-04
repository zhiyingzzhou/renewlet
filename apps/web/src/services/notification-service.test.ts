import { beforeEach, describe, expect, it, vi } from "vitest";
import { toPublicAppSettings } from "@/lib/api/schemas/settings";
import { DEFAULT_SETTINGS } from "@/types/subscription";
import { notificationService } from "./notification-service";

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
}));

vi.mock("@/lib/api-client", () => ({
  apiFetch: mocks.apiFetch,
}));

describe("notificationService", () => {
  beforeEach(() => {
    mocks.apiFetch.mockReset();
    mocks.apiFetch.mockResolvedValue({});
  });

  it("keeps notification test timeout longer than the Worker provider timeout", async () => {
    await notificationService.test("discord", DEFAULT_SETTINGS);

    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    expect(mocks.apiFetch.mock.calls[0]?.[0]).toBe("/api/app/notifications/test");
    expect(mocks.apiFetch.mock.calls[0]?.[2]).toMatchObject({
      method: "POST",
      timeoutMs: 20_000,
    });
  });

  it("keeps an unfinished email draft out of other channel tests", async () => {
    const discordDraft = { ...DEFAULT_SETTINGS, discordBotUsername: "Draft sender" };
    await notificationService.test("discord", { ...discordDraft, emailSubject: "🌏".repeat(121), emailIntro: "private intro" });
    expect(mocks.apiFetch.mock.lastCall?.[2]).toMatchObject({
      body: JSON.stringify({ channel: "discord", settings: { ...toPublicAppSettings(discordDraft, false), secretUpdates: {} } }),
    });
  });
});

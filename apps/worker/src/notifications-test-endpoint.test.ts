import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultAppSettings } from "@renewlet/shared/settings-defaults";
import type { ApiAppSettings } from "@renewlet/shared/schemas/settings";
import { notificationRun, notificationTest } from "./notifications";
import { sendSmtpEmail } from "./smtp";
import { notificationSenders } from "./notification-channel-send";
import { createCronFixture, scheduledAt } from "./cron-test-support";
import { insertSubscriptionStatement, subscriptionRow } from "./subscription-d1-test-support";
import { serverText } from "./server-i18n";
import { NOTIFICATION_HTTP_TIMEOUT_MS } from "./notification-http";
import type { Env } from "./types";

const authMocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
}));

vi.mock("./auth", () => ({
  requireAuth: authMocks.requireAuth,
}));

vi.mock("./smtp", () => ({
  notificationSmtpConfig: vi.fn(() => ({ username: "", password: "" })),
  sendSmtpEmail: vi.fn().mockResolvedValue(undefined),
}));

type FakeD1Query = {
  sql: string;
  params: unknown[];
  method: "all" | "first" | "run";
};

function fakeEnv(handler: (query: FakeD1Query) => unknown | Promise<unknown>): Env {
  return {
    DB: {
      prepare(sql: string) {
        return {
          bind(...params: unknown[]) {
            return {
              all: async () => await handler({ sql, params, method: "all" }),
              first: async () => await handler({ sql, params, method: "first" }),
              run: async () => await handler({ sql, params, method: "run" }),
            } as D1PreparedStatement;
          },
        } as D1PreparedStatement;
      },
    } as unknown as D1Database,
    ASSETS: {} as Fetcher,
    ASSETS_BUCKET: {} as R2Bucket,
  };
}

async function flushMicrotasks(times = 5): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

function settings(overrides: Partial<ApiAppSettings> = {}): ApiAppSettings {
  return {
    ...createDefaultAppSettings(),
    timezone: "UTC",
    notificationTimeLocal: "08:00" as ApiAppSettings["notificationTimeLocal"],
    ...overrides,
  };
}

function settingsEnv(): Env {
  return fakeEnv(({ sql, method }) => {
    if (method === "first" && sql.includes("SELECT settings_json, locale_extension FROM settings")) {
      return { locale_extension: null, settings_json: JSON.stringify(settings()) };
    }
    throw new Error(`unexpected ${method} query: ${sql}`);
  });
}

function notificationTestRequest(channel: string, channelSettings: Record<string, unknown>): Request {
  return new Request("https://renewlet.test/api/app/notifications/test", {
    method: "POST",
    headers: {
      authorization: "Bearer test",
      "content-type": "application/json",
      "x-renewlet-locale": "zh-CN",
    },
    body: JSON.stringify({
      channel,
      settings: channelSettings,
    }),
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Cloudflare notification test endpoint upstream details", () => {
  beforeEach(() => {
    vi.mocked(sendSmtpEmail).mockClear();
    authMocks.requireAuth.mockReset();
    authMocks.requireAuth.mockResolvedValue({
      user: { id: "usr_due", role: "admin" },
      session: { id: "ses" },
    });
  });

  it.each([
    ["auto", "en-US"], ["zh-CN", "zh-CN"], ["ru-RU", "ru-RU"], ["fr-FR", "fr-FR"], ["en-US", "en-US"],
  ] as const)("renders the %s email draft for both recipients without reading subscriptions", async (localePreference, locale) => {
    await notificationTest(notificationTestRequest("email", {
      localePreference, emailSubject: "{team}", emailIntro: "草稿\n引言", notifyMultipleAddresses: true,
      recipientEmail: "first@example.test,second@example.test",
    }), settingsEnv());
    const [, email, requestLocale] = vi.mocked(sendSmtpEmail).mock.calls[0]!;
    expect(requestLocale).toBe("zh-CN");
    expect(email.to).toEqual(["first@example.test", "second@example.test"]);
    expect(email.subject).toBe(serverText(locale, "email.previewSubject").replace("{subject}", "{team}"));
    expect(email.text).toContain(serverText(locale, "email.previewNotice"));
    expect(email.text).toContain(serverText(locale, "email.sampleSubscription"));
    expect(email.html).toContain(`<html lang="${locale}">`);
    expect(email.html).toContain("草稿<br>引言");
  });

  it("returns SMTP configuration errors in the request language", async () => {
    await expect(notificationTest(notificationTestRequest("email", { localePreference: "ru-RU" }), settingsEnv()))
      .rejects.toMatchObject({ message: expect.stringContaining(serverText("zh-CN", "smtp.recipientEmpty")) });
  });

  it.each([
    [null, "en-US", "1 subscription reminder is ready."],
    ["fr-FR", "fr-FR", "1 rappel"],
  ] as const)("uses one subscription list for manual email and other channels (locale extension: %s)", async (extension, locale, preheader) => {
    const { db, env, ids } = createCronFixture(1);
    try {
      vi.useFakeTimers();
      vi.setSystemTime(scheduledAt);
      const userId = ids[0]!;
      authMocks.requireAuth.mockResolvedValue({ user: { id: userId } });
      await insertSubscriptionStatement(env, subscriptionRow("s1", { user_id: userId, next_billing_date: "2026-09-11" })).run();
      const account = settings({ localePreference: "auto", enabledChannels: ["serverchan", "email"],
        recipientEmail: "first@example.test,second@example.test", emailSubject: "Billing {team}", emailIntro: "Private" });
      db.prepare("UPDATE settings SET settings_json = ?, locale_extension = ? WHERE user_id = ?").run(JSON.stringify(account), extension, userId);
      const statements = vi.spyOn(env.DB, "prepare");
      const other = vi.spyOn(notificationSenders, "serverchan").mockResolvedValue(undefined);
      const request = new Request("https://renewlet.test/api/app/notifications/run", {
        method: "POST", headers: { "x-renewlet-locale": "zh-CN", "content-type": "application/json" }, body: "{}",
      });
      expect((await notificationRun(request, env)).status).toBe(200);
      const [, email] = vi.mocked(sendSmtpEmail).mock.calls[0]!;
      expect(email.to).toEqual(["first@example.test"]);
      expect(email.subject).toBe("Billing {team}");
      expect(email.html).toContain(preheader);
      expect(email.html).toContain(`<html lang="${locale}">`);
      expect(email.text).toContain(serverText(locale, "notification.content.renewalBlock"));
      expect(email.text).toContain("Private");
      const otherMessage = other.mock.calls[0]?.[0].message;
      expect(otherMessage?.content).toContain(serverText("zh-CN", "notification.content.renewalBlock"));
      expect(otherMessage?.content).not.toContain("Private");
      expect(statements.mock.calls.filter(([sql]) => sql.includes("FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC"))).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("uses the current request locale instead of the account preference", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ code: 0, message: "ok" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const env = fakeEnv(({ sql, method }) => {
      if (method === "first" && sql.includes("SELECT settings_json, locale_extension FROM settings")) {
        return { locale_extension: null, settings_json: JSON.stringify(settings({
          localePreference: "en-US",
          serverchanSendKey: "SCT123456",
        })) };
      }
      throw new Error(`unexpected ${method} query: ${sql}`);
    });

    await expect(notificationTest(notificationTestRequest("serverchan", {}), env)).resolves.toMatchObject({ status: 200 });

    const init = fetchMock.mock.calls[0]?.[1];
    expect(JSON.parse(String(init?.body))).toMatchObject({
      title: "Renewlet 测试通知",
      desp: expect.stringContaining("如果你收到了这条消息，说明该通知渠道配置可用。"),
    });
  });

  it("returns notification test failures with one-shot ServerChan upstream details", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("too many requests for SCTsecret", {
      status: 429,
      statusText: "Too Many Requests",
      headers: { "content-type": "text/plain" },
    })));

    await expect(notificationTest(notificationTestRequest("serverchan", {
      enabledChannels: ["serverchan"],
      secretUpdates: {
        serverchanSendKey: { action: "set", value: "SCTsecret" },
      },
    }), settingsEnv())).rejects.toMatchObject({
      status: 400,
      code: "NOTIFICATION_TEST_FAILED",
      details: {
        rawResponseText: "too many requests for [redacted]",
      },
    });
  });

  it("returns Discord notification test timeouts before the browser request timeout", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);

    const caughtPromise = notificationTest(notificationTestRequest("discord", {
      enabledChannels: ["discord"],
      secretUpdates: {
        discordWebhookUrl: { action: "set", value: "https://discord.com/api/webhooks/123/discord-secret" },
      },
    }), settingsEnv()).catch((error: unknown) => error);
    await flushMicrotasks(20);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(NOTIFICATION_HTTP_TIMEOUT_MS);
    const caught = await caughtPromise;

    expect(caught).toMatchObject({
      status: 400,
      code: "NOTIFICATION_TEST_FAILED",
      details: {
        rawResponseText: expect.stringContaining("Discord POST request to https://discord.com/api/webhooks/123/[redacted]?wait=true timed out after 10s before response headers"),
      },
    });
    expect(JSON.stringify(caught)).not.toContain("discord-secret");
  });

  it("returns Discord notification test network failures with public target context", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => {
      throw new TypeError("Network connection lost.");
    });
    vi.stubGlobal("fetch", fetchMock);

    const caught = await notificationTest(notificationTestRequest("discord", {
      enabledChannels: ["discord"],
      secretUpdates: {
        discordWebhookUrl: { action: "set", value: "https://discord.com/api/webhooks/123/discord-secret?wait=true" },
      },
    }), settingsEnv()).catch((error: unknown) => error);

    expect(caught).toMatchObject({
      status: 400,
      code: "NOTIFICATION_TEST_FAILED",
      details: {
        rawResponseText: expect.stringContaining("Discord POST request to https://discord.com/api/webhooks/123/[redacted]?wait=true failed before response headers: Network connection lost."),
      },
    });
    expect(JSON.stringify(caught)).not.toContain("discord-secret");
    expect(JSON.stringify(caught)).toContain("/api/webhooks");
    expect(JSON.stringify(caught)).toContain("wait=true");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://discord.com/api/webhooks/123/discord-secret?wait=true");
  });
});

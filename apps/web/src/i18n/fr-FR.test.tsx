import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { getI18nConfig, readCatalogLocales, resolveCatalogTranslations } from "../../vite/lingui-catalogs.ts";
import { I18nProvider, useI18n } from "@/i18n/I18nProvider";
import { getApiLocale } from "@/i18n/api-locale";
import { MESSAGE_KEYS } from "@/i18n/catalog-keys";
import { labelsFromCatalog } from "@/i18n/label-messages";
import {
  getInitialLocale,
  localizedLabel,
  type LocalizedLabels,
  normalizeLocale,
  readAccountLocaleProjection,
} from "@/i18n/locales";
import { loadLocaleCatalog, translate } from "@/i18n/messages";
import { formatDateOnlyChinese, formatDateOnlyForDisplay, formatDateOnlyMonthDay } from "@/lib/time/date-only";
import { writeProductSession } from "@/services/product-session";
import { CURRENCY_OPTIONS } from "@/types/subscription";

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <I18nProvider>{children}</I18nProvider>
      </QueryClientProvider>
    );
  };
}

beforeAll(async () => {
  await loadLocaleCatalog("fr-FR");
});

describe("fr-FR catalog", () => {
  it("keeps English as a complete locale", () => {
    expect(translate("en-US", "nav.subscriptions")).toBe("Subscriptions");
    expect(translate("en-US", "common.save")).toBe("Save");
  });

  it("loads French messages", () => {
    expect(translate("fr-FR", "nav.subscriptions")).toBe("Abonnements");
    expect(translate("fr-FR", "nav.settings")).toBe("Paramètres");
    expect(translate("fr-FR", "common.save")).toBe("Enregistrer");
    expect(translate("fr-FR", "common.cancel")).toBe("Annuler");
    expect(translate("fr-FR", "locale.frFR")).toBe("Français");
    expect(translate("en-US", "locale.frFR")).toBe("Français");
  });

  it("never renders a raw message id", () => {
    const raw = MESSAGE_KEYS.filter((key) => {
      const value = translate("fr-FR", key, { count: 2, days: 2, hours: 2, date: "05/03/2026" });
      return value === key || value.trim() === "";
    });
    expect(raw).toEqual([]);
  });

  it("uses French plural forms", () => {
    const items = (count: number) => translate("fr-FR", "common.items", { count });
    expect(items(0)).toBe("0 éléments");
    expect(items(1)).toBe("1 élément");
    expect(items(2)).toBe("2 éléments");
    expect(translate("fr-FR", "reminder.days", { days: 3 })).toBe("3 jours avant");
    expect(translate("fr-FR", "subscription.card.reminderInherit", { days: 1 })).toContain("1 jour avant");
    expect(translate("fr-FR", "notification.content.repeatEvery", { hours: 1 })).toBe("rappel toutes les heures");
    expect(translate("fr-FR", "notification.content.repeatEvery", { hours: 2 })).toBe("rappel toutes les 2 heures");
    expect(translate("en-US", "reminder.days", { days: 3 })).toBe("3 days before");
  });

  it("falls back to English when a French translation is missing", async () => {
    const config = getI18nConfig();
    const catalog = config.catalogs.find((item) => item.path.endsWith("/common"));
    expect(catalog).toBeDefined();
    const catalogs = await readCatalogLocales(config, catalog!, "fr-FR");
    catalogs["fr-FR"]!["nav.subscriptions"]!.translation = "";
    const messages = resolveCatalogTranslations(config, catalogs, "fr-FR");

    expect(messages["nav.subscriptions"]).toBe("Subscriptions");
    expect(messages["nav.settings"]).toBe("Paramètres");
  });
});

describe("fr-FR formatting", () => {
  it("formats date-only values as dd/MM/yyyy without touching stored dates", () => {
    expect(formatDateOnlyForDisplay("2026-03-05", "fr-FR")).toBe("05/03/2026");
    expect(formatDateOnlyMonthDay("2026-03-05", "fr-FR")).toBe("05/03");
    expect(formatDateOnlyChinese("2026-03-05", "fr-FR")).toBe("05/03/2026");
    expect(formatDateOnlyChinese("2026-03-05", "en-US")).toBe(translate("en-US", "date.full", { year: 2026, month: "03", day: "05" }));
    expect(formatDateOnlyForDisplay("2026-03-05", "zh-CN")).toBe(translate("zh-CN", "date.short", { year: 2026, month: 3, day: 5 }));
  });

  it("formats numbers and currency with fr-FR separators", async () => {
    const { result } = renderHook(() => useI18n(), { wrapper: createWrapper() });
    act(() => result.current.commitLocalePreference("fr-FR"));
    await waitFor(() => expect(result.current.locale).toBe("fr-FR"));

    expect(result.current.formatNumber(1234.5)).toBe(new Intl.NumberFormat("fr-FR").format(1234.5));
    expect(result.current.formatNumber(1234.5)).toContain(",5");
    expect(result.current.formatCurrency(1234.5, "USD")).toContain("1");
    expect(result.current.formatDateOnly("2026-03-05", "full")).toBe("05/03/2026");
  });
});

describe("fr-FR labels", () => {
  it("translates unchanged built-in labels while keeping the persisted shape bilingual", () => {
    const stored = labelsFromCatalog("status.active");
    expect(Object.keys(stored).sort()).toEqual(["en-US", "zh-CN"]);
    expect(localizedLabel(stored, "fr-FR")).toBe(translate("fr-FR", "status.active"));
    expect(localizedLabel(stored, "en-US")).toBe("Active");
  });

  it("shows user-entered labels as-is with the English label as fallback", () => {
    const userLabels: LocalizedLabels = { "zh-CN": "自定义", "en-US": "My card" };
    expect(localizedLabel(userLabels, "fr-FR")).toBe("My card");
  });

  it("does not translate a custom label that collides with an inner built-in text pair", () => {
    const userLabels: LocalizedLabels = { "zh-CN": "其他", "en-US": "Other" };
    expect(localizedLabel(userLabels, "fr-FR")).toBe("Other");
  });

  it("derives French currency names from Intl", () => {
    const usd = CURRENCY_OPTIONS.find((option) => option.value === "USD");
    expect(usd).toBeDefined();
    const french = localizedLabel(usd!.labels, "fr-FR");
    expect(french).toContain("USD");
    expect(french).not.toBe(localizedLabel(usd!.labels, "en-US"));
  });
});

describe("fr-FR locale selection", () => {
  it("maps French browser tags to fr-FR", () => {
    expect(normalizeLocale("fr")).toBe("fr-FR");
    expect(normalizeLocale("fr-CA")).toBe("fr-FR");
    expect(normalizeLocale("FR_be")).toBe("fr-FR");
    expect(normalizeLocale("de-DE")).toBe("en-US");
  });

  it("switches without reload and persists the explicit choice for the account", async () => {
    writeProductSession({
      type: "session",
      session: { expiresAt: "2026-12-31T00:00:00.000Z" },
      user: { id: "user-fr", email: "fr@example.com", name: "fr", role: "user", banned: false },
    });
    const { result } = renderHook(() => useI18n(), { wrapper: createWrapper() });

    act(() => result.current.commitLocalePreference("fr-FR"));

    await waitFor(() => expect(result.current.locale).toBe("fr-FR"));
    expect(result.current.t("nav.subscriptions")).toBe("Abonnements");
    expect(document.documentElement.lang).toBe("fr-FR");
    expect(getApiLocale()).toBe("fr-FR");
    expect(readAccountLocaleProjection("user-fr")).toBe("fr-FR");
    expect(getInitialLocale()).toBe("fr-FR");

    act(() => result.current.commitLocalePreference("en-US"));

    await waitFor(() => expect(result.current.locale).toBe("en-US"));
    expect(result.current.t("nav.subscriptions")).toBe("Subscriptions");
    expect(readAccountLocaleProjection("user-fr")).toBe("en-US");
  });
});

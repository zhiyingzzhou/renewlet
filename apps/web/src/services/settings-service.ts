import { apiFetch } from "@/lib/api-client";
import {
  appSettingsSecretStatus,
  settingsResponseSchema,
  type PublicAppSettings,
  type SettingsSecretStatus,
  type SettingsSecretUpdates,
  toEditableAppSettings,
  toPublicAppSettings,
} from "@/lib/api/schemas/settings";
import { getApiLocale } from "@/i18n/api-locale";
import { translate } from "@/i18n/messages";
import { getSystemTimeZone } from "@/lib/time/time-zone";
import { getProductCurrentUserId } from "@/services/product-session";
import { normalizeSettingsValue } from "@renewlet/shared/settings-normalization";
import {
  DEFAULT_SETTINGS,
  WEBHOOK_HEADERS_PLACEHOLDER,
  WEBHOOK_PAYLOAD_PLACEHOLDER,
  type AppSettings,
} from "@/types/subscription";

const SETTINGS_URL = "/api/app/settings?include=emailCopy";

function clearLegacyWebhookExample(value: string, legacyExample: string) {
  return value.trim() === legacyExample ? "" : value;
}

/**
 * 将远端 settings JSON 收敛为前端完整设置。
 *
 * 该函数只接受排他迁移后的持久化契约；不要在页面里绕过它直接消费远端值或兼容旧 locale 字段。
 */
export function normalizeSettings(value: unknown): AppSettings {
  const defaults = { ...DEFAULT_SETTINGS, timezone: getSystemTimeZone("UTC") };
  const settings = normalizeSettingsValue(value, defaults);
  return {
    ...settings,
    webhookHeaders: clearLegacyWebhookExample(settings.webhookHeaders, WEBHOOK_HEADERS_PLACEHOLDER),
    webhookPayload: clearLegacyWebhookExample(settings.webhookPayload, WEBHOOK_PAYLOAD_PLACEHOLDER),
  };
}

export interface SettingsReadModel {
  settings: AppSettings;
  secretStatus: SettingsSecretStatus;
}

export const EMPTY_SETTINGS_SECRET_STATUS = appSettingsSecretStatus(DEFAULT_SETTINGS);

function editableSettingsFromPublicView(settings: PublicAppSettings): AppSettings {
  const editable = toEditableAppSettings(settings);
  return {
    ...editable,
    webhookPayload: clearLegacyWebhookExample(editable.webhookPayload, WEBHOOK_PAYLOAD_PLACEHOLDER),
  };
}

/** 设置服务统一调用 Renewlet 产品 API；Docker 端也不能回退到 PocketBase collection REST。 */
export const settingsService = {
  async get(signal?: AbortSignal): Promise<SettingsReadModel> {
    const userId = getProductCurrentUserId();
    if (!userId) return { settings: DEFAULT_SETTINGS, secretStatus: EMPTY_SETTINGS_SECRET_STATUS };
    const data = await apiFetch(SETTINGS_URL, settingsResponseSchema, signal ? { signal } : undefined);
    return { settings: editableSettingsFromPublicView(data.settings), secretStatus: data.secretStatus };
  },

  async update(
    baseline: AppSettings,
    patch: Partial<AppSettings>,
    secretUpdates: SettingsSecretUpdates = {},
  ): Promise<SettingsReadModel> {
    const userId = getProductCurrentUserId();
    if (!userId) throw new Error(translate(getApiLocale(), "auth.loginRequired"));
    const before = toPublicAppSettings(baseline);
    const after = toPublicAppSettings(normalizeSettings({ ...baseline, ...patch }));
    // 只比较脱敏后的显式字段。旧页面可能已改了预算，归一化也可能为旧服务端补出它不接受的文案默认值。
    const changes = Object.fromEntries(Object.entries(after).filter(([key, value]) =>
      Object.hasOwn(patch, key) && JSON.stringify(value) !== JSON.stringify(before[key as keyof PublicAppSettings])));
    const data = await apiFetch(SETTINGS_URL, settingsResponseSchema, {
      method: "PUT",
      body: JSON.stringify({ ...changes, secretUpdates }),
    });
    return { settings: editableSettingsFromPublicView(data.settings), secretStatus: data.secretStatus };
  },
};

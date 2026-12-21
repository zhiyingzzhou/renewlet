import { ChevronDown } from "lucide-react";
import { Link, useLocation } from "react-router";
import { resolveLocalePreference, type Locale, type LocalePreference } from "@renewlet/shared/i18n-config";
import { EMAIL_INTRO_MAX_LENGTH, EMAIL_SUBJECT_MAX_LENGTH } from "@renewlet/shared/schemas/settings";
import { buttonVariants } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n/I18nProvider";
import type { MessageKey } from "@/i18n/messages";
import type { AppSettings } from "@/types/subscription";
import type { SettingsFormController } from "../application/settings-form-controller-types";
import type { UpdateSetting } from "./settings-shared-controls";

const languageKeys = { "en-US": "locale.enUS", "zh-CN": "locale.zhCN", "ru-RU": "locale.ruRU", "fr-FR": "locale.frFR" } satisfies Record<Locale, MessageKey>;

export function NotificationEmailCopyFields({ settings, savedLocalePreference, errors, disabled, updateSetting }: {
  settings: AppSettings;
  savedLocalePreference: LocalePreference;
  errors: SettingsFormController["emailCopyErrors"];
  disabled: boolean;
  updateSetting: UpdateSetting;
}) {
  const { t } = useI18n();
  const { search } = useLocation();
  // 定时提醒没有设备上下文。测试可预览未保存的语言，两行都应显示邮件实际收到的语言。
  const scheduled = t(languageKeys[resolveLocalePreference(savedLocalePreference)]);
  const test = t(languageKeys[resolveLocalePreference(settings.localePreference)]);
  const draftLanguage = savedLocalePreference !== settings.localePreference;
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <p className="text-sm font-medium">{t("settings.emailLanguage")}</p>
          <p className="text-sm text-muted-foreground">{draftLanguage ? t("settings.emailLanguageScheduled", { language: scheduled }) : scheduled}</p>
          {draftLanguage && <p className="text-sm text-muted-foreground">{t("settings.emailLanguageTest", { language: test })}</p>}
          {settings.localePreference === "auto" && <p className="text-xs text-muted-foreground">{t("settings.emailLanguageAuto")}</p>}
        </div>
        <Link to={{ search, hash: "#settings-display" }} state="locale"
          className={buttonVariants({ variant: "link", size: "sm", className: "shrink-0" })}>
          {t("settings.changeEmailLanguage")}
        </Link>
      </div>
      <details className="group min-w-0 overflow-hidden rounded-lg border border-border">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-sm font-medium hover:bg-secondary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          {t("settings.emailCopy")}
          <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        </summary>
        <div className="grid gap-4 border-t border-border p-3">
          <p className="text-xs text-muted-foreground">{t("settings.emailCopyHelp")}</p>
          <FormField id="emailSubject" label={t("settings.emailSubject")}
            description={t("settings.emailSubjectHint", { limit: EMAIL_SUBJECT_MAX_LENGTH })}
            error={errors?.subject ? t("settings.emailSubjectInvalid", { limit: EMAIL_SUBJECT_MAX_LENGTH }) : undefined}>
            {({ id, describedBy, invalid }) => <Input id={id} name={id} value={settings.emailSubject} disabled={disabled}
              aria-describedby={describedBy} aria-invalid={invalid} onChange={(event) => updateSetting("emailSubject", event.target.value)} className="border-border bg-secondary" />}
          </FormField>
          <FormField id="emailIntro" label={t("settings.emailIntro")}
            description={t("settings.emailIntroHint", { limit: EMAIL_INTRO_MAX_LENGTH })}
            error={errors?.intro ? t("settings.emailIntroInvalid", { limit: EMAIL_INTRO_MAX_LENGTH }) : undefined}>
            {({ id, describedBy, invalid }) => <Textarea id={id} name={id} rows={3} value={settings.emailIntro} disabled={disabled}
              aria-describedby={describedBy} aria-invalid={invalid} onChange={(event) => updateSetting("emailIntro", event.target.value)} className="min-h-20 border-border bg-secondary" />}
          </FormField>
        </div>
      </details>
    </>
  );
}

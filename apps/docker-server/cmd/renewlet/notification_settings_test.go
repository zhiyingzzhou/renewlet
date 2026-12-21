package main

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestEmailCopyPatchPreservesOmittedFieldsAndCountsCodePoints(t *testing.T) {
	settings, err := settingsFromValue(json.RawMessage(`{"localePreference":"auto"}`))
	if err != nil || settings.EmailSubject != "" || settings.EmailIntro != "" {
		t.Fatalf("reading existing settings: %v", err)
	}
	subject, intro := strings.Repeat("🌏", 120), strings.Repeat("🌏", 498)+"\n文"
	patch, _ := json.Marshal(map[string]string{"emailSubject": subject, "emailIntro": intro})
	settings, err = mergeSettingsForWrite(settings, patch)
	if err != nil || settings.EmailSubject != subject || settings.EmailIntro != intro {
		t.Fatalf("writing Unicode copy: %v", err)
	}
	for _, raw := range []string{`{"emailSubject":null}`, `{"emailIntro":null}`, `{"emailSubject":"header\n"}`, `{"emailSubject":"a\tb"}`,
		`{"emailSubject":"x\u0085"}`, `{"emailSubject":"x\u2028"}`, `{"emailSubject":"` + subject + `字"}`, `{"emailIntro":"` + strings.Repeat("字", 501) + `"}`} {
		if _, err := mergeSettingsForWrite(settings, json.RawMessage(raw)); err == nil {
			t.Fatalf("accepted invalid email copy %q", raw)
		}
	}
	cleared, err := mergeSettingsForWrite(settings, json.RawMessage(`{"emailSubject":""}`))
	if err != nil || cleared.EmailSubject != "" || cleared.EmailIntro != intro {
		t.Fatalf("clearing only the subject: %v", err)
	}
}

func TestSettingsFromValueRejectsUnsupportedPersistedLocalePreference(t *testing.T) {
	if _, err := settingsFromValue(json.RawMessage(`{"localePreference":"de-DE","monthlyBudget":"2333"}`)); err == nil {
		t.Fatal("expected unsupported persisted locale preference to fail")
	}
	if _, err := settingsFromValue(json.RawMessage(`{"localePreference":"fr-FR","monthlyBudget":"2333"}`)); err != nil {
		t.Fatalf("expected fr-FR persisted locale preference to be accepted, got %v", err)
	}
	if _, err := settingsFromValue(json.RawMessage(`{"monthlyBudget":"2333"}`)); err == nil {
		t.Fatal("expected missing persisted locale preference to fail")
	}
}

func TestTelegramMessageFormatDefaultsAndRecoversPersistedValue(t *testing.T) {
	if got := defaultAppSettings().TelegramMessageFormat; got != telegramMessageFormatPlain {
		t.Fatalf("expected plain Telegram message format default, got %q", got)
	}

	settings, err := settingsFromValue(json.RawMessage(`{"localePreference":"auto","telegramMessageFormat":"markdown","monthlyBudget":"2333"}`))
	if err != nil {
		t.Fatal(err)
	}
	if settings.TelegramMessageFormat != telegramMessageFormatPlain || settings.MonthlyBudget != "2333" {
		t.Fatalf("expected invalid stored Telegram format to recover only that field, got %#v", settings)
	}
}

func TestLunarCalendarSettingDefaultsAndRoundTrips(t *testing.T) {
	if defaultAppSettings().ShowLunarCalendar {
		t.Fatal("expected Chinese lunar calendar display to be disabled by default")
	}

	settings, err := settingsFromValue(json.RawMessage(`{"localePreference":"auto","showLunarCalendar":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if !settings.ShowLunarCalendar {
		t.Fatal("expected persisted lunar calendar preference to survive settings normalization")
	}

	settings, err = settingsFromValue(json.RawMessage(`{"localePreference":"auto"}`))
	if err != nil {
		t.Fatal(err)
	}
	if settings.ShowLunarCalendar {
		t.Fatal("expected historical settings without the field to use the false default")
	}
}

func TestSettingsFromValueMigratesLegacyAIRecognitionShapeInMemory(t *testing.T) {
	settings, err := settingsFromValue(json.RawMessage(`{"localePreference":"auto","aiRecognition":{"provider":"openai","transportProtocol":"openai-chat","model":"gpt-6.1-sol","modelInputMode":"manual","baseUrl":"https://gateway.example.com/v1","apiKey":"sk-legacy","defaultThinkingControl":{"provider":"openai","effort":"minimal"}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if settings.AIRecognition.ProviderType != aiProviderTypeOpenAI || settings.AIRecognition.TransportProtocol != aiProtocolOpenAIResponses {
		t.Fatalf("legacy AI settings should use canonical OpenAI Responses transport: %#v", settings.AIRecognition)
	}
	if settings.AIRecognition.Model != "gpt-6.1-sol" || settings.AIRecognition.ModelInputMode != "manual" || settings.AIRecognition.BaseURL != "https://gateway.example.com/v1" || settings.AIRecognition.APIKey != "sk-legacy" {
		t.Fatalf("legacy AI settings lost user values: %#v", settings.AIRecognition)
	}
	if settings.AIRecognition.DefaultThinkingControl != nil {
		t.Fatalf("incompatible GPT-6.1-sol effort should be cleared: %#v", settings.AIRecognition.DefaultThinkingControl)
	}
}

func TestSettingsFromValueUsesValidLegacyProviderAliasWhenProviderTypeIsDirty(t *testing.T) {
	settings, err := settingsFromValue(json.RawMessage(`{"localePreference":"auto","aiRecognition":{"providerType":"removed-provider","provider":"openai-compatible","model":"custom-model","baseUrl":"https://gateway.example.com/v1","apiKey":"legacy-key"}}`))
	if err != nil {
		t.Fatal(err)
	}
	if settings.AIRecognition.ProviderType != aiProviderTypeOpenAICompatible || settings.AIRecognition.TransportProtocol != aiProtocolOpenAIChat {
		t.Fatalf("valid legacy provider alias should win over dirty providerType: %#v", settings.AIRecognition)
	}
	if settings.AIRecognition.Model != "custom-model" || settings.AIRecognition.APIKey != "legacy-key" {
		t.Fatalf("legacy provider alias migration lost user values: %#v", settings.AIRecognition)
	}
}

func TestSettingsFromValueClearsInvalidLegacyThinkingValueWithoutDroppingConfig(t *testing.T) {
	settings, err := settingsFromValue(json.RawMessage(`{"localePreference":"auto","aiRecognition":{"provider":"openai","model":"gpt-6.1-sol","modelInputMode":"manual","baseUrl":"https://gateway.example.com/v1","apiKey":"legacy-key","defaultThinkingControl":{"provider":"openai","effort":123}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if settings.AIRecognition.DefaultThinkingControl != nil {
		t.Fatalf("invalid legacy effort should use model default, got %#v", settings.AIRecognition.DefaultThinkingControl)
	}
	if settings.AIRecognition.APIKey != "legacy-key" || settings.AIRecognition.BaseURL != "https://gateway.example.com/v1" || settings.AIRecognition.ModelInputMode != "manual" {
		t.Fatalf("invalid legacy effort must not drop the remaining AI settings: %#v", settings.AIRecognition)
	}
}

func TestSettingsFromValueRejectsUnknownNestedThinkingField(t *testing.T) {
	if _, err := settingsFromValue(json.RawMessage(`{"localePreference":"auto","aiRecognition":{"provider":"openai","model":"gpt-5.1","defaultThinkingControl":{"provider":"openai","effort":"high","unexpected":true}}}`)); err == nil {
		t.Fatal("expected unknown nested thinking field to fail the strict settings contract")
	}
}

func TestMergeSettingsRequestPreservesAISecretOnPartialPublicPatch(t *testing.T) {
	base := defaultAppSettings()
	base.AIRecognition.APIKey = "stored-ai-secret"
	base.AIRecognition.Model = "gpt-5.1"
	next, err := mergeSettingsRequest(base, json.RawMessage(`{"aiRecognition":{"model":"gpt-6.1-sol"},"secretUpdates":{"aiRecognition.apiKey":{"action":"keep"}}}`), defaultAppLocale)
	if err != nil {
		t.Fatal(err)
	}
	if next.AIRecognition.Model != "gpt-6.1-sol" || next.AIRecognition.APIKey != "stored-ai-secret" {
		t.Fatalf("partial AI patch must preserve existing secret and update model: %#v", next.AIRecognition)
	}
}

func TestSubscriptionPriceReferenceSettingsDefaultRecoverAndWriteValidation(t *testing.T) {
	defaults := defaultAppSettings()
	if defaults.SubscriptionPriceReferenceEnabled {
		t.Fatal("expected subscription price reference to be disabled by default")
	}
	if defaults.SubscriptionPriceReferenceCurrency != "default" {
		t.Fatalf("expected default subscription price reference currency, got %q", defaults.SubscriptionPriceReferenceCurrency)
	}

	settings, err := settingsFromValue(json.RawMessage(`{"localePreference":"auto","subscriptionPriceReferenceEnabled":true,"subscriptionPriceReferenceCurrency":"usd","monthlyBudget":"2333"}`))
	if err != nil {
		t.Fatal(err)
	}
	if !settings.SubscriptionPriceReferenceEnabled || settings.SubscriptionPriceReferenceCurrency != "default" || settings.MonthlyBudget != "2333" {
		t.Fatalf("expected invalid stored subscription reference currency to recover only that field, got %#v", settings)
	}

	settings, err = mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"subscriptionPriceReferenceEnabled":true,"subscriptionPriceReferenceCurrency":"USD"}`))
	if err != nil {
		t.Fatal(err)
	}
	if !settings.SubscriptionPriceReferenceEnabled || settings.SubscriptionPriceReferenceCurrency != "USD" {
		t.Fatalf("expected subscription reference settings write to survive, got %#v", settings)
	}
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"subscriptionPriceReferenceCurrency":"usd"}`)); err == nil {
		t.Fatal("expected unsupported subscription reference currency write to fail")
	}
}

func TestMergeSettingsForWriteRejectsUnsupportedOrLegacyLocale(t *testing.T) {
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"localePreference":"de-DE"}`)); err == nil {
		t.Fatal("expected unsupported locale preference write to fail")
	}
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"locale":"zh-CN"}`)); err == nil {
		t.Fatal("expected legacy locale field write to fail")
	}
}

func TestMergeSettingsForWriteValidatesTelegramMessageFormat(t *testing.T) {
	settings, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"telegramMessageFormat":"html"}`))
	if err != nil {
		t.Fatal(err)
	}
	if settings.TelegramMessageFormat != telegramMessageFormatHTML {
		t.Fatalf("expected html Telegram format, got %q", settings.TelegramMessageFormat)
	}
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"telegramMessageFormat":"markdown"}`)); err == nil {
		t.Fatal("expected unsupported Telegram message format write to fail")
	}
}

func TestSettingsOnlineIconSourcesDefaultAndPatch(t *testing.T) {
	defaults := defaultAppSettings()
	if got := defaults.OnlineIconSources[appStoreOnlineIconSource].Enabled; !got {
		t.Fatal("expected App Store online icon source to be enabled by default")
	}
	if got := defaults.OnlineIconSources[appStoreOnlineIconSource].Storefronts; !reflect.DeepEqual(got, []string{appStoreStorefrontUS}) {
		t.Fatalf("expected App Store storefront default to be US, got %#v", got)
	}
	settings, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"onlineIconSources":{"appStore":{"enabled":false}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if settings.OnlineIconSources[appStoreOnlineIconSource].Enabled {
		t.Fatalf("expected App Store source disabled after patch, got %#v", settings.OnlineIconSources)
	}
	if got := settings.OnlineIconSources[appStoreOnlineIconSource].Storefronts; !reflect.DeepEqual(got, []string{appStoreStorefrontUS}) {
		t.Fatalf("expected enabled-only patch to preserve App Store storefronts, got %#v", got)
	}
	settings, err = mergeSettingsForWrite(settings, json.RawMessage(`{"onlineIconSources":{"appStore":{"storefronts":["cn"]}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := settings.OnlineIconSources[appStoreOnlineIconSource].Storefronts; !reflect.DeepEqual(got, []string{appStoreStorefrontCN}) {
		t.Fatalf("expected CN storefront patch, got %#v", got)
	}
	settings, err = mergeSettingsForWrite(settings, json.RawMessage(`{"onlineIconSources":{"appStore":{"storefronts":["cn","us"]}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := settings.OnlineIconSources[appStoreOnlineIconSource].Storefronts; !reflect.DeepEqual(got, []string{appStoreStorefrontUS, appStoreStorefrontCN}) {
		t.Fatalf("expected canonical US+CN storefronts, got %#v", got)
	}
	settings, err = mergeSettingsForWrite(settings, json.RawMessage(`{"onlineIconSources":{"appStore":{}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if settings.OnlineIconSources[appStoreOnlineIconSource].Enabled {
		t.Fatalf("expected empty App Store patch to preserve disabled state, got %#v", settings.OnlineIconSources)
	}
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"onlineIconSources":{"googlePlay":{"enabled":true}}}`)); err == nil {
		t.Fatal("expected unknown online icon source to fail")
	}
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"onlineIconSources":{"appStore":{"variantsEnabled":true}}}`)); err == nil {
		t.Fatal("expected unknown App Store source field to fail")
	}
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"onlineIconSources":{"appStore":{"storefronts":[]}}}`)); err == nil {
		t.Fatal("expected empty App Store storefronts to fail")
	}
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"onlineIconSources":{"appStore":{"storefronts":["us","us"]}}}`)); err == nil {
		t.Fatal("expected duplicate App Store storefronts to fail")
	}
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"onlineIconSources":{"appStore":{"storefronts":["jp"]}}}`)); err == nil {
		t.Fatal("expected unknown App Store storefront to fail")
	}
}

func TestDingTalkMessageTypeDefaultsAndWriteValidation(t *testing.T) {
	if got := defaultAppSettings().DingTalkMessageType; got != dingtalkMessageTypeMarkdown {
		t.Fatalf("expected markdown DingTalk message type default, got %q", got)
	}

	settings, err := settingsFromValue(json.RawMessage(`{"localePreference":"auto","dingtalkMessageType":"feedCard","monthlyBudget":"2333"}`))
	if err != nil {
		t.Fatal(err)
	}
	if settings.DingTalkMessageType != dingtalkMessageTypeMarkdown || settings.MonthlyBudget != "2333" {
		t.Fatalf("expected invalid stored DingTalk type to recover only that field, got %#v", settings)
	}

	settings, err = mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"dingtalkMessageType":"text"}`))
	if err != nil {
		t.Fatal(err)
	}
	if settings.DingTalkMessageType != dingtalkMessageTypeText {
		t.Fatalf("expected text DingTalk type, got %q", settings.DingTalkMessageType)
	}
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"dingtalkMessageType":"actionCard"}`)); err == nil {
		t.Fatal("expected unsupported DingTalk message type write to fail")
	}
}

func TestDingTalkTemplateDefaultsAndWriteValidation(t *testing.T) {
	settings := defaultAppSettings()
	if settings.DingTalkTitleTemplate != "" || settings.DingTalkContentTemplate != "" {
		t.Fatalf("expected empty DingTalk template defaults, got %#v", settings)
	}

	recovered, err := settingsFromValue(json.RawMessage(`{"localePreference":"auto","dingtalkTitleTemplate":"标题","dingtalkContentTemplate":"正文","monthlyBudget":"2333"}`))
	if err != nil {
		t.Fatal(err)
	}
	if recovered.DingTalkTitleTemplate != "标题" || recovered.DingTalkContentTemplate != "正文" || recovered.MonthlyBudget != "2333" {
		t.Fatalf("expected DingTalk templates to survive settings recovery, got %#v", recovered)
	}

	recovered, err = settingsFromValue(json.RawMessage(`{"localePreference":"auto","dingtalkTitleTemplate":"` + strings.Repeat("a", dingtalkTitleTemplateMaxRunes+1) + `","dingtalkContentTemplate":42,"monthlyBudget":"2333"}`))
	if err != nil {
		t.Fatal(err)
	}
	if recovered.DingTalkTitleTemplate != "" || recovered.DingTalkContentTemplate != "" || recovered.MonthlyBudget != "2333" {
		t.Fatalf("expected stored invalid DingTalk templates to recover only those fields, got %#v", recovered)
	}

	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"dingtalkTitleTemplate":"`+strings.Repeat("a", dingtalkTitleTemplateMaxRunes+1)+`"}`)); err == nil {
		t.Fatal("expected overly long DingTalk title template write to fail")
	}
	if _, err := mergeSettingsForWrite(defaultAppSettings(), json.RawMessage(`{"dingtalkContentTemplate":"`+strings.Repeat("a", dingtalkContentTemplateMaxRunes+1)+`"}`)); err == nil {
		t.Fatal("expected overly long DingTalk content template write to fail")
	}
}

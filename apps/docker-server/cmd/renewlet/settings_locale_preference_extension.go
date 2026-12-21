package main

import "github.com/pocketbase/pocketbase/core"

const (
	settingsLocaleExtensionInsertGuardName = "renewlet_settings_locale_extension_insert"
	settingsLocaleExtensionUpdateGuardName = "renewlet_settings_locale_extension_update"
)

// v0.3.40 每次启动都按固定名称核对 v2 的两条定义。额外约束必须另起名字，并在 v2 完成 JSON 校验后才读取字段。
var settingsLocalePreferenceGuardV4SQL = map[string]string{
	settingsLocalePreferenceInsertGuardName: settingsLocalePreferenceGuardV2SQL[settingsLocalePreferenceInsertGuardName],
	settingsLocalePreferenceUpdateGuardName: settingsLocalePreferenceGuardV2SQL[settingsLocalePreferenceUpdateGuardName],
	settingsLocaleExtensionInsertGuardName: `CREATE TRIGGER ` + settingsLocaleExtensionInsertGuardName + `
		AFTER INSERT ON settings FOR EACH ROW
		WHEN NEW.localeExtension <> '' AND (
			NEW.localeExtension <> 'fr-FR' OR json_extract(NEW.settings, '$.localePreference') IS NOT 'auto'
		)
		BEGIN SELECT RAISE(ABORT, 'SETTINGS_LOCALE_CONTRACT_INVALID'); END`,
	// 旧端改预算时仍回写 auto，必须保留法语；一旦改选其他语言就永久清掉扩展，之后再选 auto 也不能复活。
	settingsLocaleExtensionUpdateGuardName: `CREATE TRIGGER ` + settingsLocaleExtensionUpdateGuardName + `
		AFTER UPDATE OF settings, localeExtension, user ON settings FOR EACH ROW
		WHEN NEW.localeExtension <> '' AND (
			NEW.localeExtension <> 'fr-FR' OR json_extract(NEW.settings, '$.localePreference') IS NOT 'auto'
			OR NEW.user IS NOT OLD.user
		)
		BEGIN
			SELECT RAISE(ABORT, 'SETTINGS_LOCALE_CONTRACT_INVALID') WHERE NEW.localeExtension IS NOT OLD.localeExtension;
			UPDATE settings SET localeExtension = '' WHERE id = NEW.id;
		END`,
}

func migrateSettingsLocaleExtension(app core.App) error {
	// 只有已运行 v3 的开发版可能写入内联 fr-FR。只移动该值，避免按当前默认设置重建整行或更改业务时间戳。
	_, err := app.DB().NewQuery(`UPDATE settings
		SET settings = json_replace(settings, '$.localePreference', 'auto'), localeExtension = 'fr-FR'
		WHERE json_extract(settings, '$.localePreference') = 'fr-FR'`).Execute()
	return err
}

func replaceSettingsLocalePreferenceGuardV4(app core.App) error {
	if err := dropSettingsLocalePreferenceGuards(app); err != nil {
		return err
	}
	return installSettingsLocalePreferenceGuardFrom(app, settingsLocalePreferenceGuardV4SQL)
}

func verifySettingsLocalePreferenceGuard(app core.App) error {
	return verifySettingsLocalePreferenceGuardDefinitions(app, settingsLocalePreferenceGuardV4SQL)
}

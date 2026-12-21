package main

import (
	"strings"
	"testing"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

func seedSettingsLocalePreferenceGuardV2(t *testing.T, app core.App) {
	t.Helper()
	if err := ensureSchema(app); err != nil {
		t.Fatal(err)
	}
	removeSettingsLocaleExtensionGuards(t, app)
	if err := replaceSettingsLocalePreferenceGuardV2(app); err != nil {
		t.Fatal(err)
	}
	if _, err := app.DB().NewQuery("DELETE FROM " + schemaDataMigrationsTable + " WHERE name = {:name}").
		Bind(dbx.Params{"name": settingsLocalePreferenceGuardV3MigrationName}).Execute(); err != nil {
		t.Fatal(err)
	}
}

func TestSettingsLocalePreferenceGuardV3MarkerFailureRollsBackAndRetries(t *testing.T) {
	app := newSchemaTestApp(t)
	seedSettingsLocalePreferenceGuardV2(t, app)
	user := createSchemaTestUser(t, app, "v3-upgrade@example.com")
	const original = `{"localePreference":"ru-RU","monthlyBudget":"42"}`
	if _, err := app.DB().NewQuery(`INSERT INTO settings (id, user, settings, created, updated)
		VALUES ('existing_ru', {:user}, {:settings}, '', '')`).
		Bind(dbx.Params{"user": user.Id, "settings": original}).Execute(); err != nil {
		t.Fatal(err)
	}
	update := func(locale string) error {
		_, err := app.DB().NewQuery(`UPDATE settings SET settings = json_set(settings, '$.localePreference', {:locale})
			WHERE id = 'existing_ru'`).Bind(dbx.Params{"locale": locale}).Execute()
		return err
	}
	if err := update("fr-FR"); err == nil || !strings.Contains(err.Error(), "SETTINGS_LOCALE_CONTRACT_INVALID") {
		t.Fatalf("v2 guard should reject fr-FR: %v", err)
	}

	if _, err := app.DB().NewQuery(`CREATE TRIGGER fail_guard_v3_marker BEFORE INSERT ON ` + schemaDataMigrationsTable + `
		WHEN NEW.name = 'settings_locale_preference_guard_v3'
		BEGIN SELECT RAISE(ABORT, 'injected v3 marker failure'); END`).Execute(); err != nil {
		t.Fatal(err)
	}
	if err := runSchemaDataMigrations(app); err == nil || !strings.Contains(err.Error(), "injected v3 marker failure") {
		t.Fatalf("marker failure = %v", err)
	}
	if err := verifySettingsLocalePreferenceGuardDefinitions(app, settingsLocalePreferenceGuardV2SQL); err != nil {
		t.Fatalf("v2 guards did not roll back: %v", err)
	}
	if applied, err := schemaDataMigrationApplied(app, settingsLocalePreferenceGuardV3MigrationName); err != nil || applied {
		t.Fatalf("failed migration published v3 marker: applied=%v err=%v", applied, err)
	}
	if _, err := app.DB().NewQuery("DROP TRIGGER fail_guard_v3_marker").Execute(); err != nil {
		t.Fatal(err)
	}
	if err := runSchemaDataMigrations(app); err != nil {
		t.Fatal(err)
	}
	var stored struct {
		Settings string `db:"settings"`
	}
	if err := app.DB().NewQuery("SELECT settings FROM settings WHERE id = 'existing_ru'").One(&stored); err != nil || stored.Settings != original {
		t.Fatalf("v3 changed settings: got=%q err=%v", stored.Settings, err)
	}
	if err := verifySettingsLocalePreferenceGuard(app); err != nil {
		t.Fatal(err)
	}
	seedSettingsLocalePreferenceGuardV3(t, app)
	if err := update("fr-FR"); err != nil {
		t.Fatal(err)
	}
	if err := update("de-DE"); err == nil || !strings.Contains(err.Error(), "SETTINGS_LOCALE_CONTRACT_INVALID") {
		t.Fatalf("v3 guard accepted unsupported locale: %v", err)
	}
	if err := replaceSettingsLocalePreferenceGuardV2(app); err != nil {
		t.Fatal(err)
	}
	if err := runSchemaDataMigrations(app); err == nil || !strings.Contains(err.Error(), settingsLocalePreferenceGuardV3MigrationName+" guard drift") {
		t.Fatalf("completed v3 accepted v2 guards: %v", err)
	}
}

func TestSettingsLocalePreferenceGuardV3RejectsMissingPreviousMarker(t *testing.T) {
	app := newSchemaTestApp(t)
	if err := ensureSchema(app); err != nil {
		t.Fatal(err)
	}
	if _, err := app.DB().NewQuery("DELETE FROM " + schemaDataMigrationsTable + " WHERE name = {:name}").
		Bind(dbx.Params{"name": settingsLocalePreferenceGuardV2MigrationName}).Execute(); err != nil {
		t.Fatal(err)
	}
	if err := runSchemaDataMigrations(app); err == nil || !strings.Contains(err.Error(), "missing prerequisite") {
		t.Fatalf("incomplete ledger error = %v", err)
	}
	if err := verifySettingsLocalePreferenceGuard(app); err != nil {
		t.Fatalf("incomplete ledger downgraded v3 guards: %v", err)
	}
}

func TestSettingsLocalePreferenceGuardV3ChecksCompleteDefinitions(t *testing.T) {
	app := newSchemaTestApp(t)
	seedSettingsLocalePreferenceGuardV2(t, app)
	replaceInsert := func(statement string) {
		t.Helper()
		if _, err := app.DB().NewQuery("DROP TRIGGER " + settingsLocalePreferenceInsertGuardName).Execute(); err != nil {
			t.Fatal(err)
		}
		if _, err := app.DB().NewQuery(statement).Execute(); err != nil {
			t.Fatal(err)
		}
	}
	insert := settingsLocalePreferenceGuardV3SQL[settingsLocalePreferenceInsertGuardName]
	replaceInsert(insert)
	if err := runSchemaDataMigrations(app); err == nil || !strings.Contains(err.Error(), settingsLocalePreferenceGuardV2MigrationName+" guard drift") {
		t.Fatalf("v2 accepted mixed v2/v3 triggers: %v", err)
	}
	if err := replaceSettingsLocalePreferenceGuardV3(app); err != nil {
		t.Fatal(err)
	}
	if err := runSchemaDataMigrations(app); err == nil || !strings.Contains(err.Error(), settingsLocalePreferenceGuardV2MigrationName+" guard drift") {
		t.Fatalf("v2 accepted v3 triggers without a v3 marker: %v", err)
	}
	if err := replaceSettingsLocalePreferenceGuardV2(app); err != nil {
		t.Fatal(err)
	}
	seedSettingsLocalePreferenceGuardV3(t, app)
	replaceInsert(strings.Replace(insert, "BEFORE INSERT", "before   insert", 1))
	if err := verifySettingsLocalePreferenceGuardV3(app); err != nil {
		t.Fatalf("formatting changed trigger comparison: %v", err)
	}
	for _, drift := range []string{"fr-fr", "fr-FR "} {
		replaceInsert(strings.Replace(insert, "'fr-FR'", "'"+drift+"'", 1))
		if err := runSchemaDataMigrations(app); err == nil || !strings.Contains(err.Error(), "guard drift") {
			t.Fatalf("accepted altered literal %q: %v", drift, err)
		}
	}
}

func TestSettingsLocalePreferenceGuardV3ResumesV1WithEarlyV2Guards(t *testing.T) {
	app := newSchemaTestApp(t)
	seedSettingsLocalePreferenceGuardV1(t, app)
	// 俄语版本曾在 v1 事务里直接安装 v2 定义，随后中断的库只有 v1 账本。
	if err := replaceSettingsLocalePreferenceGuardV2(app); err != nil {
		t.Fatal(err)
	}
	if err := runSchemaDataMigrations(app); err != nil {
		t.Fatal(err)
	}
	if err := verifySettingsLocalePreferenceGuard(app); err != nil {
		t.Fatal(err)
	}
}

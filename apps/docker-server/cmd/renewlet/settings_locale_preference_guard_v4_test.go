package main

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

func removeSettingsLocaleExtensionGuards(t *testing.T, app core.App) {
	t.Helper()
	for _, name := range []string{settingsLocaleExtensionInsertGuardName, settingsLocaleExtensionUpdateGuardName} {
		if _, err := app.DB().NewQuery("DROP TRIGGER " + name).Execute(); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := app.DB().NewQuery("DELETE FROM " + schemaDataMigrationsTable + " WHERE name = {:name}").
		Bind(dbx.Params{"name": settingsLocalePreferenceGuardV4MigrationName}).Execute(); err != nil {
		t.Fatal(err)
	}
}

func seedSettingsLocalePreferenceGuardV3(t *testing.T, app core.App) {
	t.Helper()
	if err := ensureSchema(app); err != nil {
		t.Fatal(err)
	}
	removeSettingsLocaleExtensionGuards(t, app)
	if err := replaceSettingsLocalePreferenceGuardV3(app); err != nil {
		t.Fatal(err)
	}
}

func TestSettingsLocalePreferenceGuardV4RecoveryPointPrecedesUpgrade(t *testing.T) {
	app := newSchemaTestApp(t)
	seedSettingsLocalePreferenceGuardV3(t, app)
	checkLocaleGuardRecoveryPoint(t, app, settingsLocalePreferenceGuardV3SQL, settingsLocalePreferenceGuardV3MigrationName,
		settingsLocalePreferenceGuardV4MigrationName, settingsLocalePreferenceGuardV4RecoveryPoint)
}

func TestSettingsLocalePreferenceGuardV4RejectsCorruptRecoveryPoint(t *testing.T) {
	app := newSchemaTestApp(t)
	seedSettingsLocalePreferenceGuardV3(t, app)
	checkCorruptLocaleGuardRecoveryPoint(t, app, settingsLocalePreferenceGuardV3SQL, settingsLocalePreferenceGuardV4RecoveryPoint)
}

func TestSettingsLocalePreferenceGuardV4FailureAndRetry(t *testing.T) {
	for _, test := range []struct {
		name     string
		seed     func(*testing.T, core.App)
		guards   map[string]string
		original string
		backup   string
		want     string
	}{
		{"v2", seedSettingsLocalePreferenceGuardV2, settingsLocalePreferenceGuardV2SQL,
			`{"localePreference":"ru-RU","monthlyBudget":"42"}`, settingsLocalePreferenceGuardV3RecoveryPoint, "ru-RU"},
		{"v3", seedSettingsLocalePreferenceGuardV3, settingsLocalePreferenceGuardV3SQL,
			`{"localePreference":"fr-FR","monthlyBudget":"42"}`, settingsLocalePreferenceGuardV4RecoveryPoint, "fr-FR"},
	} {
		t.Run(test.name, func(t *testing.T) {
			app := newSchemaTestApp(t)
			test.seed(t, app)
			user := createSchemaTestUser(t, app, "v4-"+test.name+"@example.com")
			if _, err := app.DB().NewQuery(`INSERT INTO settings (id, user, settings, created, updated)
				VALUES ('existing_locale', {:user}, {:settings}, '', '')`).
				Bind(dbx.Params{"user": user.Id, "settings": test.original}).Execute(); err != nil {
				t.Fatal(err)
			}
			backups := 0
			app.OnBackupCreate().BindFunc(func(e *core.BackupEvent) error {
				backups++
				if backups > 1 {
					return errors.New("duplicate recovery snapshot")
				}
				return e.Next()
			})
			if err := prepareExclusiveSchemaDataMigrations(app); err != nil {
				t.Fatal(err)
			}
			if len(readLocaleGuardRecoveryPoint(t, app, test.backup)) == 0 {
				t.Fatal("missing recovery snapshot")
			}
			if _, err := app.DB().NewQuery(`CREATE TRIGGER fail_guard_v4_marker BEFORE INSERT ON ` + schemaDataMigrationsTable + `
				WHEN NEW.name = 'settings_locale_preference_guard_v4'
				BEGIN SELECT RAISE(ABORT, 'injected v4 marker failure'); END`).Execute(); err != nil {
				t.Fatal(err)
			}
			if err := runSchemaDataMigrations(app); err == nil || !strings.Contains(err.Error(), "injected v4 marker failure") {
				t.Fatalf("marker failure = %v", err)
			}
			if err := verifySettingsLocalePreferenceGuardDefinitions(app, test.guards); err != nil {
				t.Fatalf("old guards lost: %v", err)
			}
			if applied, err := schemaDataMigrationApplied(app, settingsLocalePreferenceGuardV3MigrationName); err != nil || applied != (test.name == "v3") {
				t.Fatalf("v3 marker changed: %v %v", applied, err)
			}
			if applied, err := schemaDataMigrationApplied(app, settingsLocalePreferenceGuardV4MigrationName); err != nil || applied {
				t.Fatalf("v4 marker persisted: %v %v", applied, err)
			}
			var stored settingsLocalePreferenceRow
			if err := app.DB().NewQuery("SELECT id,settings,localeExtension FROM settings WHERE id='existing_locale'").One(&stored); err != nil || stored.Settings != test.original || stored.Extension != "" {
				t.Fatalf("data changed: %+v %v", stored, err)
			}
			if _, err := app.DB().NewQuery("DROP TRIGGER fail_guard_v4_marker").Execute(); err != nil {
				t.Fatal(err)
			}
			for range 2 {
				if err := prepareExclusiveSchemaDataMigrations(app); err != nil {
					t.Fatal(err)
				}
				if err := ensureSchema(app); err != nil {
					t.Fatal(err)
				}
				if err := verifySettingsLocalePreferenceGuard(app); err != nil {
					t.Fatal(err)
				}
				got, err := currentUserSettings(app, user)
				if err != nil || got.LocalePreference != test.want || got.MonthlyBudget != "42" {
					t.Fatalf("read after upgrade: locale=%q budget=%q err=%v", got.LocalePreference, got.MonthlyBudget, err)
				}
			}
			if backups != 1 {
				t.Fatalf("created %d backups", backups)
			}
		})
	}
}

func TestSettingsLocaleExtensionSurvivesLegacyWrites(t *testing.T) {
	app := newSchemaTestApp(t)
	if err := ensureSchema(app); err != nil {
		t.Fatal(err)
	}
	registerRecordHooks(app)
	user := createSchemaTestUser(t, app, "locale-extension@example.com")
	record, err := createSettingsRecord(app, user.Id, defaultAppSettings())
	if err != nil {
		t.Fatal(err)
	}
	record.Set("settings", map[string]string{"localePreference": "fr-FR", "monthlyBudget": "12"})
	if err := app.Save(record); err != nil {
		t.Fatal(err)
	}
	check := func(visible, extension, resolved, budget string) {
		t.Helper()
		stored, err := notificationSettingsRecordForUser(app, user.Id)
		if err != nil {
			t.Fatal(err)
		}
		if _, ok := stored.PublicExport()["localeExtension"]; ok {
			t.Fatal("internal extension exposed by PocketBase")
		}
		old, err := settingsFromValue(stored.Get("settings"))
		if err != nil || old.LocalePreference != visible || stored.GetString("localeExtension") != extension {
			t.Fatalf("storage preference=%q extension=%q err=%v", old.LocalePreference, stored.GetString("localeExtension"), err)
		}
		settings := mustSettingsFromRecord(t, stored)
		if settings.LocalePreference != resolved || settings.MonthlyBudget != budget {
			t.Fatalf("resolved preference=%q budget=%q", settings.LocalePreference, settings.MonthlyBudget)
		}
	}
	check("auto", "fr-FR", "fr-FR", "12")
	// 模拟 v0.3.40 在同一行覆盖完整 JSON，不认识 localeExtension，也不会主动清理它。
	for _, step := range []struct{ locale, extension, resolved string }{
		{"auto", "fr-FR", "fr-FR"},
		{"zh-CN", "", "zh-CN"},
		{"auto", "", "auto"},
	} {
		if _, err := app.DB().NewQuery(`UPDATE settings SET settings = json_object('localePreference', {:locale}, 'monthlyBudget', '27')
			WHERE id = {:id}`).Bind(dbx.Params{"locale": step.locale, "id": record.Id}).Execute(); err != nil {
			t.Fatal(err)
		}
		if err := ensureSchema(app); err != nil {
			t.Fatal(err)
		}
		check(step.locale, step.extension, step.resolved, "27")
	}
	for _, step := range []struct{ patch, extension, resolved, budget string }{
		{`{"localePreference":"fr-FR"}`, "fr-FR", "fr-FR", "27"},
		{`{"monthlyBudget":"51"}`, "fr-FR", "fr-FR", "51"},
		{`{"localePreference":"auto"}`, "", "auto", "51"},
	} {
		if _, err := applyImportedSettings(app, user, json.RawMessage(step.patch)); err != nil {
			t.Fatal(err)
		}
		check("auto", step.extension, step.resolved, step.budget)
	}
}

func TestSettingsLocaleExtensionRejectsDrift(t *testing.T) {
	app := newSchemaTestApp(t)
	if err := ensureSchema(app); err != nil {
		t.Fatal(err)
	}
	user := createSchemaTestUser(t, app, "locale-extension-constraints@example.com")
	for _, step := range []struct{ preference, extension string }{
		{"en-US", "fr-FR"}, {"fr-FR", ""}, {"auto", "fr-fr"}, {"auto", "de-DE"},
	} {
		_, err := app.DB().NewQuery(`INSERT INTO settings (id, user, settings, localeExtension, created, updated)
			VALUES ('bad_extension', {:user}, json_object('localePreference', {:locale}), {:extension}, '', '')`).
			Bind(dbx.Params{"user": user.Id, "locale": step.preference, "extension": step.extension}).Execute()
		if err == nil || !strings.Contains(err.Error(), "SETTINGS_LOCALE_CONTRACT_INVALID") {
			t.Fatalf("invalid combination %+v error = %v", step, err)
		}
	}
	record, err := createSettingsRecord(app, user.Id, defaultAppSettings())
	if err != nil {
		t.Fatal(err)
	}
	corrupt := func() error {
		_, err := app.DB().NewQuery(`UPDATE settings SET localeExtension='de-DE' WHERE id={:id}`).
			Bind(dbx.Params{"id": record.Id}).Execute()
		return err
	}
	if err := corrupt(); err == nil || !strings.Contains(err.Error(), "SETTINGS_LOCALE_CONTRACT_INVALID") {
		t.Fatalf("invalid extension update error = %v", err)
	}
	if _, err := app.DB().NewQuery("DROP TRIGGER " + settingsLocaleExtensionUpdateGuardName).Execute(); err != nil {
		t.Fatal(err)
	}
	if err := runSettingsLocalePreferenceMigrations(app); err == nil || !strings.Contains(err.Error(), "guard drift") {
		t.Fatalf("missing extension guard error = %v", err)
	}
	if err := corrupt(); err != nil {
		t.Fatal(err)
	}
	if _, err := currentUserSettings(app, user); err == nil {
		t.Fatal("invalid extension did not block settings read")
	}
	if err := runSettingsLocalePreferenceMigrations(app); err == nil || !strings.Contains(err.Error(), "invariant drift") {
		t.Fatalf("invalid extension startup error = %v", err)
	}
}

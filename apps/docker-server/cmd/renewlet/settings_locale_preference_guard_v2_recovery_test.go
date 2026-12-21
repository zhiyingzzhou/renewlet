package main

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pocketbase/pocketbase"
	"github.com/pocketbase/pocketbase/core"
)

func readLocaleGuardRecoveryPoint(t *testing.T, app core.App, name string) []byte {
	t.Helper()
	fsys, err := app.NewBackupsFilesystem()
	if err != nil {
		t.Fatal(err)
	}
	defer fsys.Close()
	reader, err := fsys.GetReader(name)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	data, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestSettingsLocalePreferenceGuardV2RecoveryPointPrecedesUpgrade(t *testing.T) {
	app := newSchemaTestApp(t)
	seedSettingsLocalePreferenceGuardV1(t, app)
	checkLocaleGuardRecoveryPoint(t, app, settingsLocalePreferenceGuardV1SQL, settingsLocalePreferenceMigrationName,
		settingsLocalePreferenceGuardV2MigrationName, settingsLocalePreferenceGuardV2RecoveryPoint)
}

func TestSettingsLocalePreferenceGuardV3RecoveryPointPrecedesUpgrade(t *testing.T) {
	app := newSchemaTestApp(t)
	seedSettingsLocalePreferenceGuardV2(t, app)
	checkLocaleGuardRecoveryPoint(t, app, settingsLocalePreferenceGuardV2SQL, settingsLocalePreferenceGuardV2MigrationName,
		settingsLocalePreferenceGuardV3MigrationName, settingsLocalePreferenceGuardV3RecoveryPoint)
}

func checkLocaleGuardRecoveryPoint(t *testing.T, app core.App, oldGuards map[string]string, oldMarker, marker, recoveryPoint string) {
	t.Helper()
	user := createSchemaTestUser(t, app, "guard-recovery@example.com")
	handler := app.OnBackupCreate().BindFunc(func(*core.BackupEvent) error { return errors.New("guard backup unavailable") })
	if err := prepareExclusiveSchemaDataMigrations(app); err == nil || !strings.Contains(err.Error(), "guard backup unavailable") {
		t.Fatalf("guard upgrade did not stop on backup failure: %v", err)
	}
	if err := verifySettingsLocalePreferenceGuardDefinitions(app, oldGuards); err != nil {
		t.Fatalf("backup failure changed guards: %v", err)
	}
	if pending, err := schemaDataMigrationPendingWithoutWrites(app, marker); err != nil || !pending {
		t.Fatalf("backup failure changed marker: pending=%v err=%v", pending, err)
	}
	app.OnBackupCreate().Unbind(handler)
	if err := prepareExclusiveSchemaDataMigrations(app); err != nil {
		t.Fatal(err)
	}
	before := readLocaleGuardRecoveryPoint(t, app, recoveryPoint)
	app.OnBackupCreate().BindFunc(func(*core.BackupEvent) error { return errors.New("must reuse recovery point") })
	if err := prepareExclusiveSchemaDataMigrations(app); err != nil {
		t.Fatalf("pending retry did not reuse snapshot: %v", err)
	}
	if err := runSchemaDataMigrations(app); err != nil {
		t.Fatal(err)
	}
	if err := prepareExclusiveSchemaDataMigrations(app); err != nil {
		t.Fatalf("completed upgrade tried to back up again: %v", err)
	}
	if !bytes.Equal(before, readLocaleGuardRecoveryPoint(t, app, recoveryPoint)) {
		t.Fatal("retry or completed upgrade replaced the original recovery point")
	}

	// 解包真实恢复点核对旧 guard 和账本，不能仅以 ZIP 存在来证明可退回升级前的数据契约。
	archive, err := zip.NewReader(bytes.NewReader(before), int64(len(before)))
	if err != nil {
		t.Fatal(err)
	}
	entry, err := archive.Open("data.db")
	if err != nil {
		t.Fatal(err)
	}
	defer entry.Close()
	database, err := io.ReadAll(entry)
	if err != nil {
		t.Fatal(err)
	}
	dataDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dataDir, "data.db"), database, 0600); err != nil {
		t.Fatal(err)
	}
	restored := pocketbase.NewWithConfig(pocketbase.Config{DefaultDataDir: dataDir})
	if err := restored.Bootstrap(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = restored.ResetBootstrapState() })
	if err := verifySettingsLocalePreferenceGuardDefinitions(restored, oldGuards); err != nil {
		t.Fatalf("recovery point already contains new guards: %v", err)
	}
	if applied, err := schemaDataMigrationApplied(restored, oldMarker); err != nil || !applied {
		t.Fatalf("recovery point lost %s: applied=%v err=%v", oldMarker, applied, err)
	}
	if pending, err := schemaDataMigrationPendingWithoutWrites(restored, marker); err != nil || !pending {
		t.Fatalf("recovery point already contains %s: pending=%v err=%v", marker, pending, err)
	}
	if _, err := restored.FindRecordById("users", user.Id); err != nil {
		t.Fatalf("recovery point lost pre-upgrade account: %v", err)
	}
}

func TestSettingsLocalePreferenceGuardV2RejectsCorruptRecoveryPoint(t *testing.T) {
	app := newSchemaTestApp(t)
	seedSettingsLocalePreferenceGuardV1(t, app)
	checkCorruptLocaleGuardRecoveryPoint(t, app, settingsLocalePreferenceGuardV1SQL, settingsLocalePreferenceGuardV2RecoveryPoint)
}

func TestSettingsLocalePreferenceGuardV3RejectsCorruptRecoveryPoint(t *testing.T) {
	app := newSchemaTestApp(t)
	seedSettingsLocalePreferenceGuardV2(t, app)
	checkCorruptLocaleGuardRecoveryPoint(t, app, settingsLocalePreferenceGuardV2SQL, settingsLocalePreferenceGuardV3RecoveryPoint)
}

func checkCorruptLocaleGuardRecoveryPoint(t *testing.T, app core.App, oldGuards map[string]string, recoveryPoint string) {
	t.Helper()
	createSchemaTestUser(t, app, "guard-corrupt@example.com")
	fsys, err := app.NewBackupsFilesystem()
	if err != nil {
		t.Fatal(err)
	}
	defer fsys.Close()
	corrupt := []byte("not a backup")
	if err := fsys.Upload(corrupt, recoveryPoint); err != nil {
		t.Fatal(err)
	}
	if err := prepareExclusiveSchemaDataMigrations(app); err == nil || !strings.Contains(err.Error(), "invalid destructive migration recovery point") {
		t.Fatalf("corrupt snapshot %s accepted: %v", recoveryPoint, err)
	}
	if !bytes.Equal(corrupt, readLocaleGuardRecoveryPoint(t, app, recoveryPoint)) {
		t.Fatal("corrupt recovery point was overwritten")
	}
	if err := verifySettingsLocalePreferenceGuardDefinitions(app, oldGuards); err != nil {
		t.Fatalf("corrupt recovery point changed guards: %v", err)
	}
}

func TestSettingsLocalePreferenceGuardV2FreshInstallNeedsNoRecoveryPoint(t *testing.T) {
	app := newSchemaTestApp(t)
	app.OnBackupCreate().BindFunc(func(*core.BackupEvent) error { return errors.New("fresh install must not back up") })
	if err := prepareExclusiveSchemaDataMigrations(app); err != nil {
		t.Fatal(err)
	}
	if err := ensureSchema(app); err != nil {
		t.Fatal(err)
	}
	if err := verifySettingsLocalePreferenceGuard(app); err != nil {
		t.Fatal(err)
	}
}

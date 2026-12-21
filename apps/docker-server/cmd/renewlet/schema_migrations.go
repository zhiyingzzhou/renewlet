package main

import (
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/core"
)

const schemaDataMigrationsTable = "renewlet_schema_data_migrations"

const (
	settingsLocalePreferenceMigrationName = "settings_locale_preference_v1"
	settingsLocalePreferenceRecoveryPoint = "renewlet_pre_settings_locale_preference_v1.zip"

	settingsLocalePreferenceGuardV2MigrationName            = "settings_locale_preference_guard_v2"
	settingsLocalePreferenceGuardV2RecoveryPoint            = "renewlet_pre_settings_locale_preference_guard_v2.zip"
	settingsLocalePreferenceGuardV3MigrationName            = "settings_locale_preference_guard_v3"
	settingsLocalePreferenceGuardV3RecoveryPoint            = "renewlet_pre_settings_locale_preference_guard_v3.zip"
	settingsLocalePreferenceGuardV4MigrationName            = "settings_locale_preference_guard_v4"
	settingsLocalePreferenceGuardV4RecoveryPoint            = "renewlet_pre_settings_locale_preference_guard_v4.zip"
	subscriptionCancelledNotificationSemanticsMigrationName = "subscription_cancelled_notification_semantics_v1"
)

type schemaDataMigration struct {
	Name      string
	Run       func(core.App) error
	Exclusive *exclusiveSchemaDataMigration
}

type exclusiveSchemaDataMigration struct {
	Preflight    func(core.App) error
	Verify       func(core.App) error
	InstallGuard func(core.App) error
	VerifyGuard  func(core.App) error
}

func runSettingsLocalePreferenceMigrations(app core.App) error {
	migrations := []schemaDataMigration{
		{
			Name: settingsLocalePreferenceMigrationName,
			Run:  migrateSettingsLocalePreference,
			Exclusive: &exclusiveSchemaDataMigration{
				Preflight:    preflightSettingsLocalePreferenceMigration,
				Verify:       verifySettingsLocalePreferenceInvariant,
				InstallGuard: installSettingsLocalePreferenceGuardV1,
				VerifyGuard:  verifySettingsLocalePreferenceGuardV1,
			},
		},
		{
			Name: settingsLocalePreferenceGuardV2MigrationName,
			Run:  func(core.App) error { return nil },
			Exclusive: &exclusiveSchemaDataMigration{
				Preflight:    preflightSettingsLocalePreferenceMigration,
				Verify:       verifySettingsLocalePreferenceInvariant,
				InstallGuard: replaceSettingsLocalePreferenceGuardV2,
				VerifyGuard:  verifySettingsLocalePreferenceGuardV2,
			},
		},
		{
			Name: settingsLocalePreferenceGuardV3MigrationName,
			Run:  func(core.App) error { return nil },
			Exclusive: &exclusiveSchemaDataMigration{
				Preflight:    preflightSettingsLocalePreferenceMigration,
				Verify:       verifySettingsLocalePreferenceInvariant,
				InstallGuard: replaceSettingsLocalePreferenceGuardV3,
				VerifyGuard:  verifySettingsLocalePreferenceGuardV3,
			},
		},
		{
			Name: settingsLocalePreferenceGuardV4MigrationName,
			Run:  migrateSettingsLocaleExtension,
			Exclusive: &exclusiveSchemaDataMigration{
				Preflight:    verifySettingsLocalePreferenceInvariant,
				Verify:       verifySettingsLocaleExtensionInvariant,
				InstallGuard: replaceSettingsLocalePreferenceGuardV4,
				VerifyGuard:  verifySettingsLocalePreferenceGuard,
			},
		},
	}

	// 新版存储可能不再满足历史不变量。先确认账本连续，再复核最后完成的一代，避免缺失标记导致重装旧 guard。
	applied := 0
	for i, migration := range migrations {
		pending, err := schemaDataMigrationPendingWithoutWrites(app, migration.Name)
		if err != nil {
			return err
		}
		if pending {
			continue
		}
		if i != applied {
			return fmt.Errorf("schema data migration %s is missing prerequisite %s", migration.Name, migrations[applied].Name)
		}
		applied++
	}
	// PocketBase 的嵌套事务复用 txApp。v2 直升时 v3 与 v4 必须共同提交，失败重试仍复用同一个升级前恢复点。
	return app.RunInTransaction(func(txApp core.App) error {
		for _, migration := range migrations[max(0, applied-1):] {
			if err := runExclusiveSchemaDataMigration(txApp, migration); err != nil {
				return err
			}
		}
		return nil
	})
}

func runSchemaDataMigrations(app core.App) error {
	if err := runSettingsLocalePreferenceMigrations(app); err != nil {
		return err
	}
	migrations := []schemaDataMigration{
		{Name: "legacy_cloud_backup_configs_v1", Run: migrateLegacyCloudBackupConfigs},
		{Name: "backfill_autodates_v1", Run: func(app core.App) error { return backfillAutodates(app, schemaAutodateCollections...) }},
		{Name: "money_strings_v1", Run: migrateMoneyStrings},
		{Name: "subscription_scheduler_states_v1", Run: backfillSubscriptionSchedulerStates},
		// cancelled 语义改变的是可重建的 repeat 派生数据；事实表和提醒配置不改写，启动时先收敛 schedule/count 再开放通知入口。
		{Name: subscriptionCancelledNotificationSemanticsMigrationName, Run: backfillCancelledNotificationSemantics},
		{Name: "legacy_hash_only_calendar_feeds_v1", Run: deleteLegacyHashOnlyCalendarFeeds},
		{Name: "cost_sharing_current_user_payer_shape_v1", Run: migrateCostSharingCurrentUserPayerShape},
		{Name: "cost_sharing_collection_reminder_mirror_v2", Run: backfillCostSharingCollectionReminderMirrors},
		{Name: "cost_sharing_collection_reminder_inherited_cycle_v3", Run: migrateCostSharingCollectionReminderInheritedCycle},
		{Name: "subscription_cycle_fields_v1", Run: migrateSubscriptionCycleFields},
		{Name: "invalid_subscription_logos_v1", Run: cleanupInvalidSubscriptionLogos},
		{Name: "orphan_subscription_calendar_feeds_v1", Run: deleteOrphanSubscriptionCalendarFeeds},
		{
			Name: notificationMessageMigration, Run: migrateNotificationJobMessages,
			Exclusive: &exclusiveSchemaDataMigration{
				Preflight:    preflightNotificationJobMessages,
				Verify:       verifyNotificationMessageTable,
				InstallGuard: installNotificationMessageGuards,
				VerifyGuard:  verifyNotificationMessageGuards,
			},
		},
		{Name: "subscription_paused_reminders_v1", Run: migratePausedReminders},
	}
	for _, migration := range migrations {
		var err error
		if migration.Exclusive != nil {
			err = runExclusiveSchemaDataMigration(app, migration)
		} else {
			err = runSchemaDataMigration(app, migration.Name, migration.Run)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func schemaDataMigrationPendingWithoutWrites(app core.App, name string) (bool, error) {
	exists, err := sqliteObjectExists(app, "table", schemaDataMigrationsTable)
	if err != nil || !exists {
		return !exists, err
	}
	applied, err := schemaDataMigrationApplied(app, name)
	return !applied, err
}

func historicalRenewletDataExists(app core.App) (bool, error) {
	for _, table := range []string{"users", "settings"} {
		exists, err := sqliteObjectExists(app, "table", table)
		if err != nil {
			return false, err
		}
		if !exists {
			continue
		}
		var row struct {
			Count int `db:"count"`
		}
		if err := app.DB().NewQuery("SELECT COUNT(*) AS count FROM " + table).One(&row); err != nil {
			return false, err
		}
		if row.Count > 0 {
			return true, nil
		}
	}
	return false, nil
}

func sqliteObjectExists(app core.App, objectType string, name string) (bool, error) {
	var row struct {
		Name string `db:"name"`
	}
	err := app.DB().NewQuery(`SELECT name FROM sqlite_master WHERE type = {:type} AND name = {:name} LIMIT 1`).
		Bind(dbx.Params{"type": objectType, "name": name}).
		One(&row)
	if err == nil {
		return true, nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return false, err
}

func runExclusiveSchemaDataMigration(app core.App, migration schemaDataMigration) error {
	return app.RunInTransaction(func(txApp core.App) error {
		pending, err := schemaDataMigrationPendingWithoutWrites(txApp, migration.Name)
		if err != nil {
			return err
		}
		if !pending {
			if err := migration.Exclusive.Verify(txApp); err != nil {
				return fmt.Errorf("schema data migration %s invariant drift: %w", migration.Name, err)
			}
			if err := migration.Exclusive.VerifyGuard(txApp); err != nil {
				return fmt.Errorf("schema data migration %s guard drift: %w", migration.Name, err)
			}
			return nil
		}

		// 待迁移数据必须在账本或业务写入前完成全量预检，损坏 JSON 不得留下任何升级痕迹。
		if err := migration.Exclusive.Preflight(txApp); err != nil {
			return err
		}
		if err := ensureSchemaDataMigrationsTable(txApp); err != nil {
			return err
		}
		if err := migration.Run(txApp); err != nil {
			return err
		}
		if err := migration.Exclusive.Verify(txApp); err != nil {
			return err
		}
		if err := migration.Exclusive.InstallGuard(txApp); err != nil {
			return err
		}
		if err := migration.Exclusive.VerifyGuard(txApp); err != nil {
			return err
		}
		return markSchemaDataMigrationApplied(txApp, migration.Name)
	})
}

func migrateSubscriptionCycleFields(app core.App) error {
	// 历史 custom 数量的单位固定是 day；迁移完成后读写热路径只接受显式单位，不再保留运行时兼容分支。
	statements := []string{
		`UPDATE subscriptions SET customCycleUnit = 'day'
			WHERE billingCycle = 'custom' AND customDays > 0 AND TRIM(COALESCE(customCycleUnit, '')) = ''`,
		`UPDATE subscriptions SET customDays = 0, customCycleUnit = ''
			WHERE billingCycle != 'custom' AND (customDays != 0 OR TRIM(COALESCE(customCycleUnit, '')) != '')`,
		`UPDATE subscriptions SET oneTimeTermCount = 0, oneTimeTermUnit = ''
			WHERE billingCycle != 'one-time' AND (oneTimeTermCount != 0 OR TRIM(COALESCE(oneTimeTermUnit, '')) != '')`,
	}
	for _, statement := range statements {
		if _, err := app.DB().NewQuery(statement).Execute(); err != nil {
			return err
		}
	}
	return nil
}

func runSchemaDataMigration(app core.App, name string, run func(core.App) error) error {
	if err := ensureSchemaDataMigrationsTable(app); err != nil {
		return err
	}
	applied, err := schemaDataMigrationApplied(app, name)
	if err != nil || applied {
		return err
	}
	if err := run(app); err != nil {
		return err
	}
	return markSchemaDataMigrationApplied(app, name)
}

func ensureSchemaDataMigrationsTable(app core.App) error {
	// 迁移账本放在内部 SQLite 表而不是 PocketBase collection，避免把启动维护状态暴露成 REST 资源。
	_, err := app.DB().NewQuery(`CREATE TABLE IF NOT EXISTS ` + schemaDataMigrationsTable + ` (
		name TEXT PRIMARY KEY,
		applied_at TEXT NOT NULL
	)`).Execute()
	return err
}

func schemaDataMigrationApplied(app core.App, name string) (bool, error) {
	var row struct {
		Name string `db:"name"`
	}
	err := app.DB().NewQuery("SELECT name FROM " + schemaDataMigrationsTable + " WHERE name = {:name} LIMIT 1").
		Bind(dbx.Params{"name": name}).
		One(&row)
	if err == nil {
		return true, nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	return false, err
}

func markSchemaDataMigrationApplied(app core.App, name string) error {
	_, err := app.DB().NewQuery(`INSERT INTO ` + schemaDataMigrationsTable + ` (name, applied_at)
		VALUES ({:name}, {:appliedAt})
		ON CONFLICT(name) DO UPDATE SET applied_at = excluded.applied_at`).
		Bind(dbx.Params{"name": name, "appliedAt": time.Now().UTC().Format(time.RFC3339Nano)}).
		Execute()
	return err
}

func backfillSubscriptionSchedulerStates(app core.App) error {
	for offset := 0; ; offset += subscriptionRenewalMaintenancePageSize {
		users, err := app.FindRecordsByFilter("users", "id != ''", "created", subscriptionRenewalMaintenancePageSize, offset)
		if err != nil {
			return err
		}
		for _, user := range users {
			// due-index 是 cron 热路径入口；列表投影可懒重建，但缺 scheduler state 会让旧用户永远进不了定时任务候选。
			if _, err := refreshSubscriptionSchedulerState(app, user.Id, false); err != nil {
				return err
			}
		}
		if len(users) < subscriptionRenewalMaintenancePageSize {
			return nil
		}
	}
}

func backfillCancelledNotificationSemantics(app core.App) error {
	var users []struct {
		ID string `db:"id"`
	}
	// 旧版本只可能留下几类 cancelled 语义漂移；先用一次 owner-scoped 聚合查询定位它们，
	// 避免新库或已经完成 scheduler migration 的大库再次为每个用户全量重建。
	err := app.DB().NewQuery(`SELECT users.id AS id
		FROM users
		LEFT JOIN subscription_scheduler_states AS scheduler ON scheduler.user = users.id
		WHERE scheduler.id IS NULL
		   OR EXISTS (
				SELECT 1
				FROM subscription_repeat_schedule AS repeat_schedule
				JOIN subscriptions
				  ON subscriptions.id = repeat_schedule.subscription_id
				 AND subscriptions.user = repeat_schedule.user_id
				WHERE repeat_schedule.user_id = users.id
				  AND subscriptions.status = 'cancelled'
		   )
		   OR COALESCE(scheduler.repeatReminderCount, 0) != (
				SELECT COUNT(*)
				FROM subscriptions
				WHERE subscriptions.user = users.id
				  AND subscriptions.repeatReminderEnabled = true
				  AND subscriptions.status != 'cancelled'
		   )
		   OR COALESCE(scheduler.nextRepeatNotificationDueAtUTC, '') != COALESCE((
				SELECT next_due_at_utc
				FROM subscription_repeat_schedule
				WHERE user_id = users.id
				ORDER BY next_due_at_utc, subscription_id
				LIMIT 1
		   ), '')
		ORDER BY users.id`).All(&users)
	if err != nil {
		return err
	}
	for _, user := range users {
		// 每个受影响用户内的 refresh 以事务重建 repeat schedule、next due 和 repeat count；失败时启动中止，下一次可幂等重放。
		if _, err := refreshSubscriptionSchedulerStateWithOptions(app, user.ID, subscriptionSchedulerRefreshOptions{ResetAutoRenewCheck: false}); err != nil {
			return err
		}
	}
	return nil
}

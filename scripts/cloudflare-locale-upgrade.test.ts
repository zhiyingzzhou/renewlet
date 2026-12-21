import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { encodeSettingsLocale } from "../apps/worker/src/db";
import { LOCALE_PREFERENCES } from "@renewlet/shared/i18n-config";
import {
  assertD1TriggerDefinitions,
  exclusiveMigrationNames,
  exclusiveMigrationTriggerDefinitions,
  runCloudflareDeployment,
  settingsLocaleInvariantQuery,
  type DeploymentOperations,
} from "./cloudflare-deploy";

const migrationsDir = new URL("../apps/worker/migrations/", import.meta.url);
const russianMigration = "0043_settings_locale_preference_ru_ru.sql";
const russianGuardMigration = "0044_exclusive_settings_locale_guard.sql";
const frenchGuardMigration = "0049_exclusive_settings_locale_fr_fr.sql";
const extensionMigration = "0050_exclusive_settings_locale_extension.sql";
const migrationSQL = (name: string) => readFileSync(new URL(name, migrationsDir), "utf8");
const migrationNames = readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort();

function openDatabaseThrough(last: string): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec("CREATE TABLE d1_migrations (name TEXT PRIMARY KEY)");
  for (const name of migrationNames.filter((name) => name <= last)) {
    applyMigration(database, name);
  }
  return database;
}

function appliedMigrations(database: DatabaseSync): Set<string> {
  return new Set(database.prepare("SELECT name FROM d1_migrations").all().map((row) => String(row["name"])));
}

function applyMigration(database: DatabaseSync, name: string): void {
  database.exec("BEGIN");
  try {
    database.exec(migrationSQL(name));
    database.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
    database.exec("COMMIT");
  } catch (error: unknown) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function markDerivedBackfillComplete(database: DatabaseSync): void {
  database.prepare(`INSERT INTO subscription_derived_backfills (name, completed_at)
    VALUES ('subscription-derived-state-v5', '2026-08-25T00:00:00.000Z')
    ON CONFLICT(name) DO UPDATE SET completed_at = excluded.completed_at`).run();
}

function failGuardMarker(database: DatabaseSync, migration: typeof russianGuardMigration | typeof frenchGuardMigration | typeof extensionMigration): void {
  // 在最后写账本时中断，验证同一事务内的 DROP 和 CREATE 也已回滚。
  database.exec(`CREATE TRIGGER fail_locale_marker BEFORE INSERT ON d1_migrations
    WHEN NEW.name = '${migration}'
    BEGIN SELECT RAISE(ABORT, 'injected marker failure'); END`);
}

function deploymentFixture(database: DatabaseSync, availableMigrations = migrationNames) {
  const events: string[] = [];
  let active = "old-worker";
  let maintenance: Parameters<DeploymentOperations["deployMaintenance"]>[0] | undefined;
  const operations: DeploymentOperations = {
    async prepare() {},
    async ensureQueues() {},
    async readActiveDeployment() { return { versionId: active, ...(maintenance && { maintenance }) }; },
    async readAppliedExclusiveMigrations() { return appliedMigrations(database); },
    async readPendingDerivedBackfill() {
      const table = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'subscription_derived_backfills'").get();
      if (!table) return true;
      return !database.prepare("SELECT name FROM subscription_derived_backfills WHERE name = 'subscription-derived-state-v5'").get();
    },
    async captureBookmark() { events.push("checkpoint"); return "bookmark"; },
    recordCheckpoint() {},
    recordRecoveryHint() { events.push("recovery-hint"); },
    async deployMaintenance(context) { maintenance = context; events.push("maintenance"); active = `maintenance-${events.length}`; return { versionId: active }; },
    async waitForBackgroundDrain() { events.push("drain"); },
    async applyMigrations() {
      events.push("migrate");
      const applied = appliedMigrations(database);
      for (const name of availableMigrations) {
        if (!applied.has(name)) applyMigration(database, name);
      }
      markDerivedBackfillComplete(database);
    },
    async verifyDatabase(expectedNames) { events.push("verify"); verifyDatabase(database, expectedNames); },
    async deployNormal() { maintenance = undefined; events.push("normal"); active = "new-worker"; return { versionId: active }; },
    async restoreWorker() { events.push("restore-worker"); },
    async restoreDatabase() { events.push("restore-db"); },
  };
  return { operations, events };
}

function verifyDatabase(database: DatabaseSync, names: readonly string[]): void {
  const triggers = database.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'")
    .all() as Array<{ name: string; sql: string }>;
  const expected = exclusiveMigrationTriggerDefinitions(names);
  assertD1TriggerDefinitions(expected, triggers.filter((trigger) => expected.has(trigger.name)));
  if (names.includes(extensionMigration)) {
    assert.equal(database.prepare(settingsLocaleInvariantQuery).get()?.["count"], 0);
    return;
  }
  // 0044 和 0049 没有扩展列，直接用刚核对过的旧版触发器逐行验证，回滚试写。
  database.exec("SAVEPOINT validate_legacy_locale");
  try {
    database.exec("UPDATE settings SET settings_json = settings_json");
  } finally {
    database.exec("ROLLBACK TO validate_legacy_locale; RELEASE validate_legacy_locale");
  }
}

function insertSettings(database: DatabaseSync, preference: string): string {
  database.exec("INSERT INTO users (id, email, name, role, password_hash, created_at, updated_at) VALUES ('ru', 'ru@example.test', 'ru', 'user', 'hash', '', '')");
  const settings = JSON.stringify({ localePreference: preference, monthlyBudget: "42", timezone: "UTC" });
  database.prepare("INSERT INTO settings (user_id, settings_json, created_at, updated_at) VALUES ('ru', ?, '', '')")
    .run(settings);
  return settings;
}

test("fresh migrations satisfy current locale and full trigger invariants", (context) => {
  const database = openDatabaseThrough(extensionMigration);
  context.after(() => database.close());
  const names = exclusiveMigrationNames();
  assert.ok(names.includes(russianGuardMigration));
  assert.ok(names.includes(frenchGuardMigration));
  assert.ok(names.includes(extensionMigration));
  insertSettings(database, "auto");
  for (const preference of LOCALE_PREFERENCES) {
    const { localePreference, locale_extension } = encodeSettingsLocale(preference);
    database.prepare("UPDATE settings SET settings_json = ?, locale_extension = ? WHERE user_id = 'ru'")
      .run(JSON.stringify({ localePreference }), locale_extension);
    verifyDatabase(database, names);
  }
  assert.throws(() => database.prepare("UPDATE settings SET settings_json = ? WHERE user_id = 'ru'")
    .run('{"localePreference":"de-DE"}'), /SETTINGS_LOCALE_CONTRACT_INVALID/);

  database.exec("DROP TRIGGER renewlet_settings_locale_contract_update");
  assert.throws(() => verifyDatabase(database, names), /is missing/);
  const guardedSQL = exclusiveMigrationTriggerDefinitions(names).get("renewlet_settings_locale_contract_update");
  assert.ok(guardedSQL);
  database.exec(guardedSQL.replace("'ru-RU'", "'ru-RU', 'de-DE'"));
  assert.throws(() => verifyDatabase(database, names), /definition drifted/);
});

for (const alreadyAppliedRussianMigration of [false, true]) {
  test(`Russian guard upgrade preserves settings and exits maintenance (0043 applied: ${alreadyAppliedRussianMigration})`, async (context) => {
    const database = openDatabaseThrough(alreadyAppliedRussianMigration ? russianMigration : "0042_public_status_filters.sql");
    context.after(() => database.close());
    const original = insertSettings(database, alreadyAppliedRussianMigration ? "ru-RU" : "en-US");
    const names = exclusiveMigrationNames();
    const { operations, events } = deploymentFixture(database);

    await runCloudflareDeployment(operations, names);
    assert.deepEqual(events, ["maintenance", "drain", "checkpoint", "maintenance", "migrate", "verify", "normal", "verify"]);
    assert.equal(database.prepare("SELECT settings_json FROM settings WHERE user_id = 'ru'").get()?.["settings_json"], original);
    events.length = 0;
    await runCloudflareDeployment(operations, names);
    assert.deepEqual(events, ["checkpoint", "migrate", "verify", "normal", "verify"]);
  });
}

for (const failure of ["after-0043", "0044-marker", "normal-deploy"] as const) {
  test(`interrupted Russian upgrade stays in maintenance and retries from the real ledger: ${failure}`, async (context) => {
    const database = openDatabaseThrough("0042_public_status_filters.sql");
    context.after(() => database.close());
    const original = insertSettings(database, "en-US");
    const { operations, events } = deploymentFixture(database);
    const apply = operations.applyMigrations;
    const deploy = operations.deployNormal;
    if (failure === "after-0043") {
      operations.applyMigrations = async () => {
        events.push("migrate");
        applyMigration(database, russianMigration);
        throw new Error("injected after 0043");
      };
    } else if (failure === "0044-marker") {
      failGuardMarker(database, russianGuardMigration);
    } else {
      operations.deployNormal = async () => { events.push("normal"); throw new Error("injected deploy failure"); };
    }
    const names = exclusiveMigrationNames();
    await assert.rejects(runCloudflareDeployment(operations, names), /injected/);
    assert.deepEqual(events.slice(-2), ["recovery-hint", "maintenance"]);
    assert.ok(!events.includes("restore-worker"));
    assert.ok(appliedMigrations(database).has(russianMigration));
    assert.equal(appliedMigrations(database).has(russianGuardMigration), failure === "normal-deploy");
    assert.equal(appliedMigrations(database).has(frenchGuardMigration), failure === "normal-deploy");
    assert.equal(database.prepare("SELECT settings_json FROM settings WHERE user_id = 'ru'").get()?.["settings_json"], original);
    if (failure === "0044-marker") database.exec("DROP TRIGGER fail_locale_marker");
    operations.applyMigrations = apply;
    operations.deployNormal = deploy;
    events.length = 0;

    await runCloudflareDeployment(operations, names);
    assert.deepEqual(events, ["maintenance", "drain", "migrate", "verify", "normal", "verify"]);
    assert.deepEqual([...appliedMigrations(database)].sort(), migrationNames);
    assert.equal(database.prepare("SELECT settings_json FROM settings WHERE user_id = 'ru'").get()?.["settings_json"], original);
    verifyDatabase(database, names);
  });
}

for (const failMarker of [false, true]) {
  test(`0049 alone requires maintenance and preserves 0048 settings (retry: ${failMarker})`, async (context) => {
    const database = openDatabaseThrough("0048_oidc.sql");
    context.after(() => database.close());
    // 已完成 v5 回填的库只能由 0049 触发维护，不能让其他待办替它兜底。
    markDerivedBackfillComplete(database);
    const available = migrationNames.filter((name) => name <= frenchGuardMigration);
    const names = exclusiveMigrationNames().filter((name) => name <= frenchGuardMigration);
    const before = appliedMigrations(database);
    assert.deepEqual(names.filter((name) => !before.has(name)), [frenchGuardMigration]);
    const { operations, events } = deploymentFixture(database, available);
    const original = insertSettings(database, "ru-RU");
    const read = database.prepare("SELECT settings_json FROM settings WHERE user_id = 'ru'");
    const update = database.prepare("UPDATE settings SET settings_json = json_set(settings_json, '$.localePreference', ?) WHERE user_id = 'ru'");
    const start = ["maintenance", "drain", "checkpoint", "maintenance", "migrate"];
    if (failMarker) {
      failGuardMarker(database, frenchGuardMigration);
      await assert.rejects(runCloudflareDeployment(operations, names), /injected marker failure/);
      assert.deepEqual(events, [...start, "recovery-hint", "maintenance"]);
      assert.deepEqual(appliedMigrations(database), before);
      verifyDatabase(database, names.filter((name) => name !== frenchGuardMigration));
      assert.throws(() => update.run("fr-FR"), /SETTINGS_LOCALE_CONTRACT_INVALID/);
      assert.equal(read.get()?.["settings_json"], original);
      database.exec("DROP TRIGGER fail_locale_marker");
      events.length = 0;
    }

    await runCloudflareDeployment(operations, names);
    const expectedStart = failMarker ? ["maintenance", "drain", "migrate"] : start;
    assert.deepEqual(events, [...expectedStart, "verify", "normal", "verify"]);
    assert.deepEqual([...appliedMigrations(database)].sort(), available);
    assert.equal(read.get()?.["settings_json"], original);
    assert.equal(update.run("fr-FR").changes, 1);
    assert.throws(() => update.run("de-DE"), /SETTINGS_LOCALE_CONTRACT_INVALID/);
    assert.equal(read.get()?.["settings_json"], original.replace("ru-RU", "fr-FR"));
    verifyDatabase(database, names);
  });
}

test("0044, 0049 and 0050 preflights reject invalid settings under their own locale contracts", (context) => {
  const database = new DatabaseSync(":memory:");
  context.after(() => database.close());
  database.exec("CREATE TABLE settings (settings_json TEXT NOT NULL)");
  database.exec("CREATE TABLE d1_migrations (name TEXT PRIMARY KEY)");
  const insert = database.prepare("INSERT INTO settings VALUES (?)");
  for (const settings of [
    "not-json", "[]", "null", "{}", '{"localePreference":"de-DE"}',
    '{"localePreference":"ru-RU","locale":"ru-RU"}',
    '{"localePreference":"ru-RU","localePreference":"en-US"}',
  ]) {
    database.exec("DELETE FROM settings");
    insert.run(settings);
    assert.throws(() => applyMigration(database, extensionMigration), /CHECK constraint failed/);
    assert.throws(() => applyMigration(database, russianGuardMigration), /CHECK constraint failed/);
    assert.throws(() => applyMigration(database, frenchGuardMigration), /CHECK constraint failed/);
    assert.equal(appliedMigrations(database).size, 0);
    assert.equal(database.prepare("SELECT settings_json FROM settings").get()?.["settings_json"], settings);
  }

  database.exec("DELETE FROM settings");
  const french = '{"localePreference":"fr-FR"}';
  insert.run(french);
  assert.throws(() => applyMigration(database, russianGuardMigration), /CHECK constraint failed/);
  applyMigration(database, frenchGuardMigration);
  assert.equal(database.prepare("SELECT settings_json FROM settings").get()?.["settings_json"], french);
  applyMigration(database, extensionMigration);
  assert.equal(database.prepare(settingsLocaleInvariantQuery).get()?.["count"], 0);
});

test("undeclared duplicate trigger definitions remain rejected", () => {
  const legacy = "0040_exclusive_settings_locale_preference.sql";
  assert.throws(() => exclusiveMigrationTriggerDefinitions([legacy, legacy]), /ambiguous/);
});

test("0050 moves existing French preferences atomically and retries after a failed marker", async (context) => {
  const database = openDatabaseThrough(frenchGuardMigration);
  context.after(() => database.close());
  markDerivedBackfillComplete(database);
  const original = insertSettings(database, "fr-FR");
  const names = exclusiveMigrationNames();
  const { operations, events } = deploymentFixture(database);
  const before = appliedMigrations(database);
  assert.deepEqual(names.filter((name) => !before.has(name)), [extensionMigration]);

  failGuardMarker(database, extensionMigration);
  await assert.rejects(runCloudflareDeployment(operations, names), /injected marker failure/);
  assert.deepEqual(events, ["maintenance", "drain", "checkpoint", "maintenance", "migrate", "recovery-hint", "maintenance"]);
  assert.deepEqual(appliedMigrations(database), before);
  assert.equal(database.prepare("SELECT settings_json FROM settings").get()?.["settings_json"], original);
  assert.throws(() => database.prepare("SELECT locale_extension FROM settings"), /no such column/);
  verifyDatabase(database, names.filter((name) => before.has(name)));

  database.exec("DROP TRIGGER fail_locale_marker");
  events.length = 0;
  await runCloudflareDeployment(operations, names);
  assert.deepEqual(events, ["maintenance", "drain", "migrate", "verify", "normal", "verify"]);
  const row = database.prepare("SELECT settings_json, locale_extension FROM settings").get();
  assert.deepEqual({ ...row }, { settings_json: original.replace("fr-FR", "auto"), locale_extension: "fr-FR" });
  // v0.3.40 部署器仍须能复核当时已知的两条触发器，并允许旧 Worker 重新保存设置。
  verifyDatabase(database, names.filter((name) => name < frenchGuardMigration));
  events.length = 0;
  await runCloudflareDeployment(operations, names);
  assert.deepEqual(events, ["checkpoint", "migrate", "verify", "normal", "verify"]);
  assert.deepEqual(database.prepare("SELECT settings_json, locale_extension FROM settings").get(), row);
});

test("0050 rejects invalid locale pairs and detects missing or weakened guards", (context) => {
  const database = openDatabaseThrough(extensionMigration);
  context.after(() => database.close());
  insertSettings(database, "ru-RU");
  assert.throws(() => database.exec("UPDATE settings SET locale_extension = 'fr-FR'"), /SETTINGS_LOCALE_CONTRACT_INVALID/);
  assert.throws(() => database.exec(`INSERT INTO settings (user_id, settings_json, created_at, updated_at, locale_extension)
    VALUES ('ru', '{"localePreference":"zh-CN"}', '', '', 'fr-FR')`), /SETTINGS_LOCALE_CONTRACT_INVALID/);
  assert.throws(() => database.exec(`UPDATE settings SET settings_json = '{"localePreference":"fr-FR"}'`), /SETTINGS_LOCALE_CONTRACT_INVALID/);
  database.exec(`UPDATE settings SET settings_json = '{"localePreference":"auto"}'`);
  for (const value of ["fr-fr", "fr-FR ", "ru-RU", "", "de-DE"]) {
    assert.throws(() => database.prepare("UPDATE settings SET locale_extension = ?").run(value), /CHECK constraint failed/);
  }
  const names = exclusiveMigrationNames();
  database.exec("DROP TRIGGER renewlet_settings_locale_extension_clear");
  assert.throws(() => verifyDatabase(database, names), /is missing/);
  database.exec("CREATE TRIGGER renewlet_settings_locale_extension_clear AFTER UPDATE ON settings BEGIN SELECT 1; END");
  assert.throws(() => verifyDatabase(database, names), /definition drifted/);
});

test("deployment verifies the physical JSON and extension even if a guard was bypassed", (context) => {
  const database = new DatabaseSync(":memory:");
  context.after(() => database.close());
  database.exec("CREATE TABLE settings (settings_json TEXT NOT NULL, locale_extension TEXT)");
  for (const [raw, extension] of [
    ["not-json", null], ['{"localePreference":"fr-FR"}', null], ['{"localePreference":"ru-RU"}', "fr-FR"],
    ['{"localePreference":"auto"}', "en-US"], ['{"localePreference":"auto","localePreference":"auto"}', null],
  ] as const) {
    database.exec("DELETE FROM settings");
    database.prepare("INSERT INTO settings VALUES (?, ?)").run(raw, extension);
    assert.equal(database.prepare(settingsLocaleInvariantQuery).get()?.["count"], 1, raw);
  }
});

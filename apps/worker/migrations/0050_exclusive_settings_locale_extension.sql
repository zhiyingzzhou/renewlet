-- 0049 已在测试环境落库。先按当时的约束检查数据，避免把重复字段或损坏的语言值转换成有效偏好。
CREATE TABLE _renewlet_settings_locale_guard_preflight (
  valid INTEGER NOT NULL CHECK (valid = 1)
);

INSERT INTO _renewlet_settings_locale_guard_preflight (valid)
SELECT CASE
  WHEN json_valid(settings_json) = 0 THEN 0
  WHEN json_type(settings_json) IS NOT 'object' THEN 0
  WHEN EXISTS (SELECT 1 FROM json_each(settings_json) GROUP BY key HAVING COUNT(*) > 1) THEN 0
  WHEN json_type(settings_json, '$.locale') IS NOT NULL THEN 0
  WHEN json_type(settings_json, '$.localePreference') IS NOT 'text' THEN 0
  WHEN json_extract(settings_json, '$.localePreference') NOT IN ('auto', 'zh-CN', 'en-US', 'ru-RU', 'fr-FR') THEN 0
  ELSE 1
END FROM settings;

DROP TABLE _renewlet_settings_locale_guard_preflight;

-- v0.3.40 严格解析设置 JSON，保存时会重写整个对象。把法语放在同一行的独立列，旧版只读到 auto。
ALTER TABLE settings ADD COLUMN locale_extension TEXT CHECK (locale_extension IN ('fr-FR'));

UPDATE settings
SET settings_json = json_replace(settings_json, '$.localePreference', 'auto'), locale_extension = 'fr-FR'
WHERE json_extract(settings_json, '$.localePreference') = 'fr-FR';

-- 旧部署器逐条比对 0044 的触发器定义，扩展列的校验必须独立。
DROP TRIGGER IF EXISTS renewlet_settings_locale_contract_insert;
DROP TRIGGER IF EXISTS renewlet_settings_locale_contract_update;

CREATE TRIGGER renewlet_settings_locale_contract_insert
BEFORE INSERT ON settings
FOR EACH ROW
WHEN CASE
  WHEN json_valid(NEW.settings_json) = 0 THEN 1
  WHEN json_type(NEW.settings_json) IS NOT 'object' THEN 1
  WHEN EXISTS (SELECT 1 FROM json_each(NEW.settings_json) GROUP BY key HAVING COUNT(*) > 1) THEN 1
  WHEN json_type(NEW.settings_json, '$.locale') IS NOT NULL THEN 1
  WHEN json_type(NEW.settings_json, '$.localePreference') IS NOT 'text' THEN 1
  WHEN json_extract(NEW.settings_json, '$.localePreference') NOT IN ('auto', 'zh-CN', 'en-US', 'ru-RU') THEN 1
  ELSE 0
END = 1
BEGIN
  SELECT RAISE(ABORT, 'SETTINGS_LOCALE_CONTRACT_INVALID');
END;

CREATE TRIGGER renewlet_settings_locale_contract_update
BEFORE UPDATE OF settings_json ON settings
FOR EACH ROW
WHEN CASE
  WHEN json_valid(NEW.settings_json) = 0 THEN 1
  WHEN json_type(NEW.settings_json) IS NOT 'object' THEN 1
  WHEN EXISTS (SELECT 1 FROM json_each(NEW.settings_json) GROUP BY key HAVING COUNT(*) > 1) THEN 1
  WHEN json_type(NEW.settings_json, '$.locale') IS NOT NULL THEN 1
  WHEN json_type(NEW.settings_json, '$.localePreference') IS NOT 'text' THEN 1
  WHEN json_extract(NEW.settings_json, '$.localePreference') NOT IN ('auto', 'zh-CN', 'en-US', 'ru-RU') THEN 1
  ELSE 0
END = 1
BEGIN
  SELECT RAISE(ABORT, 'SETTINGS_LOCALE_CONTRACT_INVALID');
END;

CREATE TRIGGER renewlet_settings_locale_extension_insert
BEFORE INSERT ON settings
WHEN NEW.locale_extension IS NOT NULL AND json_extract(NEW.settings_json, '$.localePreference') IS NOT 'auto'
BEGIN
  SELECT RAISE(ABORT, 'SETTINGS_LOCALE_CONTRACT_INVALID');
END;

CREATE TRIGGER renewlet_settings_locale_extension_update
BEFORE UPDATE OF locale_extension ON settings
WHEN NEW.locale_extension IS NOT NULL AND json_extract(NEW.settings_json, '$.localePreference') IS NOT 'auto'
BEGIN
  SELECT RAISE(ABORT, 'SETTINGS_LOCALE_CONTRACT_INVALID');
END;

-- 旧版只写 settings_json。改其他设置时保留法语，选了别的语言就清掉，之后再选 auto 也不能恢复旧偏好。
CREATE TRIGGER renewlet_settings_locale_extension_clear
AFTER UPDATE OF settings_json ON settings
WHEN NEW.locale_extension IS NOT NULL AND json_extract(NEW.settings_json, '$.localePreference') <> 'auto'
BEGIN
  UPDATE settings SET locale_extension = NULL WHERE user_id = NEW.user_id;
END;

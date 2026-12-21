import type { Messages } from "@lingui/core";
import { messages as admin } from "../catalogs/fr-FR/admin.po";
import { messages as auth } from "../catalogs/fr-FR/auth.po";
import { messages as common } from "../catalogs/fr-FR/common.po";
import { messages as customConfig } from "../catalogs/fr-FR/custom-config.po";
import { messages as error } from "../catalogs/fr-FR/error.po";
import { messages as labels } from "../catalogs/fr-FR/labels.po";
import { messages as legal } from "../catalogs/fr-FR/legal.po";
import { messages as notification } from "../catalogs/fr-FR/notification.po";
import { messages as publicStatus } from "../catalogs/fr-FR/public-status.po";
import { messages as settingsAccessSecurity } from "../catalogs/fr-FR/settings-access-security.po";
import { messages as settings } from "../catalogs/fr-FR/settings.po";
import { messages as subscription } from "../catalogs/fr-FR/subscription.po";

export const messages = {
  ...admin,
  ...auth,
  ...common,
  ...customConfig,
  ...error,
  ...labels,
  ...legal,
  ...notification,
  ...publicStatus,
  ...settingsAccessSecurity,
  ...settings,
  ...subscription,
} satisfies Messages;

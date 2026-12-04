import type { NotificationEmailItem, NotificationEmailMessage } from "@renewlet/shared/email-template";
import { serverFormat, serverText, type AppLocale } from "./server-i18n";

export function notificationMessageFromItems(items: NotificationEmailItem[], timestamp: string, locale: AppLocale): NotificationEmailMessage {
  const groups = [
    ["renewal", "notification.content.renewalBlock"],
    ["expiry", "notification.content.expiryBlock"],
    ["trial", "notification.content.trialBlock"],
    ["expired", "notification.content.expiredBlock"],
    ["costSharing", "notification.content.costSharingBlock"],
  ] as const;
  const content = items.length ? groups.map(([type, titleKey]) => {
    const lines = items.filter((item) => item.type === type).map((item) => notificationItemLine(item, locale));
    return lines.length ? `${serverText(locale, titleKey)}\n${lines.join("\n")}` : "";
  }).filter(Boolean).join("\n\n") : serverText(locale, "notification.content.empty");
  return { title: serverText(locale, "notification.content.title"), content, timestamp, hasPayload: items.length > 0, items };
}

function notificationItemLine(item: NotificationEmailItem, locale: AppLocale): string {
  let extra = serverFormat(locale, "notification.content.reminderDays", { days: item.reminderDays });
  if (item.type === "trial") {
    extra = serverFormat(locale, "notification.content.trialReminderDays", { days: item.reminderDays });
  } else if (item.type === "expiry") {
    extra = serverFormat(locale, "notification.content.expiryReminderDays", { days: item.reminderDays });
  } else if (item.type === "expired") {
    extra = serverText(locale, "notification.content.expiredStatus");
  } else if (item.type === "costSharing" && item.costSharing) {
    extra = serverFormat(locale, "notification.content.costSharingReminderDays", { member: item.costSharing.memberName, days: item.reminderDays });
  }
  if (item.repeatReminder) {
    const match = /^(\d+)h$/.exec(item.repeatReminder.interval);
    const hours = match?.[1] ? Number.parseInt(match[1], 10) : 1;
    extra += serverText(locale, "notification.content.repeatSeparator") + serverFormat(locale, "notification.content.repeatEvery", { hours });
  }
  const collection = item.type === "costSharing" ? item.costSharing : undefined;
  return serverFormat(locale, "notification.content.itemLine", {
    name: item.name, targetDate: item.targetDate, amount: collection?.amount ?? item.price, currency: collection?.currency ?? item.currency, extra,
  });
}

import { useEffect, useRef, useState } from "react";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import { useI18n } from "@/i18n/I18nProvider";
import { toast } from "@/components/ui/sonner";
import { takeOidcReturn } from "@/lib/redirect";
import { createLazyDialogResource, useLazyDialogSession } from "@/hooks/use-lazy-dialog-session";
import { ManagerReadError } from "./manager-data-boundary";
import { OidcFormLayout } from "./oidc-form-layout";

const formResource = createLazyDialogResource(() => import("./oidc-form").then((module) => module.default));

function preloadForm() {
  void formResource.load().catch(() => undefined);
}

export function OidcCard({
  site = false,
  enabled,
  disabled = false,
}: {
  site?: boolean;
  enabled?: boolean | undefined;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [dialog, setDialog] = useState({ open: false, review: false, id: 0 });
  const [busy, setBusy] = useState(false);
  const [resource, setResource] = useState(formResource);
  const { value: Form, error } = useLazyDialogSession(dialog.open, resource);
  const title = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const section = site ? "#settings-access-security" : "#settings-account";
    if (window.location.hash !== section) return;
    const result = takeOidcReturn();
    if (!result) return;
    if (result === (site ? "test" : "link")) {
      setDialog((previous) => ({ open: true, review: true, id: previous.id + 1 }));
    } else if (result !== "cancelled") {
      toast.error(t("auth.oidcFailed"));
    }
    trigger.current?.scrollIntoView({ block: "center" });
    trigger.current?.focus();
  }, [site, t]);
  const description = site ? t("settings.oidcSiteHelp") : t("settings.oidcAccountHelp");
  const actionLabel = site ? t("settings.oidcConfigure") : t("settings.oidcManage");
  return (
    <Dialog
      open={dialog.open}
      onOpenChange={(next) => {
        if (busy) return;
        // 开启时原子切换草稿身份；退场中重开也要清空密码和密钥，且只挂载一次新查询。
        setDialog((previous) => next
          ? { open: true, review: false, id: previous.id + 1 }
          : { ...previous, open: false });
      }}
    >
      <div className="grid gap-3 rounded-md border border-border bg-secondary/20 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="grid min-w-0 gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" aria-hidden="true" />
              <h3 className="text-sm font-semibold">{t("settings.oidcTitle")}</h3>
              {site && (
                <Badge variant={enabled ? "default" : "secondary"}>
                  {enabled === undefined
                    ? t("settings.statusUnknown")
                    : enabled
                      ? t("common.enabled")
                      : t("common.disabled")}
                </Badge>
              )}
            </div>
            <p className="text-xs leading-5 text-muted-foreground">{description}</p>
          </div>
          <DialogTrigger asChild>
            <Button
              ref={trigger}
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onFocus={preloadForm}
              onPointerEnter={preloadForm}
            >
              {actionLabel}
            </Button>
          </DialogTrigger>
        </div>
      </div>
      <DialogContent
        closeLabel={t("common.close")}
        closeDisabled={busy}
        dismissMode="explicit"
        className="h5-dialog-auto-frame grid grid-rows-[auto_minmax(0,1fr)] gap-0 border-border bg-card p-0 sm:max-w-md"
        // 标题跨模块、接口和重试一直存在；焦点停在这里，慢网转就绪时不会选中回调地址或唤起软键盘。
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          title.current?.focus();
        }}
      >
        <DialogHeader data-settings-manager-header="" className="shrink-0 border-b border-border px-4 py-5 pr-14 text-left sm:px-6 sm:pr-14">
          <DialogTitle ref={title} tabIndex={-1} className="wrap-anywhere">{actionLabel}</DialogTitle>
          <DialogDescription className="sr-only">{description}</DialogDescription>
        </DialogHeader>
        {Form ? (
          <Form
            key={dialog.id}
            site={site}
            review={dialog.review}
            enabled={enabled}
            disabled={disabled}
            setBusy={setBusy}
            done={() => setDialog((previous) => ({ ...previous, open: false }))}
          />
        ) : error ? (
          <div className="h5-mobile-sheet-scroll p-4 sm:px-6">
            <ManagerReadError state={{
              isRefreshing: false,
              retry: () => setResource({ ...formResource }),
            }} />
          </div>
        ) : <OidcFormLayout site={site} review={dialog.review} enabled={enabled} />}
      </DialogContent>
    </Dialog>
  );
}

import type { FormEventHandler, ReactNode } from "react";
import { Button, buttonVariants, type ButtonProps } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { FormField, type FormFieldRenderProps } from "@/components/ui/form-field";
import { Skeleton } from "@/components/ui/skeleton";
import { useI18n } from "@/i18n/I18nProvider";
import { cn } from "@/lib/utils";
import { LoadingButtonContent } from "./settings-shared-controls";

export type OidcFieldName = "callback" | "issuer" | "clientId" | "secret" | "password";

interface OidcFormLayoutProps {
  site: boolean;
  review: boolean;
  enabled?: boolean | undefined;
  renderControl?: (name: OidcFieldName, field: FormFieldRenderProps) => ReactNode;
  summary?: { issuer: string; identifier: string } | undefined;
  linkedIssuer?: string | undefined;
  onDisable?: () => void;
  submitting?: boolean;
  disabling?: boolean;
  actionsDisabled?: boolean;
  notice?: ReactNode;
  disabled?: boolean;
  onSubmit?: FormEventHandler<HTMLFormElement>;
  onChange?: FormEventHandler<HTMLFormElement> | undefined;
}

function OidcAction({
  placeholder, busy, label, ...button
}: Pick<ButtonProps, "variant" | "onClick" | "type" | "disabled"> & {
  placeholder: boolean;
  busy: boolean;
  label: string;
}) {
  const { t } = useI18n();
  const content = (
    <LoadingButtonContent loading={busy} loadingLabel={t("common.loading")}>{label}</LoadingButtonContent>
  );
  if (placeholder) {
    return (
      <Skeleton className={cn(buttonVariants({ variant: button.variant }), "pointer-events-none border-transparent bg-muted")}>
        <span className="invisible inline-flex">{content}</span>
      </Skeleton>
    );
  }
  return <Button {...button} aria-busy={busy || undefined}>{content}</Button>;
}

export function OidcFormLayout({
  site, review, enabled, renderControl, summary, linkedIssuer, notice, disabled,
  onSubmit, onChange, onDisable, submitting = false, disabling = false, actionsDisabled,
}: OidcFormLayoutProps) {
  const { t } = useI18n();
  const loading = !renderControl;
  const unlinking = !site && !review && !!linkedIssuer;
  const submitLabel = review
    ? t(site ? "settings.oidcEnable" : "settings.oidcConfirm")
    : t(site ? "settings.oidcTest" : unlinking ? "settings.oidcUnlink" : "settings.oidcBind");
  const field = (name: OidcFieldName, label: string, description?: string) => (
    <FormField id={`oidc-${name}`} label={label} description={description}>
      {(props) => renderControl ? renderControl(name, props) : (
        <div className="flex min-w-0 gap-2">
          <Skeleton className="h-10 min-w-0 flex-1" />
          {name === "callback" && (
            <Skeleton className="inline-flex h-10 shrink-0 items-center border border-transparent px-4 text-sm font-medium">
              <span className="invisible">{t("settings.oidcCopy")}</span>
            </Skeleton>
          )}
        </div>
      )}
    </FormField>
  );
  return (
    <form className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto]" onSubmit={onSubmit} onChange={onChange}>
      {loading && <span role="status" className="sr-only">{t("common.loading")}</span>}
      <div aria-busy={loading || undefined} className="h5-mobile-sheet-scroll min-w-0 px-4 py-4 sm:px-6">
        {notice}
        <fieldset disabled={disabled || loading} aria-hidden={loading || undefined} className="grid min-w-0 gap-4">
          {review ? (
            <div className="grid min-w-0 gap-2 rounded-md border border-border bg-secondary/30 p-3 text-sm">
              {summary ? (
                <>
                  <p>{site ? t("settings.oidcTestPassed") : t("settings.oidcConfirmHelp")}</p>
                  <p className="wrap-anywhere">{summary.issuer}</p>
                  <p className="wrap-anywhere">{summary.identifier}</p>
                </>
              ) : (
                <>
                  <Skeleton className="h-5 w-full" />
                  <Skeleton className="h-5 w-3/4" />
                  <Skeleton className="h-5 w-1/2" />
                </>
              )}
            </div>
          ) : site ? (
            <>
              {field("callback", t("settings.oidcCallback"), t("settings.oidcCallbackHelp"))}
              {field("issuer", t("settings.oidcIssuer"))}
              {field("clientId", t("settings.oidcClient"))}
              {field("secret", t("settings.oidcSecret"))}
            </>
          ) : (
            <>
              {loading ? <Skeleton className="h-5 w-2/3" /> : (
                <p className="wrap-anywhere text-sm text-muted-foreground">
                  {linkedIssuer ? `${t("settings.oidcLinked")} ${linkedIssuer}` : t("settings.oidcNotLinked")}
                </p>
              )}
              {field("password", t("auth.password"))}
            </>
          )}
        </fieldset>
      </div>
      <DialogFooter data-settings-manager-footer="" className="shrink-0 flex-wrap border-t border-border px-4 py-4 sm:px-6" aria-hidden={loading || undefined}>
        {site && !review && enabled && (
          <OidcAction
            type="button"
            variant="outline"
            label={t("settings.oidcDisable")}
            placeholder={loading}
            busy={disabling}
            disabled={actionsDisabled}
            onClick={onDisable}
          />
        )}
        <OidcAction
          type="submit"
          variant={unlinking ? "destructive" : "default"}
          label={submitLabel}
          placeholder={loading}
          busy={submitting}
          disabled={actionsDisabled}
        />
      </DialogFooter>
    </form>
  );
}

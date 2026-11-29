import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import type { FormFieldRenderProps } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";
import { appStatusQueryKey } from "@/hooks/use-app-status";
import { useI18n } from "@/i18n/I18nProvider";
import { oidcService, oidcErrorKey, oidcKeys } from "@/services/oidc-service";
import { getProductCurrentUserId } from "@/services/product-session";
import { toSettingsReadState } from "../application/settings-read-state";
import { ManagerReadError } from "./manager-data-boundary";
import { OidcFormLayout, type OidcFieldName } from "./oidc-form-layout";

export default function OidcForm({
  site, review, enabled, disabled, setBusy, done,
}: {
  site: boolean;
  review: boolean;
  enabled: boolean | undefined;
  disabled: boolean;
  setBusy: (busy: boolean) => void;
  done: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const user = getProductCurrentUserId() ?? "";
  const config = useQuery({
    queryKey: [...oidcKeys.site, user],
    queryFn: ({ signal }) => oidcService.settings(signal),
    enabled: site && !review,
    staleTime: 0,
  });
  const link = useQuery({
    queryKey: oidcKeys.link(user),
    queryFn: ({ signal }) => oidcService.link(signal),
    enabled: !site && !review,
    staleTime: 0,
  });
  const pending = useQuery({
    queryKey: ["oidc", "review", user, site],
    queryFn: ({ signal }) => oidcService.review(signal),
    enabled: review,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const action = useMutation({
    mutationFn: ({ run }: { run: () => Promise<unknown>; secondary?: boolean }) => run(),
    onMutate: () => setBusy(true),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: site ? [...oidcKeys.site, user] : oidcKeys.link(user) }),
        queryClient.invalidateQueries({ queryKey: appStatusQueryKey }),
      ]);
      done();
    },
    onSettled: () => setBusy(false),
  });
  const [copied, setCopied] = useState(false);
  // 首次编辑时将默认值与 revision 一起冻结，后台刷新不能为旧草稿换上新版本号。
  const [draftBase, setDraftBase] = useState<typeof config.data>();
  const settings = draftBase ?? config.data;
  const query = review ? pending : site ? config : link;
  const state = toSettingsReadState<unknown>(query);
  // 回调标记只决定打开哪种弹窗。确认动作必须与本次读取到的服务端事务用途一致。
  const wrongPurpose = review && pending.data !== undefined && pending.data.purpose !== (site ? "test" : "link");
  if ((state.error && (!state.hasData || review)) || wrongPurpose) {
    return (
      <div className="h5-mobile-sheet-scroll p-4 sm:px-6">
        <ManagerReadError state={state} message={t(wrongPurpose ? "auth.oidcExpired" : oidcErrorKey(state.error))} />
      </div>
    );
  }
  if (!state.hasData) return <OidcFormLayout site={site} review={review} enabled={enabled} />;

  const locked = disabled || action.isPending || !!state.error;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locked) return;
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "");
    if (review) {
      action.mutate({ run: site ? oidcService.enable : oidcService.confirm });
    } else if (site && settings) {
      action.mutate({
        run: () => oidcService.test({
          issuer: value("issuer"),
          clientId: value("clientId"),
          secret: value("secret"),
          revision: settings.revision,
        }),
      });
    } else if (!site && link.data) {
      const operation = link.data.issuer ? oidcService.unlink : oidcService.bind;
      action.mutate({ run: () => operation(value("password")) });
    }
  };
  const copyCallback = async (callback: string) => {
    try {
      await navigator.clipboard.writeText(callback);
      setCopied(true);
    } catch {
      toast.error(t("settings.oidcCopyFailed"));
    }
  };
  const renderControl = (name: OidcFieldName, { id, describedBy }: FormFieldRenderProps) => {
    if (name === "callback" && settings) return (
      <div className="flex min-w-0 gap-2">
        <Input
          id={id}
          className="min-w-0"
          aria-describedby={describedBy}
          readOnly
          value={settings.callback}
          onFocus={(event) => event.target.select()}
        />
        <Button type="button" variant="outline" onClick={() => void copyCallback(settings.callback)}>
          {copied ? t("settings.oidcCopied") : t("settings.oidcCopy")}
        </Button>
      </div>
    );
    const secret = name === "secret";
    const password = name === "password";
    return (
      <Input
        key={password ? link.data?.issuer : name}
        id={id}
        aria-describedby={describedBy}
        name={name}
        type={secret || password ? "password" : name === "issuer" ? "url" : "text"}
        autoComplete={password ? "current-password" : secret ? "new-password" : "off"}
        defaultValue={name === "issuer" || name === "clientId" ? settings?.[name] : undefined}
        required={!secret || !settings?.secretConfigured}
        placeholder={secret && settings?.secretConfigured ? t("settings.oidcSavedSecret") : undefined}
        maxLength={name === "issuer" ? 2048 : name === "clientId" ? 512 : 4096}
      />
    );
  };
  const disabling = action.isPending && action.variables.secondary === true;
  return (
    <OidcFormLayout
      site={site}
      review={review}
      enabled={settings?.enabled}
      renderControl={renderControl}
      linkedIssuer={link.data?.issuer}
      summary={pending.data && {
        issuer: pending.data.issuer, identifier: site ? pending.data.clientId : pending.data.subject,
      }}
      disabled={disabled || action.isPending}
      onSubmit={submit}
      onChange={site && !review ? () => setDraftBase(settings) : undefined}
      notice={state.error ? <ManagerReadError state={state} stale className="mb-4" /> : action.isError ? (
        <p role="alert" className="mb-4 text-sm text-destructive">{t(oidcErrorKey(action.error))}</p>
      ) : null}
      actionsDisabled={locked}
      submitting={action.isPending && !disabling}
      disabling={disabling}
      onDisable={() => {
        if (settings?.enabled && !locked) {
          action.mutate({ secondary: true, run: () => oidcService.disable(settings.revision) });
        }
      }}
    />
  );
}

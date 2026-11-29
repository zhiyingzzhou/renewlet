import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { createDeferred } from "@/test/deferred";
import { OidcCard } from "./oidc-card";
import { oidcKeys, oidcService } from "@/services/oidc-service";

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/settings");
});

function renderCard(site: boolean) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OidcCard site={site} enabled={false} />
    </QueryClientProvider>,
  );
  return client;
}

it.each([true, false])(
  "requires explicit confirmation after the provider returns (site=%s)",
  async (site) => {
    const purpose = site ? "test" : "link";
    window.history.replaceState(
      null,
      "",
      "/settings?oidc=" + purpose + (site ? "#settings-access-security" : "#settings-account"),
    );
    const request = createDeferred<Awaited<ReturnType<typeof oidcService.review>>>();
    vi.spyOn(oidcService, "review").mockReturnValue(request.promise);
    const commit = site
      ? vi.spyOn(oidcService, "enable").mockResolvedValue({})
      : vi.spyOn(oidcService, "confirm").mockResolvedValue();
    renderCard(site);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("status")).toHaveClass("sr-only");
    expect(dialog.querySelector("input")).toBeNull();
    expect(within(dialog).getAllByRole("button")).toHaveLength(1);
    await act(async () => request.resolve({
      purpose, issuer: "https://id.example", clientId: "client", subject: "external-person",
    }));
    expect(await within(dialog).findByText(site ? "client" : "external-person")).toBeInTheDocument();
    expect(window.location.search).toBe("");
    expect(commit).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: site ? "保存并启用" : "确认绑定" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(commit).toHaveBeenCalledTimes(1);
  },
);

it("retries a failed binding read in place and cancels a read when the dialog closes", async () => {
  const user = userEvent.setup();
  const request = createDeferred<{ issuer: string }>();
  const read = vi.spyOn(oidcService, "link").mockRejectedValueOnce(new Error()).mockReturnValue(request.promise);
  renderCard(false);
  const trigger = screen.getByRole("button", { name: "管理绑定" });
  await user.click(trigger);
  const dialog = screen.getByRole("dialog");
  await within(dialog).findByRole("alert");
  expect(dialog.querySelector("input")).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "重试" }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  const signal = read.mock.calls[1]![0];
  expect(within(dialog).queryByRole("button", { name: "前往提供方绑定" })).toBeNull();
  await user.click(within(dialog).getByRole("button", { name: "关闭" }));
  await waitFor(() => expect(signal.aborted).toBe(true));

  const reopened = createDeferred<{ issuer: string }>();
  read.mockReturnValue(reopened.promise);
  await user.click(trigger);
  const next = screen.getByRole("dialog");
  expect(within(next).getByRole("status")).toHaveClass("sr-only");
  await act(async () => request.resolve({ issuer: "https://old.example" }));
  expect(next).not.toHaveTextContent("https://old.example");
  await act(async () => reopened.resolve({ issuer: "" }));
  expect(await within(next).findByText("尚未绑定提供方")).toBeVisible();
  expect(within(next).getByRole("button", { name: "前往提供方绑定" })).toBeEnabled();
  expect(read).toHaveBeenCalledTimes(3);
});

it("preserves typed fields and their revision across a failed background refresh and retry", async () => {
  const user = userEvent.setup();
  const initial = {
    enabled: false, callback: "https://app.example/callback", issuer: "https://id.example",
    clientId: "first", secretConfigured: true, revision: "rev-1",
  };
  const read = vi.spyOn(oidcService, "settings").mockResolvedValueOnce(initial);
  const test = vi.spyOn(oidcService, "test").mockResolvedValue();
  const client = renderCard(true);
  await user.click(screen.getByRole("button", { name: "配置单点登录" }));
  const dialog = screen.getByRole("dialog");
  const field = await within(dialog).findByDisplayValue("first");
  await user.type(field, "-draft");
  read.mockRejectedValueOnce(new Error());
  await act(async () => { await client.invalidateQueries({ queryKey: oidcKeys.site }); });
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("未更新");
  expect(field).toHaveValue("first-draft");
  expect(within(dialog).getByRole("button", { name: "测试登录" })).toBeDisabled();
  read.mockResolvedValue({ ...initial, clientId: "other", revision: "rev-2" });
  await user.click(within(dialog).getByRole("button", { name: "重试" }));
  const submit = within(dialog).getByRole("button", { name: "测试登录" });
  await waitFor(() => expect(submit).toBeEnabled());
  expect(within(dialog).queryByRole("status")).toBeNull();
  await user.click(submit);
  expect(test).toHaveBeenCalledWith({
    issuer: initial.issuer, clientId: "first-draft", secret: "", revision: "rev-1",
  });
});

it("requires the server review to match the return flow", async () => {
  window.history.replaceState(null, "", "/settings?oidc=test#settings-access-security");
  vi.spyOn(oidcService, "review").mockResolvedValue({
    purpose: "link", issuer: "https://id.example", clientId: "client", subject: "other",
  });
  const enable = vi.spyOn(oidcService, "enable");
  renderCard(true);
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByRole("alert")).toBeVisible();
  expect(within(dialog).queryByRole("button", { name: "保存并启用" })).toBeNull();
  expect(dialog).not.toHaveTextContent("https://id.example");
  expect(enable).not.toHaveBeenCalled();
});

it("shows progress on the active action and restores the draft after a failed submit", async () => {
  const user = userEvent.setup();
  vi.spyOn(oidcService, "settings").mockResolvedValue({
    enabled: true, callback: "https://app.example/callback", issuer: "https://id.example",
    clientId: "client", secretConfigured: true, revision: "rev-1",
  });
  const operation = createDeferred<void>();
  vi.spyOn(oidcService, "disable").mockImplementation(async () => {
    await operation.promise;
    throw new Error("unavailable");
  });
  renderCard(true);
  await user.click(screen.getByRole("button", { name: "配置单点登录" }));
  const dialog = screen.getByRole("dialog");
  const disable = await within(dialog).findByRole("button", { name: "停用单点登录" });
  const submit = within(dialog).getByRole("button", { name: "测试登录" });
  const close = within(dialog).getByRole("button", { name: "关闭" });
  const field = within(dialog).getByDisplayValue("client");
  await user.type(field, "-draft");
  await user.click(disable);
  expect(disable).toHaveAttribute("aria-busy", "true");
  expect(submit).toBeDisabled();
  expect(field).toBeDisabled();
  expect(close).toBeDisabled();
  expect(within(dialog).queryByRole("status")).toBeNull();
  await act(async () => operation.resolve());
  await within(dialog).findByRole("alert");
  expect(close).toBeEnabled();
  expect(field).toHaveValue("client-draft");
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { oidcService } from "@/services/oidc-service";
import { createDeferred } from "@/test/deferred";
import { OidcCard } from "./oidc-card";

const moduleGate = createDeferred<void>();
vi.mock("./oidc-form", async (original) => {
  await moduleGate.promise;
  return original();
});

it("keeps the configuration fields, footer and focus in place across code and data loading", async () => {
  const request = createDeferred<Awaited<ReturnType<typeof oidcService.settings>>>();
  const read = vi.spyOn(oidcService, "settings").mockReturnValue(request.promise);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const user = userEvent.setup();
  render(<QueryClientProvider client={client}><OidcCard site enabled /></QueryClientProvider>);
  const trigger = screen.getByRole("button", { name: "配置单点登录" });
  await user.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "配置单点登录" });
  const heading = within(dialog).getByRole("heading");
  const labels = () => Array.from(dialog.querySelectorAll("form label"), (label) => label.textContent);
  const expectLoading = () => {
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(within(dialog).getByRole("status")).toHaveClass("sr-only");
    expect(labels()).toHaveLength(4);
    expect(dialog.querySelectorAll(".animate-pulse")).toHaveLength(7);
    expect(dialog.querySelector("input")).toBeNull();
    expect(within(dialog).getAllByRole("button")).toHaveLength(1);
    expect(heading).toHaveFocus();
  };
  expectLoading();
  const pendingLabels = labels();
  expect(read).not.toHaveBeenCalled();

  await act(async () => moduleGate.resolve());
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expectLoading();

  await act(async () => request.resolve({
    enabled: true, callback: "https://app.example/callback", issuer: "https://id.example",
    clientId: "client", secretConfigured: true, revision: "rev-1",
  }));
  await within(dialog).findByRole("button", { name: "测试登录" });
  expect(labels()).toEqual(pendingLabels);
  expect(within(dialog).queryByRole("status")).toBeNull();
  expect(dialog.querySelector(".animate-pulse")).toBeNull();
  expect(heading).toHaveFocus();
  await user.tab();
  expect(within(dialog).getByLabelText("回调地址")).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog")).toBe(dialog);
  await user.click(within(dialog).getByRole("button", { name: "关闭" }));
  await waitFor(() => expect(trigger).toHaveFocus());
});

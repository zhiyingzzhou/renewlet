import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type AppSettings } from "@/types/subscription";
import { getEmailCopyErrors } from "../application/settings-form-controller-utils";
import { NotificationChannelConfigPanel } from "./notification-channel-config-panel";

function EmailSettings({ initial = DEFAULT_SETTINGS }: { initial?: AppSettings }) {
  const [settings, setSettings] = useState<AppSettings>({ ...initial, enabledChannels: ["email"], smtpPort: "" });
  return (
    <MemoryRouter>
      <NotificationChannelConfigPanel
        channel="email"
        settings={settings}
        savedLocalePreference={DEFAULT_SETTINGS.localePreference}
        emailCopyErrors={getEmailCopyErrors(settings)}
        enabled
        updateSetting={(key, value) => setSettings((previous) => ({ ...previous, [key]: value }))}
        testingChannel={null}
        onTest={vi.fn()}
      />
    </MemoryRouter>
  );
}

describe("email notification settings", () => {
  it("keeps the SMTP port as a bounded NumericInput string", async () => {
    const user = userEvent.setup();
    render(<EmailSettings />);
    const input = screen.getByLabelText<HTMLInputElement>("SMTP 端口");
    expect(input).toHaveAttribute("type", "text");
    expect(input).toHaveAttribute("inputmode", "numeric");
    expect(screen.queryByRole("spinbutton", { name: "SMTP 端口" })).not.toBeInTheDocument();

    await user.type(input, "587");
    expect(input).toHaveValue("587");
    await user.clear(input);
    expect(input).toHaveValue("");
    await user.type(input, "0");
    expect(input).toHaveValue("");
    await user.type(input, "65535");
    expect(input).toHaveValue("65535");
    await user.clear(input);
    await user.type(input, "65536");
    expect(input).not.toHaveValue("65536");
    await user.clear(input);
    await user.type(input, "01");
    expect(input).toHaveValue("1");
    await user.clear(input);
    await user.type(input, "-1.5e3");
    expect(input.value).not.toMatch(/[.\-eE]/);
  });

  it("keeps the existing email controls usable when the API has no email copy fields", () => {
    const { emailSubject, emailIntro, ...previous } = DEFAULT_SETTINGS;
    render(<EmailSettings initial={previous} />);
    expect(screen.getByLabelText("SMTP 端口")).toBeEnabled();
    expect(screen.getByRole("button", { name: "发送测试邮件" })).toBeEnabled();
    expect(screen.queryByText("自定义邮件文案")).not.toBeInTheDocument();
    expect(screen.queryByText("提醒邮件语言")).not.toBeInTheDocument();
  });

  it("keeps the reminder language visible and validates email copy while editing", async () => {
    const user = userEvent.setup();
    render(<EmailSettings />);
    expect(screen.getByText("提醒邮件语言")).toBeVisible();
    expect(screen.getByText("English")).toBeVisible();
    const intro = screen.getByLabelText("邮件引言");
    expect(intro).not.toBeVisible();
    const summary = screen.getByText("自定义邮件文案");
    await user.click(summary);
    const subject = screen.getByLabelText("邮件主题");
    const testButton = screen.getByRole("button", { name: "发送测试邮件" });
    await user.click(subject);
    await user.paste("🌏".repeat(120));
    expect(testButton).toBeEnabled();
    await user.paste("x");
    expect(subject).toHaveAttribute("aria-invalid", "true");
    expect(testButton).toBeDisabled();
    await user.clear(subject);
    await user.click(intro);
    await user.paste("第一行\n{第二行}");
    expect(testButton).toBeEnabled();
    await user.click(summary);
    await user.click(summary);
    expect(intro).toHaveValue("第一行\n{第二行}");
  });
});

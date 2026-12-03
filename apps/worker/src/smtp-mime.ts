const MIME_BOUNDARY = "renewlet-notification-alternative";

/** SMTP 发送层的窄邮件输入；HTML 和 Text 已由 shared 邮件模板生成。 */
export interface SmtpEmail {
  to: string[];
  subject: string;
  text: string;
  html: string;
}

/** 已解析邮箱地址；raw 保留展示名用于 header，address 用于 SMTP envelope。 */
export interface Mailbox {
  raw: string;
  address: string;
}

/** 组装 multipart/alternative 邮件，确保 Cloudflare 邮件与 Go 邮件保持同语义 fallback。 */
export function composeEmail(email: SmtpEmail, from: Mailbox, to: Mailbox[], replyTo: Mailbox | null): string {
  const headers = [
    `From: ${formatMailboxHeader(from)}`,
    `To: ${to.map(formatMailboxHeader).join(", ")}`,
    `Subject: ${encodeHeader(email.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${MIME_BOUNDARY}"`,
  ];
  if (replyTo) headers.splice(2, 0, `Reply-To: ${formatMailboxHeader(replyTo)}`);
  // Cloudflare 邮件彻底切到 Go 同语义 HTML+Text；纯文本只作为 multipart fallback 保留。
  return `${headers.join("\r\n")}\r\n\r\n${composeAlternativeBody(email)}`;
}

/** SMTP DATA 阶段要求以额外点号转义正文行首点号，避免提前结束邮件体。 */
export function dotStuff(value: string): string {
  return normalizeCrlf(value)
    .split("\r\n")
    .map((line) => (line.startsWith(".") ? `.${line}` : line))
    .join("\r\n");
}

export function base64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function composeAlternativeBody(email: SmtpEmail): string {
  // 两个正文都可能含用户输入的长行或 MIME 分隔符。Base64 折行后可经 7-bit SMTP 原样还原。
  const part = (type: string, content: string) => [
    `--${MIME_BOUNDARY}`,
    `Content-Type: text/${type}; charset=UTF-8`,
    "Content-Transfer-Encoding: base64",
    "",
    base64Utf8(normalizeCrlf(content)).match(/.{1,76}/g)?.join("\r\n") ?? "",
  ].join("\r\n");
  return [
    part("plain", email.text),
    part("html", email.html),
    `--${MIME_BOUNDARY}--`,
    "",
  ].join("\r\n");
}

function formatMailboxHeader(mailbox: Mailbox): string {
  const display = mailbox.raw.endsWith(">") ? mailbox.raw.slice(0, mailbox.raw.lastIndexOf("<")).trim().replace(/^"|"$/g, "") : "";
  if (!display) return mailbox.address;
  return `${encodeHeader(display)} <${mailbox.address}>`;
}

function normalizeCrlf(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, "\r\n");
}

function encodeHeader(value: string): string {
  const safe = sanitizeHeader(value);
  if (/^[\x20-\x7E]{0,66}$/.test(safe) && !safe.includes("=?")) return safe;
  // RFC 2047 的 encoded-word 不得跨字符或超过 75 字符；39 个 UTF-8 字节为首行的字段名留出空间。
  const words: string[] = [];
  const encoder = new TextEncoder();
  let chunk = "";
  let bytes = 0;
  for (const character of safe) {
    const size = encoder.encode(character).length;
    if (bytes + size > 39) {
      words.push(`=?UTF-8?B?${base64Utf8(chunk)}?=`);
      chunk = "";
      bytes = 0;
    }
    chunk += character;
    bytes += size;
  }
  words.push(`=?UTF-8?B?${base64Utf8(chunk)}?=`);
  return words.join("\r\n ");
}

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

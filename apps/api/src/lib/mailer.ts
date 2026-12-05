// Outgoing email over SMTP (any provider). SMTP_URL unset: email is off and sends are reported as not configured.
// SMTP_URL=test:outbox keeps messages in memory instead (the tests read `outbox`).
import nodemailer, { type Transporter } from "nodemailer";
import { env } from "../env.ts";

export interface Mail {
  to: string[];
  subject: string;
  html: string;
  text: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

/** Messages "sent" with SMTP_URL=test:outbox. */
export const outbox: Mail[] = [];

let transport: Transporter | null = null;

/** Read on every use, so tests (and a restart-free config change) see the current value. */
const smtpUrl = () => process.env.SMTP_URL ?? env.smtpUrl;

export const emailConfigured = () => !!smtpUrl();

export async function sendMail(mail: Mail) {
  const url = smtpUrl();
  if (!url) throw new Error("Email is not set up on this server (SMTP_URL)");
  if (url.startsWith("test:")) {
    if (url === "test:fail") throw new Error("Test mail server refused the message");
    outbox.push(mail);
    return;
  }
  transport ??= nodemailer.createTransport(url);
  await transport.sendMail({ from: env.mailFrom, to: mail.to.join(", "), subject: mail.subject, html: mail.html, text: mail.text, attachments: mail.attachments });
}

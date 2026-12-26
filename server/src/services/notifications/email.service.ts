import { Resend } from "resend";
import crypto from "crypto";
import fs from "fs";
import { PermanentDeliveryError } from "./delivery-error.js";

/** The SDK has no time limit. A stalled request would block a scheduler and shutdown. */
const REQUEST_TIMEOUT_MS = 20 * 1000;

interface SendEmailOptions {
  to: string;
  subject: string;
  html: string;
  attachments?: {
    filename: string;
    path: string;
  }[];
  /**
   * Resend sends equal emails with the same key only once in 24 hours, also if
   * an earlier answer was lost.
   */
  idempotencyKey?: string;
}

/** Resend refuses a known key with other content, so changed content gets its own key. */
const withContentHash = (key: string, parts: string[], attachments: { content: Buffer }[] = []) => {
  const hash = crypto.createHash("sha256").update(JSON.stringify(parts));
  for (const { content } of attachments) hash.update(content);
  return `${key}:${hash.digest("hex").slice(0, 32)}`;
};

export const sendEmail = async ({
  to,
  subject,
  html,
  attachments,
  idempotencyKey,
}: SendEmailOptions) => {
  const apiKey = process.env.RESEND_API_KEY;

  if (!apiKey) {
    throw new Error("Resend API configuration is incomplete");
  }

  const resend = new Resend(apiKey);
  const from = process.env.EMAIL_FROM || "onboarding@resend.dev";

  const emailAttachments = attachments?.map((attachment) => ({
    filename: attachment.filename,
    content: fs.readFileSync(attachment.path),
  }));

  const request = resend.emails.send(
    {
      from,
      to,
      subject,
      html,
      ...(emailAttachments?.length ? { attachments: emailAttachments } : {}),
    },
    idempotencyKey ? { idempotencyKey: withContentHash(idempotencyKey, [from, to, subject, html], emailAttachments) } : undefined
  );

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Resend did not answer in time")), REQUEST_TIMEOUT_MS);
  });
  const { data, error } = await Promise.race([request, timeout]).finally(() => clearTimeout(timer));

  if (error) {
    // Invalid request, such as an address that cannot exist.
    if (error.statusCode === 400 || error.statusCode === 422) {
      throw new PermanentDeliveryError(error.message);
    }
    throw new Error(error.message);
  }

  return {
    success: true,
    messageId: data?.id,
  };
};

export const verifySMTPConnection = async () => {
  if (!process.env.RESEND_API_KEY) {
    throw new Error("Resend API configuration is incomplete");
  }

  return { success: true };
};

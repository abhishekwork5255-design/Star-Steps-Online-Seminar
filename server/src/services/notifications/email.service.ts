import { Resend } from "resend";
import fs from "fs";

interface SendEmailOptions {
  to: string;
  subject: string;
  html: string;
  attachments?: {
    filename: string;
    path: string;
  }[];
}

export const sendEmail = async ({
  to,
  subject,
  html,
  attachments,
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

  const { data, error } = await resend.emails.send({
    from,
    to,
    subject,
    html,
    ...(emailAttachments?.length ? { attachments: emailAttachments } : {}),
  });

  if (error) {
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

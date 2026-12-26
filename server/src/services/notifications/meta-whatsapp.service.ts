import { PermanentDeliveryError, UncertainDeliveryError } from "./delivery-error.js";

/** Meta codes for a rejected message: bad parameter or unusable template. */
const PERMANENT_META_CODES = new Set([100, 131008, 131009, 132000, 132001, 132012]);

/** A request without an answer would block the scheduler and shutdown. */
const REQUEST_TIMEOUT_MS = 10 * 1000;

export const isWhatsAppDryRun = () =>
  process.env.WHATSAPP_DRY_RUN !== "false";

export const normalizeWhatsAppDestination = (destination: string) => {
  let formatted = destination.trim().replace(/[^\d]/g, "");
  if (/^0\d{9,14}$/.test(formatted)) formatted = `91${formatted.slice(1)}`;
  if (/^\d{10}$/.test(formatted)) formatted = `91${formatted}`;
  return formatted;
};

const postToMeta = async (url: string, init: RequestInit) => {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new UncertainDeliveryError("Meta did not answer in time. The message may have been delivered.");
    }
    throw error;
  }
};

interface MetaDocumentHeader {
  url: string;
  filename: string;
}

interface MetaButtonParameter {
  index: number;
  suffix: string;
}

interface MetaTemplateOptions {
  destination: string;
  templateName: string;
  languageCode?: string;
  bodyParameters?: string[];
  documentHeader?: MetaDocumentHeader;
  button?: MetaButtonParameter;
}

export const sendMetaWhatsAppTemplate = async ({
  destination,
  templateName,
  languageCode = "en_US",
  bodyParameters = [],
  documentHeader,
  button,
}: MetaTemplateOptions) => {
  if (isWhatsAppDryRun()) {
    throw new Error(`WhatsApp live delivery is disabled (WHATSAPP_DRY_RUN=true): ${templateName}`);
  }

  const accessToken = process.env.META_WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  const apiVersion = process.env.META_WHATSAPP_API_VERSION;

  if (!accessToken || !phoneNumberId || !apiVersion) {
    throw new Error("Meta WhatsApp configuration is incomplete");
  }

  const formattedPhone = normalizeWhatsAppDestination(destination);

  if (!/^\d{8,15}$/.test(formattedPhone)) {
    throw new PermanentDeliveryError("Invalid destination phone number");
  }

  if (!/^[a-z0-9_]+$/.test(templateName)) {
    throw new Error("Invalid WhatsApp template name");
  }

  const components: Record<string, unknown>[] = [];

  if (documentHeader) {
    components.push({
      type: "header",
      parameters: [
        {
          type: "document",
          document: {
            link: documentHeader.url,
            filename: documentHeader.filename,
          },
        },
      ],
    });
  }

  if (bodyParameters.length > 0) {
    components.push({
      type: "body",
      parameters: bodyParameters.map((value) => ({
        type: "text",
        text: String(value),
      })),
    });
  }

  if (button) {
    components.push({
      type: "button",
      sub_type: "url",
      index: String(button.index),
      parameters: [
        {
          type: "text",
          text: button.suffix,
        },
      ],
    });
  }

  const response = await postToMeta(
    `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: formattedPhone,
        type: "template",
        template: {
          name: templateName,
          language: {
            code: languageCode,
          },
          ...(components.length > 0 ? { components } : {}),
        },
      }),
    }
  );

  const responseText = await response.text();

  let result: unknown;

  try {
    result = JSON.parse(responseText);
  } catch {
    result = responseText;
  }

  if (!response.ok) {
    const parsed = typeof result === "object" && result !== null
      ? result as { error?: { code?: number; message?: string } }
      : undefined;
    const code = parsed?.error?.code;
    const description = parsed?.error?.message || responseText;
    const message = `Meta WhatsApp API failed (${response.status}${code ? `, code ${code}` : ""}): ${description}`;
    throw code && PERMANENT_META_CODES.has(code)
      ? new PermanentDeliveryError(message)
      : new Error(message);
  }

  const parsedResponse = result as {
    messages?: Array<{ id?: string }>;
  };
  const providerMessageId = parsedResponse.messages?.[0]?.id;
  if (!providerMessageId) {
    throw new Error("Meta WhatsApp API accepted the request but returned no message ID");
  }

  return {
    success: true,
    providerMessageId,
    destination: formattedPhone,
    response: result,
  };
};

// Backward-compatible text message sender for existing test scripts.
interface MetaWhatsAppTextOptions {
  destination: string;
  message: string;
}

export const sendMetaWhatsApp = async ({
  destination,
  message,
}: MetaWhatsAppTextOptions) => {
  if (isWhatsAppDryRun()) {
    throw new Error("WhatsApp live delivery is disabled (WHATSAPP_DRY_RUN=true)");
  }

  const accessToken = process.env.META_WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  const apiVersion = process.env.META_WHATSAPP_API_VERSION;

  if (!accessToken || !phoneNumberId || !apiVersion) {
    throw new Error("Meta WhatsApp configuration is incomplete");
  }

  const formattedPhone = normalizeWhatsAppDestination(destination);

  if (!/^\d{8,15}$/.test(formattedPhone)) {
    throw new Error("Invalid destination phone number");
  }

  const response = await postToMeta(
    `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: formattedPhone,
        type: "text",
        text: {
          preview_url: false,
          body: message,
        },
      }),
    }
  );

  const responseText = await response.text();

  if (!response.ok) {
    let result: unknown = responseText;
    try { result = JSON.parse(responseText); } catch {}
    const parsed = typeof result === "object" && result !== null
      ? result as { error?: { code?: number; message?: string } }
      : undefined;
    throw new Error(`Meta WhatsApp API failed (${response.status}${parsed?.error?.code ? `, code ${parsed.error.code}` : ""}): ${parsed?.error?.message || responseText}`);
  }

  const result = JSON.parse(responseText);
  const providerMessageId = result.messages?.[0]?.id;
  if (!providerMessageId) {
    throw new Error("Meta WhatsApp API accepted the request but returned no message ID");
  }

  return {
    success: true,
    providerMessageId,
    destination: formattedPhone,
    response: result,
  };
};

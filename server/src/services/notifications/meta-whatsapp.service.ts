export const isWhatsAppDryRun = () =>
  process.env.WHATSAPP_DRY_RUN !== "false";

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
    console.log(`[WhatsApp DRY RUN] Template suppressed: ${templateName}`);
    return { success: true, dryRun: true };
  }

  const accessToken = process.env.META_WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  const apiVersion = process.env.META_WHATSAPP_API_VERSION;

  if (!accessToken || !phoneNumberId || !apiVersion) {
    throw new Error("Meta WhatsApp configuration is incomplete");
  }

  const formattedPhone = destination.replace(/\D/g, "");

  if (!/^\d{8,15}$/.test(formattedPhone)) {
    throw new Error("Invalid destination phone number");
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

  const response = await fetch(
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
    throw new Error(
      `Meta WhatsApp API failed (${response.status}): ${responseText}`
    );
  }

  return {
    success: true,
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
    console.log("[WhatsApp DRY RUN] Text message suppressed.");
    return { success: true, dryRun: true };
  }

  const accessToken = process.env.META_WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  const apiVersion = process.env.META_WHATSAPP_API_VERSION;

  if (!accessToken || !phoneNumberId || !apiVersion) {
    throw new Error("Meta WhatsApp configuration is incomplete");
  }

  const formattedPhone = destination.replace(/\D/g, "");

  if (!/^\d{8,15}$/.test(formattedPhone)) {
    throw new Error("Invalid destination phone number");
  }

  const response = await fetch(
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
    throw new Error(
      `Meta WhatsApp API failed (${response.status}): ${responseText}`
    );
  }

  return {
    success: true,
    response: JSON.parse(responseText),
  };
};

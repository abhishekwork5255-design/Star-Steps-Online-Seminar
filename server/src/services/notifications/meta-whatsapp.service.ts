
interface MetaWhatsAppOptions {
  destination: string;
  message: string;
}

export const sendMetaWhatsApp = async ({
  destination,
  message,
}: MetaWhatsAppOptions) => {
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


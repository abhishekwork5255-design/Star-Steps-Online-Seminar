interface SendWhatsAppOptions {
  destination: string;
  userName: string;
  templateParams: string[];
  media?: {
    url: string;
    filename: string;
  };
}

export const sendWhatsApp = async ({
  destination,
  userName,
  templateParams,
  media,
}: SendWhatsAppOptions) => {
  const apiKey = process.env.AISENSY_API_KEY;
  const campaignName = process.env.AISENSY_CAMPAIGN_NAME;

  if (!apiKey || !campaignName) {
    throw new Error("AiSensy configuration is incomplete");
  }

  const formattedPhone = destination.replace(/[^\d+]/g, "");

  const response = await fetch(
    "https://backend.aisensy.com/campaign/t1/api/v2",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        apiKey,
        campaignName,
        destination: formattedPhone,
        userName,
        source: "Star Steps Website Registration",
        templateParams,
        media: media
          ? {
              url: media.url,
              filename: media.filename,
            }
          : {},
        tags: [],
        attributes: {},
      }),
    }
  );

  const responseText = await response.text();

  if (!response.ok) {
    throw new Error(
      `AiSensy API failed (${response.status}): ${responseText}`
    );
  }

  return {
    success: true,
    response: responseText,
  };
};

import "dotenv/config";

async function main() {
  const token = process.env.META_WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
  const version = process.env.META_WHATSAPP_API_VERSION;
  const recipient = process.env.META_WHATSAPP_TEST_RECIPIENT;

  if (!token || !phoneId || !version || !recipient) {
    throw new Error("Meta WhatsApp configuration is incomplete");
  }

  const response = await fetch(
    `https://graph.facebook.com/${version}/${phoneId}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: recipient.replace(/\D/g, ""),
        type: "template",
        template: {
          name: "starsteps_test",
          language: {
            code: "en_US",
          },
          components: [
            {
              type: "body",
              parameters: [
                { type: "text", text: "John" },
                { type: "text", text: "your email address" },
              ],
            },
          ],
        },
      }),
    }
  );

  const result = await response.json();

  console.log(
    "Meta Template Test:",
    JSON.stringify(result, null, 2)
  );

  if (!response.ok) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("Test failed:", error.message);
  process.exitCode = 1;
});

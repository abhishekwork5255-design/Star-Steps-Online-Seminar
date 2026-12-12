import "dotenv/config";
import { sendMetaWhatsAppTemplate } from "../services/notifications/meta-whatsapp.service.js";

async function main() {
  if (process.env.WHATSAPP_DRY_RUN !== "false") {
    console.log("WhatsApp DRY RUN: no message sent.");
    return;
  }

  if (process.env.WHATSAPP_LIVE_TEST_APPROVED !== "true") {
    throw new Error("Live test not approved. Set WHATSAPP_LIVE_TEST_APPROVED=true explicitly.");
  }

  const recipient = process.env.META_WHATSAPP_TEST_RECIPIENT;

  if (!recipient) {
    throw new Error("META_WHATSAPP_TEST_RECIPIENT is missing.");
  }

  const result = await sendMetaWhatsAppTemplate({
    destination: recipient,
    templateName: "starsteps_test",
    languageCode: "en_US",
    bodyParameters: ["John", "your email address"],
  });

  console.log("WhatsApp test result:", JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error("Test failed:", error.message);
  process.exitCode = 1;
});

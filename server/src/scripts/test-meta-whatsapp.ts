
import "dotenv/config";
import { sendMetaWhatsApp } from "../services/notifications/meta-whatsapp.service.js";

async function main() {
  const destination = process.env.META_WHATSAPP_TEST_RECIPIENT;

  if (!destination) {
    throw new Error("META_WHATSAPP_TEST_RECIPIENT is missing");
  }

  const result = await sendMetaWhatsApp({
    destination,
    message: "Hello! This is a test message from StarSteps using Meta WhatsApp Cloud API.",
  });

  console.log("Meta WhatsApp test result:", JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error("Meta WhatsApp test failed:", error.message);
  process.exitCode = 1;
});


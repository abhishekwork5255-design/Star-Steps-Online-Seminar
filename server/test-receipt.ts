import { generatePaymentReceipt } from "./src/services/notifications/receipt.service";

async function main() {
  const file = await generatePaymentReceipt({
    studentName: "Abhishek Sharma",
    seminarSlot: "Weekend Seminar",
    amount: 999,
    paymentId: "TEST-PAY-123456",
    registrationId: "TEST-REG-123456",
    email: "abhishekwork.5255@gmail.com",
  });

  console.log("Sample receipt generated:", file);
}

main().catch(console.error);

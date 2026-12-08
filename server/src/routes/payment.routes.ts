import { Router } from "express";
import crypto from "crypto";
import Razorpay from "razorpay";
import Payment from "../models/Payment.js";
import PaymentSettings from "../models/PaymentSettings.js";
import Registration from "../models/Registration.js";
import { sendEmail } from "../services/notifications/email.service.js";
import { sendWhatsApp } from "../services/notifications/whatsapp.service.js";
import { generatePaymentReceipt } from "../services/notifications/receipt.service.js";
import { uploadReceiptToR2 } from "../services/notifications/r2.service.js";
import fs from "fs";
import { requireAdminKey } from "../middleware/adminKey.middleware.js";

const router = Router();

const getRazorpay = () => {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret) {
    throw new Error("Razorpay configuration is incomplete");
  }

  return {
    instance: new Razorpay({ key_id: keyId, key_secret: keySecret }),
    keyId,
    keySecret,
  };
};

// PUBLIC: Fetch current fee for displaying on registration UI
router.get("/fee", async (_req, res) => {
  try {
    let settings = await PaymentSettings.findOne();

    if (!settings) {
      settings = await PaymentSettings.create({ seminarFee: 99 });
    }

    res.json({
      success: true,
      fee: settings.seminarFee,
      currency: settings.currency,
    });
  } catch {
    res.status(500).json({ success: false, message: "Unable to fetch seminar fee" });
  }
});

// ADMIN: Get payment settings
router.get("/settings", requireAdminKey, async (_req, res) => {
  try {
    let settings = await PaymentSettings.findOne();

    if (!settings) {
      settings = await PaymentSettings.create({ seminarFee: 99 });
    }

    res.json({ success: true, settings });
  } catch {
    res.status(500).json({ success: false, message: "Unable to load payment settings" });
  }
});

// ADMIN: Update payment fee
router.put("/settings", requireAdminKey, async (req, res) => {
  try {
    const seminarFee = Number(req.body.seminarFee);

    if (!Number.isFinite(seminarFee) || seminarFee < 1 || seminarFee > 100000) {
      return res.status(400).json({
        success: false,
        message: "Seminar fee must be between 1 and 100000",
      });
    }

    let settings = await PaymentSettings.findOne();

    if (!settings) {
      settings = await PaymentSettings.create({ seminarFee });
    } else {
      settings.seminarFee = seminarFee;
      await settings.save();
    }

    res.json({ success: true, settings });
  } catch {
    res.status(500).json({ success: false, message: "Unable to update payment settings" });
  }
});

// PUBLIC: Create Razorpay order for an existing registration
router.post("/create-order", async (req, res) => {
  try {
    const { registrationId } = req.body;

    if (!registrationId) {
      return res.status(400).json({
        success: false,
        message: "Registration ID is required",
      });
    }

    const registration = await Registration.findById(registrationId);

    if (!registration) {
      return res.status(404).json({
        success: false,
        message: "Registration not found",
      });
    }

    // Avoid creating another order if an already paid payment exists
    const alreadyPaid = await Payment.findOne({
      registrationId,
      status: "paid",
    });

    if (alreadyPaid) {
      return res.status(409).json({
        success: false,
        message: "This registration is already paid",
      });
    }

    let settings = await PaymentSettings.findOne();

    if (!settings) {
      settings = await PaymentSettings.create({ seminarFee: 99 });
    }

    const { instance, keyId } = getRazorpay();

    const order = await instance.orders.create({
      amount: Math.round(settings.seminarFee * 100),
      currency: settings.currency || "INR",
      receipt: `seminar_${registrationId}_${Date.now()}`,
    });

    await Payment.create({
      registrationId,
      razorpayOrderId: order.id,
      amount: settings.seminarFee,
      currency: settings.currency || "INR",
      status: "created",
    });

    res.json({
      success: true,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId,
    });
  } catch (error) {
    console.error("Create payment order error:", error);
    res.status(500).json({
      success: false,
      message: "Unable to create payment order",
    });
  }
});

// PUBLIC: Verify Razorpay payment and send receipt
router.post("/verify", async (req, res) => {
  try {
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({
        success: false,
        message: "Payment verification details are incomplete",
      });
    }

    const { instance, keySecret } = getRazorpay();

    const expectedSignature = crypto
      .createHmac("sha256", keySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");

    const signatureBuffer = Buffer.from(razorpay_signature, "hex");
    const expectedBuffer = Buffer.from(expectedSignature, "hex");

    if (
      signatureBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment signature verification failed",
      });
    }

    const payment = await Payment.findOne({
      razorpayOrderId: razorpay_order_id,
    });

    if (!payment) {
      return res.status(404).json({
        success: false,
        message: "Payment order not found",
      });
    }

    if (payment.status === "paid") {
      const existingRegistration = await Registration.findById(payment.registrationId);

      return res.json({
        success: true,
        message: "Payment already verified",
        confirmation: {
          registrationId: String(payment.registrationId),
          studentName: existingRegistration?.studentName || "",
          email: existingRegistration?.email || "",
          phone: existingRegistration?.phone || "",
          seminarSlot: existingRegistration?.seminarSlot || "",
          amount: payment.amount,
          currency: payment.currency,
          paymentId: payment.razorpayPaymentId,
          status: payment.status,
        },
      });
    }

    // Fetch authoritative payment details directly from Razorpay
    const razorpayPayment = await instance.payments.fetch(razorpay_payment_id);

    if (
      razorpayPayment.order_id !== razorpay_order_id ||
      razorpayPayment.amount !== Math.round(payment.amount * 100) ||
      razorpayPayment.currency !== payment.currency ||
      razorpayPayment.status !== "captured"
    ) {
      return res.status(400).json({
        success: false,
        message: "Payment details do not match or payment is not captured",
      });
    }

    payment.razorpayPaymentId = razorpay_payment_id;
    payment.status = "paid";
    await payment.save();

    const registration = await Registration.findById(payment.registrationId);

    if (registration) {
      const escapeHtml = (value: unknown) =>
        String(value ?? "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#39;");

      if (!payment.receiptEmailSent || !payment.receiptWhatsAppSent) {
        let receiptPath: string | undefined;

        try {
          receiptPath = await generatePaymentReceipt({
            studentName: registration.studentName,
            seminarSlot: registration.seminarSlot,
            amount: payment.amount,
            paymentId: razorpay_payment_id,
            registrationId: String(payment.registrationId),
            email: registration.email,
          });

          let receiptMediaUrl: string | undefined;

          if (!payment.receiptWhatsAppSent) {
            const uploadedReceipt = await uploadReceiptToR2(
              receiptPath,
              razorpay_payment_id
            );
            receiptMediaUrl = uploadedReceipt.url;
          }

          const receiptHtml = `
            <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:24px;color:#222">
              <h2 style="color:#1677d2">Star Steps - Payment Receipt</h2>
              <p>Dear ${escapeHtml(registration.studentName)},</p>
              <p>Your seminar registration payment has been successfully received.</p>
              <table style="border-collapse:collapse;width:100%">
                <tr><td style="padding:10px;border:1px solid #ddd"><b>Student</b></td><td style="padding:10px;border:1px solid #ddd">${escapeHtml(registration.studentName)}</td></tr>
                <tr><td style="padding:10px;border:1px solid #ddd"><b>Seminar</b></td><td style="padding:10px;border:1px solid #ddd">${escapeHtml(registration.seminarSlot)}</td></tr>
                <tr><td style="padding:10px;border:1px solid #ddd"><b>Amount</b></td><td style="padding:10px;border:1px solid #ddd">₹${escapeHtml(payment.amount)}</td></tr>
                <tr><td style="padding:10px;border:1px solid #ddd"><b>Payment ID</b></td><td style="padding:10px;border:1px solid #ddd">${escapeHtml(razorpay_payment_id)}</td></tr>
                <tr><td style="padding:10px;border:1px solid #ddd"><b>Status</b></td><td style="padding:10px;border:1px solid #ddd">Paid</td></tr>
              </table>
              <p>Your PDF receipt is attached to this email.</p>
              <p>Thank you for registering with Star Steps!</p>
            </div>
          `;

          if (!payment.receiptEmailSent) {
            try {
              await sendEmail({
                to: registration.email,
                subject: "Star Steps Seminar - Payment Receipt",
                html: receiptHtml,
                attachments: [
                  {
                    filename: `StarSteps-Receipt-${razorpay_payment_id}.pdf`,
                    path: receiptPath,
                  },
                ],
              });

              payment.receiptEmailSent = true;
              await payment.save();
            } catch (emailError) {
              console.error("Payment receipt email failed:", emailError);
            }
          }

          if (!payment.receiptWhatsAppSent && receiptMediaUrl) {
            try {
              await sendWhatsApp({
                destination: registration.phone,
                userName: registration.studentName,
                templateParams: [
                  registration.studentName,
                  registration.seminarSlot,
                  String(payment.amount),
                  razorpay_payment_id,
                ],
                media: {
                  url: receiptMediaUrl,
                  filename: `StarSteps-Receipt-${razorpay_payment_id}.pdf`,
                },
              });

              payment.receiptWhatsAppSent = true;
              await payment.save();
            } catch (whatsappError) {
              console.error("Payment receipt WhatsApp failed:", whatsappError);
            }
          }

          payment.receiptSent =
            payment.receiptEmailSent && payment.receiptWhatsAppSent;
          await payment.save();
        } catch (receiptError) {
          console.error("Receipt generation/upload failed:", receiptError);
        } finally {
          if (receiptPath) {
            try {
              fs.unlinkSync(receiptPath);
            } catch (cleanupError) {
              console.error("Receipt cleanup failed:", cleanupError);
            }
          }
        }
      }
    }
    res.json({
      success: true,
      message: "Payment verified successfully",
      confirmation: {
        registrationId: String(payment.registrationId),
        studentName: registration?.studentName || "",
        email: registration?.email || "",
        phone: registration?.phone || "",
        seminarSlot: registration?.seminarSlot || "",
        amount: payment.amount,
        currency: payment.currency,
        paymentId: razorpay_payment_id,
        status: payment.status,
      },
    });
  } catch (error) {
    console.error("Payment verification error:", error);
    res.status(500).json({
      success: false,
      message: "Payment verification failed",
    });
  }
});

export default router;

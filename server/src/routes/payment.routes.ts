import { Router } from "express";
import crypto from "crypto";
import Razorpay from "razorpay";
import Payment from "../models/Payment.js";
import PaymentSettings from "../models/PaymentSettings.js";
import Registration from "../models/Registration.js";
import { sendEmail } from "../services/notifications/email.service.js";
import { sendMetaWhatsAppTemplate } from "../services/notifications/meta-whatsapp.service.js";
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

    // Retire older pending payment attempts for this registration.
    await Payment.updateMany(
      { registrationId, status: "created" },
      {
        $set: {
          remindersStopped: true,
          reminderNextAt: null,
          reminderLeaseUntil: null,
          reminderTokenHash: "",
        },
      }
    );

    await Payment.create({
      registrationId,
      razorpayOrderId: order.id,
      amount: settings.seminarFee,
      currency: settings.currency || "INR",
      status: "created",
      reminderNextAt: new Date(Date.now() + 2 * 60 * 1000),
      reminderCount: 0,
      remindersStopped: false,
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


// PUBLIC: Resume payment using a secure, single-use WhatsApp token
router.post("/resume/:token/create-order", async (req, res) => {
  let consumedPaymentId = "";
  let tokenHash = "";

  try {
    const { token } = req.params;

    if (!/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(400).json({
        success: false,
        message: "This payment link is invalid or expired.",
      });
    }

    tokenHash = crypto
      .createHash("sha256")
      .update(token)
      .digest("hex");

    // Atomically consume the token so it cannot create multiple orders.
    const payment = await Payment.findOneAndUpdate(
      {
        reminderTokenHash: tokenHash,
        status: "created",
        remindersStopped: { $ne: true },
      },
      {
        $set: {
          reminderTokenHash: "",
          reminderNextAt: null,
          reminderLeaseUntil: null,
        },
      },
      { returnDocument: "after" }
    );

    if (!payment) {
      return res.status(410).json({
        success: false,
        message: "This payment link has expired. Please contact Star Steps for assistance.",
      });
    }

    consumedPaymentId = String(payment._id);

    const alreadyPaid = await Payment.findOne({
      registrationId: payment.registrationId,
      status: "paid",
    });

    if (alreadyPaid) {
      await Payment.updateMany(
        { registrationId: payment.registrationId },
        {
          $set: {
            remindersStopped: true,
            reminderNextAt: null,
            reminderLeaseUntil: null,
            reminderTokenHash: "",
          },
        }
      );

      return res.status(409).json({
        success: false,
        message: "This registration is already paid.",
      });
    }

    const registration = await Registration.findById(payment.registrationId);

    if (!registration) {
      await Payment.updateMany(
        { registrationId: payment.registrationId },
        {
          $set: {
            remindersStopped: true,
            reminderNextAt: null,
            reminderLeaseUntil: null,
            reminderTokenHash: "",
          },
        }
      );

      return res.status(404).json({
        success: false,
        message: "Registration details could not be found.",
      });
    }

    const { instance, keyId } = getRazorpay();

    const order = await instance.orders.create({
      amount: Math.round(payment.amount * 100),
      currency: payment.currency || "INR",
      receipt: `resume_${String(payment._id)}_${Date.now()}`,
    });

    payment.razorpayOrderId = order.id;
    payment.status = "created";
    payment.remindersStopped = false;
    payment.reminderNextAt = new Date(Date.now() + 60 * 60 * 1000);
    payment.reminderLeaseUntil = null;
    await payment.save();

    return res.json({
      success: true,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId,
      student: {
        name: registration.studentName,
        email: registration.email,
        phone: registration.phone,
      },
    });
  } catch (error) {
    console.error("Resume payment error:", error);

    // Restore the token if order creation failed, allowing the student to retry.
    if (consumedPaymentId) {
      await Payment.updateOne(
        {
          _id: consumedPaymentId,
          reminderTokenHash: "",
          status: "created",
          remindersStopped: { $ne: true },
        },
        {
          $set: {
            reminderTokenHash: tokenHash,
            reminderNextAt: new Date(Date.now() + 5 * 60 * 1000),
            reminderLeaseUntil: null,
          },
        }
      ).catch((restoreError) => {
        console.error("Unable to restore payment token:", restoreError);
      });
    }

    return res.status(500).json({
      success: false,
      message: "Unable to resume payment. Please try again.",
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

    if (
      payment.status === "paid" &&
      payment.razorpayPaymentId &&
      payment.razorpayPaymentId !== razorpay_payment_id
    ) {
      return res.status(409).json({
        success: false,
        message: "This order is already verified with a different payment ID",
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
    payment.remindersStopped = true;
    payment.reminderNextAt = null;
    payment.reminderLeaseUntil = null;
    payment.reminderTokenHash = "";
    await payment.save();

    // Stop and invalidate every reminder token for this registration.
    await Payment.updateMany(
      { registrationId: payment.registrationId },
      {
        $set: {
          remindersStopped: true,
          reminderNextAt: null,
          reminderLeaseUntil: null,
          reminderTokenHash: "",
        },
      }
    );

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
            studentId: registration.studentId || "",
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
                <tr><td style="padding:10px;border:1px solid #ddd"><b>Student ID</b></td><td style="padding:10px;border:1px solid #ddd">${escapeHtml(registration.studentId || "Not assigned")}</td></tr>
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
              const paymentDate = new Intl.DateTimeFormat("en-IN", {
                day: "2-digit",
                month: "2-digit",
                year: "numeric",
                timeZone: "Asia/Kolkata",
              }).format(new Date(razorpayPayment.created_at * 1000));

              await sendMetaWhatsAppTemplate({
                destination: registration.phone,
                templateName: "starsteps_payment_success",
                languageCode: "en",
                bodyParameters: [
                  registration.studentName,
                  String(payment.amount),
                  paymentDate,
                  razorpay_payment_id,
                  razorpayPayment.method || "Online",
                  "Star Steps",
                  registration.seminarName,
                ],
                documentHeader: {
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
        studentId: registration?.studentId || "",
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

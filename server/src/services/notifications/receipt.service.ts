import PDFDocument from "pdfkit";
import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import os from "os";

interface ReceiptData {
  studentName: string;
  seminarName: string;
  seminarSlot: string;
  amount: number;
  paymentId: string;
  registrationId: string;
  studentId: string;
  email: string;
  paidAt: Date;
  seatConfirmed?: boolean;
}

const RED = "#E31E24";
const DARK = "#242424";
const GREY = "#666666";
const LIGHT = "#F6F6F6";
const GREEN = "#15803D";

export const generatePaymentReceipt = (data: ReceiptData): Promise<string> => {
  return new Promise((resolve, reject) => {
    const filePath = path.join(
      os.tmpdir(),
      // Unique, because two channels of one payment may be sent at the same
      // time and each deletes its own file afterwards.
      `starsteps-receipt-${data.paymentId}-${randomUUID()}.pdf`
    );

    const doc = new PDFDocument({
      size: "A4",
      margin: 0,
      bufferPages: true,
      // Equal receipts are equal files, so Resend recognizes a repeated email.
      info: { CreationDate: data.paidAt },
    });

    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);

    const pageWidth = 595.28;
    const left = 48;
    const right = 48;
    const contentWidth = pageWidth - left - right;

    const logoPath = path.resolve(
      __dirname,
      "../../../../client/web/public/receipt-logo.png"
    );

    // HEADER
    doc.rect(0, 0, pageWidth, 12).fill(RED);

    if (fs.existsSync(logoPath)) {
      doc.image(logoPath, left, 38, {
        fit: [185, 85],
      });
    } else {
      doc.font("Helvetica-Bold").fontSize(26).fillColor(RED)
        .text("STAR STEPS", left, 55);
    }

    doc.font("Helvetica-Bold")
      .fontSize(19)
      .fillColor(DARK)
      .text("PAYMENT RECEIPT", 340, 55, {
        width: 207,
        align: "right",
      });

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(GREY)
      .text("OFFICIAL PAYMENT CONFIRMATION", 340, 80, {
        width: 207,
        align: "right",
      });

    // PAID BADGE
    const badgeY = 140;

    doc.roundedRect(left, badgeY, contentWidth, 43, 10)
      .fill("#EAF7EE");

    doc.font("Helvetica-Bold")
      .fontSize(13)
      .fillColor(GREEN)
      .text("PAYMENT SUCCESSFUL", left + 18, badgeY + 14);

    doc.font("Helvetica")
      .fontSize(10)
      .fillColor(GREEN)
      .text(data.seatConfirmed === false ? "Seat not confirmed" : "Registration confirmed", 340, badgeY + 15, {
        width: 185,
        align: "right",
      });

    // RECEIPT META
    let y = 205;

    doc.font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(DARK)
      .text("RECEIPT INFORMATION", left, y);

    y += 24;

    const metaGap = 12;
    const metaWidth = (contentWidth - metaGap) / 2;

    const drawMeta = (
      x: number,
      top: number,
      label: string,
      value: string
    ) => {
      doc.roundedRect(x, top, metaWidth, 62, 8)
        .fill(LIGHT);

      doc.font("Helvetica")
        .fontSize(9)
        .fillColor(GREY)
        .text(label, x + 12, top + 12);

      doc.font("Helvetica-Bold")
        .fontSize(10)
        .fillColor(DARK)
        .text(value || "-", x + 12, top + 30, {
          width: metaWidth - 24,
          lineBreak: false,
          ellipsis: true,
        });
    };

    drawMeta(
      left,
      y,
      "RECEIPT DATE",
      data.paidAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })
    );

    drawMeta(
      left + metaWidth + metaGap,
      y,
      "REGISTRATION ID",
      data.registrationId
    );

    y += 82;

    // STUDENT DETAILS
    doc.font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(DARK)
      .text("STUDENT DETAILS", left, y);

    y += 22;

    doc.roundedRect(left, y, contentWidth, 142, 10)
      .fill(LIGHT);

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(GREY)
      .text("STUDENT NAME", left + 16, y + 16);

    doc.font("Helvetica-Bold")
      .fontSize(12)
      .fillColor(DARK)
      .text(data.studentName, left + 16, y + 33, {
        width: contentWidth - 32,
      });

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(GREY)
      .text("STUDENT ID", left + 16, y + 58);

    doc.font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(DARK)
      .text(data.studentId || "-", left + 16, y + 75, {
        width: contentWidth - 32,
      });

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(GREY)
      .text("EMAIL ADDRESS", left + 16, y + 100);

    doc.font("Helvetica")
      .fontSize(10)
      .fillColor(DARK)
      .text(data.email, left + 16, y + 117, {
        width: contentWidth - 32,
      });

    y += 165;

    // SEMINAR
    doc.font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(DARK)
      .text("SEMINAR DETAILS", left, y);

    y += 22;

    doc.roundedRect(left, y, contentWidth, 66, 10)
      .fill(LIGHT);

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(GREY)
      .text("REGISTERED SEMINAR", left + 16, y + 12);

    doc.font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(DARK)
      .text(data.seminarName, left + 16, y + 27, {
        width: contentWidth - 32,
        height: 14,
        ellipsis: true,
      });

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(GREY)
      .text(data.seminarSlot, left + 16, y + 45, {
        width: contentWidth - 32,
        height: 12,
        ellipsis: true,
      });

    y += 82;

    // PAYMENT DETAILS
    doc.font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(DARK)
      .text("PAYMENT SUMMARY", left, y);

    y += 22;

    doc.roundedRect(left, y, contentWidth, 126, 10)
      .fill("#FFF5F5");

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(GREY)
      .text("AMOUNT PAID", left + 18, y + 18);

    doc.font("Helvetica-Bold")
      .fontSize(26)
      .fillColor(RED)
      .text(`Rs. ${data.amount.toFixed(2)}`, left + 18, y + 36);

    doc.font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(GREEN)
      .text("PAID / SUCCESSFUL", left + 18, y + 78);

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(GREY)
      .text("PAYMENT ID", 330, y + 18);

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(DARK)
      .text(data.paymentId, 330, y + 36, {
        width: contentWidth - 350,
      });

    y += 150;

    // THANK YOU
    doc.font("Helvetica-Bold")
      .fontSize(15)
      .fillColor(RED)
      .text("Thank you for registering with Star Steps!", left, y, {
        width: contentWidth,
        align: "center",
      });

    y += 26;

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(GREY)
      .text(
        "We look forward to welcoming you to our seminar.",
        left,
        y,
        { width: contentWidth, align: "center" }
      );

    y += 38;

    // CONTACT SECTION
    doc.roundedRect(left, y, contentWidth, 120, 10)
      .fill("#F3F3F3");

    doc.font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(DARK)
      .text("GET IN TOUCH", left + 16, y + 14);

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(DARK)
      .text(
        "3rd Floor, 13-C, Kailash Vihar, City Center, Gwalior - 474011, MP, India",
        left + 16,
        y + 34,
        { width: contentWidth - 32 }
      );

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(DARK)
      .text(
        "Contact: +91 7974641197  |  +91 8871796227",
        left + 16,
        y + 60,
        { width: contentWidth - 32 }
      );

    doc.font("Helvetica")
      .fontSize(9)
      .fillColor(RED)
      .text(
        "Email: starsteps.in@gmail.com",
        left + 16,
        y + 78,
        { width: contentWidth - 32 }
      );

    // FOOTER
    doc.font("Helvetica")
      .fontSize(8)
      .fillColor("#888888")
      .text(
        "This is a computer-generated payment receipt.",
        left,
        785,
        { width: contentWidth, align: "center" }
      );

    doc.rect(0, 829, pageWidth, 13).fill(RED);

    doc.end();

    stream.on("finish", () => resolve(filePath));
    stream.on("error", reject);
    doc.on("error", reject);
  });
};

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import fs from "fs";

const r2Client = new S3Client({
  region: "auto",
  endpoint: process.env.R2_ENDPOINT,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || "",
  },
});

export const uploadReceiptToR2 = async (
  filePath: string,
  paymentId: string
) => {
  const bucketName = process.env.R2_BUCKET_NAME;

  if (
    !process.env.R2_ACCOUNT_ID ||
    !process.env.R2_ACCESS_KEY_ID ||
    !process.env.R2_SECRET_ACCESS_KEY ||
    !process.env.R2_ENDPOINT ||
    !bucketName
  ) {
    throw new Error("Cloudflare R2 configuration is incomplete");
  }

  const key = `payment-receipts/${paymentId}.pdf`;

  await r2Client.send(
    new PutObjectCommand({
      Bucket: bucketName,
      Key: key,
      Body: fs.createReadStream(filePath),
      ContentType: "application/pdf",
    })
  );

  const signedUrl = await getSignedUrl(
    r2Client,
    new GetObjectCommand({
      Bucket: bucketName,
      Key: key,
    }),
    { expiresIn: 3600 }
  );

  return {
    key,
    url: signedUrl,
  };
};

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import crypto from "crypto";
import fs from "fs";

/** Meta downloads the file while it sends the message. */
const LINK_LIFETIME_SECONDS = 3600;
const UPLOAD_TIMEOUT_MS = 20 * 1000;

const getStorage = () => {
  const {
    R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ENDPOINT, R2_BUCKET_NAME,
  } = process.env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_ENDPOINT || !R2_BUCKET_NAME) {
    throw new Error("Cloudflare R2 configuration is incomplete");
  }
  return {
    bucket: R2_BUCKET_NAME,
    secret: R2_SECRET_ACCESS_KEY,
    client: new S3Client({
      region: "auto",
      endpoint: R2_ENDPOINT,
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    }),
  };
};

/**
 * Payment IDs are printed on receipts, so the name also has a part that nobody
 * can guess. It stays the same for a payment: a retry replaces the file.
 */
export const receiptObjectKey = (paymentId: string, secret: string) => {
  if (!/^[\w-]{1,64}$/.test(paymentId)) throw new Error("Invalid payment ID for a receipt file");
  const suffix = crypto.createHmac("sha256", secret).update(`receipt:${paymentId}`).digest("hex").slice(0, 32);
  return `payment-receipts/${paymentId}-${suffix}.pdf`;
};

/** Stores the receipt privately and returns a link that expires. */
export const uploadReceiptToR2 = async (
  filePath: string,
  paymentId: string
) => {
  const { client, bucket, secret } = getStorage();
  const key = receiptObjectKey(paymentId, secret);

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      // Not a stream: its errors would bypass this call and end the process.
      Body: await fs.promises.readFile(filePath),
      ContentType: "application/pdf",
      ContentDisposition: `attachment; filename="StarSteps-Receipt-${paymentId}.pdf"`,
      CacheControl: "private, no-store",
    }),
    { abortSignal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) }
  );

  const url = await getSignedUrl(
    client,
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    { expiresIn: LINK_LIFETIME_SECONDS }
  );

  return { key, url };
};

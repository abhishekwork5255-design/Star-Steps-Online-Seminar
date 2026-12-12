import "dotenv/config";
import fs from "fs";
import { uploadReceiptToR2 } from "./src/services/notifications/r2.service.js";

async function main() {
  const testFile = "/tmp/starsteps-r2-test.pdf";

  const pdf = `%PDF-1.1
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R >>
endobj
4 0 obj
<< /Length 35 >>
stream
BT /F1 12 Tf 20 100 Td (R2 test) Tj ET
endstream
endobj
trailer
<< /Root 1 0 R >>
%%EOF`;

  fs.writeFileSync(testFile, pdf);

  try {
    const result = await uploadReceiptToR2(testFile, "R2-CONNECTION-TEST");
    console.log("R2 UPLOAD SUCCESS");
    console.log("Object key:", result.key);
    console.log("Signed URL generated:", Boolean(result.url));
  } catch (error) {
    console.error("R2 TEST FAILED:", error);
  } finally {
    if (fs.existsSync(testFile)) fs.unlinkSync(testFile);
  }
}

main();

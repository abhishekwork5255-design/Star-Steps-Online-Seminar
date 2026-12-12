import "dotenv/config";
import mongoose from "mongoose";

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is missing");

  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  if (!db) throw new Error("Database connection unavailable");

  console.log("\n===== READ-ONLY DATABASE INVENTORY =====\n");

  const collections = await db.listCollections().toArray();
  let total = 0;

  for (const collection of collections) {
    const count = await db.collection(collection.name).countDocuments();
    total += count;
    console.log(`${collection.name}: ${count} records`);
  }

  console.log("\nTotal collections:", collections.length);
  console.log("Total documents:", total);
  console.log("\nNo data was modified or deleted.");

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error("Inventory failed:", error);
  await mongoose.disconnect();
  process.exit(1);
});

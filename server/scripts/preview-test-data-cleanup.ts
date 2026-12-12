import "dotenv/config";
import mongoose from "mongoose";

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is missing");

  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  if (!db) throw new Error("Database unavailable");

  const registrations = db.collection("registrations");
  const payments = db.collection("payments");
  const logs = db.collection("notificationlogs");
  const students = db.collection("students");
  const counters = db.collection("studentcounters");

  const registrationIds = await registrations
    .find({}, { projection: { _id: 1 } })
    .toArray();

  const ids = registrationIds.map((r) => r._id);
  const linkedFilter = { registrationId: { $in: ids } };
  const unlinkedFilter = {
    $or: [
      { registrationId: { $exists: false } },
      { registrationId: null },
      { registrationId: { $nin: ids } },
    ],
  };

  console.log("\n===== READ-ONLY CLEANUP PREVIEW =====\n");

  console.log("Registrations:", ids.length);
  console.log("Students:", await students.countDocuments());
  console.log("Student counters:", await counters.countDocuments());

  console.log("\nPAYMENTS");
  console.log("Linked to registrations:", await payments.countDocuments(linkedFilter));
  console.log("Unlinked/orphan payments:", await payments.countDocuments(unlinkedFilter));
  console.log("Payment statuses:");
  console.log(await payments.aggregate([
    { $group: { _id: "$status", count: { $sum: 1 } } },
    { $sort: { _id: 1 } },
  ]).toArray());

  console.log("\nNOTIFICATION LOGS");
  console.log("Linked to registrations:", await logs.countDocuments(linkedFilter));
  console.log("Unlinked/orphan logs:", await logs.countDocuments(unlinkedFilter));
  console.log("Log breakdown:");
  console.log(await logs.aggregate([
    { $group: {
      _id: { channel: "$channel", status: "$status" },
      count: { $sum: 1 },
    } },
    { $sort: { "_id.channel": 1, "_id.status": 1 } },
  ]).toArray());

  console.log("\nPRESERVED SETTINGS");
  console.log("Notification settings:", await db.collection("notificationsettings").countDocuments());
  console.log("Payment settings:", await db.collection("paymentsettings").countDocuments());

  console.log("\nNo records were modified or deleted.");
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error("Preview failed:", error);
  await mongoose.disconnect();
  process.exit(1);
});

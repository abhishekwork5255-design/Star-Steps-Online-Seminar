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

  const ids = (await registrations.find({}, { projection: { _id: 1 } }).toArray())
    .map((doc) => doc._id);

  const paymentFilter = { registrationId: { $in: ids } };
  const logFilter = { registrationId: { $in: ids } };

  const checks = {
    registrations: ids.length,
    paymentsLinked: await payments.countDocuments(paymentFilter),
    paymentsTotal: await payments.countDocuments(),
    logsLinked: await logs.countDocuments(logFilter),
    logsTotal: await logs.countDocuments(),
    students: await students.countDocuments(),
    counters: await counters.countDocuments(),
  };

  console.log("\nDATABASE:", db.databaseName);
  console.log("PRE-DELETE VERIFICATION:", checks);

  if (
    checks.registrations !== 27 ||
    checks.paymentsLinked !== 24 ||
    checks.paymentsTotal !== 24 ||
    checks.logsLinked !== 31 ||
    checks.logsTotal !== 31 ||
    checks.students !== 0 ||
    checks.counters !== 0
  ) {
    throw new Error("Safety check failed. NOTHING DELETED. Review database counts.");
  }

  console.log("\nSafety checks passed. Deleting approved test records...");

  const deletedLogs = await logs.deleteMany(logFilter);
  const deletedPayments = await payments.deleteMany(paymentFilter);
  const deletedRegistrations = await registrations.deleteMany({
    _id: { $in: ids },
  });

  console.log("\n===== DELETION RESULTS =====");
  console.log("Notification logs deleted:", deletedLogs.deletedCount);
  console.log("Payments deleted:", deletedPayments.deletedCount);
  console.log("Registrations deleted:", deletedRegistrations.deletedCount);

  if (
    deletedLogs.deletedCount !== 31 ||
    deletedPayments.deletedCount !== 24 ||
    deletedRegistrations.deletedCount !== 27
  ) {
    throw new Error("Deletion counts differ from expected. Check database immediately.");
  }

  console.log("\n===== FINAL DATABASE CHECK =====");
  console.log("Registrations remaining:", await registrations.countDocuments());
  console.log("Payments remaining:", await payments.countDocuments());
  console.log("Notification logs remaining:", await logs.countDocuments());
  console.log("Students:", await students.countDocuments());
  console.log("Student counters:", await counters.countDocuments());
  console.log("Notification settings preserved:",
    await db.collection("notificationsettings").countDocuments());
  console.log("Payment settings preserved:",
    await db.collection("paymentsettings").countDocuments());

  console.log("\nApproved test-data cleanup completed.");
}

main()
  .catch((error) => {
    console.error("\nCLEANUP ERROR:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });

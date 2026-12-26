// Read-only. Lists registrations made before managed seminars, grouped by the
// details students typed. Prints no names or contact details.
//   npm run db:legacy-report   (after a build)
import "dotenv/config";
import mongoose from "mongoose";
import Registration from "../models/Registration.js";

const main = async () => {
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is required.");
  // Creating indexes is the API's job, not this report's.
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false });
  const groups = await Registration.aggregate([
    { $match: { seminar: null } },
    {
      $group: {
        _id: { name: "$seminarName", date: "$seminarDate", time: "$seminarTime", format: "$seminarSlot" },
        registrations: { $sum: 1 },
        cancelled: { $sum: { $cond: [{ $eq: ["$status", "cancelled"] }, 1, 0] } },
      },
    },
    { $sort: { "_id.date": 1, "_id.time": 1 } },
  ]);
  console.log(`Database: ${mongoose.connection.name}`);
  console.table(groups.map(({ _id, ...counts }) => ({ ..._id, ...counts })));
  console.log(`${groups.length} group(s) without a managed seminar.`);
};

main()
  .catch((error) => {
    console.error("Report failed:", error instanceof Error ? error.message : "unknown error");
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());

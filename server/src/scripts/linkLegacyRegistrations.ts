// Moves one legacy group to a managed seminar. Shows the result only, unless
// --apply is given. Agree on the move with the students and take a backup first.
//   npm run db:link-legacy -- --seminar ID --name "..." --date "..." --time "..." --slot "..." [--apply]
import "dotenv/config";
import { parseArgs } from "node:util";
import mongoose from "mongoose";
import { linkLegacyRegistrations } from "../services/seminars/link-legacy.service.js";

const main = async () => {
  const text = { type: "string" } as const;
  const { values } = parseArgs({
    options: { seminar: text, name: text, date: text, time: text, slot: text, apply: { type: "boolean", default: false } },
  });
  const { seminar, name, date, time, slot, apply } = values;
  if (!seminar || !mongoose.isValidObjectId(seminar) || !name || !date || !time || !slot) {
    throw new Error("Required: --seminar ID --name --date --time --slot, exactly as in the legacy report");
  }
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is missing");
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false });
  console.log(`Database: ${mongoose.connection.name}`);
  const result = await linkLegacyRegistrations(
    seminar, { seminarName: name, seminarDate: date, seminarTime: time, seminarSlot: slot }, Boolean(apply)
  );
  console.log(`Found ${result.found}. ${result.applied ? "Moved" : "Would move"} ${result.linked}.`);
  if (result.skipped.length) {
    console.log(`Not moved, because the student is already registered there or has no student record: ${result.skipped.join(", ")}`);
  }
  if (!result.applied) console.log("Nothing was changed. Add --apply to move them.");
};

main()
  .catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());

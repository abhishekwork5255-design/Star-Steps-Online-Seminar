import "dotenv/config";
import mongoose from "mongoose";
import Registration from "../models/Registration.js";
import RegistrationJourneyEvent from "../models/RegistrationJourneyEvent.js";
import { generateTrackingId } from "../services/students/tracking-id.service.js";

const APPLY = process.argv.includes("--apply");

async function createUniqueTrackingId(): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const trackingId = generateTrackingId();
    const exists = await Registration.exists({ trackingId });

    if (!exists) return trackingId;
  }

  throw new Error("Could not generate a unique Tracking ID after 10 attempts.");
}

async function main() {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error("MONGODB_URI is missing. Check server/.env.");
  }

  await mongoose.connect(uri);

  console.log(APPLY ? "MODE: APPLY" : "MODE: DRY RUN");
  console.log("Scanning registrations...");

  let scanned = 0;
  let trackingIdsAssigned = 0;
  let eventsCreated = 0;
  let alreadyTracked = 0;

  const cursor = Registration.find()
    .select("_id trackingId studentId studentName createdAt")
    .cursor();

  for await (const registration of cursor) {
    scanned += 1;

    let trackingId = registration.trackingId;

    if (!trackingId) {
      trackingId = await createUniqueTrackingId();

      if (APPLY) {
        const result = await Registration.collection.updateOne(
          {
            _id: registration._id,
            $or: [
              { trackingId: { $exists: false } },
              { trackingId: null },
              { trackingId: "" },
            ],
          },
          { $set: { trackingId } }
        );

        if (result.modifiedCount !== 1) {
          console.warn(`Skipped concurrent update: ${registration._id}`);
          continue;
        }
      }

      trackingIdsAssigned += 1;
    } else {
      alreadyTracked += 1;
    }

    const existingEvent = await RegistrationJourneyEvent.exists({
      registrationId: registration._id,
    });

    if (!existingEvent) {
      if (APPLY) {
        await RegistrationJourneyEvent.create({
          registrationId: registration._id,
          trackingId,
          studentId: registration.studentId || "",
          stage: "Registration Recorded",
          event: "registration.backfilled",
          description: "Historical registration added to journey tracking.",
          source: "system",
          actor: "migration",
          metadata: { historical: true },
          occurredAt: registration.createdAt || new Date(),
        });
      }

      eventsCreated += 1;
    }
  }

  console.log("\n========== BACKFILL SUMMARY ==========");
  console.log(`Registrations scanned: ${scanned}`);
  console.log(`Tracking IDs ${APPLY ? "assigned" : "to assign"}: ${trackingIdsAssigned}`);
  console.log(`Already tracked: ${alreadyTracked}`);
  console.log(`Journey events ${APPLY ? "created" : "to create"}: ${eventsCreated}`);

  if (!APPLY) {
    console.log("\nNo database records were changed.");
    console.log("Review the summary before running with --apply.");
  } else {
    console.log("\nBackfill completed.");
  }
}

main()
  .catch((error) => {
    console.error("Tracking backfill failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });

import "dotenv/config";
import mongoose from "mongoose";
import { connectDB } from "../src/config/db.js";
import Registration from "../src/models/Registration.js";
import Student from "../src/models/Student.js";
import StudentCounter from "../src/models/StudentCounter.js";

function normalize(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function indianYear(date: Date) {
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
  }).formatToParts(date);

  return Number(parts.find((p) => p.type === "year")?.value);
}

async function main() {
  await connectDB();

  try {
    const registrations = await Registration.find({})
      .select("studentName email createdAt studentId student")
      .lean();

    const students = await Student.find({})
      .select("studentId studentName studentNameNormalized emailNormalized idYear")
      .lean();

    const counters = await StudentCounter.find({}).lean();

    const groups = new Map<string, {
      name: string;
      email: string;
      earliest: Date;
      count: number;
      existingIds: Set<string>;
    }>();

    const invalid: Array<{ id: string; name: string; email: string }> = [];

    for (const r of registrations) {
      const name = String(r.studentName || "").trim().replace(/\s+/g, " ");
      const email = String(r.email || "").trim().toLowerCase();

      if (!name || !email) {
        invalid.push({
          id: String(r._id),
          name,
          email,
        });
        continue;
      }

      const key = `${email}|||${normalize(name)}`;
      const createdAt = r.createdAt ? new Date(r.createdAt) : new Date(0);

      const group = groups.get(key);

      if (group) {
        group.count++;
        if (createdAt < group.earliest) group.earliest = createdAt;
        if (r.studentId) group.existingIds.add(String(r.studentId));
      } else {
        groups.set(key, {
          name,
          email,
          earliest: createdAt,
          count: 1,
          existingIds: new Set(r.studentId ? [String(r.studentId)] : []),
        });
      }
    }

    const studentMap = new Map(
      students.map((s) => [
        `${String(s.emailNormalized)}|||${String(s.studentNameNormalized)}`,
        s,
      ])
    );

    const nextSequence = new Map<number, number>();

    for (const counter of counters) {
      nextSequence.set(Number(counter._id), Number(counter.sequence || 0));
    }

    for (const s of students) {
      const match = /^SS-(\d{4})-(\d{6})$/.exec(String(s.studentId));
      if (match) {
        const year = Number(match[1]);
        const sequence = Number(match[2]);
        nextSequence.set(year, Math.max(nextSequence.get(year) || 0, sequence));
      }
    }

    const ordered = [...groups.entries()].sort(
      (a, b) => a[1].earliest.getTime() - b[1].earliest.getTime()
    );

    const preview = [];

    for (const [key, group] of ordered) {
      const existingStudent = studentMap.get(key);
      const year = indianYear(group.earliest);
      const existingIds = [...group.existingIds];

      let proposedStudentId: string;
      let action: string;

      if (existingStudent) {
        proposedStudentId = String(existingStudent.studentId);
        action = "REUSE_EXISTING_STUDENT";
      } else if (existingIds.length > 0) {
        proposedStudentId = existingIds.join(", ");
        action = "REVIEW_EXISTING_REGISTRATION_ID";
      } else {
        const next = (nextSequence.get(year) || 0) + 1;
        nextSequence.set(year, next);
        proposedStudentId = `SS-${year}-${String(next).padStart(6, "0")}`;
        action = "WOULD_CREATE_STUDENT";
      }

      preview.push({
        studentName: group.name,
        email: group.email,
        earliestRegistrationISTYear: year,
        registrationCount: group.count,
        proposedStudentId,
        action,
      });
    }

    console.log("\n========== STUDENT MIGRATION DRY RUN ==========");
    console.log("READ ONLY: no database writes performed.");
    console.log(`Total registrations: ${registrations.length}`);
    console.log(`Unique student identities: ${groups.size}`);
    console.log(`Invalid registrations: ${invalid.length}`);
    console.log(`Existing Student records: ${students.length}`);

    console.log("\n--- PROPOSED STUDENT GROUPS ---");
    console.table(preview);

    if (invalid.length) {
      console.log("\n--- REGISTRATIONS NEEDING REVIEW ---");
      console.table(invalid);
    }

    console.log("\n========== END OF PREVIEW ==========\n");
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(async (error) => {
  console.error("Preview failed:", error);
  await mongoose.disconnect();
  process.exitCode = 1;
});

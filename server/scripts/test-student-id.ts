import "dotenv/config";
import mongoose from "mongoose";
import Student from "../src/models/Student.js";
import StudentCounter from "../src/models/StudentCounter.js";
import Registration from "../src/models/Registration.js";
import { getOrCreateStudent } from "../src/services/students/student-id.service.js";

const TEST_DB = "starsteps_student_id_validation";

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is missing");

  await mongoose.connect(uri, { dbName: TEST_DB });

  try {
    await Promise.all([Student.init(), StudentCounter.init(), Registration.init()]);

    const existing = {
      students: await Student.countDocuments(),
      counters: await StudentCounter.countDocuments(),
      registrations: await Registration.countDocuments(),
    };

    if (existing.students || existing.counters || existing.registrations) {
      throw new Error(
        `Test database is not empty. Refusing to modify it: ${JSON.stringify(existing)}`
      );
    }

    const year = Number(
      new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
      }).format(new Date())
    );

    console.log("\nTEST 1: First registration");
    const first = await getOrCreateStudent(
      "Test Student",
      " Student.Test@Example.com "
    );
    console.log("Generated:", first.studentId);

    if (first.studentId !== `SS-${year}-000001`) {
      throw new Error("First Student ID is incorrect");
    }

    console.log("\nTEST 2: Same normalized email + name");
    const same = await getOrCreateStudent(
      "  test   student ",
      "student.test@example.com"
    );
    console.log("Returned:", same.studentId);

    if (String(same._id) !== String(first._id)) {
      throw new Error("Same identity did not reuse the student record");
    }

    console.log("\nTEST 3: Same email, different name");
    const different = await getOrCreateStudent(
      "Another Student",
      "student.test@example.com"
    );
    console.log("Generated:", different.studentId);

    if (String(different._id) === String(first._id)) {
      throw new Error("Different student name incorrectly reused identity");
    }

    console.log("\nTEST 4: Separate seminar registrations, same student");
    const registrationData = {
      student: first._id,
      studentId: first.studentId,
      studentName: first.studentName,
      phone: "9999999999",
      email: first.email,
      seminarName: "Test Seminar",
      seminarDate: "2026-12-20",
      seminarTime: "10:00 AM",
      seminarSlot: "Morning",
    };

    const registration1 = await Registration.create(registrationData);
    const registration2 = await Registration.create({
      ...registrationData,
      seminarName: "Second Test Seminar",
    });

    if (
      String(registration1._id) === String(registration2._id) ||
      registration1.studentId !== registration2.studentId
    ) {
      throw new Error("Separate registration / shared Student ID test failed");
    }

    console.log("Registration 1:", registration1._id);
    console.log("Registration 2:", registration2._id);
    console.log("Shared Student ID:", registration1.studentId);

    console.log("\nALL FOUR TESTS PASSED.");
  } finally {
    await Registration.deleteMany({});
    await Student.deleteMany({});
    await StudentCounter.deleteMany({});
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error("\nSTUDENT ID TEST FAILED:", error);
  process.exitCode = 1;
});

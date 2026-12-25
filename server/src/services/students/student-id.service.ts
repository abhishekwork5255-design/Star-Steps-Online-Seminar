import Student from "../../models/Student.js";
import StudentCounter from "../../models/StudentCounter.js";
import type mongoose from "mongoose";

function getCurrentIndianYear(): number {
  const parts = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
  }).formatToParts(new Date());

  return Number(parts.find((part) => part.type === "year")?.value);
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizeStudentName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

async function generateStudentId(session?: mongoose.ClientSession): Promise<{
  studentId: string;
  year: number;
}> {
  const year = getCurrentIndianYear();

  const counter = await StudentCounter.findOneAndUpdate(
    { _id: year },
    { $inc: { sequence: 1 } },
    {
      returnDocument: "after",
      upsert: true,
      setDefaultsOnInsert: true,
      ...(session ? { session } : {}),
    }
  );

  const studentId = `SS-${year}-${String(counter.sequence).padStart(6, "0")}`;

  return { studentId, year };
}

export async function getOrCreateStudent(
  studentName: string,
  email: string,
  session?: mongoose.ClientSession
) {
  const cleanName = studentName.trim().replace(/\s+/g, " ");
  const emailNormalized = normalizeEmail(email);
  const studentNameNormalized = normalizeStudentName(cleanName);

  if (!cleanName || !emailNormalized) {
    throw new Error("Student name and email are required");
  }

  const identity = {
    emailNormalized,
    studentNameNormalized,
  };

  const existing = await Student.findOne(identity).session(session ?? null);

  if (existing) {
    return existing;
  }

  const { studentId, year } = await generateStudentId(session);

  try {
    const [created] = await Student.create(
      [{
        studentId,
        studentName: cleanName,
        studentNameNormalized,
        email: emailNormalized,
        emailNormalized,
        idYear: year,
      }],
      session ? { session } : {}
    );
    return created;
  } catch (error: unknown) {
    // The failed write aborted the caller's transaction; let it retry or fail.
    if (session) throw error;

    // A concurrent request may have created the same student.
    const duplicate = await Student.findOne(identity);

    if (duplicate) {
      return duplicate;
    }

    throw error;
  }
}

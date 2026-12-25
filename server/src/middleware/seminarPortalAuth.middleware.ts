import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";

export const SEMINAR_STUDENT_COOKIE = "starsteps_seminar_student";

export function requireSeminarStudent(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const secret = process.env.SEMINAR_STUDENT_SESSION_SECRET;
  const token = req.cookies?.[SEMINAR_STUDENT_COOKIE];

  if (!secret || !token) {
    return res.status(401).json({
      success: false,
      message: "Please sign in to the seminar portal.",
    });
  }

  try {
    const payload = jwt.verify(token, secret);

    if (
      typeof payload !== "object" ||
      payload === null ||
      payload.role !== "seminar_student" ||
      typeof payload.email !== "string"
    ) {
      throw new Error("Invalid seminar student session");
    }

    res.locals.studentPortalEmail = payload.email;
    next();
  } catch {
    res.clearCookie(SEMINAR_STUDENT_COOKIE, { path: "/" });

    return res.status(401).json({
      success: false,
      message: "Your seminar session has expired. Please sign in again.",
    });
  }
}

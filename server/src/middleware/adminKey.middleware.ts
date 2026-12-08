import { Request, Response, NextFunction } from "express";

export const requireAdminKey = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  const configuredKey = process.env.ADMIN_API_KEY;
  const providedKey = req.header("x-admin-api-key");

  if (!configuredKey) {
    return res.status(500).json({
      success: false,
      message: "Admin API key is not configured",
    });
  }

  if (!providedKey || providedKey !== configuredKey) {
    return res.status(401).json({
      success: false,
      message: "Unauthorized",
    });
  }

  next();
};

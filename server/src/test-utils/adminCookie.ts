import { ALL_PERMISSIONS, type AdminRole, type Permission } from "../config/permissions.js";
import { ADMIN_COOKIE } from "../middleware/adminAuth.middleware.js";
import Admin from "../models/Admin.js";
import AdminSession from "../models/AdminSession.js";
import { createAdminSession } from "../services/admin/admin-session.service.js";

let counter = 0;

/** Signs in a new administrator in the test database. */
export const createAdminCookie = async (
  { role = "super_admin", permissions = ALL_PERMISSIONS }: { role?: AdminRole; permissions?: Permission[] } = {}
) => {
  const admin = await Admin.create({
    name: `Admin ${++counter}`, email: `admin${counter}-${process.pid}@example.com`, role, permissions,
  });
  return `${ADMIN_COOKIE}=${await createAdminSession(admin._id as never)}`;
};

/** For tests that share a database and so cannot clear it. */
export const removeTestAdmins = async () => {
  const own = await Admin.find({ email: new RegExp(`-${process.pid}@example\\.com$`) }).distinct("_id");
  await AdminSession.deleteMany({ admin: { $in: own } });
  await Admin.deleteMany({ _id: { $in: own } });
};

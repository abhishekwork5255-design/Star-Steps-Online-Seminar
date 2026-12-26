/** What an administrator may be allowed to do. Super Admins may do everything. */
export const PERMISSIONS = {
  seminars: "Create, change, publish and cancel seminars",
  registrations: "View registrations and student journeys",
  "registrations.delete": "Permanently delete registrations",
  payments: "View payment reviews, send receipts and record outcomes",
  messages: "View message history, resend and retry messages",
  live: "Start and moderate live seminars, including the registration list",
  access: "Grant or withdraw manual live access",
  settings: "Change the seminar fee, notification settings and automations",
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const ADMIN_ROLES = ["super_admin", "admin"] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

/** The signed-in administrator, as stored in `res.locals.admin`. */
export interface AdminIdentity {
  /** Null for the shared password, which works only until a Super Admin exists. */
  id: string | null;
  name: string;
  email: string;
  role: AdminRole;
  permissions: Permission[];
  sessionId: string;
  shared: boolean;
}

export const mayDo = (admin: Pick<AdminIdentity, "role" | "permissions">, permission: Permission) =>
  admin.role === "super_admin" || admin.permissions.includes(permission);

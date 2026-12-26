export type Permission =
  | "seminars" | "registrations" | "registrations.delete" | "payments" | "messages" | "live" | "access" | "settings";
export type AdminRole = "super_admin" | "admin";
export type AdminIdentity = {
  id: string | null; name: string; email: string; role: AdminRole; permissions: Permission[];
  /** Signed in with the former shared password. */
  shared: boolean;
};
export type AdminRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

/** Only decides what is shown. The API checks every request itself. */
export const mayDo = (admin: Pick<AdminIdentity, "role" | "permissions">, ...anyOf: Permission[]) =>
  admin.role === "super_admin" || anyOf.some(permission => admin.permissions.includes(permission));

export const messageOf = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
export const formatDateTime = (value?: string | null) => value ? new Date(value).toLocaleString("en-IN") : "—";
export const MIN_PASSWORD_LENGTH = 12;

export type NoticeResult = { students: number; email: number; whatsapp: number; notes: string[] };

/** Says who is being informed. The messages are still being sent at this moment. */
export const describeNotices = ({ students, email, whatsapp, notes }: NoticeResult) =>
  students === 0
    ? "No students had to be informed."
    : [
        email || whatsapp
          ? `Informing ${students} student${students === 1 ? "" : "s"}: ${[email && `${email} email${email === 1 ? "" : "s"}`, whatsapp && `${whatsapp} WhatsApp message${whatsapp === 1 ? "" : "s"}`].filter(Boolean).join(" and ")}. Failed messages are listed under Notifications.`
          : `${students} student${students === 1 ? " is" : "s are"} not informed automatically.`,
        ...notes,
      ].join(" ");

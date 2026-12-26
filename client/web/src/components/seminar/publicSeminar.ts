export interface PublicSeminar {
  id: string;
  title: string;
  description: string;
  /** For example "15 Feb 2027, 11:00 AM – 1:00 PM IST". */
  schedule: string;
  seatsLeft: number;
  availability: "open" | "closed" | "full";
}

export function isSeminarList(value: unknown): value is { seminars: PublicSeminar[] } {
  const seminars = (value as { seminars?: unknown } | null)?.seminars;
  return Array.isArray(seminars) && seminars.every((item) =>
    typeof item?.id === "string" && typeof item.title === "string" &&
    typeof item.schedule === "string" && typeof item.availability === "string"
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export const isTimeZone = (value: string) => {
  if (!/^(UTC|[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+)$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

/** What a clock in `timeZone` shows, as if that reading were UTC. */
const clockReading = (moment: number, timeZone: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit",
    }).formatToParts(new Date(moment)).map((part) => [part.type, part.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
};

/**
 * The exact moment of a local date and time. Null for a date that does not
 * exist, or a time skipped when clocks go forward.
 */
export const localToMoment = (date: string, time: string, timeZone: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const wanted = `${date}T${time}`;
  const asUtc = Date.parse(`${wanted}:00Z`);
  if (Number.isNaN(asUtc)) return null;

  let moment = asUtc;
  // The second pass corrects a guess on the other side of a clock change.
  for (let pass = 0; pass < 2; pass++) {
    moment = asUtc - (Date.parse(`${clockReading(moment, timeZone)}:00Z`) - moment);
  }
  return clockReading(moment, timeZone) === wanted ? new Date(moment) : null;
};

const twelveHour = (time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
};

/** For example "15 Feb 2027, 11:00 AM – 1:00 PM IST". */
export const describeSchedule = (seminar: {
  date: string;
  startTime: string;
  endTime: string;
  timezone: string;
  startsAt: Date;
}) => {
  const [year, month, day] = seminar.date.split("-").map(Number);
  const zone = new Intl.DateTimeFormat("en-IN", { timeZone: seminar.timezone, timeZoneName: "short" })
    .formatToParts(seminar.startsAt)
    .find((part) => part.type === "timeZoneName")?.value ?? seminar.timezone;
  return `${day} ${MONTHS[month - 1]} ${year}, ${twelveHour(seminar.startTime)} – ${twelveHour(seminar.endTime)} ${zone}`;
};

import { format } from "node:util";

const SECRET_NAME = /(SECRET|TOKEN|PASSWORD|HASH|API_KEY|ACCESS_KEY|MONGODB_URI)/;

/** Removes personal data and credentials from a log line. IDs stay readable. */
export const redact = (text: string, env: NodeJS.ProcessEnv = process.env): string => {
  let safe = text;
  for (const [name, value] of Object.entries(env)) {
    if (value && value.length >= 12 && SECRET_NAME.test(name)) {
      safe = safe.split(value).join("[secret]");
    }
  }
  return safe
    .replace(/(mongodb(?:\+srv)?:\/\/)[^\s/@]+@/gi, "$1[secret]@")
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, "$1 [secret]")
    .replace(/\bpay\/[a-f0-9]{64}\b/gi, "pay/[token]")
    .replace(/[\w.%+'-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi, "[email]")
    .replace(/\+\d{8,15}\b/g, "[phone]")
    .replace(/(?<![\w.])(?:91)?[6-9]\d{9}(?!\w)/g, "[phone]");
};

let installed = false;

/** Provider and database errors can quote a student's details, so every line is filtered. */
export const installSafeLogging = () => {
  if (installed) return;
  installed = true;
  for (const level of ["log", "info", "warn", "error"] as const) {
    const write = console[level].bind(console);
    console[level] = (...args: unknown[]) => write("%s", redact(format(...args)));
  }
};

// Creates the first Super Admin, or repairs access to an account.
//   npm run admin:setup
// The password is typed twice and is neither shown, logged nor accepted as an argument.
import "dotenv/config";
import readline from "node:readline";
import mongoose from "mongoose";
import Admin from "../models/Admin.js";
import { normalizeEmail, passwordProblem, setUpSuperAdmin } from "../services/admin/admin-account.service.js";

let hidden = false;
const terminal = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const output = terminal as unknown as { _writeToOutput: (text: string) => void };
const write = output._writeToOutput.bind(terminal);
output._writeToOutput = (text) => { if (!hidden) write(text); };

const ask = (question: string, secret = false) =>
  new Promise<string>((resolve) => {
    hidden = false;
    terminal.question(question, (answer) => {
      if (secret) process.stdout.write("\n");
      hidden = false;
      resolve(answer);
    });
    hidden = secret;
  });

const main = async () => {
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is missing");
  if (!process.stdin.isTTY) throw new Error("Run this command in a terminal, so that the password can be typed hidden.");
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Database: ${mongoose.connection.name}`);
  // The unique email address must be guaranteed before the first account exists.
  await Admin.init();

  const email = normalizeEmail(await ask("Email address: "));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("This is not a valid email address.");
  const existing = await Admin.findOne({ email }).lean();
  if (existing) {
    console.log(`An account for ${existing.name} exists. It becomes an active Super Admin with a new password.`);
  } else if (await Admin.exists({ role: "super_admin", active: true })) {
    console.log("A Super Admin exists already. This adds another one.");
  } else {
    console.log("This creates the first Super Admin. The shared admin password stops working.");
  }
  if ((await ask("Continue? (yes/no) ")).trim().toLowerCase() !== "yes") throw new Error("Nothing was changed.");

  const name = (await ask(existing ? `Name (empty keeps "${existing.name}"): ` : "Name: ")).trim() || existing?.name || "";
  if (!name) throw new Error("A name is required.");
  const password = await ask("Password (at least 12 characters): ", true);
  const problem = passwordProblem(password, email);
  if (problem) throw new Error(problem);
  if ((await ask("Repeat the password: ", true)) !== password) throw new Error("The passwords are different.");

  const { created } = await setUpSuperAdmin({ name, email, password });
  console.log(created ? "Super Admin created. Sign in at /admin." : "Account repaired. Sign in at /admin.");
};

main()
  .catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(async () => { terminal.close(); await mongoose.disconnect(); });

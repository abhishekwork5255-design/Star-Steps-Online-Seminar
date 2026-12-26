// Compares the indexes in the database with the models. Reads only.
//   npm run db:check-indexes            report
//   npm run db:check-indexes -- --create   also build missing indexes; never drops any
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import mongoose from "mongoose";

const main = async () => {
  if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is missing");
  const create = process.argv.includes("--create");
  mongoose.set("autoIndex", false);
  mongoose.set("autoCreate", false);
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(`Database: ${mongoose.connection.name}`);

  const directory = path.resolve(__dirname, "../models");
  for (const file of fs.readdirSync(directory)) {
    if (/\.(js|ts)$/.test(file) && !file.endsWith(".d.ts")) require(path.join(directory, file));
  }

  let problems = 0;
  for (const model of Object.values(mongoose.models)) {
    if (create) {
      await model.createIndexes().catch((error: Error) => console.error(`${model.modelName}: ${error.message}`));
    }
    try {
      const { toCreate, toDrop } = await model.diffIndexes();
      if (toCreate.length) { problems++; console.log(`${model.modelName} is missing: ${JSON.stringify(toCreate)}`); }
      if (toDrop.length) console.log(`${model.modelName} has others, review them by hand: ${JSON.stringify(toDrop)}`);
    } catch (error) {
      problems++;
      console.log(`${model.modelName}: ${(error as { codeName?: string }).codeName ?? (error as Error).message}`);
    }
  }
  console.log(`Checked ${Object.keys(mongoose.models).length} models: ${problems ? `${problems} incomplete` : "all indexes exist"}.`);
  if (problems) process.exitCode = 1;
};

main()
  .catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());

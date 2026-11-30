import { loadConfig } from '../config.js';
import { connectDatabase, disconnectDatabase } from '../db.js';
import { readProjectsSampleFiles, seedProjectsSample } from './projectsSample.js';

const config = loadConfig();
const seedPassword = process.env.SEED_PASSWORD;

try {
  if (!seedPassword) throw new Error('Set SEED_PASSWORD in backend/.env before loading the sample.');

  await connectDatabase(config.mongodbUri);
  const result = await seedProjectsSample({ files: readProjectsSampleFiles(), password: seedPassword, nodeEnv: config.nodeEnv });
  console.log(`Project management sample: ${result.usersCreated} people added, ${result.profiles} profiles, ${result.projects} projects, ${result.tasks} tasks`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await disconnectDatabase();
}

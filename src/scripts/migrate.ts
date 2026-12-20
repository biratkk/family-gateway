import { existsSync } from 'node:fs';
import { loadConfig } from '../config.ts';
import { openDatabase } from '../db/index.ts';

if (existsSync('.env')) process.loadEnvFile('.env');
const config = loadConfig();
const db = openDatabase(config.databasePath);
db.close();
console.log(`Database ready at ${config.databasePath}`);

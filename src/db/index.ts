import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema/index.js";
import { logger } from "../utils/logger.js";

// Create a PostgreSQL connection pool with timeouts and keepalive for managed poolers
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  keepAlive: true,
});

// Prevent idle backend disconnects from crashing the Node process
pool.on("error", (err) => {
  logger.error("[DB] Unexpected PostgreSQL pool error:", err);
});

// Initialize Drizzle ORM with the connection pool and generated schema
export const db = drizzle(pool, { schema });

// Export the schema for easy access elsewhere in the app
export { schema };

import express from "express";
import "dotenv/config";
import { logger } from "./utils/logger.js";
import { TelegramAdaptor } from "./adapter/telegram.js";
import { initQueueWorker } from "./queue/queueWorker.js";
import { TelegramBot } from "./bot.js";
import { redisClient } from "./utils/redisProvider.js";
import { pool } from "./db/index.js";
import { registerRoutes } from "./routes.js";

const PORT = parseInt(process.env.PORT || "5000", 10);
const HOST = process.env.HOST || "0.0.0.0";
const app = express();
app.use(express.json());

const telegramAdaptor = new TelegramAdaptor();
const bot = new TelegramBot(telegramAdaptor);

// Initialize the queue worker to process jobs from Redis
const { worker, connection: workerRedis } = initQueueWorker(
  telegramAdaptor,
  bot.quizmanager,
);

// Register bot commands and HTTP routes
registerRoutes(app, { bot, telegramAdaptor, worker });

let server: ReturnType<typeof app.listen> | undefined;
let isShuttingDown = false;

async function shutdown(exitCode: number = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logger.info(`Shutting down gracefully (code ${exitCode})...`);

  try {
    await Promise.race([
      Promise.allSettled([
        new Promise<void>((resolve) =>
          server ? server.close(() => resolve()) : resolve(),
        ),
        worker.close(),
        workerRedis.quit(),
        bot.queue.disconnect(),
        redisClient.getInstance().disconnect(),
        pool.end(),
        bot.stop(),
      ]),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
  } catch (err) {
    logger.error("Error during shutdown:", err);
  } finally {
    process.exit(exitCode);
  }
}

process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));

process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception:", err);
  // Exit so Docker can restart a clean process instead of leaving a broken state
  shutdown(1);
});

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled Rejection:", reason);
});

bot
  .start()
  .then(() => {
    server = app.listen(PORT, HOST, () => {
      console.log(`Server running on ${HOST}:${PORT}`);
    });
  })
  .catch((reason) => {
    console.error("Failed to start bot:", reason);
    process.exit(1);
  });

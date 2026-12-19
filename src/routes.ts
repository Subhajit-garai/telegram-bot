import { Express, Router } from "express";
import { Worker } from "bullmq";
import { Context, NormalizedContext } from "@subhajit60/bot";
import { isAdmin, isGroupValid } from "./middlewere/userAuth.js";
import { logger } from "./utils/logger.js";
import { TelegramAdaptor } from "./adapter/telegram.js";
import { TelegramBot } from "./bot.js";

export interface RouteDependencies {
  bot: TelegramBot;
  telegramAdaptor: TelegramAdaptor;
  worker: Worker;
}

/**
 * Registers Telegram bot command and message handlers.
 */
export function registerBotRoutes(bot: TelegramBot): void {
  bot.messagehandler.on("/start", async (ctx) => {
    ctx.reply(
      `Welcome to the exambuddys !! \n
     Type /sendMyId to get your telegram id.
     Type /help to get more info.
     Type /quiz to start a quiz.
     Type /schdule to get schdule of quiz.

     ** Error Reporting **
     Type !Error to report any error.
     Type !Error 20 to report error with question number (20).
     `,
    );
  });

  bot.messagehandler.on("/sendchatid", isAdmin, async (ctx) => {
    ctx.reply(`chat id is : ->${ctx.update.chatId}`);
  });

  bot.messagehandler.on("/sendthreadid", isAdmin, async (ctx) => {
    let thread_id = ctx.update.raw?.message_thread_id;
    ctx.reply(`thread id is : ->${thread_id}`);
  });

  bot.messagehandler.on("/question", async (ctx) => {
    let res = ctx;
    // let res = await agent.run("who is pm of india?");

    logger.success(res);
    ctx.reply(res.text);
  });
  // bot.setPollHandler(quiz.handle_poll_answer);

  bot.messagehandler.on("!question", async (ctx) => {});
  bot.messagehandler.on("question", async (ctx) => {});

  bot.messagehandler.on("/sendMyId", async (ctx) => {
    ctx.reply(`your id is : ->${ctx.update.userId}`);
  });

  bot.messagehandler.on("/quiz", isGroupValid, async (ctx) => {
    logger.success("starting new quiz ...");
    await bot.quizmanager.quiz(ctx.chatId);
  });

  bot.messagehandler.on("/poll", isGroupValid, async (ctx) => {
    logger.success("poll reciver  ...");
  });

  bot.messagehandler.on("/poll_answer", async (ctx) => {
    await bot.queue.addJob("Ttask", "HANDLE_POLL_ANSWER", {
      id: ctx.chatId,
      payload: ctx.update?.payload || {},
    });
  });
}

/**
 * Creates the Express router for HTTP health checks and Telegram webhooks.
 */
export function createHttpRouter({
  bot,
  telegramAdaptor,
  worker,
}: RouteDependencies): Router {
  const router = Router();

  // Health endpoint for Docker healthcheck
  router.get("/health", async (_req, res) => {
    try {
      const timeoutMs = 3000;
      const pingPromise = bot.queue.getclient().ping();
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Redis ping timeout")), timeoutMs),
      );
      await Promise.race([pingPromise, timeoutPromise]);

      if (!worker.isRunning()) {
        return res.status(503).json({ status: "unhealthy", worker: "stopped" });
      }

      return res.status(200).json({ status: "ok" });
    } catch (err: any) {
      logger.error("[Health] Check failed:", err?.message || err);
      return res.status(503).json({ status: "unhealthy" });
    }
  });

  // Handle incoming Telegram updates
  router.post("/webhook", async (req, res) => {
    res.sendStatus(200);

    try {
      let ctx: NormalizedContext | undefined;
      const update = req.body;

      if (update?.poll_answer?.user?.id) {
        logger.success(
          "Poll answer received for user :---->",
          (update.poll_answer.user.first_name || "") +
            "(" +
            update.poll_answer.user.id +
            ")",
        );

        ctx = {
          platform: telegramAdaptor.getPlatformName(),
          userId: update.poll_answer.user.id,
          chatId: update.poll_answer.user.id,
          role: update?.message?.role || "User",
          command: "/poll_answer",
          args: [],
          text: "no text",
          type: "command",
          payload: {
            poll_id: update.poll_answer?.poll_id,
            options: update.poll_answer.option_ids,
            userid: update.poll_answer.user.id,
            name: update.poll_answer.user.first_name,
            username: update.poll_answer.user.username,
          },
          raw: update.poll_answer,
        };
      } else if (update?.message?.new_chat_members) {
        // Ignore service messages for new members without throwing on unregistered type
        return;
      } else if (update?.message?.from?.id && update?.message?.chat?.id) {
        const text = update.message.text;
        if (!text || typeof text !== "string") {
          // Skip non-text messages (photos, stickers, etc.) cleanly
          return;
        }

        const { command, args, messageType } =
          bot.messagehandler.messageExtractor(text);
        if (!command) {
          return;
        }

        ctx = {
          platform: telegramAdaptor.getPlatformName(),
          userId: update.message.from.id,
          chatId: update.message.chat.id,
          role: update.message.role || "User",
          command: command,
          args: args,
          text: text,
          type: messageType,
          raw: update.message,
        };
      } else if (update?.poll) {
        // Telegram 'poll' updates have no message/chat context; skip unless message is present
        return;
      }

      if (!ctx) {
        logger.info(
          "[Webhook] Received unhandled Telegram update type:",
          Object.keys(update || {}),
        );
        return;
      }

      const context = new Context(ctx, telegramAdaptor);
      await bot.messagehandler.handleEvent(context);
    } catch (error) {
      logger.error("[Webhook] Error processing update:", error);
    }
  });

  return router;
}

/**
 * Registers both bot command routes and Express HTTP routes.
 */
export function registerRoutes(app: Express, deps: RouteDependencies): void {
  registerBotRoutes(deps.bot);
  app.use(createHttpRouter(deps));
}

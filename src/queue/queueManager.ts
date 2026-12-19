import { Redis } from "ioredis";
import { logger } from "../utils/logger.js";
import { Queue, JobsOptions } from "bullmq";
// import { Task } from "@/types/taskTypes.js";

export class QueueManager<Q extends string = string> {
  private static instance: QueueManager<any>;
  private redisClient: InstanceType<typeof Redis>;
  private queues: Map<string, Queue> = new Map();
  private allowedQueues: Q[] = [];
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private isDisconnected = false;

  public static getInstance<T extends string = string>(
    allowedQueues?: T[],
  ): QueueManager<T> {
    if (!this.instance) {
      this.instance = new QueueManager<T>(allowedQueues || (["Ttask"] as T[]));
    } else if (allowedQueues) {
      // Update allowed queues if passed again
      const newQueues = Array.from(
        new Set([...this.instance.allowedQueues, ...allowedQueues]),
      );
      this.instance.allowedQueues = newQueues;
    }
    return this.instance as QueueManager<T>;
  }

  private constructor(allowedQueues: Q[]) {
    this.allowedQueues = allowedQueues;
    this.redisClient = this.createRedisConnection("Queue");
    this.startHeartbeat();
  }

  /**
   * Create a dedicated ioredis connection with BullMQ-safe retry and keepalive options.
   */
  public createRedisConnection(label: string = "BullMQ"): InstanceType<typeof Redis> {
    const client = new Redis(process.env.REDIS_URL!, {
      maxRetriesPerRequest: null,
      enableReadyCheck: false,
      keepAlive: 15000,
      connectTimeout: 10000,

      retryStrategy(times) {
        logger.info(`[${label}] Redis reconnect attempt ${times}`);
        return Math.min(times * 1000, 5000);
      },

      reconnectOnError(err) {
        const recoverable = ["READONLY", "ECONNRESET", "ETIMEDOUT", "EPIPE"];
        if (recoverable.some((code) => err.message.includes(code))) {
          logger.error(`[${label}] Redis recoverable error:`, err.message);
          return true;
        }
        return false;
      },

      lazyConnect: false,
    });

    client.on("ready", () => {
      logger.success(`[${label}] Redis connected and ready`);
    });

    client.on("close", () => {
      if (!this.isDisconnected) {
        logger.info(`[${label}] Redis connection closed`);
      }
    });

    client.on("error", (err: Error) =>
      logger.error(`[${label}] Redis Client Error`, err.message),
    );

    return client;
  }

  private startHeartbeat() {
    if (this.heartbeatInterval) clearInterval(this.heartbeatInterval);

    this.heartbeatInterval = setInterval(async () => {
      if (this.isDisconnected) return;
      if (this.redisClient.status === "ready") {
        try {
          await this.redisClient.ping();
        } catch (err: any) {
          logger.error("[Queue] Redis heartbeat ping failed:", err?.message || err);
        }
      }
    }, 25000);

    if (this.heartbeatInterval.unref) {
      this.heartbeatInterval.unref();
    }
  }

  /**
   * Get the Redis connection used for queues
   */
  getclient(): InstanceType<typeof Redis> {
    return this.redisClient;
  }

  /**
   * Get or create a BullMQ queue
   */
  public getQueue<T = any>(queueName: Q): Queue<T> {
    if (!this.allowedQueues.includes(queueName)) {
      throw new Error(
        `[Queue] Access denied: Queue "${queueName}" is not in the allowed list.`,
      );
    }

    if (!this.queues.has(queueName)) {
      const queue = new Queue<T>(queueName, {
        connection: this.redisClient,
        defaultJobOptions: {
          attempts: 3,
          backoff: {
            type: "exponential",
            delay: 1000,
          },
          removeOnComplete: true,
          removeOnFail: false,
        },
      });
      this.queues.set(queueName, queue);
      logger.info(`[Queue] Queue initialized: ${queueName}`);
    }
    return this.queues.get(queueName) as Queue<T>;
  }

  /**
   * Add a job to a specific queue
   */
  async addJob<T = any>(
    queueName: Q,
    jobName: string,
    data: T,
    options?: JobsOptions,
  ) {
    try {
      const queue = this.getQueue<T>(queueName);
      const job = await queue.add(jobName as any, data as any, options);
      logger.info(`[Queue] Job added to ${queueName}: ${jobName} (${job.id})`);
      return job;
    } catch (err) {
      logger.error(`[Queue] Failed to add job to queue ${queueName}:`, err);
      throw err;
    }
  }

  /**
   * Delete a job from a specific queue
   */
  async deleteJob(queueName: Q, jobId: string) {
    try {
      const queue = this.getQueue(queueName);
      const job = await queue.getJob(jobId);
      if (job) {
        await job.remove();
        logger.info(`[Queue] Job ${jobId} removed from queue ${queueName}`);
        return true;
      }
      return false;
    } catch (err) {
      logger.error(
        `[Queue] Failed to delete job from queue ${queueName}:`,
        err,
      );
      throw err;
    }
  }

  /**
   * Graceful disconnect
   */
  async disconnect() {
    this.isDisconnected = true;
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    for (const queue of this.queues.values()) {
      await queue.close();
    }
    await this.redisClient.quit();
  }
}

import type {
  Job,
  JobConfig,
  Pump,
  PumpConfig,
  PumpItem,
  Queue,
  QueueConfig,
  Scheduler,
  SchedulerConfig,
  Sync,
  Topic,
  TopicConfig,
} from "@k2b/sync";
import { withoutDatabaseValues } from "./logging/database-error";
import { overriding } from "./runtime-quiesce";

/**
 * Sync writes the message of a failed handler into its events, the dead letter and the state of a schedule or pump,
 * where only the text is left. So a handler hands Sync an error whose message names the database code, the table and
 * the constraint, and no value. The application's own `onError` still gets the error its handler threw.
 */
export const withSafeFailures = (sync: Sync): Sync => {
  const thrown = new WeakMap<object, Error>();
  const guard =
    <Args extends unknown[], T>(run: (...args: Args) => Promise<T>) =>
    async (...args: Args): Promise<T> => {
      try {
        return await run(...args);
      } catch (error) {
        const safe = withoutDatabaseValues(error);
        if (safe !== error && error instanceof Error && safe instanceof Error) thrown.set(safe, error);
        throw safe;
      }
    };
  return overriding<Sync>(sync, {
    job: <Input>(config: JobConfig): Job<Input> => {
      const job = sync.job<Input>(config);
      return overriding(job, {
        process: (options, handler) => {
          const { onError } = options;
          return job.process(
            onError
              ? { ...options, onError: (failure) => onError({ ...failure, error: thrown.get(failure.error) ?? failure.error }) }
              : options,
            guard(handler),
          );
        },
      });
    },
    queue: <T>(config: QueueConfig): Queue<T> => {
      const queue = sync.queue<T>(config);
      return overriding(queue, { process: (options, handler) => queue.process(options, guard(handler)) });
    },
    topic: <T>(config: TopicConfig): Topic<T> => {
      const topic = sync.topic<T>(config);
      return overriding(topic, { process: (options, handler) => topic.process(options, guard(handler)) });
    },
    scheduler: (config: SchedulerConfig): Scheduler => {
      const scheduler = sync.scheduler(config);
      return overriding(scheduler, {
        create: (definition) => scheduler.create({ ...definition, process: guard((context) => definition.process(context)) }),
      });
    },
    pump: <Input, Cursor, Item extends PumpItem>(config: PumpConfig<Input, Cursor, Item>): Pump<Input, Cursor> =>
      sync.pump<Input, Cursor, Item>({
        ...config,
        pull: guard((context) => config.pull(context)),
        dispatch: guard((context) => config.dispatch(context)),
      }),
  });
};

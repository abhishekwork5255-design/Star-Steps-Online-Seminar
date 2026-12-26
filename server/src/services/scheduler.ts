/**
 * Runs `processOne` until nothing is due, once a minute. `stop` starts no
 * further work and waits for the current item to be recorded.
 */
export const createScheduler = (
  name: string,
  processOne: () => Promise<boolean>,
  { intervalMs = 60 * 1000, batchSize = 10 } = {}
) => {
  let timer: ReturnType<typeof setInterval> | null = null;
  let activeRun: Promise<void> | null = null;
  let stopping = false;

  const processBatch = async () => {
    try {
      for (let i = 0; i < batchSize && !stopping; i++) {
        if (!(await processOne())) break;
      }
    } catch (error) {
      console.error(`${name} error:`, error);
    }
  };
  const runOnce = async () => {
    if (activeRun || stopping) return;
    activeRun = processBatch();
    await activeRun;
    activeRun = null;
  };

  return {
    start() {
      if (timer) return;
      stopping = false;
      console.log(`${name} started.`);
      void runOnce();
      timer = setInterval(() => void runOnce(), intervalMs);
    },
    async stop() {
      stopping = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
        console.log(`${name} stopped.`);
      }
      await activeRun;
    },
  };
};

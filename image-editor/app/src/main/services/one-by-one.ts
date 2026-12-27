/**
 * Runs jobs one after another, in the order they come. One that fails rejects for its caller only: the next still
 * runs. (On a plain promise chain nothing runs any more after the first failure.)
 */
export function oneByOne(): (job: () => Promise<void>) => Promise<void> {
  let last: Promise<void> = Promise.resolve();
  return (job) => {
    const run = last.then(job);
    last = run.catch(() => undefined);
    return run;
  };
}

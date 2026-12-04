import { performance } from "node:perf_hooks";

export class PerformanceTracker {
  constructor() {
    this.startTime = performance.now();
    this.metrics = {};
    this.timers = new Map();
  }

  start(stage) {
    this.timers.set(stage, performance.now());
  }

  end(stage) {
    if (!this.timers.has(stage)) {
      throw new Error(`Timer not started: ${stage}`);
    }

    const duration =
      performance.now() - this.timers.get(stage);

    this.metrics[stage] =
      (this.metrics[stage] || 0) + duration;

    this.timers.delete(stage);

    return duration;
  }

  getResults() {
    return {
      stages: Object.fromEntries(
        Object.entries(this.metrics).map(
          ([stage, duration]) => [
            stage,
            Number(duration.toFixed(2))
          ]
        )
      ),
      totalTimeMs: Number(
        (performance.now() - this.startTime).toFixed(2)
      )
    };
  }

  report() {
    const results = this.getResults();

    console.log("\n=== PERFORMANCE REPORT ===");

    console.table(results.stages);

    console.log(
      `Total execution time: ${results.totalTimeMs} ms`
    );

    console.log(
      `Total execution time: ${(results.totalTimeMs / 1000).toFixed(2)} seconds`
    );

    return results;
  }
}
import { PerformanceTracker } from "../src/utils/performance.js";

const tracker = new PerformanceTracker();

tracker.start("fetchPR");

await new Promise(resolve => setTimeout(resolve, 500));

tracker.end("fetchPR");


tracker.start("aiReview");

await new Promise(resolve => setTimeout(resolve, 2000));

tracker.end("aiReview");

tracker.report();
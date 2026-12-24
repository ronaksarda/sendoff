// Writes results/index.html from the saved results. It runs no benchmark.
// Usage: npx tsx scripts/renderPage.ts
import { renderResultsHtml } from "../src/bench/renderHtml.js";

console.log(renderResultsHtml());

import "dotenv/config";
import { loadConfig } from "./config.js";
import { initSentry } from "./sentry.js";

const config = loadConfig();
initSentry(config.mode);

console.log(JSON.stringify({ event: "sendoff.boot", mode: config.mode }));

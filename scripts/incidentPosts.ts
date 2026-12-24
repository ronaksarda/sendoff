// Reads the public thread of the internship incident again and prepares it for the replay.
// The posts stay in data/live/, which is not in git. The repo gets only post IDs and labels.
// Usage: npx tsx scripts/incidentPosts.ts
import fs from "node:fs";
import { stripHtml } from "../src/sources/hn.js";
import { withoutPeople } from "../src/selfRepair/mistakes.js";

const STORY = "50716606";
const DIR = "data/live/replay";
interface Hit { objectID: string; parent_id?: number | string; comment_text?: string }

const res = await fetch(`https://hn.algolia.com/api/v1/search_by_date?tags=comment,story_${STORY}&hitsPerPage=1000`);
if (!res.ok) throw new Error(`Hacker News answered ${res.status}.`);
const hits = ((await res.json()) as { hits: Hit[] }).hits;
const names = fs.existsSync(`${DIR}/names.json`) ? (JSON.parse(fs.readFileSync(`${DIR}/names.json`, "utf8")) as string[]) : [];
const posts = hits
  .filter((h) => h.comment_text && String(h.parent_id) === STORY)
  .map((h) => ({ id: h.objectID, post: withoutPeople(stripHtml(h.comment_text!), names) }))
  // A fixed order that has nothing to do with the rules or the date.
  .sort((a, b) => (Number(a.id) * 7919) % 100003 - (Number(b.id) * 7919) % 100003);
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(`${DIR}/posts.json`, JSON.stringify(posts, null, 1));
// For labelling: numbers instead of IDs, and no answer of any rule.
fs.writeFileSync(`${DIR}/sheet.txt`, posts.map((p, i) => `#${i + 1} ${p.post}`).join("\n\n"));
console.log(`${posts.length} posts, ${posts.reduce((n, p) => n + p.post.length, 0)} characters`);

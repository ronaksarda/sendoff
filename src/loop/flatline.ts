// Types for the Flatline script, which is plain JavaScript so that people can copy one file.
// @ts-expect-error See above.
import * as flatline from "../../skills/flatline/flatline.mjs";

export interface Call {
  tool: string;
  input: unknown;
  output: unknown;
  timestamp: string;
}
export interface FlatResult {
  tool: string;
  calls: number;
  inputs: number;
  sameAnswer: number;
  share: number;
  flat: boolean;
  answer: string;
}

export const findFlatTools = flatline.findFlatTools as (calls: Call[]) => FlatResult[];
export const rowsToCalls = flatline.rowsToCalls as (rows: unknown[]) => Call[];

export const fetchRows = flatline.fetchRows as (target: string, period: string, tools: string[]) => Promise<unknown[]>;

export const answerKey = flatline.answerKey as (call: Call) => string;

/** Which answer each call got, in time order: 0 for the first answer, 1 for the next new one, and so on. For drawing. */
export function answerLevels(calls: Call[]): number[] {
  const keys = [...calls].sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1)).map((c) => answerKey(c));
  const seen = [...new Set(keys)];
  return keys.map((k) => seen.indexOf(k));
}

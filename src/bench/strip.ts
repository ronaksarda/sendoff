// @ts-expect-error Plain JavaScript, so that the public page can run the same file.
import * as strip from "./strip.mjs";

/** Draws one beat for each call. See strip.mjs. */
export const stripSvg = strip.stripSvg as (levels: number[], label: string, cls?: string) => string;

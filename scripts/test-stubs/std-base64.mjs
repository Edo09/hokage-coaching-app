// Stand-in for Deno's own "jsr:@std/encoding@1/base64" under `npm test` (see
// ../test-resolve.mjs). The same result, the Node way.
import { Buffer } from "node:buffer";

export const encodeBase64 = (data) => Buffer.from(data).toString("base64");

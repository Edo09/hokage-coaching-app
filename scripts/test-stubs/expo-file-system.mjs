// Stand-in for "expo-file-system" under `npm test` (see ../test-resolve.mjs).
// The tests run as the web app, which keeps no files.
export class Directory {}
export class File {}
export const Paths = { document: "" };

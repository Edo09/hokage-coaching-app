// Stand-in for "@react-native-async-storage/async-storage" under `npm test`
// (see ../test-resolve.mjs): the real one needs a phone or a browser.
const items = new Map();
export default {
  getItem: async (key) => items.get(key) ?? null,
  setItem: async (key, value) => void items.set(key, value),
  removeItem: async (key) => void items.delete(key),
  getAllKeys: async () => [...items.keys()],
  multiRemove: async (keys) => keys.forEach((key) => items.delete(key)),
};

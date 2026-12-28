import AsyncStorage from "@react-native-async-storage/async-storage";
import { Image } from "expo-image";

import { isAccountKey } from "@/src/lib/delete-account";

/** What a normal sign-out leaves on the phone on purpose, for the next time:
    once the account is deleted there is none. */
export async function forgetAccount(userId: string): Promise<void> {
  const keys = (await AsyncStorage.getAllKeys()).filter((key) => isAccountKey(key, userId));
  if (keys.length > 0) await AsyncStorage.multiRemove(keys);
  await Image.clearMemoryCache();
  await Image.clearDiskCache();
}

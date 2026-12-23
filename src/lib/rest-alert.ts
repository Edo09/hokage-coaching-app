import * as Haptics from "expo-haptics";
import * as Notifications from "expo-notifications";
import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioPlayer,
} from "expo-audio";
import { Alert, AppState, Linking, Platform, Vibration } from "react-native";

import { canScheduleExactAlarms, openExactAlarmSettings } from "@/modules/exact-alarms";
import i18n from "@/src/i18n";
import { alertSounds, alertVibrates, type AlertMode, getAlertMode } from "@/src/lib/alert-mode";
import { isReminderData } from "@/src/lib/reminders";
import { customSoundUri } from "@/src/lib/custom-sounds";
import { getCustomSoundFiles, getSoundChoice } from "@/src/lib/sound-choice";
import { isCoachPushData } from "@/src/utils/push";
import {
  type Cue,
  OLD_REST_CHANNELS,
  restChannelId,
  restChannelSettings,
  type SoundSet,
} from "@/src/utils/sound-sets";
import { type BuzzKind, VIBRATIONS } from "@/src/utils/vibration";

/**
 * How the client learns their rest is over.
 *
 * Three signals, because one is never enough in a gym: a vibration pattern, a
 * chime, and — for the case that actually matters — a local notification, since
 * the phone is usually face-down on a bench with the app backgrounded and JS
 * frozen. The first two only exist while the app is foregrounded; the
 * notification is what survives a locked screen.
 *
 * All three fail soft. A denied permission, a muted device or an audio session
 * the OS refuses must never break the countdown itself.
 *
 * Which of sound and vibration play is the client's choice (Ajustes, see
 * `@/src/lib/alert-mode`), read at the moment each alert fires or is
 * scheduled. Starting a rest gets a short cue in the same mode, and so does
 * the «10 seconds left» heads-up. The same choice decides whether a new
 * record and a finished day get their sound (`playCelebration`).
 *
 * Which sound plays at each moment is the coach's pick (the panel's «Sonidos
 * de la app», `@/src/lib/sound-choice`), also read when it plays: a built-in
 * set, or the coach's own file. Except «rest over», which is the phone's own
 * notification sound: on Android both in the app and in its notification, on
 * iPhone in the notification.
 */

/** iOS only buzzes for a notification that has a sound, so "vibrate only"
    plays silence. */
const SILENT_SOUND = "rest_silent.wav";

/** Android's address for the phone's chosen notification sound. */
const PHONE_SOUND = "content://settings/system/notification_sound";

/**
 * Android vibration patterns, [wait, buzz, wait, buzz…], from
 * `@/src/utils/vibration` (each buzz long enough to be felt on a bench). iOS
 * ignores the lengths and fires its fixed-length vibration at each offset,
 * which suits the end of a rest; its other cues use haptics (see below).
 */
const pattern = (vibration: BuzzKind) => [...VIBRATIONS[vibration]];

const isWeb = Platform.OS === "web";

/**
 * Every set's files, by moment, named by `soundFileName` (Metro needs each
 * require spelled out).
 */
const SOUNDS: Record<SoundSet, Record<Cue, number>> = {
  classic: {
    start: require("@/assets/sounds/rest_start.wav"),
    warn: require("@/assets/sounds/rest_warn.wav"),
    done: require("@/assets/sounds/rest_done.wav"),
    record: require("@/assets/sounds/record.wav"),
    day: require("@/assets/sounds/day_done.wav"),
  },
  bells: {
    start: require("@/assets/sounds/bells_start.wav"),
    warn: require("@/assets/sounds/bells_warn.wav"),
    done: require("@/assets/sounds/bells_done.wav"),
    record: require("@/assets/sounds/bells_record.wav"),
    day: require("@/assets/sounds/bells_day.wav"),
  },
  ring: {
    start: require("@/assets/sounds/ring_start.wav"),
    warn: require("@/assets/sounds/ring_warn.wav"),
    done: require("@/assets/sounds/ring_done.wav"),
    record: require("@/assets/sounds/ring_record.wav"),
    day: require("@/assets/sounds/ring_day.wav"),
  },
  arcade: {
    start: require("@/assets/sounds/arcade_start.wav"),
    warn: require("@/assets/sounds/arcade_warn.wav"),
    done: require("@/assets/sounds/arcade_done.wav"),
    record: require("@/assets/sounds/arcade_record.wav"),
    day: require("@/assets/sounds/arcade_day.wav"),
  },
};
/** One player per file, keyed "set/cue". */
const players = new Map<string, AudioPlayer>();

/**
 * The player for a moment's sound: the coach's own file once it is on the
 * phone (`@/src/lib/custom-sounds`), else the coach's built-in set; on Android
 * «rest over» is the phone's notification sound instead. Built on
 * demand, not at import: constructing a player allocates a decoder (and on
 * web fetches the asset), and most sessions — nutrition, progress — never
 * start a rest timer. `primeRestAlert` is what keeps that cost off the moment
 * the chime has to sound.
 */
function getPlayer(cue: Cue): AudioPlayer | null {
  const path = getCustomSoundFiles()[cue];
  const custom = path != null ? customSoundUri(path) : null;
  const set = getSoundChoice()[cue];
  const phone = cue === "done" && Platform.OS === "android";
  const uri = phone ? PHONE_SOUND : custom;
  const key = uri ?? `${set}/${cue}`;
  const existing = players.get(key);
  if (existing != null) return existing;
  try {
    const created = createAudioPlayer(uri != null ? { uri } : SOUNDS[set][cue]);
    players.set(key, created);
    return created;
  } catch {
    return null;
  }
}

function play(cue: Cue) {
  const p = getPlayer(cue);
  if (p == null) return;
  try {
    // Rewind first: the player holds its position from the previous rest, and
    // a finished player replays nothing until it is seeked back to 0. Don't
    // await it — a seek that resolves after the play() still lands in time, and
    // waiting would add latency to the one call that must not have any.
    p.seekTo(0).catch(() => {});
    p.play();
  } catch {}
}

/** Channels already created this session (creating is idempotent, but async). */
const createdChannels = new Set<string>();

/**
 * Create the Android channel for this mode if this session hasn't yet, and
 * return its id. Android takes sound and vibration from the channel, and a
 * channel is immutable once created, so each mode is its own channel
 * (`restChannelId`).
 */
async function ensureChannel(mode: AlertMode): Promise<string> {
  const id = restChannelId(mode);
  if (Platform.OS !== "android" || createdChannels.has(id)) return id;
  try {
    await Notifications.setNotificationChannelAsync(id, {
      name: i18n.t(`settings.restAlertChannel_${mode}`),
      importance: Notifications.AndroidImportance.HIGH,
      ...restChannelSettings(mode),
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      // ALARM usage, not NOTIFICATION: it plays on the alarm stream, so a phone
      // silenced for the gym still ends the set audibly. Same call as
      // playsInSilentMode on iOS.
      audioAttributes: {
        usage: Notifications.AndroidAudioUsage.ALARM,
        contentType: Notifications.AndroidAudioContentType.SONIFICATION,
      },
    });
    createdChannels.add(id);
  } catch {}
  return id;
}

/** Whether this session has dropped earlier builds' channels. */
let tidied = false;

/**
 * Drop the channels earlier builds made, so the phone's notification settings
 * list only today's. Run when a rest is scheduled, right after the previous
 * rest's notification was cancelled, so none is pending on them.
 */
async function dropStaleChannels(): Promise<void> {
  if (Platform.OS !== "android" || tidied) return;
  tidied = true;
  await Promise.all(
    OLD_REST_CHANNELS.map((id) => Notifications.deleteNotificationChannelAsync(id).catch(() => {})),
  );
}

/**
 * Idempotent app-start wiring: audio session, Android channel, foreground
 * behaviour. Safe to call from module scope alongside the other setup helpers.
 */
export function setupRestAlerts() {
  if (isWeb) return;

  // playsInSilentMode: a rest timer is an alarm. Someone who muted their phone
  // to lift still expects the set to end audibly — same contract as the stock
  // clock app. duckOthers dips their music for the chime instead of stopping it.
  setAudioModeAsync({
    playsInSilentMode: true,
    interruptionMode: "duckOthers",
    shouldPlayInBackground: false,
    allowsRecording: false,
  }).catch(() => {});

  // Foreground rest finishes are already covered by the chime and the
  // vibration above, so the OS notification would double up. Suppress it
  // rather than skipping the schedule: whether the app is foregrounded at 0:00
  // is not knowable when the timer starts. The app's only handler, so it also
  // decides for the local reminders (`@/src/lib/reminders`) and the coach's
  // pushes (`@/src/lib/push`): those always show, since nothing on screen
  // says what they say.
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const data = notification.request.content.data;
      const show =
        isReminderData(data) || isCoachPushData(data) || AppState.currentState !== "active";
      return {
        shouldShowBanner: show,
        shouldShowList: show,
        shouldPlaySound: show,
        shouldSetBadge: false,
      };
    },
  });

  // The channel for the default mode, so Android 13+ has one to attach the
  // notification-permission prompt to. Other modes' channels are created when
  // first used (scheduleRestDoneNotification).
  void ensureChannel(getAlertMode());
}

/**
 * Build the player now so 0:00 costs nothing but a `play()`. Called when a rest
 * starts: loading the asset at fire time makes the chime arrive late, which on
 * a 90s rest is exactly the beat the client is listening for.
 */
export function primeRestAlert() {
  if (!alertSounds(getAlertMode())) return;
  getPlayer("warn");
  getPlayer("done");
}

/** Same for the celebration sounds: called when an exercise sheet opens, so
    a record or the day's last set doesn't wait on loading its sound. */
export function primeWorkoutCues() {
  if (!alertSounds(getAlertMode())) return;
  getPlayer("record");
  getPlayer("day");
}

/**
 * Buzz and/or chime, per the alert mode. Needs JS to be running, so on native
 * this only covers a foregrounded finish — the notification covers the rest.
 * On web it also fires from a hidden tab, which is the only signal that
 * surface has. `mode` defaults to the saved one (Ajustes passes the option
 * being previewed).
 */
export function playRestDoneAlert(mode: AlertMode = getAlertMode()) {
  if (!isWeb && alertVibrates(mode)) {
    try {
      Vibration.vibrate(pattern("done"));
    } catch {}
  }
  if (alertSounds(mode)) play("done");
}

/** Android: the pattern; iOS, whose vibrations are all one length: `ios`. */
function buzz(vibration: BuzzKind, ios: () => void) {
  if (Platform.OS === "ios") {
    ios();
    return;
  }
  try {
    Vibration.vibrate(pattern(vibration));
  } catch {}
}

const heavyTap = () => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});

/**
 * A rest just started: a firm buzz and/or a quick two-note cue, per the
 * alert mode, so the client knows the tap landed without looking.
 */
export function playRestStartAlert(mode: AlertMode = getAlertMode()) {
  if (!isWeb && alertVibrates(mode)) buzz("start", heavyTap);
  if (alertSounds(mode)) play("start");
}

/**
 * Ten seconds of rest left: a ping and/or two buzzes, per the alert mode, so
 * the client can get set before the end. Only while the app is open (the
 * rest timer checks); there is no notification for it.
 */
export function playRestWarningAlert(mode: AlertMode = getAlertMode()) {
  if (!isWeb && alertVibrates(mode)) {
    buzz("warn", () => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
    });
  }
  if (alertSounds(mode)) play("warn");
}

/**
 * The sound for a new record ("record") or a finished day ("day"), when the
 * alert mode has sound. The buzz is `playWorkoutBuzz`, timed by the screen.
 */
export function playCelebration(kind: "record" | "day", mode: AlertMode = getAlertMode()) {
  if (alertSounds(mode)) play(kind);
}

/**
 * The buzz for a new record, a finished day, or «Superserie: sin descanso»,
 * when the alert mode vibrates: on Android its pattern; on iPhone the
 * success haptic, or two heavy taps for the superset.
 */
export function playWorkoutBuzz(kind: "record" | "day" | "superset", mode: AlertMode = getAlertMode()) {
  if (isWeb || !alertVibrates(mode)) return;
  buzz(kind, () => {
    if (kind === "superset") {
      void heavyTap();
      setTimeout(() => void heavyTap(), 150);
    } else {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }
  });
}

/**
 * Id of the pending completion notification, and a token that invalidates it.
 *
 * Scheduling is async while stopping a timer is not, so a client who starts and
 * immediately skips a rest can have the cancel land before the id exists. The
 * token is bumped by every schedule and every cancel; a schedule whose token is
 * stale by the time it resolves cancels the notification it just created.
 */
let pendingId: string | null = null;
let token = 0;

/**
 * Latched once granted, so the happy path is a plain boolean read. A denial is
 * deliberately NOT cached: someone who declines the prompt mid-workout and then
 * turns notifications on in Settings should get them on the next set, not after
 * an app restart. `requestPermissionsAsync` no-ops once the OS has stopped
 * asking, so re-checking costs nothing and never re-prompts.
 */
let granted = false;

async function ensurePermission(): Promise<boolean> {
  if (granted) return true;
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) {
      granted = true;
    } else if (current.canAskAgain) {
      granted = (await Notifications.requestPermissionsAsync()).granted;
    }
  } catch {
    return false;
  }
  return granted;
}

/** Asked once per app run each. */
const asked = new Set<"notifications" | "alarms">();

/**
 * Without these Android says nothing at 0:00 on a locked screen: with no
 * notification permission there is none at all, and without «Alarms &
 * reminders» it arrives late. Asked when a rest starts, when it matters.
 */
function askToAllow(what: "notifications" | "alarms") {
  if (asked.has(what)) return;
  asked.add(what);
  const open = () => {
    if (what === "alarms" && openExactAlarmSettings()) return;
    void Linking.openSettings().catch(() => {});
  };
  Alert.alert(
    i18n.t("program.restLockedTitle"),
    i18n.t(what === "alarms" ? "program.restAllowAlarms" : "program.restAllowNotifications"),
    [
      { text: i18n.t("reminders.notNow"), style: "cancel" },
      { text: i18n.t("settings.exactAlarmsAction"), onPress: open },
    ],
  );
}

/**
 * Schedule the "rest is over" notification `seconds` out, replacing any
 * pending one. Call on every change to the end time — start, resume, +30s.
 *
 * On Android it only fires on time with exact-alarm access ("Alarms &
 * reminders", denied by default on Android 14+); without it the OS may deliver
 * it late. Ajustes asks for it — see `@/modules/exact-alarms`. The app declares
 * SCHEDULE_EXACT_ALARM only: Play reserves USE_EXACT_ALARM for apps whose core
 * function is an alarm, timer or calendar.
 */
export function scheduleRestDoneNotification(seconds: number, label?: string | null) {
  // expo-notifications has no local scheduling on web, and the PWA is a
  // secondary surface here — the foreground chime covers it.
  if (isWeb || seconds <= 0) return;

  cancelRestDoneNotification();
  const mine = token;
  const mode = getAlertMode();

  void (async () => {
    const channelId = await ensureChannel(mode);
    await dropStaleChannels();
    if (!(await ensurePermission())) {
      askToAllow("notifications");
      return;
    }
    if (!canScheduleExactAlarms()) askToAllow("alarms");
    try {
      const id = await Notifications.scheduleNotificationAsync({
        content: {
          title: i18n.t("program.restDone"),
          body: label
            ? i18n.t("program.restNotifNext", { name: label })
            : i18n.t("program.restNotifBody"),
          // The phone's own sound. iOS reads it off the notification (and only
          // buzzes when there is one, hence silence for "vibrate only");
          // Android plays the channel's, but mutes a notification that names
          // no sound here.
          sound: alertSounds(mode) ? true : SILENT_SOUND,
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
          seconds,
          repeats: false,
          channelId,
        },
      });
      if (token !== mine) {
        // Cancelled while we were scheduling — undo it.
        void Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
        return;
      }
      pendingId = id;
    } catch {}
  })();
}

/** Drop any pending completion notification. Safe to call when there is none. */
export function cancelRestDoneNotification() {
  if (isWeb) return;
  token += 1;
  const id = pendingId;
  pendingId = null;
  if (id == null) return;
  Notifications.cancelScheduledNotificationAsync(id).catch(() => {});
}

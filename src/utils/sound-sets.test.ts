/// <reference types="node" />
// `npm test`: node:test on the app sources (see scripts/test-resolve.mjs). The
// reference above loads Node's types, which this tsconfig leaves out.
// The coach's pick of workout sounds: one set per moment, from the sets built
// into the app (the panel's «Sonidos de la app», public.app_sound_settings).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  CUES,
  customSoundCacheName,
  customSoundFiles,
  DEFAULT_SOUND_CHOICE,
  OLD_REST_CHANNELS,
  restChannelId,
  restChannelSettings,
  SOUND_SETS,
  soundChoiceFromRow,
  soundFileName,
} from "@/src/utils/sound-sets";
import { VIBRATIONS } from "@/src/utils/vibration";

describe("soundChoiceFromRow", () => {
  it("reads the coach's row, one column per moment", () => {
    assert.deepEqual(
      soundChoiceFromRow({
        rest_start: "ring",
        rest_warn: "bells",
        rest_done: "ring",
        new_record: "arcade",
        day_complete: "classic",
      }),
      { start: "ring", warn: "bells", done: "ring", record: "arcade", day: "classic" },
    );
  });

  it("is the classic set everywhere without a row", () => {
    assert.deepEqual(DEFAULT_SOUND_CHOICE, {
      start: "classic",
      warn: "classic",
      done: "classic",
      record: "classic",
      day: "classic",
    });
    assert.deepEqual(soundChoiceFromRow(null), DEFAULT_SOUND_CHOICE);
    assert.deepEqual(soundChoiceFromRow(undefined), DEFAULT_SOUND_CHOICE);
  });

  it("plays classic for a set this build doesn't have", () => {
    // A later panel may offer a set that an older app build lacks.
    assert.deepEqual(
      soundChoiceFromRow({ rest_start: "whistle", rest_warn: 7, rest_done: null, new_record: "bells" }),
      { start: "classic", warn: "classic", done: "classic", record: "bells", day: "classic" },
    );
  });
});

describe("the coach's own sounds", () => {
  it("lists the uploaded file of each moment set to custom", () => {
    assert.deepEqual(
      customSoundFiles({
        rest_start: "custom",
        rest_start_file: "custom/rest_start-5.wav",
        rest_done: "ring",
        rest_done_file: "custom/rest_done-2.wav",
        day_complete: "custom",
        day_complete_file: "custom/day_complete-9.wav",
      }),
      { start: "custom/rest_start-5.wav", day: "custom/day_complete-9.wav" },
    );
    assert.deepEqual(customSoundFiles(null), {});
  });

  it("ignores a file that isn't a WAV in custom/", () => {
    assert.deepEqual(customSoundFiles({ rest_warn: "custom", rest_warn_file: "../meal-photos/x.wav" }), {});
    assert.deepEqual(customSoundFiles({ rest_warn: "custom", rest_warn_file: "custom/x.mp3" }), {});
    assert.deepEqual(customSoundFiles({ rest_warn: "custom", rest_warn_file: null }), {});
  });

  it("falls back to classic before the file is on the phone", () => {
    const row = { rest_done: "custom", rest_done_file: "custom/rest_done-2.wav" };
    assert.equal(soundChoiceFromRow(row).done, "classic");
  });

  it("names the phone's copy after the upload, so a new upload is a new file", () => {
    assert.equal(customSoundCacheName("custom/rest_done-1730000000000.wav"), "rest_done-1730000000000.wav");
  });
});

describe("soundFileName", () => {
  it("keeps the classic files' names; the other sets prefix theirs", () => {
    assert.equal(soundFileName("classic", "start"), "rest_start.wav");
    assert.equal(soundFileName("classic", "warn"), "rest_warn.wav");
    assert.equal(soundFileName("classic", "done"), "rest_done.wav");
    assert.equal(soundFileName("classic", "record"), "record.wav");
    assert.equal(soundFileName("classic", "day"), "day_done.wav");
    assert.equal(soundFileName("ring", "done"), "ring_done.wav");
    assert.equal(soundFileName("arcade", "day"), "arcade_day.wav");
  });

  it("names only files that exist, with names Android allows for resources", () => {
    for (const set of SOUND_SETS) {
      for (const cue of CUES) {
        const name = soundFileName(set, cue);
        assert.match(name, /^[a-z][a-z0-9_]*\.wav$/);
        assert.ok(existsSync(`assets/sounds/${name}`), `assets/sounds/${name} is missing`);
      }
    }
  });

  it("bundles the silent sound a vibrate-only notification names (app.json)", () => {
    const app = JSON.parse(readFileSync("app.json", "utf8"));
    const plugin = app.expo.plugins.find(
      (p: unknown) => Array.isArray(p) && p[0] === "expo-notifications",
    );
    assert.ok(plugin[1].sounds.includes("./assets/sounds/rest_silent.wav"));
  });
});

describe("the player's files (src/lib/rest-alert.ts)", () => {
  it("map each set and moment to the file soundFileName names", () => {
    // Metro needs every require spelled out, so the map is written by hand.
    const source = readFileSync("src/lib/rest-alert.ts", "utf8");
    for (const set of SOUND_SETS) {
      const block = new RegExp(`\\n  ${set}: \\{([^}]*)\\}`).exec(source);
      assert.ok(block != null, `no file map for ${set}`);
      for (const cue of CUES) {
        assert.ok(
          block[1].includes(`${cue}: require("@/assets/sounds/${soundFileName(set, cue)}")`),
          `${set}.${cue} should play ${soundFileName(set, cue)}`,
        );
      }
    }
  });
});

describe("restChannelId", () => {
  it("is new for every mode: the phone's sound and the longer vibration need new channels", () => {
    // Android keeps a channel's first sound and vibration for good.
    assert.equal(restChannelId("both"), "rest-sound-vibrate-v3");
    assert.equal(restChannelId("vibrate"), "rest-vibrate-v3");
    assert.equal(restChannelId("sound"), "rest-sound-v3");
  });
});

describe("restChannelSettings", () => {
  it("asks for the phone's own notification sound by naming none", () => {
    // A `sound` key, even null, would replace the phone's default.
    assert.ok(!("sound" in restChannelSettings("both")));
    assert.ok(!("sound" in restChannelSettings("sound")));
    assert.equal(restChannelSettings("vibrate").sound, null);
  });

  it("vibrates with the rest-over pattern, except in sound only", () => {
    assert.deepEqual(restChannelSettings("both").vibrationPattern, [...VIBRATIONS.done]);
    assert.deepEqual(restChannelSettings("vibrate").vibrationPattern, [...VIBRATIONS.done]);
    assert.equal(restChannelSettings("sound").enableVibrate, false);
    assert.equal(restChannelSettings("sound").vibrationPattern, null);
  });
});

describe("OLD_REST_CHANNELS", () => {
  it("lists every channel an earlier build could have made, and none of today's", () => {
    const earlier = [
      "rest-sound-vibrate", "rest-vibrate", "rest-sound",
      "rest-sound-vibrate-v2", "rest-vibrate-v2",
      ...["bells", "ring", "arcade"].flatMap((set) => [
        `rest-sound-${set}`, `rest-sound-vibrate-${set}`, `rest-sound-vibrate-${set}-v2`,
      ]),
    ];
    assert.deepEqual([...OLD_REST_CHANNELS].sort(), earlier.sort());
    for (const mode of ["both", "vibrate", "sound"] as const) {
      assert.ok(!OLD_REST_CHANNELS.includes(restChannelId(mode)));
    }
  });
});

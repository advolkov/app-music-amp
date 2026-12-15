import { test } from "node:test";
import assert from "node:assert/strict";
import { addFavoriteSong, collectPages, currentRow, developerToken, remainingTime } from "../web/library.mjs";

test("loads all library pages and preserves order", async () => {
  const calls = [];
  const music = { api: { async music(path, options) {
    calls.push([path, options]);
    return options.offset
      ? { data: { data: ["second"] } }
      : { data: { data: ["first"], next: "/v1/me/library/playlists?offset=1" } };
  } } };
  assert.deepEqual(await collectPages(music, "/v1/me/library/playlists"), ["first", "second"]);
  assert.deepEqual(calls, [
    ["v1/me/library/playlists", {}],
    ["v1/me/library/playlists", { offset: "1" }],
  ]);
});

test("rejects foreign and repeating pagination links", async () => {
  for (const next of ["https://example.com/v1/me/library/playlists", "/v1/me/library/playlists"]) {
    const music = { api: { async music() { return { data: { data: [], next } }; } } };
    await assert.rejects(collectPages(music, "/v1/me/library/playlists"), /invalid playlist page/);
  }
});

test("retries a transient library 401 without requesting new credentials", async () => {
  let requests = 0;
  const music = { api: { async music(path, options, request) {
    assert.equal(request.fetchOptions.cache, "no-store");
    if (++requests === 1) throw Object.assign(new Error("Unauthorized"), { data: { status: 401 } });
    return { data: { data: ["playlist"] } };
  } } };
  assert.deepEqual(await collectPages(music, "/v1/me/library/playlists"), ["playlist"]);
  assert.equal(requests, 2);
});

test("maps catalog and library song IDs without highlighting the wrong duplicate", () => {
  const track = { id: "i.library", attributes: { playParams: { catalogId: "123" } } };
  const songs = [track, { id: "612" }, track];
  assert.equal(currentRow(songs, { id: "123" }, 2), 2);
  assert.equal(currentRow(songs, { id: "123" }, -1), -1);
  assert.equal(currentRow(songs, { id: "612" }, undefined), 1);
});

test("favorites a library song using its Apple Music catalog ID", async () => {
  const calls = [];
  const music = { api: { async music(path, params, options) {
    calls.push({ path, params, method: options.fetchOptions.method });
    if (path.endsWith("/catalog")) return { data: { data: [{ id: "200", type: "songs" }] } };
    return { response: { status: 202 } };
  } } };
  assert.equal(await addFavoriteSong(music, {
    id: "i.saved", type: "library-songs", attributes: { playParams: { catalogId: "100" } },
  }), true);
  assert.equal(await addFavoriteSong(music, { id: "i.other", type: "library-songs" }), true);
  assert.equal(await addFavoriteSong(music, { id: "999", type: "music-videos" }), false);
  assert.deepEqual(calls, [
    { path: "v1/me/favorites", params: { "ids[songs]": "100" }, method: "POST" },
    { path: "v1/me/library/songs/i.other/catalog", params: {}, method: undefined },
    { path: "v1/me/favorites", params: { "ids[songs]": "200" }, method: "POST" },
  ]);
});

test("shows rounded time remaining and accepts only a current developer JWT", () => {
  assert.equal(remainingTime({ currentPlaybackTime: 61.2, currentPlaybackDuration: 120 }), "-00:59");
  assert.equal(remainingTime({ currentPlaybackTime: 9 }, { attributes: { durationInMillis: 250_000 } }), "-04:01");
  assert.equal(remainingTime({ currentPlaybackTime: 0 }), "--:--");
  const token = (exp) => `eyJhbGciOiJFUzI1NiJ9.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.test`;
  const valid = token(Math.floor(Date.now() / 1000) + 60);
  assert.equal(developerToken(` ${valid}\n`), valid);
  assert.throws(() => developerToken(token(1)), /expired/);
  assert.throws(() => developerToken("not-a-token"), /JWT/);
});

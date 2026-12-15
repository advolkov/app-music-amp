import {
  HTTP_UNAUTHORIZED, MILLISECONDS_PER_SECOND, NO_TRACK_INDEX,
  addFavoriteSong, clock, collectPages, currentRow, developerToken, musicApiStatus, remainingTime, trackIds,
} from "./library.mjs";

const byId = (id) => document.getElementById(id);
const ui = Object.fromEntries([
  "drag", "close", "time", "playing-led", "track-title", "track-artist",
  "volume", "volume-value", "previous", "play", "next", "repeat", "repeat-mode", "shuffle",
  "shuffle-led", "playlist-toggle", "panel", "back", "panel-title", "playlist-search", "setup", "developer-token",
  "configure", "sign-in-area", "sign-in", "window-actions", "pin-window", "window-options", "options-menu",
  "change-token", "replace-rejected-token", "rows", "panel-status", "track-menu", "favorite-track",
].map((id) => [id, byId(id)]));

const tokenKey = "developer-token";
const volumeKey = "volume";
const pinKey = "always-on-top";
const endpoint = "/v1/me/library/playlists";
const DEFAULT_VOLUME_PERCENT = 70;
const MAX_VOLUME_PERCENT = 100;
const TRACK_MENU_MARGIN_PX = 4;
const MUSICKIT_LOAD_TIMEOUT_MS = 15_000;
const PLAYBACK_REFRESH_INTERVAL_MS = 500;
const DEFAULT_REPEAT_MODES = { off: 0, one: 1, all: 2 };
const SHUFFLE_OFF = 0;
const SHUFFLE_SONGS = 1;
const PRIMARY_POINTER_BUTTON = 0;
const HTTP_FORBIDDEN = 403;
const HTTP_CLIENT_ERROR_START = 400;
const HTTP_SERVER_ERROR_END = 599;
const AUTHORIZATION_ERROR_CODE_PATTERN = /^[A-Z][A-Z_]{2,36}$/;
const APPLE_MUSIC_AUTH_ORIGIN = "https://authorize.music.apple.com";
const APPLE_MUSIC_CATALOG_PROBE = "v1/storefronts/us";
const MUSICKIT_SCRIPT_URL = "https://js-cdn.music.apple.com/musickit/v3/musickit.js";
const state = {
  music: null,
  configuring: false,
  authorizing: false,
  authorized: false,
  open: true,
  busy: false,
  screen: "setup",
  playlists: null,
  playlist: null,
  tracks: [],
  selected: NO_TRACK_INDEX,
  loadedPlaylist: null,
  favoriteTarget: null,
  navigation: 0,
  error: "",
  volume: Number(localStorage.getItem(volumeKey) ?? DEFAULT_VOLUME_PERCENT),
};

function host(command) {
  window.ipc?.postMessage(command);
}

function setPinned(pinned) {
  ui["pin-window"].setAttribute("aria-pressed", String(pinned));
  ui["pin-window"].title = pinned ? "Unpin window" : "Keep window on top";
  host(pinned ? "pin" : "unpin");
}

function setOpen(open) {
  state.open = open;
  ui.panel.hidden = !open;
  if (!open) {
    setOptionsOpen(false);
    closeTrackMenu();
  }
  ui["playlist-toggle"].setAttribute("aria-expanded", String(open));
  host(open ? "expand" : "collapse");
}

function setOptionsOpen(open) {
  ui["options-menu"].hidden = !open;
  ui["window-options"].setAttribute("aria-expanded", String(open));
}

function closeTrackMenu() {
  ui["track-menu"].hidden = true;
  state.favoriteTarget = null;
}

function openTrackMenu(event, track, rowButton) {
  event.preventDefault();
  if (!state.authorized) return;
  setOptionsOpen(false);
  const menu = ui["track-menu"];
  state.favoriteTarget = { track, rowButton };
  menu.hidden = false;
  const row = rowButton.getBoundingClientRect();
  const x = event.clientX || row.left;
  const y = event.clientY || row.bottom;
  const margin = TRACK_MENU_MARGIN_PX;
  menu.style.left = `${Math.max(margin, Math.min(x, innerWidth - menu.offsetWidth - margin))}px`;
  menu.style.top = `${Math.max(margin, Math.min(y, innerHeight - menu.offsetHeight - margin))}px`;
  ui["favorite-track"].focus({ preventScroll: true });
}

function status(message, canChangeToken = false) {
  ui["panel-status"].textContent = message;
  ui["replace-rejected-token"].hidden = !canChangeToken;
}

function setScreen(screen, title) {
  state.screen = screen;
  ui["panel-title"].textContent = title;
  ui.setup.hidden = screen !== "setup";
  ui["window-options"].disabled = screen === "setup";
  setOptionsOpen(false);
  closeTrackMenu();
  ui["sign-in-area"].hidden = screen !== "signin";
  ui.back.hidden = screen !== "tracks";
  ui["playlist-search"].hidden = screen !== "playlists";
  ui.rows.hidden = screen !== "playlists" && screen !== "tracks";
  ui.rows.setAttribute("aria-label", screen === "tracks" ? "Tracks" : "Playlists");
}

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function sound() {
  return state.music?.player ?? state.music;
}

function syncVolume() {
  const coerced = Number.isFinite(state.volume) ? Math.min(MAX_VOLUME_PERCENT, Math.max(0, state.volume)) : DEFAULT_VOLUME_PERCENT;
  state.volume = coerced;
  ui.volume.value = String(coerced);
  ui.volume.style.setProperty("--level", `${coerced}%`);
  setText(ui["volume-value"], `${coerced}%`);
  if (state.music) sound().volume = coerced / MAX_VOLUME_PERCENT;
}

function repeatModes() {
  const modes = window.MusicKit?.PlayerRepeatMode ?? window.MusicKit?.RepeatMode;
  return {
    off: modes?.none ?? DEFAULT_REPEAT_MODES.off,
    all: modes?.all ?? DEFAULT_REPEAT_MODES.all,
    one: modes?.one ?? DEFAULT_REPEAT_MODES.one,
  };
}

function renderPlayer() {
  const music = state.music;
  const player = sound();
  const item = music?.nowPlayingItem ?? player?.nowPlayingItem;
  const active = Boolean(player?.isPlaying ?? music?.isPlaying);
  const title = item?.attributes?.name ?? item?.title ?? "Apple Music";
  const artist = item?.attributes?.artistName ?? item?.artistName;
  setText(ui["track-title"], title.trim() || "Apple Music");
  setText(ui["track-artist"], state.error || artist || (state.authorized ? "Choose a playlist" : "Connect to play"));
  ui["track-title"].title = title;
  ui["track-artist"].title = state.error || artist || "";
  setText(ui.time, player && item ? remainingTime(player, item) : "--:--");
  ui["playing-led"].classList.toggle("on", active);
  const action = active ? "Pause" : "Play";
  ui.play.setAttribute("aria-label", action);
  ui.play.title = action;
  ui.play.disabled = !state.authorized || state.busy || (!active && !item && !state.tracks.length);
  for (const id of ["previous", "next"]) ui[id].disabled = !state.authorized || state.busy || !item;
  for (const id of ["repeat", "shuffle", "volume"]) ui[id].disabled = !state.authorized;

  const modes = repeatModes();
  const repeat = player?.repeatMode ?? modes.off;
  const label = repeat === modes.all ? "ALL" : repeat === modes.one ? "1" : "OFF";
  setText(ui["repeat-mode"], label);
  ui.repeat.classList.toggle("active", repeat !== modes.off);
  ui.repeat.setAttribute("aria-label", `Repeat ${label.toLowerCase()}`);
  const shuffled = Number(player?.shuffleMode) === SHUFFLE_SONGS;
  ui.shuffle.setAttribute("aria-pressed", String(shuffled));
  ui["shuffle-led"].classList.toggle("on", shuffled);

  if (state.screen === "tracks") {
    const index = state.loadedPlaylist === state.playlist?.id
      ? currentRow(state.tracks, item, music?.queue?.position ?? player?.queue?.position)
      : NO_TRACK_INDEX;
    const previous = ui.rows.querySelector(".current");
    const current = index < 0 ? null : ui.rows.children[index]?.firstElementChild;
    if (previous !== current) {
      previous?.classList.remove("current");
      previous?.removeAttribute("aria-current");
      current?.classList.add("current");
      current?.setAttribute("aria-current", "true");
      if (state.open) current?.scrollIntoView?.({ block: "nearest" });
    }
  }
}

function row(label, trailing, className) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  const name = document.createElement("span");
  const tail = document.createElement(className === "duration" ? "time" : "span");
  button.type = "button";
  button.className = "row";
  name.textContent = label;
  button.title = label;
  tail.className = className;
  tail.textContent = trailing;
  button.append(name, tail);
  item.append(button);
  return item;
}

async function showLibraryError(error, resource, navigation) {
  if (navigation !== state.navigation) return;
  const music = state.music;
  const code = musicApiStatus(error);
  const accessDenied = code === HTTP_UNAUTHORIZED || code === HTTP_FORBIDDEN;
  if (code === HTTP_UNAUTHORIZED) {
    status("Checking Apple Music authorization…");
    try {
      await music.api.music(APPLE_MUSIC_CATALOG_PROBE, {}, { fetchOptions: { cache: "no-store" } });
    } catch (catalogError) {
      if (navigation !== state.navigation) return;
      if (musicApiStatus(catalogError) === HTTP_UNAUTHORIZED) {
        status(`Apple Music rejected the developer token (${HTTP_UNAUTHORIZED}).`, true);
      } else {
        status(`Could not load ${resource} (${HTTP_UNAUTHORIZED}). Reopen to retry.`);
      }
      return;
    }
    if (navigation !== state.navigation) return;
  }
  if (accessDenied || !music.isAuthorized) {
    // Clear the cached user token so authorize() opens Apple's sign-in again.
    music.musicUserToken = "";
    const detail = accessDenied
      ? `Apple Music denied library access (${code}).`
      : "Apple Music sign-in expired.";
    showSignIn(`${detail} Sign in again.`);
    return;
  }
  const detail = Number.isInteger(code) && code >= HTTP_CLIENT_ERROR_START && code <= HTTP_SERVER_ERROR_END ? ` (${code})` : "";
  status(`Could not load ${resource}${detail}. Reopen to retry.`);
}

function renderPlaylists() {
  const query = ui["playlist-search"].value.trim().toLocaleLowerCase();
  const fragment = document.createDocumentFragment();
  for (const playlist of state.playlists) {
    const name = playlist.attributes?.name ?? "Playlist";
    if (!name.toLocaleLowerCase().includes(query)) continue;
    const element = row(name, "›", "arrow");
    element.firstElementChild.addEventListener("click", () => void showTracks(playlist));
    fragment.append(element);
  }
  const hasMatches = fragment.childElementCount > 0;
  ui.rows.replaceChildren(fragment);
  ui.rows.scrollTop = 0;
  const emptyMessage = state.playlists.length ? "No matching playlists." : "No playlists in your library.";
  status(hasMatches ? "" : emptyMessage);
}

async function showPlaylists() {
  ++state.navigation;
  state.playlist = null;
  state.tracks = [];
  state.selected = NO_TRACK_INDEX;
  setScreen("playlists", "PLAYLISTS");
  ui.rows.replaceChildren();
  status("Reading playlists…");
  const navigation = state.navigation;
  try {
    const playlists = state.playlists ?? await collectPages(state.music, endpoint);
    if (navigation !== state.navigation) return;
    state.playlists = playlists;
    renderPlaylists();
  } catch (error) {
    await showLibraryError(error, "playlists", navigation);
  }
}

async function showTracks(playlist) {
  state.playlist = playlist;
  state.tracks = [];
  state.selected = NO_TRACK_INDEX;
  const navigation = ++state.navigation;
  setScreen("tracks", playlist.attributes?.name ?? "Playlist");
  ui.rows.replaceChildren();
  status("Reading tracks…");
  try {
    const tracks = await collectPages(state.music, `${endpoint}/${encodeURIComponent(playlist.id)}/tracks`);
    if (navigation !== state.navigation) return;
    state.tracks = tracks;
    const fragment = document.createDocumentFragment();
    for (const [index, track] of tracks.entries()) {
      const attributes = track.attributes ?? {};
      const label = [attributes.name || "Untitled track", attributes.artistName].filter(Boolean).join(" – ");
      const duration = Number.isFinite(attributes.durationInMillis)
        ? clock(attributes.durationInMillis / MILLISECONDS_PER_SECOND)
        : "";
      const element = row(label, duration, "duration");
      const button = element.firstElementChild;
      button.addEventListener("click", () => {
        ui.rows.querySelector(".selected")?.classList.remove("selected");
        button.classList.add("selected");
        state.selected = index;
      });
      button.addEventListener("dblclick", () => void startTrack(index));
      button.addEventListener("contextmenu", (event) => openTrackMenu(event, track, button));
      button.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void startTrack(index);
        }
      });
      fragment.append(element);
    }
    ui.rows.replaceChildren(fragment);
    ui.rows.scrollTop = 0;
    status(tracks.length ? "" : "The playlist is empty.");
    renderPlayer();
  } catch (error) {
    await showLibraryError(error, "tracks", navigation);
  }
}

async function useTransport(action, message) {
  if (!state.authorized || state.busy) return;
  state.busy = true;
  state.error = "";
  renderPlayer();
  try {
    await action();
  } catch {
    state.error = message;
  } finally {
    state.busy = false;
    renderPlayer();
  }
}

async function startTrack(index) {
  const playlist = state.playlist;
  const track = state.tracks[index];
  if (!playlist || !track) return;
  const music = state.music;
  await useTransport(async () => {
    const player = sound();
    const shuffle = player.shuffleMode;
    try {
      if (shuffle) player.shuffleMode = SHUFFLE_OFF;
      const queue = await music.setQueue({ playlists: [playlist.id], startPosition: index });
      const items = queue?.items ?? music.queue?.items;
      if (Array.isArray(items) && items.length) {
        const chosen = currentRow(items, track, index);
        if (chosen < 0) throw new Error("Track is not in the playback queue");
        const position = queue?.position ?? music.queue?.position;
        if (Number.isInteger(position) && chosen !== position) {
          if (typeof music.changeToMediaAtIndex === "function") {
            await music.changeToMediaAtIndex(chosen);
          } else {
            await player.changeToMediaAtIndex(chosen);
          }
        }
      }
      await music.play();
      state.loadedPlaylist = playlist.id;
    } finally {
      if (shuffle) player.shuffleMode = shuffle;
    }
  }, "Apple Music could not play this track.");
}

function showSignIn(message = "") {
  state.authorized = false;
  setScreen("signin", "APPLE MUSIC");
  setOpen(true);
  status(message);
  renderPlayer();
}

async function completeSignIn() {
  state.authorized = true;
  renderPlayer();
  if (state.open) await showPlaylists();
}

function loadMusicKit() {
  if (window.MusicKit?.configure) return Promise.resolve(window.MusicKit);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const finish = (error) => {
      clearTimeout(timeout);
      document.removeEventListener("musickitloaded", loaded);
      script.remove();
      if (error) reject(error);
      else resolve(window.MusicKit);
    };
    const loaded = () => finish();
    const timeout = setTimeout(() => finish(new Error("MusicKit did not initialize")), MUSICKIT_LOAD_TIMEOUT_MS);
    document.addEventListener("musickitloaded", loaded, { once: true });
    script.src = MUSICKIT_SCRIPT_URL;
    script.async = true;
    script.onerror = () => finish(new Error("Could not load MusicKit"));
    document.head.append(script);
  });
}

async function configure(text) {
  if (state.configuring) return;
  let token;
  try {
    token = developerToken(text);
  } catch (error) {
    status(error instanceof SyntaxError ? "Enter a valid signed developer token." : error.message);
    return;
  }
  state.configuring = true;
  ui.configure.disabled = true;
  status("Connecting to Apple Music…");
  try {
    const kit = await loadMusicKit();
    await kit.configure({ developerToken: token, app: { name: "AppMusicAmp Direct", build: "1.0.5" } });
    const music = kit.getInstance();
    state.music = music;
    localStorage.setItem(tokenKey, token);
    ui["developer-token"].value = "";
    syncVolume();
    for (const event of ["nowPlayingItemDidChange", "playbackStateDidChange", "playbackTimeDidChange", "queuePositionDidChange"]) {
      music.addEventListener(event, renderPlayer);
    }
    music.addEventListener("mediaPlaybackError", () => {
      state.error = "Apple Music could not play this track.";
      renderPlayer();
    });
    if (music.isAuthorized) await completeSignIn();
    else showSignIn();
  } catch {
    status("Apple Music could not connect. Check the developer token and your internet connection.");
  } finally {
    state.configuring = false;
    ui.configure.disabled = false;
  }
}

ui.drag.addEventListener("mousedown", (event) => {
  if (event.button === PRIMARY_POINTER_BUTTON && !event.target.closest("button")) host("drag");
});
ui.close.addEventListener("click", () => host("close"));
ui.setup.addEventListener("submit", (event) => {
  event.preventDefault();
  void configure(ui["developer-token"].value);
});
ui["sign-in"].addEventListener("click", async () => {
  if (!state.music || state.authorizing) return;
  state.authorizing = true;
  ui["sign-in"].disabled = true;
  status("Waiting for Apple Music authorization…");
  let appleReply = "no Apple Music reply";
  const recordReply = (event) => {
    if (event.origin !== APPLE_MUSIC_AUTH_ORIGIN) return;
    switch (event.data?.method) {
      case "thirdPartyInfo": appleReply = "Apple Music requested app details"; break;
      case "authorize": appleReply = "Apple Music returned authorization"; break;
      case "decline": appleReply = "access declined"; break;
      case "unavailable": appleReply = "Apple Music unavailable"; break;
    }
  };
  window.addEventListener("message", recordReply);
  try {
    await state.music.authorize();
  } catch (error) {
    const code = [error?.name, error?.code].find((value) => (
      typeof value === "string" && AUTHORIZATION_ERROR_CODE_PATTERN.test(value)
    ));
    showSignIn(`Apple Music sign-in failed (${[code, appleReply].filter(Boolean).join(" · ")}).`);
    return;
  } finally {
    window.removeEventListener("message", recordReply);
    state.authorizing = false;
    ui["sign-in"].disabled = false;
  }
  if (!state.music.isAuthorized) {
    showSignIn(`Apple Music access was not granted (${appleReply}).`);
    return;
  }
  await completeSignIn();
});
ui["pin-window"].addEventListener("click", () => {
  const pinned = ui["pin-window"].getAttribute("aria-pressed") !== "true";
  setPinned(pinned);
  localStorage.setItem(pinKey, String(pinned));
});
ui["window-options"].addEventListener("click", () => setOptionsOpen(ui["options-menu"].hidden));
document.addEventListener("click", (event) => {
  if (!ui["options-menu"].hidden && !ui["window-options"].parentElement.contains(event.target)) setOptionsOpen(false);
  if (!ui["track-menu"].contains(event.target)) closeTrackMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (state.favoriteTarget) {
    state.favoriteTarget.rowButton.focus();
    closeTrackMenu();
  } else if (!ui["options-menu"].hidden) {
    setOptionsOpen(false);
    ui["window-options"].focus();
  }
});
ui["favorite-track"].addEventListener("click", async () => {
  const target = state.favoriteTarget;
  if (!target || !state.authorized) return;
  closeTrackMenu();
  target.rowButton.focus({ preventScroll: true });
  const navigation = state.navigation;
  try {
    const added = await addFavoriteSong(state.music, target.track);
    if (added) state.playlists = null;
    if (navigation === state.navigation) {
      status(added ? "Added to Apple Music Favorites." : "This track has no matching song in Apple Music.");
    }
  } catch (error) {
    if (navigation !== state.navigation) return;
    const code = musicApiStatus(error);
    const detail = Number.isInteger(code) && code >= HTTP_CLIENT_ERROR_START && code <= HTTP_SERVER_ERROR_END ? ` (${code})` : "";
    status(`Could not add the track to Favorites${detail}.`);
  }
});
function replaceDeveloperToken() {
  if (state.music) state.music.musicUserToken = "";
  localStorage.removeItem(tokenKey);
  location.reload();
}
ui["change-token"].addEventListener("click", replaceDeveloperToken);
ui["replace-rejected-token"].addEventListener("click", replaceDeveloperToken);
ui["playlist-toggle"].addEventListener("click", () => {
  setOpen(!state.open);
  if (state.open && state.authorized && state.screen !== "tracks") void showPlaylists();
});
ui.back.addEventListener("click", () => void showPlaylists());
ui["playlist-search"].addEventListener("input", () => {
  if (state.screen === "playlists" && state.playlists) renderPlaylists();
});
ui.previous.addEventListener("click", () => void useTransport(
  () => state.music.skipToPreviousItem(), "No previous track available.",
));
ui.next.addEventListener("click", () => void useTransport(
  () => state.music.skipToNextItem(), "No next track available.",
));
ui.play.addEventListener("click", () => {
  const player = sound();
  const active = player?.isPlaying ?? state.music?.isPlaying;
  if (!active && !(state.music?.nowPlayingItem ?? player?.nowPlayingItem) && state.tracks.length) {
    void startTrack(Math.max(0, state.selected));
    return;
  }
  void useTransport(
    () => active ? state.music.pause() : state.music.play(),
    active ? "Apple Music could not pause playback." : "Apple Music could not start playback.",
  );
});
ui.volume.addEventListener("input", () => {
  state.volume = Number(ui.volume.value);
  syncVolume();
});
ui.volume.addEventListener("change", () => localStorage.setItem(volumeKey, String(state.volume)));
ui.repeat.addEventListener("click", () => {
  const modes = repeatModes();
  const player = sound();
  const current = player.repeatMode;
  player.repeatMode = current === modes.off ? modes.all : current === modes.all ? modes.one : modes.off;
  renderPlayer();
});
ui.shuffle.addEventListener("click", () => {
  const player = sound();
  player.shuffleMode = Number(player.shuffleMode) === SHUFFLE_SONGS ? SHUFFLE_OFF : SHUFFLE_SONGS;
  renderPlayer();
});

setPinned(localStorage.getItem(pinKey) !== "false");
syncVolume();
renderPlayer();
setInterval(() => { if (state.authorized) renderPlayer(); }, PLAYBACK_REFRESH_INTERVAL_MS);

const savedToken = localStorage.getItem(tokenKey);
if (savedToken) {
  ui["developer-token"].value = savedToken;
  void configure(savedToken);
}

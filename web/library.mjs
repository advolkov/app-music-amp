const apiBase = "https://api.music.apple.com";
const MAX_LIBRARY_RETRIES = 2;
const LIBRARY_RETRY_DELAY_MS = 300;
const MAX_DEVELOPER_TOKEN_LENGTH = 4096;
const DEVELOPER_JWT_PATTERN = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const SECONDS_PER_MINUTE = 60;
const CLOCK_FIELD_WIDTH = 2;

export const HTTP_UNAUTHORIZED = 401;
export const MILLISECONDS_PER_SECOND = 1000;
export const NO_TRACK_INDEX = -1;

export function musicApiStatus(error) {
  return Number(error?.data?.status ?? error?.status);
}

async function readLibraryPage(music, path, parameters) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await music.api.music(path, parameters, { fetchOptions: { cache: "no-store" } });
    } catch (error) {
      if (musicApiStatus(error) !== HTTP_UNAUTHORIZED || attempt === MAX_LIBRARY_RETRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, LIBRARY_RETRY_DELAY_MS * (attempt + 1)));
    }
  }
}

export async function collectPages(music, path) {
  const resources = [];
  const seen = new Set();
  let next = path;
  while (next) {
    const url = new URL(next, apiBase);
    if (url.origin !== apiBase || url.pathname !== path || seen.has(url.href)) {
      throw new Error("Apple Music returned an invalid playlist page");
    }
    seen.add(url.href);
    const parameters = Object.fromEntries(url.searchParams);
    const { data: result } = await readLibraryPage(music, url.pathname.slice(1), parameters);
    if (!Array.isArray(result?.data)) throw new Error("Apple Music returned no playlist data");
    resources.push(...result.data);
    next = result.next;
  }
  return resources;
}

export async function addFavoriteSong(music, track) {
  if (track.type && track.type !== "songs" && track.type !== "library-songs") return false;
  const play = track.attributes?.playParams;
  let catalogId = play?.catalogId ?? track.relationships?.catalog?.data?.[0]?.id;
  if (!catalogId && track.type === "songs") catalogId = track.id;
  if (!catalogId && track.type === "library-songs") {
    const path = `v1/me/library/songs/${encodeURIComponent(track.id)}/catalog`;
    const { data: result } = await readLibraryPage(music, path, {});
    catalogId = result?.data?.find((item) => item.type === "songs")?.id;
  }
  if (!catalogId) return false;
  await music.api.music("v1/me/favorites", { "ids[songs]": catalogId }, { fetchOptions: { method: "POST" } });
  return true;
}

export function remainingTime(playback, item) {
  const duration = Number(playback.currentPlaybackDuration) || Number(item?.attributes?.durationInMillis) / MILLISECONDS_PER_SECOND;
  if (!Number.isFinite(duration) || duration <= 0) return "--:--";
  const position = Number(playback.currentPlaybackTime) || 0;
  const seconds = Math.max(0, Math.ceil(duration - position));
  return `-${clock(seconds)}`;
}

export function clock(seconds) {
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  const remaining = Math.floor(seconds % SECONDS_PER_MINUTE);
  return `${String(minutes).padStart(CLOCK_FIELD_WIDTH, "0")}:${String(remaining).padStart(CLOCK_FIELD_WIDTH, "0")}`;
}

export function trackIds(item) {
  const play = item?.attributes?.playParams ?? item?.playParams;
  return [item?.id, play?.id, play?.catalogId, play?.libraryId].filter(Boolean).map(String);
}

export function currentRow(items, nowPlaying, position) {
  const ids = trackIds(nowPlaying);
  if (!ids.length) return NO_TRACK_INDEX;
  const matches = (item) => trackIds(item).some((id) => ids.includes(id));
  if (Number.isInteger(position) && matches(items[position])) return position;
  const first = items.findIndex(matches);
  return first === items.findLastIndex(matches) ? first : NO_TRACK_INDEX;
}

export function developerToken(text) {
  const token = text.trim();
  if (token.length > MAX_DEVELOPER_TOKEN_LENGTH || !DEVELOPER_JWT_PATTERN.test(token)) {
    throw new Error("Enter a signed Apple Music developer token (JWT).");
  }
  const [, encodedPayload] = token.split(".");
  const base64Payload = encodedPayload.replaceAll("-", "+").replaceAll("_", "/");
  const payload = JSON.parse(atob(base64Payload));
  if (typeof payload.exp !== "number" || payload.exp * MILLISECONDS_PER_SECOND <= Date.now()) {
    throw new Error("This developer token has expired. Enter a new token.");
  }
  return token;
}

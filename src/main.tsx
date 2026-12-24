import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Maximize2,
  Pause,
  Play,
  SkipForward,
  ChevronUp,
  ChevronDown,
  Trash2,
  Music2,
  Search,
  Plus,
  Check,
  X,
} from "lucide-react";
import { io } from "socket.io-client";
import { QRCodeSVG } from "qrcode.react";
import "./style.css";

type Song = {
  id: number;
  videoId: string;
  title: string;
  channel: string;
  thumbnail: string;
  requester: string;
  addedAt: number;
};
type State = {
  current: Omit<Song, "id" | "addedAt"> | null;
  playback: "playing" | "paused";
  sessionActive: boolean;
  queue: Song[];
};
type Result = Omit<Song, "id" | "requester" | "addedAt">;
const empty: State = {
  current: null,
  playback: "paused",
  sessionActive: false,
  queue: [],
};
async function api(path: string, init: RequestInit = {}, token?: string) {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(
      data.error || "The server could not complete that request.",
    );
  return data;
}
function useStateFeed(
  setState: (s: State) => void,
  setConnected: (v: boolean) => void,
) {
  useEffect(() => {
    const socket = io({ autoConnect: false });
    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));
    socket.on("connect_error", () => setConnected(false));
    socket.on("state", setState);
    socket.connect();
    return () => {
      socket.disconnect();
    };
  }, [setState, setConnected]);
}
function Logo() {
  return (
    <div className="brand">
      <Music2 className="brandIcon" aria-hidden="true" />
      <span>singalong</span>
    </div>
  );
}
function SongRow({
  song,
  index,
  admin,
  token,
  onChanged,
  onError,
}: {
  song: Song;
  index: number;
  admin?: boolean;
  token?: string;
  onChanged?: () => void;
  onError?: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  async function remove() {
    setBusy(true);
    try {
      await api(`/queue/${song.id}`, { method: "DELETE" }, token);
      onChanged?.();
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="songRow">
      <span className="position">{index + 1}</span>
      <img src={song.thumbnail} alt="" />
      <div className="songInfo">
        <strong>{song.title}</strong>
        <span className="songChannel">{song.channel}</span>
        <span>Requested by {song.requester}</span>
      </div>
      {admin && (
        <button
          className="iconButton"
          disabled={busy}
          onClick={remove}
          title="Remove song"
          aria-label={`Remove ${song.title}`}
        >
          <Trash2 aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
function Host() {
  const [token, setToken] = useState(
    () => sessionStorage.getItem("host-token") || "",
  );
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [state, setState] = useState(empty);
  const [connected, setConnected] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [guestUrl, setGuestUrl] = useState("");
  const playerFrameRef = useRef<HTMLDivElement>(null);
  const player = useRef<any>(null);
  const playerReady = useRef(false);
  const loaded = useRef("");
  const syncTimer = useRef<number | undefined>(undefined);
  const latest = useRef(state);
  latest.current = state;
  useStateFeed(setState, setConnected);
  useEffect(() => {
    let dead = false;
    api("/info")
      .then((info) => {
        if (!dead) setGuestUrl(info.guestUrl || "");
      })
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, []);
  useEffect(() => {
    if (!token) return;
    let dead = false;
    const init = () => {
      if (dead || !window.YT?.Player) return;
      const disableCaptions = () => {
        try {
          player.current?.setOption?.("captions", "track", {});
        } catch {
          // YouTube does not expose this option consistently across videos.
        }
      };
      player.current = new window.YT.Player("youtube-player", {
        width: "100%",
        height: "100%",
        videoId: latest.current.current?.videoId || "",
        playerVars: {
          autoplay: 0,
          controls: 1,
          cc_load_policy: 0,
          iv_load_policy: 3,
          fs: 0,
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
        },
        events: {
          onReady: () => {
            playerReady.current = true;
            const iframe = player.current?.getIframe?.();
            if (iframe)
              iframe.setAttribute(
                "allow",
                "autoplay; encrypted-media; picture-in-picture; fullscreen",
              );
            if (iframe) {
              iframe.removeAttribute("title");
              iframe.setAttribute("aria-label", "Karaoke video player");
            }
            const s = latest.current;
            if (s.current) {
              loaded.current = s.current.videoId;
              if (s.playback === "playing") player.current.playVideo();
            }
            window.setTimeout(disableCaptions, 250);
          },
          onApiChange: disableCaptions,
          onStateChange: (e: any) => {
            // Report pause and play made inside YouTube's player. The delay skips
            // the brief pause YouTube emits while the viewer is seeking.
            window.clearTimeout(syncTimer.current);
            const { PLAYING, PAUSED } = window.YT.PlayerState;
            if (e.data === PLAYING || e.data === PAUSED)
              syncTimer.current = window.setTimeout(() => {
                const action = e.data === PLAYING ? "play" : "pause";
                const { current, playback } = latest.current;
                if (
                  !current ||
                  current.videoId !== loaded.current ||
                  player.current?.getPlayerState?.() !== e.data ||
                  playback === (action === "play" ? "playing" : "paused")
                )
                  return;
                api(
                  "/host/control",
                  { method: "POST", body: JSON.stringify({ action }) },
                  sessionStorage.getItem("host-token") || "",
                ).catch((err) => setError((err as Error).message));
              }, 400);
            if (e.data === window.YT.PlayerState.PLAYING) {
              setAutoplayBlocked(false);
              setError("");
              disableCaptions();
            }
            if (e.data === window.YT.PlayerState.ENDED)
              api(
                "/host/control",
                {
                  method: "POST",
                  body: JSON.stringify({
                    action: "ended",
                    videoId: loaded.current,
                  }),
                },
                sessionStorage.getItem("host-token") || "",
              ).catch(() => {});
          },
          onAutoplayBlocked: () => {
            setAutoplayBlocked(true);
            setError(
              "The browser blocked automatic playback. Tap Play on the player to continue.",
            );
          },
          onError: () => {
            const id = loaded.current;
            if (id)
              api(
                "/host/control",
                {
                  method: "POST",
                  body: JSON.stringify({ action: "error", videoId: id }),
                },
                sessionStorage.getItem("host-token") || "",
              ).catch(() => {});
          },
        },
      });
    };
    if (window.YT?.Player) init();
    else {
      const existing = document.querySelector<HTMLScriptElement>(
        'script[src="https://www.youtube.com/iframe_api"]',
      );
      if (!existing) {
        const script = document.createElement("script");
        script.src = "https://www.youtube.com/iframe_api";
        document.head.appendChild(script);
      }
      const prior = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prior?.();
        init();
      };
    }
    return () => {
      dead = true;
      window.clearTimeout(syncTimer.current);
      player.current?.destroy?.();
      player.current = null;
      playerReady.current = false;
    };
  }, [token]);
  useEffect(() => {
    if (!token || !playerReady.current) return;
    const nextId = state.current?.videoId || "";
    if (nextId && loaded.current !== nextId) {
      setAutoplayBlocked(false);
      loaded.current = nextId;
      player.current.loadVideoById(nextId);
    } else if (!nextId && loaded.current) {
      loaded.current = "";
      player.current.stopVideo();
    } else if (state.current && state.playback === "playing")
      player.current.playVideo();
    else player.current?.pauseVideo?.();
  }, [state.current?.videoId, state.playback, token]);
  async function login(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const data = await api("/auth", {
        method: "POST",
        body: JSON.stringify({ pin }),
      });
      sessionStorage.setItem("host-token", data.token);
      setToken(data.token);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function control(action: string) {
    try {
      setAutoplayBlocked(false);
      const nextSong = state.queue[0];
      if ((action === "start" || action === "skip") && nextSong) {
        loaded.current = nextSong.videoId;
        player.current?.loadVideoById(nextSong.videoId);
      } else if (action === "play") player.current?.playVideo();
      else if (action === "pause") player.current?.pauseVideo();
      await api(
        "/host/control",
        { method: "POST", body: JSON.stringify({ action }) },
        token,
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function enterFullscreen() {
    playerFrameRef.current
      ?.requestFullscreen()
      .catch(() =>
        setError("Fullscreen is unavailable in this browser window."),
      );
  }
  async function reorder(index: number, delta: number) {
    const next = [...state.queue];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    try {
      await api(
        "/queue/reorder",
        {
          method: "POST",
          body: JSON.stringify({ ids: next.map((s) => s.id) }),
        },
        token,
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function clear() {
    try {
      await api("/queue", { method: "DELETE" }, token);
      setConfirmClear(false);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  if (!token)
    return (
      <main className="loginShell">
        <Logo />
        <form className="loginCard" onSubmit={login}>
          <h1>Host sign in</h1>
          <label htmlFor="pin">Host PIN</label>
          <input
            type="password"
            inputMode="numeric"
            id="pin"
            required
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            autoFocus
          />
          <button className="primary" type="submit">
            Open dashboard
          </button>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
        </form>
      </main>
    );
  return (
    <main className="hostPage">
      <header className="topbar">
        <Logo />
        <div className="topActions">
          <span className={`connection ${connected ? "online" : ""}`}>
            <i />
            {connected ? "Connected" : "Connecting…"}
          </span>
          <a className="guestLink" href="/">
            Guest view
          </a>
          <button
            className="subtle"
            onClick={() => {
              sessionStorage.removeItem("host-token");
              setToken("");
            }}
          >
            Lock
          </button>
        </div>
      </header>
      {error && (
        <div className="notice" role="alert">
          <span>{error}</span>
          <button
            className="iconButton"
            aria-label="Dismiss"
            onClick={() => setError("")}
          >
            <X />
          </button>
        </div>
      )}
      <div className="hostLayout">
        <section className="mainColumn">
          <div className="playerFrame" ref={playerFrameRef}>
            <div className="videoBox">
              <div id="youtube-player" />
            </div>
            <div
              className="playerEmpty"
              style={{ display: state.current ? "none" : "grid" }}
            >
              <Music2 aria-hidden="true" />
              <strong>
                {state.sessionActive
                  ? "Waiting for a song"
                  : "Nothing playing yet"}
              </strong>
              <small>
                {state.sessionActive
                  ? "Scan the QR code to add your song."
                  : "Press Start to begin the queue."}
              </small>
              {guestUrl && (
                <div className="waitingQr">
                  <QRCodeSVG
                    value={guestUrl}
                    size={144}
                    level="M"
                    aria-label="QR code for the guest song request page"
                  />
                  <span>{guestUrl}</span>
                </div>
              )}
            </div>
            {autoplayBlocked && state.current && (
              <div className="autoplayResume">
                <strong>Tap to start the next song</strong>
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    setError("");
                    setAutoplayBlocked(false);
                    player.current?.playVideo();
                  }}
                >
                  Play
                </button>
              </div>
            )}
          </div>
          <div className="nowBar">
            <div className="nowText" aria-live="polite">
              <h1>{state.current?.title || "Ready when you are"}</h1>
              <p>
                {state.current
                  ? `${state.current.channel}. Requested by ${state.current.requester}`
                  : `${state.queue.length} waiting`}
              </p>
            </div>
            <button
              className="primary"
              onClick={() =>
                control(
                  state.current
                    ? state.playback === "playing"
                      ? "pause"
                      : "play"
                    : "start",
                )
              }
            >
              {state.current && state.playback === "playing" ? (
                <Pause />
              ) : (
                <Play />
              )}
              {!state.current
                ? "Start"
                : state.playback === "playing"
                  ? "Pause"
                  : "Play"}
            </button>
            <button
              className="secondary"
              disabled={!state.current && !state.queue.length}
              onClick={() => control("skip")}
            >
              <SkipForward /> Skip
            </button>
            <button className="secondary" onClick={enterFullscreen}>
              <Maximize2 /> Fullscreen
            </button>
          </div>
          <div className="queueHeader">
            <h2>
              Up next <span className="count">{state.queue.length}</span>
            </h2>
            {state.queue.length > 0 && (
              <button
                className="subtle dangerText"
                onClick={() => setConfirmClear(true)}
              >
                Clear queue
              </button>
            )}
          </div>
          <div className="queueList">
            {state.queue.length ? (
              state.queue.map((song, i) => (
                <div
                  className="hostQueueRow"
                  key={`${song.id}-${song.videoId}`}
                >
                  <SongRow
                    song={song}
                    index={i}
                    admin
                    token={token}
                    onError={setError}
                  />
                  <div className="reorder">
                    <button
                      className="iconButton"
                      title="Move up"
                      aria-label={`Move up: ${song.title}`}
                      disabled={i === 0}
                      onClick={() => reorder(i, -1)}
                    >
                      <ChevronUp />
                    </button>
                    <button
                      className="iconButton"
                      title="Move down"
                      aria-label={`Move down: ${song.title}`}
                      disabled={i === state.queue.length - 1}
                      onClick={() => reorder(i, 1)}
                    >
                      <ChevronDown />
                    </button>
                  </div>
                </div>
              ))
            ) : (
              <div className="emptyQueue">
                No songs waiting. Guests can scan the QR code to add one.
              </div>
            )}
          </div>
        </section>
      </div>
      {confirmClear && (
        <div className="modalBackdrop">
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="clear-title"
            onKeyDown={(e) => e.key === "Escape" && setConfirmClear(false)}
          >
            <h2 id="clear-title">Remove all waiting songs?</h2>
            <p>The currently playing song will continue.</p>
            <div className="modalActions">
              <button
                autoFocus
                className="secondary"
                onClick={() => setConfirmClear(false)}
              >
                Keep songs
              </button>
              <button className="primary destructive" onClick={clear}>
                Clear queue
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
function Guest() {
  const [state, setState] = useState(empty);
  const [connected, setConnected] = useState(false);
  const [name, setName] = useState(
    () => localStorage.getItem("guest-name") || "",
  );
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const resultsRef = useRef<HTMLDivElement>(null);
  const [searching, setSearching] = useState(false);
  const [toast, setToast] = useState<{
    kind: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const [adding, setAdding] = useState("");
  const [searchNote, setSearchNote] = useState("");
  useStateFeed(setState, setConnected);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  function showToast(
    message: string,
    kind: "success" | "error" | "info" = "info",
  ) {
    window.clearTimeout(toastTimer.current);
    setToast({ message, kind });
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }
  function search(e: React.FormEvent) {
    e.preventDefault();
    if (query.trim().length < 2) return;
    if (name.trim()) localStorage.setItem("guest-name", name.trim());
    void runSearch(query.trim());
  }
  async function runSearch(term: string) {
    setSearching(true);
    setResults([]);
    setSearchNote("");
    try {
      const found = await api(`/search?q=${encodeURIComponent(term)}`);
      setResults(found);
      if (found.length)
        requestAnimationFrame(() =>
          resultsRef.current?.scrollIntoView({
            behavior: "smooth",
            block: "start",
          }),
        );
      else
        setSearchNote(
          "No karaoke tracks found. Try the artist or a shorter title.",
        );
    } catch (e) {
      setSearchNote((e as Error).message);
    } finally {
      setSearching(false);
    }
  }
  async function add(song: Result) {
    setAdding(song.videoId);
    try {
      await api("/queue", {
        method: "POST",
        body: JSON.stringify({ ...song, requester: name.trim() || "Guest" }),
      });
      setResults((current) =>
        current.filter((result) => result.videoId !== song.videoId),
      );
      if (name.trim()) localStorage.setItem("guest-name", name.trim());
      showToast(`“${song.title}” added to the queue`, "success");
    } catch (e) {
      showToast((e as Error).message, "error");
    } finally {
      setAdding("");
    }
  }
  const myPositions = useMemo(
    () =>
      state.queue
        .map((s, i) =>
          s.requester.toLowerCase() === name.trim().toLowerCase()
            ? i + 1
            : null,
        )
        .filter(Boolean),
    [state.queue, name],
  );
  return (
    <main className="guestPage">
      <header className="topbar guestTop">
        <Logo />
        <a className="queueJump" href="#queue">
          Queue ({state.queue.length})
        </a>
        <div className={`connection ${connected ? "online" : ""}`}>
          <i />
          {connected ? "Live queue" : "Reconnecting…"}
        </div>
      </header>
      <div className="guestLayout">
        <section className="searchColumn">
          <h1>Request a song</h1>
          <label className="nameField" htmlFor="guest-name">
            <span>Your name (optional)</span>
            <input
              id="guest-name"
              placeholder="Name shown with your request"
              maxLength={40}
              autoComplete="given-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <form className="searchBox" onSubmit={search}>
            <Search aria-hidden="true" />
            <input
              aria-label="Search karaoke songs"
              placeholder="Song title or artist"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              className="primary"
              disabled={searching || query.trim().length < 2}
            >
              {searching ? "Searching…" : "Search"}
            </button>
          </form>
          {(searching || searchNote) && (
            <p className="empty" role="status">
              {searching ? "Searching for karaoke tracks…" : searchNote}
            </p>
          )}
          {results.length > 0 && (
            <h2 className="resultsHeading">
              Results <span className="count">{results.length}</span>
            </h2>
          )}
          {results.length > 0 && (
            <div className="resultsList" ref={resultsRef}>
              {results.map((song) => (
                <article className="resultCard" key={song.videoId}>
                  <img src={song.thumbnail} alt="" />
                  <div className="resultInfo">
                    <strong>{song.title}</strong>
                    <span>{song.channel}</span>
                  </div>
                  <button
                    className="addButton"
                    disabled={
                      adding === song.videoId ||
                      state.queue.some((s) => s.videoId === song.videoId) ||
                      state.current?.videoId === song.videoId
                    }
                    onClick={() => add(song)}
                  >
                    {adding === song.videoId ? (
                      "Adding…"
                    ) : state.queue.some((s) => s.videoId === song.videoId) ||
                      state.current?.videoId === song.videoId ? (
                      <>
                        <Check /> Added
                      </>
                    ) : (
                      <>
                        <Plus /> Add
                      </>
                    )}
                  </button>
                </article>
              ))}
            </div>
          )}
        </section>
        <aside className="guestQueue" id="queue">
          <h2>
            Queue <span className="count">{state.queue.length}</span>
          </h2>
          {state.current && (
            <div className="currentMini">
              <span>
                {state.playback === "playing" ? "Now singing" : "Paused"}
              </span>
              <strong>{state.current.title}</strong>
              <small className="currentRequester">
                Requested by {state.current.requester}
              </small>
            </div>
          )}
          {myPositions.length > 0 && (
            <div className="positionNotice">
              You have{" "}
              {myPositions.length === 1
                ? `a song at position #${myPositions[0]}`
                : `${myPositions.length} songs in the queue`}
              .
            </div>
          )}
          <div className="guestQueueList">
            {state.queue.length ? (
              state.queue.map((song, i) => (
                <SongRow key={song.id} song={song} index={i} />
              ))
            ) : (
              <div className="guestEmpty">
                No songs waiting. Search to add the first one.
              </div>
            )}
          </div>
        </aside>
      </div>
      {toast && (
        <div
          className={`guestToast ${toast.kind}`}
          role={toast.kind === "error" ? "alert" : "status"}
          aria-live="polite"
        >
          <span>{toast.message}</span>
          <button aria-label="Dismiss message" onClick={() => setToast(null)}>
            <X />
          </button>
        </div>
      )}
    </main>
  );
}
declare global {
  interface Window {
    YT: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}
function App() {
  return location.pathname === "/host" ? <Host /> : <Guest />;
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

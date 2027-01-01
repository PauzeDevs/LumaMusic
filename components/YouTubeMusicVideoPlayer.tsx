import { Component, forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

export type YouTubeMusicVideoPlayerHandle = {
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
};

// Only the hosts the embed actually needs. The previous "https://*"
 // let the WebView navigate anywhere a page/redirect asked it to.
const YOUTUBE_ORIGIN_WHITELIST = [
  "https://www.youtube.com",
  "https://www.youtube-nocookie.com",
  "https://m.youtube.com",
  "https://music.youtube.com",
  "https://youtube.com",
  "https://lumamusic.devs.surf",
  "about:blank"
];
const ALLOWED_NAVIGATION_HOSTS = new Set([
  "www.youtube.com",
  "www.youtube-nocookie.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube.com",
  "lumamusic.devs.surf"
]);

function isAllowedNavigation(url: string): boolean {
  if (url === "about:blank" || url.startsWith("data:")) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && ALLOWED_NAVIGATION_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

type Props = {
  videoId: string;
  /** Initial position for this video; later seeks use the ref handle. */
  startAt: number;
  /** Initial autoplay for this video; later play/pause use the ref handle. */
  autoPlay: boolean;
  onReady: () => void;
  onProgress: (position: number, duration: number) => void;
  onStateChange: (state: number) => void;
  onError: (code: number) => void;
  onAutoplayBlocked: () => void;
};

function buildPlayerHtml(videoId: string, startAt: number, autoPlay: boolean): string {
  const safeVideoId = JSON.stringify(videoId);
  const safeStartAt = String(Math.max(0, Math.floor(startAt)));
  const safeAutoPlay = autoPlay ? "1" : "0";
  return `<!doctype html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
  <style>
    html, body, #player { width: 100%; height: 100%; margin: 0; padding: 0; overflow: hidden; background: #000; }
    iframe { width: 100%; height: 100%; border: 0; }
  </style>
</head>
<body>
  <div id="player"></div>
  <script>
    (function () {
      var videoId = ${safeVideoId};
      var startAt = ${safeStartAt};
      var player = null;
      var poller = null;
      var readyTimeout = null;
      var playerReady = false;
      var fatalErrorSent = false;
      // Commands that arrive before the player is ready are coalesced:
      // the latest seek and the latest play/pause win, independently, so
      // e.g. pausing during load is not lost behind a queued seek.
      var pendingSeek = null;
      var pendingPlay = null;
      var initialCommand = window.__lumaPendingCommand || null;
      window.__lumaPendingCommand = null;
      if (initialCommand) {
        if (initialCommand.command === "seekTo") pendingSeek = initialCommand.value;
        else if (initialCommand.command === "playVideo") pendingPlay = true;
        else if (initialCommand.command === "pauseVideo") pendingPlay = false;
      }
      function send(payload) {
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage(JSON.stringify(payload));
        }
      }
      function fail(code) {
        if (fatalErrorSent) return;
        fatalErrorSent = true;
        stopPolling();
        send({ type: "error", code: code });
      }
      function stopPolling() {
        if (poller) window.clearInterval(poller);
        poller = null;
      }
      function startPolling() {
        stopPolling();
        poller = window.setInterval(function () {
          if (!player || typeof player.getCurrentTime !== "function") return;
          try {
          send({
            type: "progress",
            position: player.getCurrentTime() || 0,
            duration: player.getDuration() || 0
          }); } catch (e) { stopPolling(); }
        }, 500);
      }
      window.__lumaDestroyPlayer = function () {
        stopPolling();
        if (readyTimeout) window.clearTimeout(readyTimeout);
        try { if (player && typeof player.destroy === "function") player.destroy(); } catch (e) {}
        player = null;
      };
      window.__lumaPlayerCommand = function (command, value) {
        // Play/pause/seek are controlled only through these commands; the
        // HTML (and its baked-in initial autoplay) is never rebuilt for
        // them, so toggling playback cannot reload the iframe.
        if (!playerReady || !player || typeof player[command] !== "function") {
          if (command === "seekTo") pendingSeek = value;
          else if (command === "playVideo") pendingPlay = true;
          else if (command === "pauseVideo") pendingPlay = false;
          return;
        }
        try {
          if (command === "seekTo") player.seekTo(Math.max(0, Number(value) || 0), true);
          else player[command]();
        } catch (e) {}
      };
      window.onYouTubeIframeAPIReady = function () {
        player = new YT.Player("player", {
          width: "100%",
          height: "100%",
          videoId: videoId,
          playerVars: {
            autoplay: ${safeAutoPlay},
            controls: 0,
            mute: 1,
            playsinline: 1,
            rel: 0,
            // Minimise branding/chrome within embed terms (the YouTube
            // logo itself cannot be removed): no annotations, no
            // fullscreen/keyboard chrome, modest branding requested.
            modestbranding: 1,
            iv_load_policy: 3,
            disablekb: 1,
            fs: 0,
            cc_load_policy: 0,
            enablejsapi: 1,
            origin: window.location.origin
          },
          events: {
            onReady: function (event) {
              playerReady = true;
              if (readyTimeout) window.clearTimeout(readyTimeout);
              readyTimeout = null;
              // The song audio is the source of truth; the video is a
              // muted visual synced to it, never a second audio source.
              if (typeof event.target.mute === "function") event.target.mute();
              send({ type: "ready" });
              if (pendingSeek !== null) {
                event.target.seekTo(Math.max(0, Number(pendingSeek) || 0), true);
                pendingSeek = null;
              } else if (startAt > 0) {
                event.target.seekTo(startAt, true);
              }
              // Initial autoplay only: a play/pause command that arrived
              // while loading overrides it, so pausing during load cannot
              // be undone by the autoplay baked into this HTML.
              var shouldPlay = pendingPlay !== null ? pendingPlay : ${safeAutoPlay} === 1;
              pendingPlay = null;
              if (shouldPlay) event.target.playVideo();
              else if (${safeAutoPlay} === 1 && typeof event.target.pauseVideo === "function") {
                event.target.pauseVideo();
              }
            },
            onStateChange: function (event) {
              send({ type: "state", state: event.data });
              if (event.data === YT.PlayerState.PLAYING) startPolling();
              else stopPolling();
            },
            onError: function (event) {
              fail(event.data);
            },
            onAutoplayBlocked: function () {
              send({ type: "autoplay-blocked" });
            }
          }
        });
      };
      var tag = document.createElement("script");
      tag.src = "https://www.youtube.com/iframe_api";
      tag.async = true;
      tag.onerror = function () { fail(-3); };
      readyTimeout = window.setTimeout(function () {
        if (!playerReady) fail(-4);
      }, 15000);
      document.head.appendChild(tag);
    })();
  </script>
</body>
</html>`;
}

const YouTubeMusicVideoPlayerInner = forwardRef<YouTubeMusicVideoPlayerHandle, Props>(
  function YouTubeMusicVideoPlayer({
    videoId,
    startAt,
    autoPlay,
    onReady,
    onProgress,
    onStateChange,
    onError,
    onAutoplayBlocked
  }, ref) {
    const webViewRef = useRef<WebView>(null);
    const validVideoId = /^[A-Za-z0-9_-]{11}$/.test(videoId);
    const fatalErrorReported = useRef(false);
    useEffect(() => { fatalErrorReported.current = false; }, [videoId]);
    useEffect(() => {
      if (!validVideoId) onError(-5);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [validVideoId]);
    useEffect(() => () => {
      // Stop the WebView player and its poller on unmount/track change so a
      // torn-down video cannot keep playing or leak timers.
      try {
        webViewRef.current?.injectJavaScript(
          "(function(){if(window.__lumaDestroyPlayer)window.__lumaDestroyPlayer();})(); true;"
        );
        webViewRef.current?.stopLoading();
      } catch {
        // WebView already gone; nothing to clean up.
      }
    }, []);
    const reportFatalError = useCallback((code: number) => {
      if (fatalErrorReported.current) return;
      fatalErrorReported.current = true;
      onError(code);
    }, [onError]);
    // startAt/autoPlay are initial values for a given video only. They are
    // deliberately not memo dependencies: rebuilding the HTML changes the
    // WebView source and reloads the iframe, so a play/pause toggle (which
    // used to flow in as a new autoPlay) restarted the video from scratch.
    // Later play/pause/seek go through the imperative handle's commands.
    // A new videoId still rebuilds, capturing that render's initial values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const html = useMemo(() => buildPlayerHtml(videoId, startAt, autoPlay), [videoId]);
    const source = useMemo(() => ({ html, baseUrl: "https://lumamusic.devs.surf" }), [html]);

    const handleWebViewError = useCallback(() => reportFatalError(-1), [reportFatalError]);
    const handleHttpError = useCallback(() => reportFatalError(-6), [reportFatalError]);
    const handleRenderProcessGone = useCallback(() => reportFatalError(-2), [reportFatalError]);

    const sendCommand = useCallback((command: string, value?: number) => {
      const script = "(function(){var command=" + JSON.stringify(command) + ";var value=" + JSON.stringify(value ?? null) + ";if(window.__lumaPlayerCommand)window.__lumaPlayerCommand(command,value);else window.__lumaPendingCommand={command:command,value:value};})(); true;";
      webViewRef.current?.injectJavaScript(script);
    }, []);

    useImperativeHandle(ref, () => ({
      play: () => sendCommand("playVideo"),
      pause: () => sendCommand("pauseVideo"),
      seekTo: (seconds: number) => sendCommand("seekTo", seconds)
    }), [sendCommand]);

    const handleMessage = useCallback((event: WebViewMessageEvent) => {
      try {
        const message = JSON.parse(event.nativeEvent.data);
        if (message.type === "ready") onReady();
        else if (message.type === "progress") {
          onProgress(
            Number.isFinite(message.position) ? Math.max(0, message.position) : 0,
            Number.isFinite(message.duration) ? Math.max(0, message.duration) : 0
          );
        } else if (message.type === "state") {
          const state = Number(message.state);
          if (Number.isFinite(state)) onStateChange(state);
        } else if (message.type === "error") {
          const code = Number(message.code);
          reportFatalError(Number.isFinite(code) ? code : -7);
        }
        else if (message.type === "autoplay-blocked") onAutoplayBlocked();
      } catch {
        // Ignore malformed messages from the embedded YouTube player.
      }
    }, [onReady, onProgress, onStateChange, reportFatalError, onAutoplayBlocked]);

    if (!validVideoId) return <View style={styles.container} />;
    return (
      <View style={styles.container}>
        <WebView
          ref={webViewRef}
          source={source}
          originWhitelist={YOUTUBE_ORIGIN_WHITELIST}
          onShouldStartLoadWithRequest={(request) => isAllowedNavigation(request.url)}
          javaScriptEnabled
          domStorageEnabled={false}
          thirdPartyCookiesEnabled={false}
          sharedCookiesEnabled={false}
          javaScriptCanOpenWindowsAutomatically={false}
          allowsInlineMediaPlayback
          allowsFullscreenVideo
          mediaPlaybackRequiresUserAction={false}
          scrollEnabled={false}
          bounces={false}
          setSupportMultipleWindows={false}
          onMessage={handleMessage}
          onError={handleWebViewError}
          onHttpError={handleHttpError}
          onRenderProcessGone={handleRenderProcessGone}
          style={styles.webView}
          containerStyle={styles.webView}
        />
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: { flex: 1, width: "100%", height: "100%", overflow: "hidden", backgroundColor: "#000" },
  webView: { flex: 1, width: "100%", height: "100%", backgroundColor: "#000" }
});

type BoundaryProps = { onError: (code: number) => void; children: ReactNode };

/** A WebView/render failure must never take Now Playing (or the app) down. */
class VideoErrorBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError(-8);
  }
  render() {
    return this.state.failed ? <View style={styles.container} /> : this.props.children;
  }
}

export const YouTubeMusicVideoPlayer = forwardRef<YouTubeMusicVideoPlayerHandle, Props>(
  function YouTubeMusicVideoPlayer(props, ref) {
    // Keyed by videoId: a boundary that caught an error for one track must
    // reset for the next instead of showing black video forever.
    return (
      <VideoErrorBoundary key={props.videoId} onError={props.onError}>
        <YouTubeMusicVideoPlayerInner key={props.videoId} ref={ref} {...props} />
      </VideoErrorBoundary>
    );
  }
);

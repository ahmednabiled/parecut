import { useCallback, useEffect, useRef, useState } from "react";
import { formatMediaTime } from "../lib/format";
import Icon from "./Icon";

const AMBIENT_WIDTH = 64;
const AMBIENT_HEIGHT = 36;
const AMBIENT_INTERVAL_MS = 100;

export default function LaunchFilm() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const visibleRef = useRef(true);
  const scrollRafRef = useRef(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(30);
  const [ambientReady, setAmbientReady] = useState(false);
  const [shouldLoadVideo, setShouldLoadVideo] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  const userPausedRef = useRef(false);

  const drawAmbientFrame = useCallback(() => {
    if (import.meta.env.MODE === "test") return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.readyState < 2) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    try {
      ctx.drawImage(video, 0, 0, AMBIENT_WIDTH, AMBIENT_HEIGHT);
      setAmbientReady(true);
    } catch {
      // Ignore transient frame read errors during seek/load
    }
  }, []);

  // Defer downloading and playing the 7 MB launch video until it nears the viewport,
  // and pause automatically when scrolled far out of view.
  useEffect(() => {
    if (import.meta.env.MODE === "test") return;
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video) return;
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const tryAutoplay = () => {
      if (reducedMotion || userPausedRef.current) return;
      video.muted = true;
      const promise = video.play();
      if (promise && typeof promise.catch === "function") {
        promise.catch(() => {
          setIsPlaying(false);
        });
      }
    };

    if (typeof IntersectionObserver === "undefined") {
      tryAutoplay();
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const isNear = entries[0]?.isIntersecting ?? false;
        visibleRef.current = isNear;
        if (isNear) {
          setShouldLoadVideo(true);
          if (video.getAttribute("src")) {
            tryAutoplay();
          }
        } else if (!video.paused) {
          video.pause();
        }
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (import.meta.env.MODE === "test" || !shouldLoadVideo) return;
    const video = videoRef.current;
    if (!video || userPausedRef.current) return;
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) return;
    video.muted = true;
    const promise = video.play();
    if (promise && typeof promise.catch === "function") {
      promise.catch(() => {
        setIsPlaying(false);
      });
    }
  }, [shouldLoadVideo]);

  // Sample live video frames at ~10fps into a blurred low-res backdrop canvas (YouTube Ambient Mode)
  useEffect(() => {
    if (import.meta.env.MODE === "test") return;
    if (!isPlaying) return;

    visibleRef.current = true;
    const container = containerRef.current;
    const observer =
      container && typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              visibleRef.current = entries[0]?.isIntersecting ?? true;
            },
            { rootMargin: "120px" },
          )
        : null;
    if (container && observer) {
      observer.observe(container);
    }

    const timer = window.setInterval(() => {
      if (visibleRef.current) {
        drawAmbientFrame();
      }
    }, AMBIENT_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      observer?.disconnect();
    };
  }, [isPlaying, drawAmbientFrame]);

  // Dynamic scroll-driven scale-up as the video enters and centers in the viewport
  useEffect(() => {
    if (import.meta.env.MODE === "test") return;
    const container = containerRef.current;
    const stage = stageRef.current;
    if (!container || !stage) return;

    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      stage.style.transform = "scale(1)";
      return;
    }

    const updateTransform = () => {
      scrollRafRef.current = 0;
      const rect = container.getBoundingClientRect();
      const vh = window.innerHeight || 900;
      const startTop = vh * 0.72;
      const endTop = Math.max(48, (vh - rect.height) * 0.45);
      const span = Math.max(1, startTop - endTop);
      const raw = Math.max(0, Math.min(1, (startTop - rect.top) / span));
      const eased = raw * raw * (3 - 2 * raw);

      const scale = 0.93 + eased * 0.1; // 0.93 -> 1.03
      const translateY = (1 - eased) * 12; // 12px -> 0px
      stage.style.transform = `translate3d(0, ${translateY.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
    };

    const scheduleUpdate = () => {
      if (!scrollRafRef.current) {
        scrollRafRef.current = window.requestAnimationFrame(updateTransform);
      }
    };

    updateTransform();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate, { passive: true });

    return () => {
      if (scrollRafRef.current) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = 0;
      }
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
    };
  }, []);

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    setShouldLoadVideo(true);
    if (video.paused) {
      userPausedRef.current = false;
      void video.play().catch(() => undefined);
    } else {
      userPausedRef.current = true;
      video.pause();
    }
  }

  function enableSoundFromStart() {
    const video = videoRef.current;
    if (!video) return;
    video.muted = false;
    setIsMuted(false);
    video.currentTime = 0;
    void video.play().catch(() => undefined);
  }

  function toggleMute() {
    const video = videoRef.current;
    if (!video) return;
    const nextMuted = !video.muted;
    video.muted = nextMuted;
    setIsMuted(nextMuted);
    if (!nextMuted && video.paused) {
      void video.play().catch(() => undefined);
    }
  }

  function restart() {
    const video = videoRef.current;
    if (!video) return;
    video.currentTime = 0;
    void video.play().catch(() => undefined);
  }

  function seekTo(event: React.MouseEvent<HTMLDivElement>) {
    const video = videoRef.current;
    if (!video || duration <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(
      0,
      Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)),
    );
    video.currentTime = ratio * duration;
    setCurrentTime(video.currentTime);
  }

  const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  return (
    <div id="launch-film" ref={containerRef} className="relative scroll-mt-24">
      <div
        ref={stageRef}
        className="relative isolate will-change-transform"
        style={{ transformOrigin: "center center" }}
      >
        {/* YouTube-style live ambient glow sampled from the video frames */}
        <canvas
          ref={canvasRef}
          width={AMBIENT_WIDTH}
          height={AMBIENT_HEIGHT}
          aria-hidden="true"
          className={`pointer-events-none absolute inset-2 z-0 h-[calc(100%-16px)] w-[calc(100%-16px)] rounded-3xl blur-[88px] brightness-110 saturate-[1.85] transition-opacity duration-700 sm:blur-[128px] ${
            ambientReady ? "opacity-75" : "opacity-0"
          }`}
        />

        <div className="relative z-10 overflow-hidden rounded-3xl border border-outline-variant bg-surface-container-lowest">
          <div className="group relative aspect-video w-full bg-surface-container-lowest">
            <video
              ref={videoRef}
              src={shouldLoadVideo ? "/media/launch.mp4" : undefined}
              poster="/media/launch-poster.webp"
              playsInline
              loop
              muted={isMuted}
              preload={shouldLoadVideo ? "metadata" : "none"}
              onClick={togglePlay}
              onPlay={() => {
                setIsPlaying(true);
                drawAmbientFrame();
              }}
              onPause={() => setIsPlaying(false)}
              onLoadedData={drawAmbientFrame}
              onSeeked={drawAmbientFrame}
              onLoadedMetadata={(event) => {
                const target = event.currentTarget;
                if (Number.isFinite(target.duration) && target.duration > 0) {
                  setDuration(target.duration);
                }
              }}
              onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
              className="h-full w-full cursor-pointer object-cover"
            />

            {/* Subtle bottom scrim for crisp legibility of floating pills */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-black/70 via-black/25 to-transparent"
            />

            {!isPlaying ? (
              <button
                type="button"
                onClick={togglePlay}
                aria-label="Play launch film"
                className="absolute inset-0 grid place-items-center bg-black/35 transition-colors duration-200 ease-standard hover:bg-black/25"
              >
                <span className="grid size-16 place-items-center rounded-full bg-primary text-on-primary transition-transform duration-150 ease-standard hover:scale-105 sm:size-20">
                  <Icon name="play_arrow" size={30} />
                </span>
              </button>
            ) : null}

            <div className="pointer-events-none absolute inset-x-4 bottom-4 flex items-end justify-between gap-3 sm:inset-x-6 sm:bottom-5">
              <div className="pointer-events-auto flex flex-wrap items-center gap-2">
                {isPlaying && isMuted ? (
                  <button
                    type="button"
                    onClick={enableSoundFromStart}
                    className="inline-flex h-10 items-center gap-2 rounded-full bg-primary px-4 text-[13px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
                  >
                    <Icon name="volume_up" size={16} />
                    Watch with sound
                  </button>
                ) : (
                  <span className="inline-flex h-9 items-center gap-2 rounded-full border border-white/15 bg-surface/80 px-3.5 font-mono text-[11px] text-on-surface backdrop-blur-md">
                    <span
                      aria-hidden="true"
                      className={`size-1.5 rounded-full ${
                        isPlaying ? "bg-on-surface" : "bg-on-surface-variant/50"
                      }`}
                    />
                    PARECUT · {formatMediaTime(currentTime)} / {formatMediaTime(duration)}
                  </span>
                )}
              </div>

              <div className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-white/15 bg-surface/80 p-1 backdrop-blur-md">
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={isPlaying ? "Pause launch film" : "Play launch film"}
                  className="grid size-8 place-items-center rounded-full text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
                >
                  <Icon name={isPlaying ? "pause" : "play_arrow"} size={16} />
                </button>
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={isMuted ? "Unmute launch film" : "Mute launch film"}
                  className="grid size-8 place-items-center rounded-full text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
                >
                  <Icon name={isMuted ? "volume_off" : "volume_up"} size={16} />
                </button>
                <button
                  type="button"
                  onClick={restart}
                  aria-label="Restart launch film"
                  className="hidden size-8 place-items-center rounded-full text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface sm:grid"
                >
                  <Icon name="restart_alt" size={16} />
                </button>
              </div>
            </div>

            <div
              role="presentation"
              onClick={seekTo}
              className="absolute inset-x-0 bottom-0 h-1 cursor-pointer bg-white/15 transition-[height] duration-150 hover:h-2"
            >
              <div
                className="h-full bg-primary transition-[width] duration-100 ease-linear"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

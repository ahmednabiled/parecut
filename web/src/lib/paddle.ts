interface PaddleEvent {
  name?: string;
}

interface PaddleGlobal {
  Environment?: {
    set(env: "sandbox" | "production"): void;
  };
  Initialize(options: {
    token: string;
    eventCallback?: (event: PaddleEvent) => void;
  }): void;
  Checkout: {
    open(options: {
      items: Array<{ priceId: string; quantity: number }>;
      customer?: { email?: string };
      customData?: Record<string, string>;
      settings?: {
        displayMode?: "overlay" | "inline";
        theme?: "dark" | "light";
        variant?: "one-page" | "multi-page";
        allowLogout?: boolean;
        locale?: string;
      };
    }): void;
  };
}

declare global {
  interface Window {
    Paddle?: PaddleGlobal;
  }
}

const PADDLE_SCRIPT_SRC = "https://cdn.paddle.com/paddle/v2/paddle.js";

let scriptPromise: Promise<PaddleGlobal> | null = null;
let initializedKey: string | null = null;
let onCompletedHandler: (() => void) | null = null;

function loadPaddleScript(): Promise<PaddleGlobal> {
  if (typeof window !== "undefined" && window.Paddle) {
    return Promise.resolve(window.Paddle);
  }
  if (scriptPromise) {
    return scriptPromise;
  }
  scriptPromise = new Promise<PaddleGlobal>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${PADDLE_SCRIPT_SRC}"]`,
    );
    if (existing) {
      existing.addEventListener("load", () => {
        if (window.Paddle) resolve(window.Paddle);
        else reject(new Error("Paddle.js loaded without exposing window.Paddle"));
      });
      existing.addEventListener("error", () =>
        reject(new Error("Failed to load Paddle.js")),
      );
      return;
    }

    const script = document.createElement("script");
    script.src = PADDLE_SCRIPT_SRC;
    script.async = true;
    script.onload = () => {
      if (window.Paddle) resolve(window.Paddle);
      else reject(new Error("Paddle.js loaded without exposing window.Paddle"));
    };
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error("Failed to load Paddle checkout script."));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

export async function openPaddleOverlay(options: {
  environment: "sandbox" | "production";
  clientToken: string;
  priceId: string;
  customerEmail?: string | null;
  customData?: Record<string, string> | null;
  onCompleted?: () => void;
}): Promise<void> {
  const paddle = await loadPaddleScript();
  onCompletedHandler = options.onCompleted ?? null;

  const nextKey = `${options.environment}:${options.clientToken}`;
  if (initializedKey !== nextKey) {
    if (options.environment === "sandbox") {
      paddle.Environment?.set("sandbox");
    }
    paddle.Initialize({
      token: options.clientToken,
      eventCallback: (event) => {
        if (event?.name === "checkout.completed") {
          onCompletedHandler?.();
        }
      },
    });
    initializedKey = nextKey;
  }

  paddle.Checkout.open({
    items: [{ priceId: options.priceId, quantity: 1 }],
    customer: options.customerEmail
      ? { email: options.customerEmail }
      : undefined,
    customData: options.customData ?? undefined,
    settings: {
      displayMode: "overlay",
      theme: "light",
      variant: "one-page",
      allowLogout: false,
      locale: "en",
    },
  });
}

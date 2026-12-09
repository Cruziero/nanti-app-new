import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, type ReactNode, useState } from "react";
import { Analytics, type BeforeSendEvent } from "@vercel/analytics/react";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { isSupabaseConfigured } from "@/integrations/supabase/client";
import { NantiProvider } from "@/lib/nanti-store";
import { ItemDetailProvider } from "@/components/nanti/item-detail";
import { Toaster } from "@/components/ui/sonner";
import { OG_IMAGE_URL } from "@/lib/site";

// Auth and password-reset links carry one-time codes in the query string or
// hash, so only the path is sent to analytics.
function stripQueryAndHash(event: BeforeSendEvent): BeforeSendEvent {
  const url = new URL(event.url);
  return { ...event, url: url.origin + url.pathname };
}

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: Error; reset: () => void }) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          This page didn't load
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. You can try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "NANTI · Memory for WhatsApp" },
      {
        name: "description",
        content:
          "Forward or paste your WhatsApp conversations into NANTI. NANTI turns them into tracked commitments, reminders and follow-ups.",
      },
      { name: "author", content: "NANTI" },
      { property: "og:title", content: "NANTI · Memory for WhatsApp" },
      {
        property: "og:description",
        content:
          "Forward or paste your WhatsApp conversations into NANTI. NANTI turns them into tracked commitments, reminders and follow-ups.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: "NANTI · Memory for WhatsApp" },
      {
        name: "twitter:description",
        content:
          "Forward or paste your WhatsApp conversations into NANTI. NANTI turns them into tracked commitments, reminders and follow-ups.",
      },
      { property: "og:image", content: OG_IMAGE_URL },
      { name: "twitter:image", content: OG_IMAGE_URL },
      { name: "theme-color", content: "#067a3f" },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;1,8..60,400;1,8..60,600&display=swap",
      },
      { rel: "manifest", href: "/manifest.webmanifest?v=2" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png?v=2", sizes: "180x180" },
      { rel: "icon", href: "/icon-192.png?v=2", type: "image/png", sizes: "192x192" },
      { rel: "icon", href: "/favicon.ico?v=2", type: "image/x-icon" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Analytics beforeSend={stripQueryAndHash} />
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  const [supabaseOk] = useState(() => isSupabaseConfigured());

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js")
        .then((reg) => console.log("SW registered:", reg.scope))
        .catch((err) => console.error("SW registration failed:", err));
    }
  }, []);

  if (!supabaseOk) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="max-w-md text-center">
          <h1 className="text-2xl font-bold text-foreground">NANTI</h1>
          <p className="mt-4 text-sm text-muted-foreground">
            Supabase is not configured. Please set the following environment variables in your
            hosting dashboard:
          </p>
          <ul className="mt-3 space-y-1 text-left text-xs text-muted-foreground">
            <li className="rounded bg-surface px-3 py-1.5 font-mono">VITE_SUPABASE_URL</li>
            <li className="rounded bg-surface px-3 py-1.5 font-mono">
              VITE_SUPABASE_PUBLISHABLE_KEY
            </li>
          </ul>
          <p className="mt-4 text-xs text-muted-foreground">
            For server-side features also set: <code>SUPABASE_URL</code>,{" "}
            <code>SUPABASE_SERVICE_ROLE_KEY</code>, <code>SUPABASE_PUBLISHABLE_KEY</code>,
            <code>GEMINI_API_KEY</code>, <code>CRON_SECRET</code>
          </p>
        </div>
      </div>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <NantiProvider>
        <ItemDetailProvider>
          {/* Required: nested routes render here. */}
          <Outlet />
          <Toaster position="top-center" />
        </ItemDetailProvider>
      </NantiProvider>
    </QueryClientProvider>
  );
}

import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useMatches,
  useNavigate,
  useRevalidator,
  useRouteLoaderData,
  type LoaderFunction,
} from "react-router";

import { useEffect, useState } from 'react';
import { GoogleOAuthProvider } from '@react-oauth/google';
import { jwtDecode, type JwtPayload } from "jwt-decode";
import { getSettings } from "@/lib/action/settings";
import config from "../config";

import type { Route } from "./+types/root";
import stylesheet from "./app.css?url";
import fontsStylesheet from "./fonts/fonts.css?url";
import { fontPreloads } from "./fonts/preloads";
import { getPublicApolloClient, getUserApolloClient } from "@/lib/apollo/client.client";
import { Navbar } from './components/ui';
import { refreshAccessToken, refreshRefreshToken, webStorageFunctions, getUserDetails } from '@/lib/auth/user';
import { isAuthenticated } from '@/lib/auth/user';

import 'react-notion-x/src/styles.css'
import 'prismjs/themes/prism-tomorrow.css'
import 'katex/dist/katex.min.css'
import { fetchAllHostingProviderTokens } from "@inkverse/shared-client/dispatch/hosting-provider";
import { saveHostingProviderRefreshToken, refreshHostingProviderAccessToken } from "@/lib/auth/hosting-provider";
import { getRefreshToken } from "@/lib/auth/cookie";
import { getAndSaveMeDetails, hasOutdatedUserDetails } from "@inkverse/shared-client/dispatch/profile";

export const links: Route.LinksFunction = () => [
  { rel: "preconnect", href: "https://ink0.inkverse.co" },
  { rel: "preconnect", href: "https://ax0.taddy.org" },
  ...fontPreloads.map((href) => ({
    rel: "preload" as const,
    href,
    as: "font" as const,
    type: "font/woff2",
    crossOrigin: "anonymous" as const,
  })),
  { rel: "stylesheet", href: fontsStylesheet },
  { rel: "stylesheet", href: stylesheet },
  { rel: "icon", type: "image/x-icon", href: "/favicon/favicon.ico" },
  { rel: "apple-touch-icon", href: "/favicon/apple-touch-icon.png" },
  { rel: "icon", type: "image/png", sizes: "32x32", href: "/favicon/favicon-32x32.png" },
  { rel: "icon", type: "image/png", sizes: "16x16", href: "/favicon/favicon-16x16.png" },
  { rel: "icon", type: "image/png", sizes: "192x192", href: "/favicon/android-chrome-192x192.png" },
  { rel: "icon", type: "image/png", sizes: "512x512", href: "/favicon/android-chrome-512x512.png" },
];

type RootLoaderData = {
  settings: { theme?: string, zoomMode?: string };
  hasRefreshToken: boolean;
  hasRefreshTokenExpired: boolean;
};

export const loader: LoaderFunction = async ({ request }): Promise<RootLoaderData> => {
  const settings = await getSettings(request);
  const refreshToken = await getRefreshToken(request);
  const decoded = refreshToken ? jwtDecode(refreshToken) as JwtPayload: null;
  const isExpired = !!(decoded && decoded.exp && decoded.exp < Date.now() / 1000);
  return { settings, hasRefreshToken: !!refreshToken, hasRefreshTokenExpired: isExpired };
};

export function Layout({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();

  // Layout also wraps the ErrorBoundary, and React Router drops the root's loader data when an error
  // reaches the root boundary (e.g. a navigation's data request fails while offline). So this data
  // may be missing, and Layout must still render, otherwise React Router falls back to its bare
  // "Application Error" screen.
  const rootData = useRouteLoaderData("root") as RootLoaderData | undefined;
  const initialSettings = rootData?.settings;
  const hasRefreshToken = rootData?.hasRefreshToken ?? false;
  const hasRefreshTokenExpired = rootData?.hasRefreshTokenExpired ?? false;
  const [theme, setTheme] = useState(initialSettings?.theme || 'light');
  const [zoomMode, setZoomMode] = useState(initialSettings?.zoomMode || 'out');

  const matches = useMatches();
  const currentRouteData = matches[matches.length - 1]?.data;
  // Notion pages render their own breadcrumb header instead of the Navbar
  const hideNavbar = matches.some((match) => (match.handle as { hideNavbar?: boolean } | undefined)?.hideNavbar);
  
  // Refresh access and refresh tokens on app start
  useEffect(() => {
    const refreshTokensOnAppStart = async () => {
      try {
        if (isAuthenticated()) {
          // Already authenticated, just refresh tokens
        
          const userClient = getUserApolloClient();
          
          await Promise.allSettled([
            refreshAccessToken(),
            refreshRefreshToken(),
            fetchAllHostingProviderTokens({ userClient, saveHostingProviderRefreshToken, refreshHostingProviderAccessToken })
          ]);

          // Stored user details are missing fields added since they were saved, re-fetch them once
          if (hasOutdatedUserDetails(getUserDetails())) {
            await getAndSaveMeDetails({ userClient, storageFunctions: webStorageFunctions });
          }

        } else if (hasRefreshToken && !hasRefreshTokenExpired) {
            // Has valid refresh token, but client-side is not authenticated, get access token and user details
          
            const accessToken = await refreshAccessToken();
            if (accessToken) {
              const userClient = getUserApolloClient();
              await getAndSaveMeDetails({ userClient, storageFunctions: webStorageFunctions });
            }

        } else if (hasRefreshToken && hasRefreshTokenExpired) {
          // Expired refresh token, logout
          navigate('/logout');
        }
      } catch (error) {
        console.error('Failed to get access token and user details:', error);
      }
    };

    refreshTokensOnAppStart();
  }, [hasRefreshToken, hasRefreshTokenExpired]);

  // Refresh access token every 15 minutes
  useEffect(() => {
    if (!isAuthenticated()) return;
  
    // Refresh tokens every 15 minutes
    const interval = setInterval(async () => {
      await refreshAccessToken();
      console.log('Access token refreshed on interval');
    }, 15 * 60 * 1000);
  
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    // Handle Apollo state restoration
    if ((currentRouteData as any)?.apolloState) {
      const client = getPublicApolloClient();
      if (client) {
        client.restore((currentRouteData as any).apolloState);
      }
    }
  }, [currentRouteData]);

  // Set initial zoom class based on zoom mode
  useEffect(() => {
    if (zoomMode === 'in') {
      document.documentElement.classList.add('zoomed-in');
    } else {
      document.documentElement.classList.remove('zoomed-in');
    }
  }, [zoomMode]);

  // Dev-only keyboard shortcut to toggle light/dark theme (Ctrl+Shift+L / Cmd+Shift+L)
  useEffect(() => {
    if (!import.meta.env.DEV) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'L') {
        e.preventDefault();
        handleThemeChange(theme === 'dark' ? 'light' : 'dark');
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [theme]);

  const handleThemeChange = async (newTheme: string) => {
    setTheme(newTheme);

    // Update settings with the new theme
    await fetch('/api/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ theme: newTheme, zoomMode: zoomMode }),
    });
  };

  const handleZoomModeChange = async (newZoomMode: string) => {
    setZoomMode(newZoomMode);

    // Update settings with new zoom mode
    await fetch('/api/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ theme: theme, zoomMode: newZoomMode }),
    });
  };
  
  return (
    <html lang="en" className={theme}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        <GoogleOAuthProvider clientId={config.GOOGLE_CLIENT_ID}>
          {!hideNavbar && (
            <Navbar
              theme={theme}
              zoomMode={zoomMode}
              onThemeChange={handleThemeChange}
              onZoomModeChange={handleZoomModeChange}
            />
          )}
          {children}
        </GoogleOAuthProvider>
        <ScrollRestoration />
        <script
          dangerouslySetInnerHTML={{
            __html: (currentRouteData as any)?.apolloState
              ? `window.__APOLLO_STATE__=${JSON.stringify(
                  JSON.parse(JSON.stringify((currentRouteData as any).apolloState))
                ).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\//g, '\\u002f')};`
              : '',
          }}
        />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

function isNetworkError(error: unknown): boolean {
  // Strict check: Node 21+ has a global `navigator` without `onLine`, so don't treat undefined as offline on the server
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  // Chrome: "Failed to fetch", Firefox: "NetworkError when attempting to fetch resource.", Safari: "Load failed"
  return error instanceof TypeError && /Failed to fetch|NetworkError|Load failed|network/i.test(error.message);
}

function OfflineError() {
  const revalidator = useRevalidator();

  // Retry the failed page as soon as the connection comes back
  useEffect(() => {
    const handleOnline = () => revalidator.revalidate();
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [revalidator]);

  const isRetrying = revalidator.state === 'loading';

  return (
    <main className="pt-16 p-4 container mx-auto flex flex-col items-center text-center">
      <h1 className="text-2xl font-bold mb-2">You're offline</h1>
      <p className="mb-6 opacity-80">
        Check your internet connection. We'll reload this page automatically when you're back online.
      </p>
      <button
        type="button"
        onClick={() => revalidator.revalidate()}
        disabled={isRetrying}
        className="px-5 py-2 rounded-full font-semibold bg-brand-pink text-white disabled:opacity-60"
      >
        {isRetrying ? 'Retrying…' : 'Try again'}
      </button>
    </main>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  if (!isRouteErrorResponse(error) && isNetworkError(error)) {
    return <OfflineError />;
  }

  let message = "Oops!";
  let details = "An unexpected error occurred.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "404" : "Error";
    details =
      error.status === 404
        ? "The requested page could not be found."
        : error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="pt-16 p-4 container mx-auto">
      <h1>{message}</h1>
      <p>{details}</p>
      {stack && (
        <pre className="w-full p-4 overflow-x-auto">
          <code>{stack}</code>
        </pre>
      )}
    </main>
  );
}

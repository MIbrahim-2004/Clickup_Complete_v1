import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const PUBLIC_PATH_PREFIXES = [
  "/auth/",
  "/login",
  "/signup",
  "/api/",
  "/f/",
  "/share/",
  "/_next/",
  "/favicon.ico",
  "/img/",
  "/icons/",
  "/public/",
];

const WORKSPACE_ROUTE =
  /^\/[^/]+\/(dashboards|docs|goals|home|inbox|pulse|timesheets|whiteboards|setting|l|o|f|chat|meetings|syncup|sprints|forms|automations|templates|clips|ai|mindmaps|people|sheets|planner|teams|more|labs|apps|upgrade|posts|skills|artifacts|replies|assigned|all-tasks|my-tasks|trash|import)(\/|$)/i;
const TASK_ROUTE = /^\/t(\/|$)/i;
const LEGACY_PROTECTED_ROUTE = /^\/(home|settings?|lists?|tasks?)(\/|$)/i;

function isPublicPath(pathname: string) {
  return (
    pathname === "/" ||
    pathname === "/auth/callback" ||
    pathname === "/auth/confirm" ||
    PUBLIC_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

function isProtectedPath(pathname: string) {
  return (
    WORKSPACE_ROUTE.test(pathname) ||
    TASK_ROUTE.test(pathname) ||
    LEGACY_PROTECTED_ROUTE.test(pathname)
  );
}

function safeNextDestination(value: string | null) {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return null;
  if (/[\\]/.test(value)) return null;
  return value;
}

function sameOriginRedirect(
  request: NextRequest,
  destination: string,
  sourceCookies: ReturnType<NextResponse["cookies"]["getAll"]>
) {
  const host =
    request.headers.get("x-forwarded-host") || request.headers.get("host");
  const proto =
    request.headers.get("x-forwarded-proto") ||
    request.nextUrl.protocol.replace(/:$/, "") ||
    "http";
  const base = host ? `${proto}://${host}` : request.nextUrl.origin;
  const response = NextResponse.redirect(new URL(destination, base));
  sourceCookies.forEach((c) => response.cookies.set(c));
  return response;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Token-authenticated REST API and static error route do not need cookie auth refresh.
  if (pathname.startsWith("/api/v1/") || pathname === "/auth/error") {
    return NextResponse.next();
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    if (isProtectedPath(pathname)) {
      return NextResponse.redirect(new URL("/login", request.url));
    }
    return NextResponse.next();
  }

  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        supabaseResponse = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => {
          supabaseResponse.cookies.set(name, value, options);
        });
      },
    },
  });

  // getUser validates the token with Supabase Auth and refreshes it when needed.
  let { data, error } = await supabase.auth.getUser();
  if (
    !data.user &&
    error &&
    (error.name === "AuthRetryableFetchError" ||
      (typeof error.status === "number" && error.status >= 500))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const retried = await supabase.auth.getUser();
    data = retried.data;
    error = retried.error;
  }
  const user = data.user;

  // Redirect already-authenticated users away from /login and /signup on document navigations.
  // (Root "/" is handled dynamically by app/page.tsx using native relative Next.js redirect().)
  const isRscRequest =
    request.headers.get("rsc") === "1" ||
    request.headers.get("next-router-prefetch") === "1" ||
    request.nextUrl.searchParams.has("_rsc");

  if (user && !isRscRequest && (pathname === "/login" || pathname === "/signup")) {
    const next = safeNextDestination(request.nextUrl.searchParams.get("next"));
    if (next && next !== "/login" && next !== "/signup") {
      return sameOriginRedirect(request, next, supabaseResponse.cookies.getAll());
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("active_workspace_id")
      .eq("id", user.id)
      .maybeSingle();

    let workspaceId = profile?.active_workspace_id as string | null | undefined;
    if (!workspaceId) {
      const { data: membership } = await supabase
        .from("workspace_members")
        .select("workspace_id")
        .eq("user_id", user.id)
        .limit(1)
        .maybeSingle();
      workspaceId = membership?.workspace_id as string | null | undefined;
    }

    if (workspaceId) {
      return sameOriginRedirect(
        request,
        `/${workspaceId}/home`,
        supabaseResponse.cookies.getAll()
      );
    }
  }

  if (isPublicPath(pathname)) {
    return supabaseResponse;
  }

  if (isProtectedPath(pathname) && !user) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = "/login";
    redirectUrl.search = "";
    const next = safeNextDestination(`${pathname}${request.nextUrl.search}`);
    if (next) redirectUrl.searchParams.set("next", next);
    return NextResponse.redirect(redirectUrl);
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff|woff2|ttf)$).*)",
  ],
};

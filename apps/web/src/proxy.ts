import { NextResponse, type NextRequest } from "next/server";

// The platform Super Admin console is served only under a secret URL segment (ADMIN_PATH, server-only env).
// Its internal route (/sa) answers 404 when requested directly, so the console cannot be found by guessing /admin.
// This hides the door; the Super Admin password (checked by the API's separate platform login) is still the lock.

const INTERNAL = "/sa";

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const secret = process.env.ADMIN_PATH?.trim();

  if (secret && /^[a-z0-9-]{8,64}$/.test(secret) && (pathname === `/${secret}` || pathname.startsWith(`/${secret}/`))) {
    const url = request.nextUrl.clone();
    url.pathname = INTERNAL + pathname.slice(secret.length + 1);
    const res = NextResponse.rewrite(url);
    res.headers.set("x-robots-tag", "noindex, nofollow");
    res.headers.set("referrer-policy", "no-referrer");
    return res;
  }

  if (pathname === INTERNAL || pathname.startsWith(`${INTERNAL}/`) || pathname === "/admin" || pathname.startsWith("/admin/")) {
    const url = request.nextUrl.clone();
    url.pathname = "/_not-found";
    return NextResponse.rewrite(url, { status: 404 });
  }

  return NextResponse.next();
}

export const config = {
  // Everything except Next's own assets.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};


const encoder = new TextEncoder();
const COOKIE_NAME = "wedding_admin_session";
const SESSION_LENGTH = 28800;

async function sign(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC", key, encoder.encode(value)
  );

  return Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  let difference = 0;

  for (let i = 0; i < a.length; i++) {
    difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }

  return difference === 0;
}

function reply(data, status = 200, headers = {}) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...headers
    }
  });
}

export async function isAdminAuthenticated(request, env) {
  if (!env.ADMIN_SESSION_SECRET) return false;

  const cookie = request.headers.get("Cookie") || "";

  const token = cookie.split(";")
    .map(c => c.trim())
    .find(c => c.startsWith(COOKIE_NAME + "="))
    ?.slice(COOKIE_NAME.length + 1);

  if (!token) return false;

  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const [expiry, signature] = parts;

  if (!/^\d+$/.test(expiry)) return false;
  if (Number(expiry) <= Date.now()) return false;

  const expected = await sign(
    "admin:" + expiry,
    env.ADMIN_SESSION_SECRET
  );

  return equal(signature, expected);
}

export async function onRequestGet({ request, env }) {
  return reply({
    authenticated: await isAdminAuthenticated(request, env)
  });
}

export async function onRequestPost({ request, env }) {
  if (!env.ADMIN_PASSWORD || !env.ADMIN_SESSION_SECRET) {
    return reply({
      success: false,
      message: "Administrator login unavailable."
    }, 503);
  }

  if (request.headers.get("Origin") !== new URL(request.url).origin) {
    return reply({ success: false }, 403);
  }

  let body;

  try {
    body = await request.json();
  } catch {
    return reply({ success: false }, 400);
  }

  if (body?.action === "logout") {
    return reply({ success: true }, 200, {
      "Set-Cookie":
        `${COOKIE_NAME}=; Max-Age=0; Path=/; ` +
        "HttpOnly; Secure; SameSite=Strict"
    });
  }

  if (typeof body?.password !== "string" ||
      body.password.length > 256) {
    return reply({ success: false }, 400);
  }

  const entered = await sign(
    body.password,
    env.ADMIN_SESSION_SECRET
  );

  const expected = await sign(
    env.ADMIN_PASSWORD,
    env.ADMIN_SESSION_SECRET
  );

  if (!equal(entered, expected)) {
    return reply({
      success: false,
      message: "Incorrect administrator password."
    }, 401);
  }

  const expiry = String(Date.now() + SESSION_LENGTH * 1000);

  const signature = await sign(
    "admin:" + expiry,
    env.ADMIN_SESSION_SECRET
  );

  return reply({ success: true }, 200, {
    "Set-Cookie":
      `${COOKIE_NAME}=${expiry}.${signature}; ` +
      `Max-Age=${SESSION_LENGTH}; Path=/; ` +
      "HttpOnly; Secure; SameSite=Strict"
  });
}

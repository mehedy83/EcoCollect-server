import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { createAuthMiddleware, APIError } from "better-auth/api";

import { db, client } from "./db.js";
import { isValidPassword } from "../lib/validate.js";
import { sanitizeSignupRole } from "../lib/workflow.js";

export { sanitizeSignupRole };

// Google login only registers when both env vars are set, so the
// server still boots before the OAuth app exists. See .env.example.
const socialProviders = {};
if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  socialProviders.google = {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  };
}

export const auth = betterAuth({
  database: mongodbAdapter(db, { client }),
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
  emailAndPassword: { enabled: true, minPasswordLength: 6 },
  socialProviders,
  user: {
    modelName: "users",
    additionalFields: {
      role: { type: "string", required: false, defaultValue: "customer", input: true },
      phone: { type: "string", required: false, input: true },
      isActive: { type: "boolean", required: false, defaultValue: true, input: false },
    },
  },
  account: {
    // Client and server are different sites; browsers block the
    // cross-site state cookie (state_mismatch). State is still stored
    // in the database and matched on callback.
    storeStateStrategy: "database",
    skipStateCookieCheck: true,
  },
  trustedOrigins: (process.env.FRONTEND_URL || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
  advanced: {
    defaultCookieAttributes: { sameSite: "none", secure: true },
  },
  databaseHooks: {
    user: {
      create: {
        // Last line of defence, covering email sign-up and first-time
        // social sign-in alike.
        before: async (user) => ({
          data: { ...user, role: "customer", isActive: true },
        }),
      },
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path !== "/sign-up/email") return;
      if (!isValidPassword(ctx.body?.password)) {
        throw new APIError("BAD_REQUEST", {
          message:
            "Password must be at least 6 characters and include an uppercase and a lowercase letter",
        });
      }
      if (ctx.body) ctx.body.role = "customer";
    }),
  },
  plugins: [
    jwt({
      jwt: {
        // Email identifies the user; the API then loads the
        // authoritative role/isActive from the database and never
        // trusts the role claim for authorization.
        definePayload: ({ user }) => ({
          email: user.email,
          name: user.name,
          image: user.image,
          role: user.role || "customer",
        }),
      },
    }),
  ],
});

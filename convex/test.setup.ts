/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { internal } from './_generated/api'
import schema from './schema'

export const modules = import.meta.glob(['./**/*.*s', '!./**/*.test.ts'])

export function newTest() {
  return convexTest(schema, modules)
}

/** Creates an app user (2 welcome credits) and returns the test client acting as them. */
export async function signedIn(t: ReturnType<typeof newTest>, authId = 'auth-1') {
  const userId = await t.mutation(internal.users.ensureUser, {
    authId,
    email: `${authId}@example.com`,
  })
  return { userId, as: t.withIdentity({ subject: authId }) }
}

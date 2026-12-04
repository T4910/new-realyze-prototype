/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import schema from './schema'

export const modules = import.meta.glob(['./**/*.*s', '!./**/*.test.ts'])

export function newTest() {
  return convexTest(schema, modules)
}

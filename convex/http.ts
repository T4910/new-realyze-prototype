import { httpRouter } from 'convex/server'
import { authComponent, createAuth } from './auth'

const http = httpRouter()

// Lazy: Better Auth is only constructed when an auth request arrives, so a
// missing secret breaks sign-in with a clear error instead of the whole deployment.
authComponent.registerRoutesLazy(http, createAuth)

export default http

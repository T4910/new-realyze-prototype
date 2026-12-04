import { httpRouter } from 'convex/server'
import { authComponent, createAuth } from './auth'
import { paystackWebhook } from './paystackWebhook'

const http = httpRouter()

// Lazy: Better Auth is only constructed when an auth request arrives, so a
// missing secret breaks sign-in with a clear error instead of the whole deployment.
authComponent.registerRoutesLazy(http, createAuth)

http.route({ path: '/paystack/webhook', method: 'POST', handler: paystackWebhook })

export default http

import { existsSync } from 'node:fs'
import { serve } from '@hono/node-server'

if (existsSync('.env')) {
  process.loadEnvFile('.env')
}

const { default: app } = await import('./app.js')

serve({
  fetch: app.fetch,
  port: 3000
}, (info) => {
  console.log(`Server is running on http://localhost:${info.port}`)
})

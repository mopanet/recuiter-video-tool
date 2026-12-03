import { createServer } from 'node:http'
import { createApp } from './app.js'

let handler
try {
  handler = createApp({
    dataDir: process.env.DATA_DIR || new URL('../data', import.meta.url).pathname,
    adminPassword: process.env.ADMIN_PASSWORD,
  })
} catch (err) {
  console.error(err.message)
  process.exit(1)
}

const port = Number(process.env.PORT ?? 3000)
createServer(handler).listen(port, '0.0.0.0', () => {
  console.log(`Listening on http://0.0.0.0:${port} — admin: /admin`)
})

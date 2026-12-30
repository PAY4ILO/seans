import type { Express } from 'express'

// Optional self-hosted edition only. The published clients use WebRTC.
export const allowedOrigins = ['https://pay4ilo.github.io', 'https://seans.invalid', 'https://appassets.androidplatform.net']
export function configureHosting(app: Express) {
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=()')
    next()
  })
}

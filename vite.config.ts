import type { IncomingMessage } from 'node:http'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

type LocalApiRequest = {
  url?: string
  method?: string
  body?: unknown
  query?: { location?: string; lat?: string; lng?: string; city?: string }
  headers?: { authorization?: string; 'x-real-ip'?: string; 'x-forwarded-for'?: string }
  signal?: AbortSignal
}

type LocalApiResponse = {
  status: (code: number) => LocalApiResponse
  json: (payload: unknown) => void
  setHeader: (name: string, value: string) => void
  write: (chunk: string) => void
  end: () => void
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  if (env.OPENAI_API_KEY) {
    process.env.OPENAI_API_KEY = env.OPENAI_API_KEY
  }

  if (env.OPENAI_MODEL) {
    process.env.OPENAI_MODEL = env.OPENAI_MODEL
  }

  if (env.GOOGLE_PLACES_API_KEY || env.VITE_GOOGLE_PLACES_API_KEY) {
    process.env.GOOGLE_PLACES_API_KEY =
      env.GOOGLE_PLACES_API_KEY || env.VITE_GOOGLE_PLACES_API_KEY
  }

  if (env.SUPABASE_URL || env.VITE_SUPABASE_URL) {
    process.env.SUPABASE_URL = env.SUPABASE_URL || env.VITE_SUPABASE_URL
  }

  if (env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY) {
    process.env.SUPABASE_ANON_KEY = env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY
  }

  if (env.CWA_API_KEY) {
    process.env.CWA_API_KEY = env.CWA_API_KEY
  }

  if (env.MOENV_API_KEY) {
    process.env.MOENV_API_KEY = env.MOENV_API_KEY
  }
  if (env.SUPABASE_SERVICE_ROLE_KEY) process.env.SUPABASE_SERVICE_ROLE_KEY = env.SUPABASE_SERVICE_ROLE_KEY
  for (const name of ['LINE_CHANNEL_SECRET', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_APP_URL']) {
    if (env[name]) process.env[name] = env[name]
  }

  return {
    plugins: [react(), localApiPlugin()],
  }
})

function localApiPlugin(): Plugin {
  return {
    name: 'tripneeder-local-api',
    configureServer(server) {
      server.middlewares.use('/api/trip-generations', async (req, res) => {
        const { default: handler } = await import('./api/trip-generations')
        await handleLocalApiRequest(req, res, handler)
      })
      server.middlewares.use('/api/generate-trip-details', async (req, res) => {
        const { default: handler } = await import('./api/generate-trip-details')
        await handleLocalApiRequest(req, res, handler)
      })

      server.middlewares.use('/api/generate-trip', async (req, res) => {
        const { default: handler } = await import('./api/generate-trip')
        await handleLocalApiRequest(req, res, handler)
      })

      server.middlewares.use('/api/geocode', async (req, res) => {
        const { default: handler } = await import('./api/geocode')
        await handleLocalApiRequest(req, res, handler)
      })

      server.middlewares.use('/api/get-candidates', async (req, res) => {
        const { default: handler } = await import('./api/get-candidates')
        await handleLocalApiRequest(req, res, handler)
      })

      server.middlewares.use('/api/user-places', async (req, res) => {
        const { default: handler } = await import('./api/user-places')
        await handleLocalApiRequest(req, res, handler)
      })

      server.middlewares.use('/api/bind-line', async (req, res) => {
        const { default: handler } = await import('./api/bind-line')
        await handleLocalApiRequest(req, res, handler)
      })

      server.middlewares.use('/api/recompute-routes', async (req, res) => {
        const { default: handler } = await import('./api/recompute-routes')
        await handleLocalApiRequest(req, res, handler)
      })

      server.middlewares.use('/api/weather', async (req, res) => {
        const { default: handler } = await import('./api/weather')
        await handleLocalApiRequest(req, res, handler)
      })

      server.middlewares.use('/api/current-weather', async (req, res) => {
        const { default: handler } = await import('./api/current-weather')
        await handleLocalApiRequest(req, res, handler)
      })
    },
  }
}

async function handleLocalApiRequest(
  req: IncomingMessage,
  res: {
    statusCode: number
    setHeader: (name: string, value: string) => void
    write: (chunk: string) => void
    end: (chunk?: string) => void
    writableEnded: boolean
    on: (event: string, listener: () => void) => void
  },
  handler: (req: LocalApiRequest, res: LocalApiResponse) => Promise<void>,
) {
  const body = await readRequestBody(req)
  const abortController = new AbortController()
  const responseAdapter = {
    status(code: number) {
      res.statusCode = code
      return responseAdapter
    },
    json(payload: unknown) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify(payload))
    },
    setHeader(name: string, value: string) {
      res.setHeader(name, value)
    },
    write(chunk: string) {
      res.write(chunk)
    },
    end() {
      res.end()
    },
  }

  req.on('aborted', () => {
    abortController.abort()
  })
  res.on('close', () => { if (!res.writableEnded) abortController.abort() })

  const requestUrl = new URL(req.url ?? '/', 'http://localhost')

  await handler(
    {
      method: req.method,
      url: req.url,
      body,
      query: {
        location: requestUrl.searchParams.get('location') ?? undefined,
        lat: requestUrl.searchParams.get('lat') ?? undefined,
        lng: requestUrl.searchParams.get('lng') ?? undefined,
        city: requestUrl.searchParams.get('city') ?? undefined,
      },
      headers: {
        authorization: req.headers.authorization,
      },
      signal: abortController.signal,
    },
    responseAdapter,
  )
}

function readRequestBody(req: IncomingMessage) {
  return new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = []

    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })

    req.on('error', reject)

    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8')

      if (!rawBody) {
        resolve(null)
        return
      }

      try {
        resolve(JSON.parse(rawBody))
      } catch {
        resolve(null)
      }
    })
  })
}

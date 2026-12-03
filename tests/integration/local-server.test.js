import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { URL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { startServer } from '../../server.js'
import providerFetch from 'node-fetch'

vi.mock('node-fetch', () => ({
  default: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ content: [] }) })
}))

describe('Local fitness server', () => {
  it('listens on IPv4 loopback and serves its UI to the documented origins', async () => {
    const server = startServer(0)
    try {
      await once(server, 'listening')
      const { address, port } = server.address()
      expect(address).toBe('127.0.0.1')
      const send = (host, { method = 'GET', path = '/', headers = {}, body } = {}) => new Promise((resolve, reject) => {
        const connection = request(
          { hostname: '127.0.0.1', port, method, path, headers: { Host: `${host}:${port}`, ...headers } },
          response => {
            response.resume()
            resolve(response)
          }
        )
        connection.on('error', reject)
        connection.end(body)
      })
      for (const host of ['localhost', '127.0.0.1']) {
        const response = await send(host)
        expect(response.statusCode).toBe(200)
        expect(response.headers['access-control-allow-origin']).toBeUndefined()
      }
      expect((await send('other.example')).statusCode).toBe(403)
      const analysis = {
        method: 'POST',
        path: '/api/claude',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'synthetic-key', messages: [] })
      }
      const blocked = await send('localhost', {
        ...analysis, headers: { ...analysis.headers, Origin: 'https://other.example' }
      })
      expect(blocked.statusCode).toBe(403)
      expect(blocked.headers['access-control-allow-origin']).toBeUndefined()
      expect(providerFetch).not.toHaveBeenCalled()

      const allowed = await send('localhost', {
        ...analysis, headers: { ...analysis.headers, Origin: `http://localhost:${port}` }
      })
      expect(allowed.statusCode).toBe(200)
      expect(providerFetch).toHaveBeenCalledTimes(1)
      expect(providerFetch).toHaveBeenCalledWith(
        'https://api.anthropic.com/v1/messages',
        expect.objectContaining({
          redirect: 'error',
          headers: expect.objectContaining({ 'x-api-key': 'synthetic-key' }),
          body: JSON.stringify({ messages: [] })
        })
      )
    } finally {
      server.close()
    }
  })
})

describe('Local Claude client', () => {
  const source = readFileSync('claude-api.js', 'utf8')
  const appSource = readFileSync('app.js', 'utf8')
  const loadClient = (page, fetch) => {
    const window = { location: new URL(page) }
    runInNewContext(source, { window, fetch })
    return window
  }

  it.each(['localhost', '127.0.0.1'])('sends all three analysis workflows to the same-origin API on %s', async host => {
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ text: '{}' }] })
    })
    const { ClaudeAPI } = loadClient(`http://${host}:3000`, fetch)
    const client = new ClaudeAPI('synthetic-key')
    await client.analyzeScreenshots('data:image/jpeg;base64,dGVzdA==', 'data:image/jpeg;base64,dGVzdA==')
    await client.generateInsights({}, [])
    await client.generateUserSummary([])
    expect(fetch).toHaveBeenCalledTimes(3)
    for (const [url, options] of fetch.mock.calls) {
      expect(url).toBe('/api/claude')
      expect(JSON.parse(options.body).apiKey).toBe('synthetic-key')
    }
  })

  it('blocks unsupported pages before the app reads browser storage or asks for a key', () => {
    const window = loadClient('https://example.invalid', vi.fn())
    const document = {
      body: {},
      addEventListener: (_event, listener) => listener()
    }
    expect(() => new window.ClaudeAPI('synthetic-key')).toThrow('Start the local server')
    runInNewContext(appSource, { ClaudeAPI: window.ClaudeAPI, window, document })
    expect(document.body.textContent).toContain('http://localhost:3000')
    expect(window.fitnessAnalyzer).toBeUndefined()
  })
})

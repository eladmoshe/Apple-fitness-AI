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
  it('keeps the UI and analysis on same-origin loopback', async () => {
    const servers = await startServer(0)
    try {
      const [ipv4, ipv6] = servers
      const port = ipv4.address().port
      expect(ipv4.address().address).toBe('127.0.0.1')
      if (ipv6) expect(ipv6.address()).toMatchObject({ address: '::1', port })
      const send = (host, { address = '127.0.0.1', method = 'GET', path = '/', headers = {}, body } = {}) => new Promise((resolve, reject) => {
        const connection = request(
          { hostname: address, port, method, path, headers: { Host: `${host}:${port}`, ...headers } },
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
        expect(response.headers).toMatchObject({
          'content-security-policy': "frame-ancestors 'none'",
          'x-frame-options': 'DENY',
          'cross-origin-resource-policy': 'same-origin'
        })
        expect(response.headers['access-control-allow-origin']).toBeUndefined()
      }
      if (ipv6) expect((await send('localhost', { address: '::1' })).statusCode).toBe(200)
      expect((await send('localhost', { path: '/app.js' })).statusCode).toBe(200)
      expect((await send('localhost', { path: '/package.json' })).statusCode).toBe(404)
      expect((await send('localhost', { path: '/server.js' })).statusCode).toBe(404)
      expect((await send('other.example')).statusCode).toBe(403)
      const analysis = {
        method: 'POST',
        path: '/api/claude',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'synthetic-key', messages: [] })
      }
      for (const origin of ['https://other.example', 'null', `http://127.0.0.1:${port}`]) {
        const blocked = await send('localhost', {
          ...analysis, headers: { ...analysis.headers, Origin: origin }
        })
        expect(blocked.statusCode).toBe(403)
        expect(blocked.headers['access-control-allow-origin']).toBeUndefined()
      }
      expect((await send('localhost', analysis)).statusCode).toBe(403)
      const localAnalysis = {
        ...analysis,
        headers: { ...analysis.headers, Origin: `http://localhost:${port}` }
      }
      for (const apiKey of [undefined, 'synthetic\nkey']) {
        const invalid = await send('localhost', {
          ...localAnalysis, body: JSON.stringify({ apiKey, messages: [] })
        })
        expect(invalid.statusCode).toBe(400)
      }
      expect(providerFetch).not.toHaveBeenCalled()

      const allowed = await send('localhost', {
        ...localAnalysis, body: JSON.stringify({ apiKey: ' synthetic-key ', messages: [] })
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
      await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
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

  it.each([
    'https://example.invalid',
    'https://localhost:3000',
    'http://localhost:3001',
    'http://localhost.example.invalid:3000'
  ])('blocks unsupported page %s before reading browser storage or asking for a key', page => {
    const window = loadClient(page, vi.fn())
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

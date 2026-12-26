import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { FreecodeProviderPlugin } from '../index.mjs'
import { credentialSnapshot, restoreCredential } from '../src/client.mjs'

const testJwk = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ format: 'jwk' })

test('plugin registers a nonempty text-only Freecode provider', async () => {
  const plugin = await FreecodeProviderPlugin()
  const config = {}
  await plugin.config(config)

  assert.equal(plugin.auth.provider, 'freecode')
  assert.equal(plugin.provider.id, 'freecode')
  assert.equal(config.provider.freecode.api, 'https://api.freecode.sh/api/workspace/inference/v1')
  assert.equal(config.provider.freecode.npm, '@ai-sdk/anthropic')
  assert.ok(config.provider.freecode.models.free)

  const models = await plugin.provider.models('freecode', {})
  assert.ok(models.free)
  assert.equal(models.free.api.id, 'free')
  assert.equal(models.free.capabilities.input.text, true)
  assert.equal(models.free.capabilities.input.image, false)
  assert.equal(models.free.capabilities.toolcall, false)
})

test('signed-in model catalog exposes all upstream model IDs without a free-only filter', async () => {
  const plugin = await FreecodeProviderPlugin()
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return new Response(JSON.stringify({ models: [
      { id: 'ember-1.1', label: 'Muse Ember 1.1' },
      { id: 'premium-model', label: 'Premium model' },
    ] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const models = await plugin.provider.models('freecode', {
      auth: {
        access: 'test-access',
        refresh: 'test-refresh',
        expires: Date.now() + 600_000,
        metadata: {
          privateJwk: testJwk,
          installationId: '12345678-1234-4234-9234-123456789abc',
        },
      },
    })
    assert.deepEqual(Object.keys(models), ['ember-1.1', 'premium-model'])
    assert.equal(models['ember-1.1'].name, 'Muse Ember 1.1')
    assert.equal(models['premium-model'].api.id, 'premium-model')
    assert.equal(calls.length, 1)
    assert.match(calls[0].url, /\/api\/workspace\/funded-models$/)
    assert.equal(calls[0].init.method, 'GET')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('catalog errors are not disguised as a one-model fallback', async () => {
  const plugin = await FreecodeProviderPlugin()
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('upstream unavailable', { status: 503 })
  try {
    await assert.rejects(plugin.provider.models('freecode', {
      auth: {
        access: 'test-access',
        refresh: 'test-refresh',
        expires: Date.now() + 600_000,
        metadata: {
          privateJwk: testJwk,
          installationId: '12345678-1234-4234-9234-123456789abc',
        },
      },
    }), /HTTP 503/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('credential restore keeps its installation identity', () => {
  const installationId = '12345678-1234-4234-9234-123456789abc'
  assert.equal(restoreCredential({
    accessToken: 'test-access',
    refreshToken: 'test-refresh',
    privateJwk: { kty: 'EC' },
    expiresAt: 123,
    installationId,
  }), true)
  assert.equal(credentialSnapshot().installationId, installationId)
})

test('auth loader refuses paths other than Freecode Messages', async () => {
  const plugin = await FreecodeProviderPlugin()
  const loaded = await plugin.auth.loader(async () => ({}))
  const response = await loaded.fetch('https://api.freecode.sh/api/workspace/funded-models', { method: 'GET' })
  assert.equal(response.status, 404)
})

test('messages route enforces POST before requiring credentials', async () => {
  const plugin = await FreecodeProviderPlugin()
  const loaded = await plugin.auth.loader(async () => ({}))
  const response = await loaded.fetch('https://api.freecode.sh/api/workspace/inference/v1/messages', { method: 'GET' })
  assert.equal(response.status, 405)
})

test('usage reports whether the Magpie auth record exists', async () => {
  const plugin = await FreecodeProviderPlugin()
  assert.equal((await plugin.auth.usage(async () => null)).signIn, 'required')
  assert.equal((await plugin.auth.usage(async () => ({ access: 'present' }))).signIn, 'active')
})

test('device-code authorization method is declared without performing network I/O', async () => {
  const plugin = await FreecodeProviderPlugin()
  assert.equal(plugin.auth.methods.length, 1)
  assert.equal(plugin.auth.methods[0].type, 'oauth')
  assert.match(plugin.auth.methods[0].label, /device code/i)
})

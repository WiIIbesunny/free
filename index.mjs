import { authorizedApiRequest, credentialSnapshot, listModels, pollSignIn, refreshGrant, startSignIn } from './src/client.mjs'

const PROVIDER = 'freecode'
const PROVIDER_NAME = 'Freecode'
const API_BASE = 'https://api.freecode.sh/api/workspace/inference/v1'
const SDK = '@ai-sdk/anthropic'
const DEVICE_SCOPE = 'Freecode device-code OAuth; tokens are stored by Magpie auth storage.'

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function credentialFromAuth(auth) {
  const metadata = asObject(auth?.metadata)
  return {
    accessToken: typeof auth?.access === 'string' ? auth.access : '',
    refreshToken: typeof auth?.refresh === 'string' ? auth.refresh : '',
    expiresAt: Number(auth?.expires) || 0,
    privateJwk: asObject(metadata.privateJwk),
    installationId: typeof metadata.installationId === 'string' ? metadata.installationId : '',
  }
}

function rowsFrom(value) {
  if (Array.isArray(value)) return value
  const root = asObject(value)
  for (const candidate of [root.models, root.data, root.items, root.funded_models]) {
    if (Array.isArray(candidate)) return candidate
  }
  return []
}

function modelRecord(row) {
  const item = asObject(row)
  const id = typeof item.id === 'string' ? item.id : typeof item.model === 'string' ? item.model : ''
  if (!id) return null
  const name = typeof item.name === 'string' ? item.name : typeof item.label === 'string' ? item.label : id
  const context = Number(item.context_window ?? item.contextWindow ?? item.max_input_tokens)
  const output = Number(item.max_tokens ?? item.maxTokens ?? item.max_output_tokens)
  return {
    id,
    name,
    api: { id, url: API_BASE, npm: SDK },
    status: 'active',
    capabilities: {
      reasoning: false,
      attachment: false,
      toolcall: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true },
    },
    limit: {
      context: Number.isSafeInteger(context) && context > 0 ? context : 32768,
      output: Number.isSafeInteger(output) && output > 0 ? output : 4096,
    },
  }
}

function fallbackModel() {
  return {
    free: {
      id: 'free',
      apiId: 'free',
      name: 'DeepSeek 4.1 Flash 12-14',
      attachment: false,
      modalities: { input: ['text'], output: ['text'] },
      tool_call: false,
      reasoning: false,
      limit: { context: 32768, output: 4096 },
    },
  }
}

async function configHook() {
  return async (config) => {
    config.provider ??= {}
    const existing = config.provider[PROVIDER]
    if (!existing) {
      config.provider[PROVIDER] = {
        name: PROVIDER_NAME,
        npm: SDK,
        api: API_BASE,
        models: fallbackModel(),
      }
      return
    }
    existing.name ??= PROVIDER_NAME
    existing.npm ??= SDK
    existing.api ??= API_BASE
    existing.models = { ...fallbackModel(), ...asObject(existing.models) }
  }
}

function deviceLoginMethod() {
  return {
    type: 'oauth',
    label: 'Sign in with Freecode (device code)',
    async authorize() {
      const device = await startSignIn()
      return {
        url: device.verification_url,
        method: 'code',
        instructions: `Open the Freecode verification page, enter ${device.user_code}, then submit the same code here. The plugin will poll until approval or expiry. This is a separate OAuth device login; it does not read Freecode Desktop credentials.`,
        async callback(_url, input, signal) {
          const suppliedCode = typeof input === 'string' ? input.trim().replace(/[\s-]/g, '').toUpperCase() : ''
          const expectedCode = device.user_code.replace(/[\s-]/g, '').toUpperCase()
          if (suppliedCode && suppliedCode !== expectedCode) throw new Error('The submitted code does not match the Freecode device code.')
          while (!signal?.aborted) {
            const result = await pollSignIn(signal)
            if (result.status !== 'authenticated') continue
            const saved = credentialSnapshot()
            if (!saved) throw new Error('Freecode sign-in completed without a retained credential.')
            const label = result.user?.name || result.user?.email || 'Freecode'
            return {
              type: 'success',
              access: saved.accessToken,
              refresh: saved.refreshToken,
              expires: saved.expiresAt,
              accountId: label,
              ...(result.user?.email ? { uid: result.user.email } : {}),
              metadata: { privateJwk: saved.privateJwk, installationId: saved.installationId, authMode: DEVICE_SCOPE },
            }
          }
          throw signal?.reason || new Error('Freecode sign-in was cancelled.')
        },
      }
    },
  }
}

function requestUrl(target) {
  if (typeof target === 'string') return new URL(target)
  if (target instanceof URL) return target
  if (target && typeof target.url === 'string') return new URL(target.url)
  throw new Error('Magpie supplied an invalid Freecode request URL.')
}

function headerValue(headers, name) {
  if (headers && typeof headers.get === 'function') return headers.get(name) || ''
  if (Array.isArray(headers)) return headers.find(([key]) => String(key).toLowerCase() === name)?.[1] || ''
  const key = Object.keys(headers || {}).find((item) => item.toLowerCase() === name)
  return key ? headers[key] : ''
}

function authHooks() {
  return {
    provider: PROVIDER,
    single: true,
    maxConcurrency: 1,
    refreshLead: 45_000,
    methods: [deviceLoginMethod()],
    async refresh(auth) {
      const next = await refreshGrant(credentialFromAuth(auth))
      return {
        access: next.accessToken,
        refresh: next.refreshToken,
        expires: next.expiresAt,
        metadata: { ...asObject(auth?.metadata), privateJwk: next.privateJwk, installationId: next.installationId },
      }
    },
    async loader(getAuth) {
      return {
        baseURL: API_BASE,
        apiKey: 'freecode-device-auth',
        fetch: async (target, init = {}) => {
          const url = requestUrl(target)
          const expectedPath = new URL(`${API_BASE}/messages`).pathname
          if (url.origin !== 'https://api.freecode.sh' || url.pathname !== expectedPath) {
            return new Response(JSON.stringify({ error: { type: 'not_supported', message: 'Freecode plugin only forwards the Messages endpoint.' } }), {
              status: 404,
              headers: { 'content-type': 'application/json' },
            })
          }
          const method = String(init.method || 'POST').toUpperCase()
          if (method !== 'POST') {
            return new Response(JSON.stringify({ error: { type: 'method_not_allowed', message: 'Freecode Messages requests must use POST.' } }), {
              status: 405,
              headers: { 'content-type': 'application/json', allow: 'POST' },
            })
          }
          const auth = await getAuth()
          const credential = credentialFromAuth(auth)
          if (!credential.accessToken || !credential.privateJwk?.kty) {
            return new Response(JSON.stringify({ error: { type: 'authentication_error', message: 'Sign in with Freecode first.' } }), {
              status: 401,
              headers: { 'content-type': 'application/json', 'x-magpie-sign-in': 'expired' },
            })
          }
          const conversationId = headerValue(init.headers, 'x-freecode-conversation') || crypto.randomUUID()
          return authorizedApiRequest('/api/workspace/inference/v1/messages', {
            method,
            body: init.body,
            signal: init.signal,
            conversationId,
            credential,
            extraHeaders: init.headers,
          })
        },
      }
    },
    async usage(getAuth) {
      const auth = await getAuth()
      return { plan: 'Freecode', user: 'Device OAuth', signIn: auth?.access ? 'active' : 'required' }
    },
  }
}

function modelsHook() {
  return async (_provider, { auth } = {}) => {
    const credential = credentialFromAuth(auth)
    if (credential.accessToken && credential.privateJwk?.kty) {
      const catalog = await listModels(undefined, credential)
      const rows = rowsFrom(catalog)
      const models = rows.map(modelRecord).filter(Boolean)
      if (rows.length !== models.length) throw new Error('Freecode catalog contains entries without a usable model ID; refusing a partial model list.')
      if (!models.length) throw new Error('Freecode returned an empty or unrecognized model catalog; no fallback was substituted.')
      // Keep every upstream ID, regardless of price, funding label, or model name.
      return Object.fromEntries(models.map((model) => [model.id, model]))
    }
    return Object.fromEntries(Object.entries(fallbackModel()).map(([id, model]) => [id, {
      id: model.id,
      name: model.name,
      api: { id: model.apiId, url: API_BASE, npm: SDK },
      status: 'active',
      capabilities: {
        reasoning: false,
        attachment: false,
        toolcall: false,
        input: { text: true, image: false, audio: false, video: false, pdf: false },
        output: { text: true },
      },
      limit: model.limit,
    }]))
  }
}

export const FreecodeProviderPlugin = async () => ({
  config: await configHook(),
  auth: authHooks(),
  provider: { id: PROVIDER, models: modelsHook() },
})


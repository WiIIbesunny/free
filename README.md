# Freecode provider plugin for Magpie

This package adds Freecode as a native Magpie provider (`freecode`). It uses the Freecode OAuth device authorization flow and DPoP; it does not read or import credentials from Freecode Desktop, its config directory, or its local relay.

## Current implementation

- Provider package: `magpie-freecode`; provider id: `freecode`.
- Inference SDK: `@ai-sdk/anthropic`, targeting `https://api.freecode.sh/api/workspace/inference/v1/messages`.
- Login: device-code OAuth. The user authorizes at the Freecode verification URL; the plugin polls the device grant and stores access/refresh tokens plus the DPoP private JWK through Magpie's auth record.
- Provider catalog: requests `/api/workspace/funded-models` after sign-in and exposes every returned model ID without filtering by price or a `free` suffix. Before login, one `free` fallback is shown. If the authenticated catalog request fails or returns an unrecognized/empty shape, the plugin reports the failure instead of presenting that fallback as the complete upstream list.
- The fetch hook only forwards the Freecode Messages endpoint. Other paths fail closed.
- Model capabilities are conservative: text input/output only; tool calling, image input, and reasoning are not advertised until verified in Magpie.

## Verification

On 2026-12-26, the native provider was tested after Freecode Desktop and its local app data were removed. Magpie still listed the signed-in `freecode/free` model, and `magpie provider test freecode freecode/free` passed (`anthropic`, 3152 ms). This confirms the native provider does not depend on the Freecode Desktop process or its local data. Its OAuth/DPoP credential remains in Magpie's own provider credential store. That day's authenticated catalog response contained only `free` / `DeepSeek 4.1 Flash 12-14`.

The test did **not** verify streaming, refresh-token rotation, tool calling, image input, or cross-machine device identity. The provider intentionally advertises text-only capabilities.

## Local development checks

From this directory:

```powershell
npm test
npm run check
```

This folder is the retained native Magpie plugin source. No local Freecode app or relay needs to be running for the provider request. The old standalone MCP bridge and DSH-only wrapper are no longer retained.

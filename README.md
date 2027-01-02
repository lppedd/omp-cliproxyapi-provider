# omp-cliproxyapi-provider

CLIProxyAPI dynamic model provider for [oh-my-pi](https://github.com/can1357/oh-my-pi) (`omp`).

Port of [`@router-for-me/pi-cliproxyapi-provider`](https://github.com/router-for-me/pi-cliproxyapi-provider)
(MIT) to the omp extension API. It discovers the models your CLIProxyAPI (CPA)
deployment serves, registers them as a provider, and adds a Fast-mode priority
tier, request pausing, catalog refresh, and an elapsed/TPS footer.

> 中文文档: [README.zh-CN.md](./README.zh-CN.md)

## Features

| Feature | Command / behavior |
| --- | --- |
| Dynamic catalog | Models from `/v1/models` register as `cliproxyapi/<slug>`; hidden CPA models are skipped, and prices come from [models.dev](https://models.dev), or else from omp's catalog. |
| Native protocols | Claude and Gemini models use their own protocols instead of a translation, so their thinking reaches the next request complete. Copilot's Claude models and Devin's Gemini models are exceptions, see [Behavior notes](#behavior-notes). |
| omp gateway | Works in `omp auth-gateway`, which notices new models and a later login by itself. |
| Login flow | `/login CLIProxyAPI` prompts for the base URL and API key, validates them against the models endpoint, then persists and registers them. |
| Fast mode | `/cpa-fast [on\|off\|status]` injects `service_tier: "priority"` — only for models whose CPA catalog entry advertises a service tier. |
| Pause | `/cpa-continue` releases omp's process pause gate; `/pause` (omp built-in) engages it. Both mirror to `cliproxyapi.json`. |
| Catalog refresh | `/cpa-refresh` re-pulls the catalog, bypassing the cache. |
| Elapsed / TPS | The TUI shows a live `Elapsed Ns` footer per run and a `TPS … tok/s. out …, in …, cache r/w …/…, total …, …s` summary when it settles. |

## Install

```bash
omp plugin install github:lppedd/omp-cliproxyapi-provider
```

The package `omp-cliproxyapi-provider` on npm is
[2wchuang's original](https://github.com/2wchuang/omp-cliproxyapi-provider), of which this
repository is a fork. It uses the codex protocol for all models.

Or unpack the package into `~/.omp/plugins/node_modules/omp-cliproxyapi-provider/` (the
directory `omp plugin install` targets — note this is `~/.omp/plugins`, not under
`agent/`). Pointing `extensions:` in `~/.omp/agent/config.yml` at the package directory
works too; `package.json`'s `omp.extensions` field is the install contract.

### Before you install: remove any existing `cliproxyapi` provider

If `~/.omp/agent/models.yml` already defines a provider named `cliproxyapi`, that
static entry **collides** with this plugin. Both claim the same provider id, so the
plugin's registration replaces the static one at runtime — but the static catalog's
models can survive on their original transport, leaving you with a mixed provider.
Measured on a deployment whose `models.yml` used `api: openai-completions`:

| Configuration | Registered `cliproxyapi` models |
| --- | --- |
| `models.yml` only | 41, all `openai-completions` |
| plugin + `models.yml` | 35 from the plugin **plus 6 stale `openai-completions`** |
| plugin, `models.yml` provider renamed | 35, all from the plugin |

The stale entries are exactly the models the plugin filters out as hidden, so they are
both unusable and outside the plugin's Fast gating and catalog refresh.

Remove the provider from `models.yml`, or rename it to keep it while avoiding the id:

```yaml
providers:
  cliproxyapi-static:      # renamed: no longer collides with the plugin
    baseUrl: https://cpa.example.com/v1
    api: openai-completions
```

The plugin's own configuration is independent of `models.yml` — it reads
`~/.omp/agent/cliproxyapi.json` and omp's credential store.

## Configure

### Interactive

```bash
omp
/login CLIProxyAPI      # or /login cliproxyapi
```

Prompts for the CPA base URL (default `http://127.0.0.1:8317`, or whatever is already
configured) and the API key. The key prompt is masked; a host that cannot mask input
rejects it rather than echoing the key.

The credentials are stored in omp's credential database at `~/.omp/agent/agent.db`,
so `/logout cliproxyapi` removes them (this differs from pi's `auth.json`).

### Non-interactive

`~/.omp/agent/cliproxyapi.json` (see `cliproxyapi.example.json`):

```json
{
  "baseUrl": "http://127.0.0.1:8317",
  "apiKey": "12345",
  "fast": false,
  "pause": false
}
```

Environment overrides, highest precedence first:

| Variable | Purpose |
| --- | --- |
| `CLIPROXYAPI_BASE_URL` | CPA base URL. |
| `CLIPROXYAPI_API_KEY` | Ambient request auth. |
| `CLIPROXYAPI_FAST` | `true`/`false`/`1`/`0`/`yes`/`no`/`on`/`off`. |
| `CLIPROXYAPI_PROVIDER_ID` / `CLIPROXYAPI_PROVIDER_NAME` | Override the provider id / display name. |
| `CLIPROXYAPI_CLIENT_VERSION` | `client_version` sent to `/v1/models` (default `omp`), for deployments that reject it. |

`baseUrl` accepts `host:port`, `http(s)://host:port`, `…/v1`, or `…/backend-api`; all
forms normalize to the `…/backend-api/` inference root with the models catalog at
`…/v1/models`. Next to it, Claude uses `…/v1/messages`, Gemini `…/v1beta/`, and all others
`…/v1/responses`, as do the GPT and Claude models of GitHub Copilot and the Gemini models
of Devin. So a reverse proxy in front of CPA must let these paths through too.

### In omp's gateway

`omp auth-gateway` offers the models to other programs, such as VS Code. This needs omp
19.8.12 or newer, because both the broker and the gateway have to load the plugin. Turn
this on in `~/.omp/agent/config.yml`:

```yaml
auth:
  broker:
    extensions: true
  gateway:
    extensions: true
```

Then restart both, and log in on the computer that runs the broker:

```bash
omp auth-broker login cliproxyapi
```

The gateway only offers the models of providers with such a login. A key in
`cliproxyapi.json` or in the environment isn't enough. If the gateway runs on another
computer than the broker, it also needs `CLIPROXYAPI_BASE_URL` or its own
`cliproxyapi.json` with the `baseUrl`, because the login only gives it the key.

A login is noticed within seconds. New models of CPA appear within about two hours, which
is how long omp keeps a model list, or after a restart of the gateway.

## Commands

All plugin commands live under the `cpa-` namespace, because omp silently skips an
extension command whose name collides with a built-in (there are ~90, including
`fast`, `pause`, `login`, `logout`, `model`, `compact`, `resume`, `retry`).

| Command | Description |
| --- | --- |
| `/cpa-refresh` | Force-refresh models from the remote catalog. |
| `/cpa-fast [on\|off\|status]` | Toggle catalog-gated Fast mode. |
| `/cpa-continue` | Release paused requests. |

### Fast mode, `/fast`, and `/cpa-fast`

omp has its own `/fast`, which sets `service_tier` for models omp's classifier reads
as OpenAI. This plugin's `/cpa-fast` is gated by the **CPA catalog** instead, which
differs in two ways:

- CPA ids omp does not classify as OpenAI (`hy4-preview`, `doubao-*`) still get Fast.
- CPA ids omp *does* classify as OpenAI but that CPA reports with no service tiers
  (`gpt-5.6-*`, `gpt-6-astra`) correctly do **not**.

Both ultimately send the same `service_tier: "priority"` on the wire, so either
command works where omp's classifier and the CPA catalog agree.

### Pause

`/pause` (omp built-in) freezes every agent loop in the process; the plugin persists
that state to `cliproxyapi.json` and restores it on the next start. `/cpa-continue`
and omp's `/resume` release it. The gate parks at request boundaries, so an in-flight
stream finishes before the run stops.

## Behavior notes

- **Wire protocol.** `anthropic-messages` for Claude, `google-generative-ai` for Gemini,
  `openai-codex-responses` for GPT, and `openai-responses` for everything else, including
  the GPT and Claude models of GitHub Copilot (`copilot/gpt-6.2-sol`) and the Gemini models
  of Devin (`devin/gemini-4-argon`). CPA can translate all of them from the codex protocol,
  but then it drops the first of two Claude thinking blocks in a row. A model is recognized
  by its name, also behind a CPA prefix (`team/claude-opus-5-6`) or an alias. The APIs are
  omp's own, so there is no custom transport. omp tolerates non-JWT CPA keys, so no source
  patching is needed.
- **Grok, Kimi and other vendors.** With `openai-responses`, their thinking reaches the
  next request complete, also for services that you add to CPA as OpenAI-compatible. For
  those, CPA translates it to Chat Completions. The codex protocol would send them the
  system prompt with the role `developer`, which some refuse. omp sends no output limit
  for these models, because the one it knows is often a guess.
- **Claude requests.** omp makes them look like those of Claude Code for every custom
  provider with the Anthropic protocol: with its identity in the system prompt, and with
  a prefix in front of tool names.
- **Claude models of GitHub Copilot.** CPA would pass Claude Code's identity on to
  Copilot, where it doesn't belong. So they use `openai-responses`, with which their
  thinking stays complete too. omp sends their output limit, because CPA would otherwise
  add a lower one. The Claude models of Devin and Antigravity stay on Anthropic's
  protocol, because CPA loses all their thinking with `openai-responses`.
- **Gemini models of Devin.** With Gemini's protocol, only the signatures of their thinking
  would reach the next request, and not its text. With `openai-responses`, both do.
- **Thinking levels.** For all models except Claude and Gemini, and for Copilot's Claude
  and Devin's Gemini models, CPA's `low|medium|high|xhigh|max` map onto omp's effort
  ladder. CPA's `ultra` has no omp equivalent and is dropped. For the other Claude and
  Gemini models, omp's catalog has the levels and how to send them, including the token
  budgets of older models. If a model is newer than the catalog, the levels are those of
  CPA.
- **Limits.** The context windows of GPT are those of CPA's codex catalog. For other
  models, that catalog often repeats the numbers of a GPT model, and for Copilot's GPT
  models it has those of a ChatGPT login. So their limits come from CPA's
  `/v1beta/models`, or else from omp's catalog.
- **Startup.** A cached catalog is published immediately and refreshed in the
  background, so an unreachable CPA never delays omp's startup. The cache is keyed by
  both the base URL and the inference URL, so changing `baseUrl` invalidates it.
- **Compaction.** omp compacts on its own threshold (`contextWindow − max(15%,
  16384)`); this plugin does not add a second one.

## Differences from the pi version

- No `streamSimple` transport patch and no synthetic `context_length_exceeded`
  preemption — omp owns compaction, and registering a custom API id that delegates to
  pi-ai's own dispatcher recurses until the stack overflows.
- Transient-network-error retry is **not** reimplemented: omp classifies retryable
  errors inside its own stream pipeline, and extension `message_end` / `turn_end`
  handlers are notification-only (their return values are discarded), so the
  upstream normalization hook has no equivalent seam. omp already retries stream
  drops and 5xx/429 responses natively.
- Commands use the `cpa-` namespace: `/cpa-refresh`, `/cpa-fast`, `/cpa-continue`.
- Secrets live in `~/.omp/agent/agent.db`, not `auth.json`.

## Development

```bash
bun install
bun run check        # format + lint + typecheck + unit tests
bun run format:fix   # format the code
bun run lint:fix     # correct what the linter can correct itself
```

The formatter and the linter are those built into Bun, which needs version 1.5.0 or newer.
Their settings are in `bunfig.toml`.

Verify against a live deployment:

```bash
omp --no-extensions -e ./extensions/index.ts -e ./extensions/tps.ts \
  -p "Reply with exactly: OK" --model cliproxyapi/gpt-5.6-luna
```

## License

MIT. Portions derived from `@router-for-me/pi-cliproxyapi-provider`, also MIT.

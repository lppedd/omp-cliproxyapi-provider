# omp-cliproxyapi-provider

Use the models of your [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) (CPA) in
[oh-my-pi](https://github.com/can1357/oh-my-pi) (omp).

- **All chat models that CPA lists**, with their context window, thinking levels and prices.
- **The protocol that works best for each model**, so that as much as possible of its earlier thinking is
  kept. See [Protocols](#protocols).
- **VS Code and other programs** can use the models too, through omp's gateway.
- **Fast mode** for models that can answer faster at a higher price.
- **Running time and tokens per second** in the terminal.

## Install

```bash
omp plugin install github:lppedd/omp-cliproxyapi-provider
```

The plugin is tested with omp 19.9.1 and CPA 8.1.43. It isn't on npm: the package with the same name
there is the [original](#origin-and-license) of this fork.

**Do you already have a provider named `cliproxyapi` in `~/.omp/agent/models.yml`?** Remove or rename it
first. Otherwise, its models keep their old protocol, and its API key is used instead of your login.

## Log in

1. Start `omp`.
2. Enter `/login cliproxyapi`.
3. Enter the address of CPA. The default is `http://127.0.0.1:8317`.
4. Enter an API key of CPA.

You can now choose the models with `/model`. Their names start with `cliproxyapi/`.

To change the key, enter `/logout cliproxyapi` before you log in again. Otherwise, omp uses both keys.

## Use the models in VS Code and other programs

Other programs get the models from omp's gateway. It works together with omp's broker, which keeps your
logins. The [setup of OMP Chat Provider](https://github.com/lppedd/omp-chat-provider#set-up), an extension
for VS Code, explains how to start both. You need omp 19.8.12 or newer.

1. Add this to `~/.omp/agent/config.yml`, so that the broker and the gateway load the plugin:

   ```yaml
   auth:
     broker:
       extensions: true
     gateway:
       extensions: true
   ```

2. Restart the broker and the gateway.
3. Log in on the computer that runs the broker:

   ```bash
   omp auth-broker login cliproxyapi
   ```

The gateway always needs this login. An API key in the [settings](#settings) isn't enough.

The models appear in the gateway within seconds. Models that you add to CPA later can take about two hours.

If the gateway runs on another computer than the broker, install the plugin and change `config.yml` on
both. The gateway's computer also needs the address of CPA: set `CLIPROXYAPI_BASE_URL` there, or `baseUrl`
in the [settings file](#settings).

## Commands

| Command | What it does |
| --- | --- |
| `/cpa-refresh` | Reads the list of models from CPA again |
| `/cpa-fast [on\|off\|status]` | Turns Fast mode on or off, or shows whether it is on |
| `/cpa-continue` | Ends a pause that was still on when omp started |

### Fast mode

Fast mode asks for faster answers, which usually cost more. It only works for models for which CPA
offers this. At the moment, these are the GPT models that CPA gets only from Codex. Fast mode has no effect
in omp's gateway.

omp has its own command for this, `/fast`. It doesn't ask CPA which models support it.

### Pause

omp's own command `/pause` stops all agents before their next request, until you press Enter.

The plugin saves the pause. So if omp is killed during a pause, it is still paused when you start it again.
The status bar then shows "Paused". Enter `/cpa-continue` to go on. The same happens if you start a
second omp while the first one is paused.

## Protocols

A protocol is the format in which omp and CPA exchange messages. CPA understands several and can translate
between them, but some of the model's earlier thinking can get lost. So the plugin chooses the
protocol for each model. You don't have to set anything.

Find the provider on the left, and the kind of model at the top:

| Provider in CPA | Claude models | Gemini models | GPT models | Other models |
| --- | --- | --- | --- | --- |
| Claude | Anthropic Messages | – | – | – |
| Codex | – | – | OpenAI Codex | – |
| Gemini, AI Studio, Vertex AI, Google AI Ultra | – | Google Gemini | – | – |
| xAI, Kimi, Meta | – | – | – | OpenAI Responses |
| Antigravity | Anthropic Messages | Google Gemini | – | OpenAI Responses |
| GitHub Copilot | **OpenAI Responses** | Google Gemini | **OpenAI Responses** | OpenAI Responses |
| Devin | Anthropic Messages | **OpenAI Responses** | OpenAI Codex | OpenAI Responses |
| OpenAI-compatible services | **Chat Completions** | Google Gemini | OpenAI Codex | OpenAI Responses |

- **Bold**: an exception. Other providers use another protocol for these models.
- **–**: CPA usually has no such models for this provider.

The plugin recognizes the kind of model by its name. A prefix, as in `team/claude-opus-5-6`, doesn't matter.
The open gpt-oss models count as other models.

If you rename a model of an OpenAI-compatible service in CPA, start the new name with the original one, as in
`claude-opus-5-6-work`. Otherwise, the plugin can't recognize it and uses the protocol for other models.

Don't give an OpenAI-compatible service the name of another provider in CPA, such as `anthropic`, `openai` or
`copilot`. The plugin would take its Claude models for those of that provider, and they would lose their
earlier thinking.

### Why these protocols

- **Claude models use Anthropic Messages.** With OpenAI Codex, CPA drops the first of two thinking blocks in
  a row. With OpenAI Responses, it loses all thinking of Devin's and Antigravity's Claude models.
- **Copilot's Claude and GPT models use OpenAI Responses.** With the other protocols, omp adds data that is
  only meant for Claude Code or Codex, and CPA would send it to Copilot.
- **Claude models of OpenAI-compatible services use Chat Completions.** These services use it too, so CPA
  translates nothing, and all thinking is kept. With Anthropic Messages, CPA drops it.
- **Devin's Gemini models use OpenAI Responses.** With Google Gemini, CPA loses the text of their thinking.
- **All other models use OpenAI Responses.** With OpenAI Codex, omp sends the system prompt in a way
  that some services refuse.

**Known problem:** Gemini models of OpenAI-compatible services lose the text of their earlier thinking, because
CPA drops it with Google Gemini. OpenAI Responses would be worse: it loses the signatures of tool calls, and
Google refuses requests to Gemini 3 and newer without them.

By default, CPA only allows the thinking levels low, medium and high for Claude models of OpenAI-compatible
services, so the plugin sends higher levels as high. You can allow others in CPA.

### Paths on CPA

If a reverse proxy is in front of CPA, it must let these paths through:

| Used for | Path | Name in omp |
| --- | --- | --- |
| List of models | `/v1/models` and `/v1beta/models` | |
| Anthropic Messages | `/v1/messages` | `anthropic-messages` |
| Google Gemini | `/v1beta/models/…` | `google-generative-ai` |
| OpenAI Codex | `/backend-api/codex/responses` | `openai-codex-responses` |
| OpenAI Responses | `/v1/responses` | `openai-responses` |
| Chat Completions | `/v1/chat/completions` | `openai-completions` |

## Where the details of a model come from

| Detail | Source |
| --- | --- |
| Context window | For models that use OpenAI Codex: CPA's list of models at `/v1/models`. For all others: CPA's list at `/v1beta/models`, because the first one is often wrong for them. If a model isn't there, omp's catalog. |
| Thinking levels | For models that use Anthropic Messages, Google Gemini or Chat Completions: omp's catalog, or CPA if the model isn't there. For all others: CPA. |
| Prices | [models.dev](https://models.dev), or else omp's catalog. If neither knows the model, the price is 0. |

The plugin saves the list of models, so that omp starts without waiting for CPA. Only the first start
can take up to a minute if CPA doesn't answer, and so can one after you change the address or Fast mode in the
[settings](#settings).

## Settings

You only need these if you don't want to log in with `/login`, or want to change a default. Set an
environment variable, or the same setting in `~/.omp/agent/cliproxyapi.json`
([example](cliproxyapi.example.json)):

| Variable | In the file | Meaning |
| --- | --- | --- |
| `CLIPROXYAPI_BASE_URL` | `baseUrl` | Address of CPA. The login saves it in the file. |
| `CLIPROXYAPI_API_KEY` | `apiKey` | API key of CPA |
| `CLIPROXYAPI_FAST` | `fast` | Whether Fast mode is on: `true` or `false` |
| `CLIPROXYAPI_PROVIDER_ID` | `providerId` | Id of the provider, instead of `cliproxyapi` |
| `CLIPROXYAPI_PROVIDER_NAME` | `providerName` | Name of the provider, instead of `CLIProxyAPI` |
| `CLIPROXYAPI_CLIENT_VERSION` | – | Only needed if your CPA refuses the plugin's request for the models. It replaces `omp` as the `client_version`. |

If a setting is in both places, the environment variable is used.

If you log in, remove the API key from both places. Chats use the key of the login, but the plugin would still
read the list of models with the other one.

## Development

```bash
bun install
bun run check        # checks format, lint and types, and runs the tests
bun run format:fix   # formats the code
bun run lint:fix     # corrects what the linter can correct itself
```

You need Bun 1.5.0 or newer, because it has the formatter and the linter built in. Their settings are in
`bunfig.toml`.

To try a change with your own CPA:

```bash
omp --no-extensions -e ./extensions/index.ts -e ./extensions/tps.ts \
  -p "Reply with exactly: OK" --model cliproxyapi/<model>
```

## Origin and license

This is a fork of [2wchuang/omp-cliproxyapi-provider](https://github.com/2wchuang/omp-cliproxyapi-provider),
which uses the OpenAI Codex protocol for all models. The original is a port of
[router-for-me/pi-cliproxyapi-provider](https://github.com/router-for-me/pi-cliproxyapi-provider).

The license is [MIT](LICENSE), as for both of them.

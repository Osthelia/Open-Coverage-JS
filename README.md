# @osthelia/open-coverage

JavaScript and TypeScript SDK of [Open Coverage](https://github.com/Osthelia/OpenCoverage). Node 20 or later, server side only.

## Keys

```ts
import { generateKeys } from "@osthelia/open-coverage";

const key = generateKeys("2026-12");
```

Keep `key.privateKey` secret. Publish `id` and `publicKey` in `/.well-known/open-coverage.json`.

## Coverage platform

```ts
import { eventReceiver, PlatformClient } from "@osthelia/open-coverage";

const client = new PlatformClient({ origin: "https://stats.example", key });
const link = await client.follow("https://site.example", "https://site.example/tournaments/spring-cup");
const state = await client.snapshot("https://site.example", link.linkId);

const receive = eventReceiver({
  eventsUrl: "https://stats.example/open-coverage/events",
  isFollowed: (origin) => followed.has(origin),
});

// In the route of `eventsUrl`, with the raw body
const received = await receive(headers, rawBody);
```

Answer `received.status` (`503` when the document of the site cannot be read, it then sends the event again). Read the snapshot of a link again from time to time, an event can be lost. Ignore an envelope `id` already seen, and an event older than what was applied.

## Brackets

`arrangeBracket(bracket)` checks a bracket and gives its groups with rounds, matches in order and the source of each side. Write a conversion to your own model from there.

```ts
import { toBracketEngine } from "@osthelia/open-coverage/bracket-engine";

const { containers, graph } = toBracketEngine(state.bracket);
```

Both throw a `BracketError`, whose `issues` tell what does not hold together or cannot be expressed. Ids are those of the site.

## Tournament site

```ts
import { deliverEvent, Documents, verifyRequest } from "@osthelia/open-coverage";

const documents = new Documents();
// Nobody is approved beforehand: refuse the platforms you blocked, limit the calls, and only share public tournaments
const from = await verifyRequest({ method, url: publicUrl, headers, body: rawBody }, { documents, isAllowed: isNotBlocked });

const outcome = await deliverEvent({ origin: "https://site.example", key, eventsUrl, event });
```

`deliverEvent` makes one attempt. `outcome.retry` tells whether to queue another one.

## Local development

For development only, `http://localhost`, `http://127.0.0.1` and `http://[::1]` can be reached when you ask for it. Every other private address stays refused. Never enable it in production.

```ts
const documents = new Documents(undefined, { allowLocalhost: true });
const client = new PlatformClient({ origin, key, documents, allowLocalhost: true });
await verifyRequest(request, { documents, isAllowed, allowLocalhost: true });
await deliverEvent({ origin, key, eventsUrl, event, allowLocalhost: true });
```

## Development

`npm run check` runs what CI runs: lint, format, types, tests and build. `npm run lint` fixes what it can.

## Release

1. Update `version` in `package.json` and `CHANGELOG.md`.
2. Publish a GitHub release tagged `vX.Y.Z`. The `Publish` workflow checks and publishes the package to npmjs.org.

The workflow holds no token: the package trusts it (**Trusted publishing** in the package settings on npmjs.com, repository `Osthelia/open-coverage-js`, workflow `publish.yml`, with `npm publish` allowed).

### First release only

A trusted publisher can only be set on a package that already exists, so the first version is published by hand:

```bash
npm login
npm publish
```

Then set up trusted publishing. A new configuration expires if it publishes nothing within 2 days: add it just before the next release.

## License

[MIT](LICENSE)

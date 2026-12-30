# Customer Surveys

Customer Surveys runs a whole customer survey program. It finds the customers that are due, asks each account lead for approval, sends the survey in several messages, tells the account lead about unhappy customers, keeps track of quote permission and thank-you gifts, and reports the results.

Each company installs its own copy in its own cloud account. The tool sends no usage data to anyone else.

**Status: not ready for real customers.** The demo works on invented data. The connections were tested against stand-in servers, not real accounts. The AWS template was checked by a tool but was never installed. [docs/status.md](docs/status.md) lists what is done and what is missing.

![The home page of the demo](docs/images/home.png)

## Try the demo

You need Docker.

```sh
docker compose up --build
```

Open http://localhost:8080 and choose a person. The demo has 60 invented customers and three weeks of history. The bar at the top moves the clock and lets invented customers answer. The demo keeps every email in its own inbox and has no code path to an email provider.

To delete the demo and its data, run `docker compose down -v`.

## Read more

| Document | What it covers |
| --- | --- |
| [docs/status.md](docs/status.md) | What works, how it was tested, what is missing, and the choices made so far |
| [docs/threat-model.md](docs/threat-model.md) | What can go wrong and what stops it |
| [docs/install-aws.md](docs/install-aws.md) | Installation in an AWS account |
| [docs/connections.md](docs/connections.md) | Sign-on, email, Salesforce, Slack, Claude and gift cards |
| [docs/operations.md](docs/operations.md) | Updates, backups, restore, alarms and incidents |
| [docs/privacy.md](docs/privacy.md) | What the tool stores, who gets it, and deletion |

## Work on the code

You need Node 22.18 or later and Postgres 16.

```sh
npm ci
cp .env.example .env            # fill in MASTER_KEY and the database addresses
npm run build
node --env-file=.env src/server/main.ts
```

| Check | Command |
| --- | --- |
| Types | `npm run typecheck` |
| Rules, access, connections, crash and restore tests | `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres npm test` |
| Browser and accessibility tests, with the demo running | `npm run e2e` |

## License

No license has been chosen. Until then, nobody has permission to use or copy this code.

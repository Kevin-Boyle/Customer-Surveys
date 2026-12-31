# Connections

An administrator sets these up on the **Connections** page. Each one has a test button. The tool stores passwords and keys encrypted and never shows them again.

## Company sign-on

The tool uses OpenID Connect. SAML is not available.

1. In your identity provider, create a web application with the authorization code flow.
2. Set the return address to `https://YOUR-ADDRESS/auth/callback`.
3. Ask for the scopes `openid`, `email` and `profile`.
4. Enter the issuer address, client ID and client secret in the tool.

People can sign in only if their address is on the **Staff** page. When someone leaves, turn off their company account and clear **Can sign in**. A session lasts 12 hours at most.

## Email

**Amazon SES** is the recommended choice because it reports bounces and complaints. The AWS template creates the configuration set, and the tool fills in its name. Enter the sender address and the DKIM selectors, then use **Check the domain**.

**SMTP** also works, but the tool gets no bounce reports. It cannot see which addresses are dead, and a message with an unclear result stays unclear until a person looks in the provider's log.

## Salesforce

The tool only reads. It asks for accounts, contracts and contacts once an hour, and it has no code that writes.

1. In Salesforce, create an External Client App. Turn on OAuth and the client credentials flow, with the scope that allows API access.
2. Create a user for the app with read access to Account, Contract and Contact and nothing else. Set it as the run-as user.
3. Enter the My Domain address, client ID and client secret in the tool.
4. Enter the names of your own fields for status, product, region, time zone, contact role and email opt-out.

The tool uses the start date of each contract that is not a draft. If your company keeps dates in other fields, the tool needs a code change.

If the data is older than the limit you set, the tool stops new sends until it reads again. When someone opts out in the tool, mark them in Salesforce by hand. The **Opt-outs** page lists them.

## Slack

Create a Slack app with the bot scopes `chat:write`, `users:read` and `users:read.email`, install it, and enter the bot token. Each message has a short line and one button that opens the tool. The answers of a customer are not in the message. If Slack fails, the person still gets an email.

## Claude

Claude reads written answers, one at a time. It returns a mood, a possible concern, the words that show it, and up to three themes from your list. Without this connection, low scores still raise alerts and comments are listed as not read.

The default model is `claude-opus-5-6`. Anthropic keeps requests to it for 30 days. An organization with a zero data retention agreement can enter `claude-opus-5-5`. If a safety filter refuses a comment, the tool lets Anthropic try a second model, and if that fails a person reads the comment.

Before you rely on the labels, compare them with labels from your own staff on real comments. That test has not been done.

## Gift cards

The tool uses Tremendous. Keep test mode on until a campaign has worked from start to finish. You need an API key, a funding source ID, and a campaign ID. For donations, you also need the product ID of the charity option.

Some customers may not accept gifts. Record that on the customer's page before the campaign starts.

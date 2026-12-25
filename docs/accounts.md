# Accounts and single sign-on

The dashboard starts with one person: the **owner**, who set it up and signs in with a password. *Settings, Accounts* (`/settings/accounts`) adds others, each with a role, the projects they see, and their own password, second factor, passkeys and sessions. With no account added, nothing changes: the owner signs in as before, with a password and no username.

## Roles

| Role | What it may do |
|---|---|
| **Viewer** | Sees projects, deployments and logs. Changes nothing. |
| **Deployer** | Also deploys, rolls back, promotes, approves, restarts services and runs jobs. |
| **Admin** | Everything: configuration, secrets, servers, settings and accounts. |

A viewer or a deployer sees all projects or only the ones you choose. One held to some projects sees nothing of the others, nor the pages of a server, which speak of everything on it. An admin always sees all.

The dashboard checks this on its own server for each page, each action and each live update, not by hiding buttons: what an account may not see is never sent to its browser. Anything that does not say who it is for is for admins only.

The **owner** is an admin that cannot be changed, disabled or deleted from the page, so that there is always a way in. Nobody changes their own role either.

## Add somebody

*Add an account* asks for a username, a name, an email address (needed for single sign-on only), a role and the projects. It asks for your password too, as does every change that gives access. It then shows a **link**, once: hand it over yourself, the dashboard sends no mail. Whoever opens it chooses the password of the account. It works once, for three days; a new one replaces it, and is also how a forgotten password is replaced.

Then:

- **Change a role or the projects**: it holds from the next page or action, with no need to sign in again.
- **Disable**: the account is signed out everywhere and nothing opens a session for it until it is enabled.
- **Remove the second factor**: for a lost phone. It removes the authenticator, the recovery codes and the passkeys of the account.
- **Delete**: the account goes; what it did stays in the logs under its username.

`KEELSON_REQUIRE_2FA=true` holds for everybody: an account that has no second factor yet can only reach the page where one is set up.

## Who did what

The dashboard's audit log and each server's name the account (`nora`), next to `dashboard` for the owner and `token:<name>` for an API token. [Activity](./dashboard.md#activity) lists both, for admins; others see the deployments of their projects there.

API tokens, the GitHub App and connections belong to the dashboard, not to an account: only admins see and make them, and deleting an account does not revoke the tokens it made.

## Approvals by several people

A [manual gate](./reference/deployments.md#gates-concurrency-and-approvals) can ask for more than one approval, or for one from somebody other than who asked for the deployment:

```yaml
environments:
  production:
    gate: manual
    approvals: 2          # two different people
    self_approval: false  # not the one who asked
```

## Single sign-on

Accounts can sign in with your organization's identity provider, by OpenID Connect: Google, Microsoft Entra, Okta, Keycloak, Authentik, GitLab or any other that publishes `/.well-known/openid-configuration`. The dashboard must be served over https, with `KEELSON_PUBLIC_URL` set.

1. On *Settings, Accounts*, press *Set up* under *Single sign-on* and copy the redirect address (`https://<your dashboard>/api/auth/sso/callback`).
2. At the provider, register a web application with that address. It gives you a client ID and a client secret. The dashboard asks for the scopes `openid`, `email` and `profile`.
3. Fill in a name for the button, the issuer address (Google: `https://accounts.google.com`; Entra: `https://login.microsoftonline.com/<tenant id>/v2.0`; Keycloak: `https://<host>/realms/<realm>`), the client ID and the secret. The dashboard asks the provider for its configuration before saving anything.

**The account comes first.** Signing in creates no account: the provider says who somebody is, you say what they may do. The first sign-in is matched by the email address of the account; from then on by the identifier the provider gives that person, so that an address handed to somebody else later opens nothing. Changing the address of an account unties it.

**Addresses must be verified.** A provider that does not say `email_verified` is refused, since it may let people type any address. Microsoft Entra never says it: *Accept addresses not marked as verified* is for a tenant of your own, where only an administrator sets addresses. Never use it with a provider anybody can register at.

**The only way in.** With that option, accounts' passwords and passkeys stop opening a session, so that closing somebody's account at the provider closes it here for new sessions. A session already open lasts until it ends (7 days without use, 30 at most): disable the account here to end it now.

**The owner never signs in with it.** The owner's password always works, so a provider that is down or set up wrong cannot lock you out. Keep it somewhere safe, with a second factor.

**The second factor is the provider's.** A session opened through it counts as one with a second factor for `KEELSON_REQUIRE_2FA`: ask for it there. An account that never had a password cannot confirm what asks for one (adding an account, unlocking changes): give an admin a link to choose one.

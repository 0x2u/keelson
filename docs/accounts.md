# Accounts and single sign-on

Give each person their own access. If you are alone, you have nothing to do here.

The **owner** is the person who installed the dashboard. The owner signs in with a password and no username, can do everything, and cannot be changed or deleted.

## Add somebody

1. Open *Settings, Accounts* and press **Add an account**.
2. Type a username and a name, then choose a [role](#roles) and the projects. The email address is only needed for single sign-on.
3. Copy the link it shows and send it yourself. The dashboard sends no mail.

The person opens the link and chooses a password. The link works once, for three days.

**Forgotten password?** Make a new link.

## Roles

| Role | Can do |
|---|---|
| **Viewer** | See projects, deployments and logs. |
| **Deployer** | Also deploy, roll back, promote, approve, restart and run jobs. |
| **Admin** | Everything: files, secrets, servers, settings, accounts. |

A viewer or a deployer can be limited to some projects. They then see nothing of the others, and no server page. Admins always see everything.

The server checks these rights on every page and action. What somebody may not see is never sent to their browser.

## Change or remove access

| Action | Effect |
|---|---|
| **Change the role or the projects** | At once. |
| **Disable** | Closes every session, and stops new ones until you enable it again. |
| **Remove the second factor** | For a lost phone. Also removes the recovery codes and passkeys. |
| **Delete** | Removes the account. Its name stays in the history. |

Nobody can change their own role.

To require a second factor from everybody, set [`KEELSON_REQUIRE_2FA=true`](./reference/dashboard.md#settings).

**API tokens and connections belong to the dashboard, not to a person.** Deleting an account does not revoke the tokens it made.

## Who did what

[Activity](./dashboard.md#activity) shows the name of the account, `dashboard` for the owner and `token:<name>` for an API token. Admins see everything. Others see the deployments of their projects.

## Approvals by several people

A project can ask for two approvals, or for one from somebody else than the person who deploys:

```yaml
environments:
  production:
    gate: manual
    approvals: 2          # two different people
    self_approval: false  # not the one who asked
```

[More on approvals](./reference/deployments.md#gates-concurrency-and-approvals).

## Single sign-on

People can sign in with Google, Microsoft Entra, Okta, Keycloak, Authentik, GitLab or any provider that supports OpenID Connect. The dashboard needs an https address.

1. In *Settings, Accounts*, press **Set up** under *Single sign-on* and copy the redirect address.
2. At your provider, register a web application with that address. You get a client ID and a secret.
3. Back in the dashboard, type the client ID, the secret and the issuer address:

   | Provider | Issuer address |
   |---|---|
   | Google | `https://accounts.google.com` |
   | Microsoft Entra | `https://login.microsoftonline.com/<tenant id>/v2.0` |
   | Keycloak | `https://<host>/realms/<realm>` |

Good to know:

- **Create the account first.** Signing in never creates one. The first time, the email address of the account must match.
- **The owner always keeps a password.** If the provider is down, the owner can still sign in.
- **Second factor:** ask for it at the provider. A session opened this way counts as having one.
- **Make it the only way in:** an option turns off passwords and passkeys for accounts.
- **Somebody leaves?** Closing their account at the provider stops new sessions. One already open can last up to 30 days, so disable the account here too.
- **Entra** does not say whether an address is verified. Turn on *Accept addresses not marked as verified* only for a tenant you manage, never for a provider where anybody can register.
- **No password yet?** Some actions ask for one. An admin can send that person a link to choose it.

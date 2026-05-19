# Project Links (Forge app)

`Project Links` is a Jira Forge app that adds:

- an issue panel for quickly creating issue links from the current issue
- an admin page for managing project link schemes

The app lets Jira administrators define which issue link types are available per project (or by default), and lets issue users create links from a focused panel UI.

## Features

### Issue panel (`jira:issuePanel`)

- Search for target issues by key or summary
- Choose a configured link type for the current project
- Create the issue link
- Attempt to post an audit comment as the invoking user after link creation

If no scheme (or default scheme) provides link types for a project, the panel shows a configuration message instead of link controls.

### Admin page (`jira:adminPage`)

- Create, edit, and delete schemes
- Configure allowed link types for each scheme
- Set a default panel link type per scheme (or use automatic)
- Set a default scheme for unassigned projects
- Assign / remove schemes for specific projects
- View projects without an effective scheme

Only Jira administrators can access and mutate scheme configuration.

## Project structure

- `manifest.yml` - Forge modules, permissions, runtime, and resources
- `src/frontend/index.jsx` - issue panel UI
- `src/frontend/admin-page.jsx` - admin page UI
- `src/resolvers/index.js` - backend resolver logic and Jira API integrations
- `src/resolvers/scheme-state.js` - persisted scheme state helpers

## Requirements

- [Forge CLI set up](https://developer.atlassian.com/platform/forge/set-up-forge/)
- Access to a Jira Cloud site where you can install Forge apps

## Registering the app (new app ID)

If you are cloning this project for a different Forge owner/environment, register your own app to get a new `app.id`.

From the `Project-Links` directory:

```bash
forge register
```

Then confirm `manifest.yml` contains your new app ID under:

```yml
app:
  id: ari:cloud:ecosystem::app/<your-new-id>
```

Notes:

- `forge register` usually updates `manifest.yml` automatically.
- If it does not, copy the generated `ari:cloud:ecosystem::app/...` value from CLI output and paste it into `manifest.yml`.
- Run `forge deploy` after registering so your app code is deployed under the new app ID.

## Local development

Install dependencies:

```bash
npm install
```

Deploy app changes:

```bash
forge deploy
```

Install the app to your Jira site/environment:

```bash
forge install
```

Run with local tunneling:

```bash
forge tunnel
```

Lint source files:

```bash
npm run lint
```

## First-time setup

After installing the app on a Jira site, configure it once as a Jira administrator:

1. Open **Project Links schemes** (the app admin page).
2. Create at least one scheme and select the issue link types you want users to create from the panel.
3. (Recommended) Set a **Default scheme** so unassigned projects immediately have available link types.
4. Assign schemes to specific projects where you want project-level overrides.
5. Optionally choose a **Default link type in issue panel** for each scheme.
6. Open an issue in a configured project and verify the **Project Links** issue panel shows link types and can create links.

If a project has no assigned scheme and no site default scheme, users will see a message in the issue panel indicating that no link types are configured.

## Permissions

Defined in `manifest.yml`:

- `read:jira-work`
- `write:jira-work`
- `manage:jira-project`
- `storage:app`

## Notes

- Scheme data is stored in Forge app storage.
- Issue links are created as app; audit comments are posted as user when possible.
- Deploying updates (`forge deploy`) applies new code to existing installs.

## References

- [Forge documentation](https://developer.atlassian.com/platform/forge/)
- [Forge resolver reference](https://developer.atlassian.com/platform/forge/runtime-reference/custom-ui-resolver/)

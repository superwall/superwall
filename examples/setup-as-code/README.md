# setup-as-code

Products, paywalls and a campaign, all as files. A git branch gets a sandbox,
`superwall push` writes it there, and `superwall deploy` merges it into
production.

```bash
superwall sandbox create
superwall push
superwall deploy --dry-run
superwall deploy
```

## What this shows

- `products/*.ts` declares products and the entitlements they grant.
- `paywalls/*` are the paywalls the campaign shows.
- `campaigns/onboarding/campaign.ts` fires on `onboarding_complete`: users in
  a trial (audience `in-trial`) see no paywall, everyone else, paying
  subscribers past their trial included, gets a 50/50 split of `welcome` and
  `discount`.

`superwall build` reports a mistake in any of these, naming the file. `push`
only touches what the files declare, in a sandbox, never production.

In CI after the branch merged there is no sandbox branch to read, so name it:
`superwall deploy --sandbox feat/my-branch --yes`, then commit the rewritten
`superwall.lock`.
